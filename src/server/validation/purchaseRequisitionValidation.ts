import { z } from 'zod';

/**
 * KPIMS WP-MRP-2B — Zod Validation Schemas for PostgreSQL-Persisted MRP Purchase Requisitions
 *
 * Security & Integrity Rules Enforced:
 *  - Client-supplied `prNumber` is NEVER accepted or trusted (rejected/stripped at schema boundary).
 *  - Quantities must be strictly positive finite decimal values with <= 6 decimal places and <= 12 integer digits (DECIMAL(18,6)).
 *  - Unknown weights MUST remain `null`/`undefined`; `0` or negative weights are explicitly rejected so unknown weight is never masked as 0.
 *  - Non-empty identifiers, bounded string lengths, and valid ISO/Date requiredDate values.
 */

const DECIMAL_18_6_REGEX = /^\d{1,12}(\.\d{1,6})?$/;

function normalizeNumericDecimalString(raw: unknown): string | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    // Avoid scientific notation for reasonable numbers
    const fixed = Number.isInteger(raw) ? String(raw) : raw.toFixed(6).replace(/\.?0+$/, '');
    return fixed;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    return trimmed;
  }
  return null;
}

function isPositiveDecimal18_6(raw: unknown): boolean {
  const normalized = normalizeNumericDecimalString(raw);
  if (!normalized) return false;
  if (!DECIMAL_18_6_REGEX.test(normalized)) return false;
  const num = Number(normalized);
  return Number.isFinite(num) && num > 0;
}

function isNonNegativeDecimal18_6(raw: unknown): boolean {
  const normalized = normalizeNumericDecimalString(raw);
  if (!normalized) return false;
  if (!DECIMAL_18_6_REGEX.test(normalized)) return false;
  const num = Number(normalized);
  return Number.isFinite(num) && num >= 0;
}

export const PositiveDecimal18_6Schema = z
  .union([z.number(), z.string()])
  .refine(isPositiveDecimal18_6, {
    message: 'مقدار باید عدد اعشاری مثبت (بزرگ‌تر از صفر) با حداکثر ۱۲ رقم صحیح و ۶ رقم اعشار باشد.',
  })
  .transform(val => normalizeNumericDecimalString(val)!);

export const NonNegativeDecimal18_6Schema = z
  .union([z.number(), z.string()])
  .refine(isNonNegativeDecimal18_6, {
    message: 'مقدار باید عدد اعشاری نامنفی با حداکثر ۱۲ رقم صحیح و ۶ رقم اعشار باشد.',
  })
  .transform(val => normalizeNumericDecimalString(val)!);

/**
 * Nullable positive weight schema:
 * - `undefined` or `null` => `null` (weight unknown, explicitly preserved as NULL in PostgreSQL)
 * - `0` or negative => REJECTED (unknown weight must never be coerced to 0)
 * - positive decimal => exact decimal string
 */
export const NullablePositiveWeightKgSchema = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .transform(val => (val === undefined || val === null || (typeof val === 'string' && val.trim() === '') ? null : val))
  .refine(val => val === null || isPositiveDecimal18_6(val), {
    message: 'وزن درخواستی در صورت ثبت باید عدد مثبت (بزرگ‌تر از صفر) باشد؛ در صورت نامعلوم بودن وزن مقدار را خالی (null) ارسال کنید.',
  })
  .transform(val => (val === null ? null : normalizeNumericDecimalString(val)!));

export const NullableNonNegativeDecimal18_6Schema = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .transform(val => (val === undefined || val === null || (typeof val === 'string' && val.trim() === '') ? null : val))
  .refine(val => val === null || isNonNegativeDecimal18_6(val), {
    message: 'مقدار کسری MRP باید عدد نامنفی با حداکثر ۶ رقم اعشار باشد.',
  })
  .transform(val => (val === null ? null : normalizeNumericDecimalString(val)!));

export const PrDateInputSchema = z
  .union([z.date(), z.string().min(4, 'تاریخ معتبر الزامی است')])
  .transform((val, ctx) => {
    const parsed = val instanceof Date ? val : new Date(val);
    if (Number.isNaN(parsed.getTime())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'فرمت تاریخ نامعتبر است.',
      });
      return z.NEVER;
    }
    return parsed;
  });

export const PurchaseRequisitionStatusEnum = z.enum([
  'OPEN',
  'APPROVED',
  'ORDERED',
  'PARTIALLY_RECEIVED',
  'CLOSED',
  'CANCELLED',
]);

export const PurchaseRequisitionLineStatusEnum = z.enum([
  'OPEN',
  'APPROVED',
  'ORDERED',
  'PARTIALLY_RECEIVED',
  'CLOSED',
  'CANCELLED',
]);

export const PrSupplySourceEnum = z.enum(['MARKET_PURCHASE', 'SAPCO_CONTRACT']);

export const PrAllowedRoleEnum = z.enum([
  'ADMIN',
  'PRODUCTION_MANAGER',
  'WAREHOUSE_KEEPER',
  'QC_INSPECTOR',
  'LINE_SUPERVISOR',
]);

export const CreatePurchaseRequisitionLineSchema = z
  .object({
    partId: z.string().trim().min(1, 'شناسه قطعه (partId) الزامی است.').max(128),
    unitId: z.string().trim().min(1, 'شناسه واحد سنجش (unitId) الزامی است.').max(128),
    requestedQty: PositiveDecimal18_6Schema,
    requestedWeightKg: NullablePositiveWeightKgSchema.optional(),
    mrpShortageAtCreation: NullableNonNegativeDecimal18_6Schema.optional(),
    requiredDate: PrDateInputSchema,
    supplySource: PrSupplySourceEnum.default('MARKET_PURCHASE'),
    materialContractId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .nullable()
      .optional()
      .transform(v => (v ? v : null)),
    demandTraceSnapshot: z.unknown().optional(),
    notes: z
      .string()
      .trim()
      .max(2000, 'یادداشت ردیف نباید بیش از ۲۰۰۰ کاراکتر باشد.')
      .nullable()
      .optional()
      .transform(v => (v ? v : null)),
  })
  .strict()
  .superRefine((line, ctx) => {
    if (line.materialContractId && line.supplySource !== 'SAPCO_CONTRACT') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['materialContractId'],
        message: 'اتصال قرارداد ساپکو فقط زمانی مجاز است که منبع تأمین ردیف برابر SAPCO_CONTRACT باشد.',
      });
    }
  });

/**
 * Create Purchase Requisition Schema:
 * Explicitly forbids client-supplied `prNumber` or `status` via `.strict()` so callers
 * can never bypass atomic DocumentSequence numbering or initial OPEN state.
 */
export const CreatePurchaseRequisitionSchema = z
  .object({
    lines: z
      .array(CreatePurchaseRequisitionLineSchema)
      .min(1, 'درخواست خرید باید حداقل شامل یک ردیف معتبر باشد.')
      .max(200, 'تعداد ردیف‌های یک درخواست خرید نمی‌تواند بیش از ۲۰۰ ردیف باشد.'),
    mrpRunRef: z
      .string()
      .trim()
      .max(128)
      .nullable()
      .optional()
      .transform(v => (v ? v : null)),
    mrpHorizonDays: z
      .number()
      .int('افق برنامه‌ریزی MRP باید عدد صحیح باشد.')
      .positive('افق برنامه‌ریزی MRP باید بزرگ‌تر از صفر باشد.')
      .max(3650)
      .nullable()
      .optional()
      .transform(v => (v === undefined ? null : v)),
    mrpReferenceDate: PrDateInputSchema.nullable().optional(),
    mrpInputSnapshot: z.unknown().optional(),
    notes: z
      .string()
      .trim()
      .max(4000, 'توضیحات درخواست خرید نباید بیش از ۴۰۰۰ کاراکتر باشد.')
      .nullable()
      .optional()
      .transform(v => (v ? v : null)),
    idempotencyKey: z
      .string()
      .trim()
      .min(1, 'کلید Idempotency در صورت ارسال نباید خالی باشد.')
      .max(128, 'کلید Idempotency نباید بیش از ۱۲۸ کاراکتر باشد.')
      .nullable()
      .optional()
      .transform(v => (v ? v : null)),
  })
  .strict();

export const UpdatePurchaseRequisitionSchema = z
  .object({
    expectedVersion: z.number().int().positive().optional(),
    notes: z
      .string()
      .trim()
      .max(4000)
      .nullable()
      .optional(),
    lines: z
      .array(CreatePurchaseRequisitionLineSchema)
      .min(1, 'درخواست خرید باید حداقل شامل یک ردیف معتبر باشد.')
      .max(200)
      .optional(),
  })
  .strict()
  .refine(data => data.notes !== undefined || data.lines !== undefined, {
    message: 'حداقل یکی از فیلدهای قابل ویرایش (توضیحات یا ردیف‌ها) باید ارسال شود.',
  });

export const ApprovePurchaseRequisitionSchema = z
  .object({
    expectedVersion: z.number().int().positive().optional(),
    notes: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .optional(),
  })
  .strict();

export const MarkOrderedPurchaseRequisitionSchema = z
  .object({
    expectedVersion: z.number().int().positive().optional(),
    externalOrderRef: z
      .string()
      .trim()
      .min(1, 'شماره مرجع سفارش خرید خارجی نباید خالی باشد.')
      .max(128, 'شماره مرجع سفارش خرید خارجی نباید بیش از ۱۲۸ کاراکتر باشد.')
      .nullable()
      .optional()
      .transform(v => (v ? v : null)),
    notes: z
      .string()
      .trim()
      .max(2000)
      .nullable()
      .optional(),
  })
  .strict();

export const CancelPurchaseRequisitionSchema = z
  .object({
    expectedVersion: z.number().int().positive().optional(),
    reason: z
      .string()
      .trim()
      .max(2000, 'شرح علت ابطال نباید بیش از ۲۰۰۰ کاراکتر باشد.')
      .nullable()
      .optional()
      .transform(v => (v ? v : null)),
    forceCancelOrdered: z.boolean().optional().default(false),
  })
  .strict();

export const ListPurchaseRequisitionsFilterSchema = z
  .object({
    status: PurchaseRequisitionStatusEnum.optional(),
    partId: z.string().trim().min(1).max(128).optional(),
    mrpRunRef: z.string().trim().min(1).max(128).optional(),
    limit: z.number().int().min(1).max(500).optional().default(100),
    offset: z.number().int().min(0).optional().default(0),
  })
  .strict();

export const ReturnPurchaseRequisitionReceiptSchema = z
  .object({
    quantity: PositiveDecimal18_6Schema,
    quantityKg: NullablePositiveWeightKgSchema.optional(),
    reason: z
      .string()
      .trim()
      .min(2, 'شرح علت برگشت به تأمین‌کننده الزامی است.')
      .max(2000, 'شرح علت برگشت نباید بیش از ۲۰۰۰ کاراکتر باشد.'),
    notes: z
      .string()
      .trim()
      .max(2000, 'یادداشت برگشت نباید بیش از ۲۰۰۰ کاراکتر باشد.')
      .nullable()
      .optional()
      .transform(v => (v ? v : null)),
    warehouseId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .nullable()
      .optional()
      .transform(v => (v ? v : null)),
    idempotencyKey: z
      .string()
      .trim()
      .min(1, 'کلید Idempotency در صورت ارسال نباید خالی باشد.')
      .max(128)
      .nullable()
      .optional()
      .transform(v => (v ? v : null)),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict();

