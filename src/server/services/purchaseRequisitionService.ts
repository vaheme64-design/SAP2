import crypto from 'node:crypto';
import {
  ApprovePurchaseRequisitionInput,
  CancelPurchaseRequisitionInput,
  CreatePurchaseRequisitionInput,
  MarkOrderedPurchaseRequisitionInput,
  PrActorContext,
  PrAllowedRole,
  PrAuditAction,
  PrSupplySource,
  PurchaseRequisitionDto,
  PurchaseRequisitionLineDto,
  PurchaseRequisitionLineStatus,
  PurchaseRequisitionOperationResult,
  PurchaseRequisitionReceiptLinkDto,
  PurchaseRequisitionStatus,
  ReturnPurchaseRequisitionReceiptInput,
  UpdatePurchaseRequisitionInput,
} from '../../types/mrp';
import { InventoryDocument, InventoryDocumentLine, StockOwnership, StockQualityStatus, UnitOfMeasure } from '../../types/inventory';
import { formatToJalali, gregorianToJalali } from '../../utils/jalali';
import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import {
  ApprovePurchaseRequisitionSchema,
  CancelPurchaseRequisitionSchema,
  CreatePurchaseRequisitionSchema,
  ListPurchaseRequisitionsFilterSchema,
  MarkOrderedPurchaseRequisitionSchema,
  ReturnPurchaseRequisitionReceiptSchema,
  UpdatePurchaseRequisitionSchema,
} from '../validation/purchaseRequisitionValidation';
import {
  PurchaseRequisitionError,
  PurchaseRequisitionErrorCode,
  ReconciledPrLineResult,
  computePrLineStatusFromReceipts,
  convertQuantityBetweenUnits,
  derivePrHeaderStatusFromLines,
  formatMicroToDecimalString,
  formatMicroToFixed6,
  loadPrTrackingContextInTx,
  microToNumber,
  normalizeCanonicalUnitCode,
  normalizeDecimalNullable,
  numberToMicroSafe,
  parseDecimalToMicro,
  reconcilePrLinesWithTrackingContext,
} from './prReceiptReconciliation';
import { postInventoryDocumentInTransaction } from './inventoryLedgerService';

export {
  PurchaseRequisitionError,
  computePrLineStatusFromReceipts,
  derivePrHeaderStatusFromLines,
  formatMicroToDecimalString,
  formatMicroToFixed6,
  normalizeDecimalNullable,
  parseDecimalToMicro,
};
export type { PurchaseRequisitionErrorCode };

const MICRO_SCALE = 1_000_000n;

function extractErrorCode(err: any): string | null {
  const candidates = [
    err?.code,
    err?.meta?.code,
    err?.cause?.code,
    err?.originalError?.code,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim().toUpperCase();
  }
  const msg = String(err?.message || '');
  const sqlStateMatch = msg.match(/\b(40001|40P01|23505|23503|23514)\b/i);
  if (sqlStateMatch) return sqlStateMatch[1].toUpperCase();
  return null;
}

function extractUniqueTargets(err: any): string[] {
  const target = err?.meta?.target;
  if (Array.isArray(target)) return target.map(t => String(t).toLowerCase());
  if (typeof target === 'string') return [target.toLowerCase()];
  const msg = String(err?.message || '').toLowerCase();
  const inferred: string[] = [];
  if (msg.includes('idempotencykey') || msg.includes('idempotency_key')) inferred.push('idempotencykey');
  if (msg.includes('prnumber') || msg.includes('pr_number')) inferred.push('prnumber');
  return inferred;
}

function isRetryableConcurrencyError(err: any): boolean {
  const code = extractErrorCode(err);
  return code === 'P2034' || code === '40001' || code === '40P01';
}

function isUniqueConstraintError(err: any): boolean {
  const code = extractErrorCode(err);
  return code === 'P2002' || code === '23505';
}

function sanitizeDatabaseError(err: unknown): PurchaseRequisitionError {
  if (err instanceof PurchaseRequisitionError) {
    return err;
  }
  const code = extractErrorCode(err);
  if (code === 'P2002' || code === '23505') {
    return new PurchaseRequisitionError(
      'PR_CONCURRENCY_CONFLICT',
      409,
      'تداخل یکتایی در ثبت درخواست خرید رخ داد. لطفاً وضعیت درخواست را بررسی و مجدداً تلاش کنید.'
    );
  }
  if (code === 'P2003' || code === '23503') {
    return new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      'ارجاع رابطه‌ای نامعتبر در درخواست خرید شناسایی شد (قطعه، واحد، قرارداد یا کاربر معتبر نیست).'
    );
  }
  if (code === 'P2025') {
    return new PurchaseRequisitionError(
      'PR_NOT_FOUND',
      404,
      'درخواست خرید مورد نظر یافت نشد یا همزمان تغییر یافته است.'
    );
  }
  if (code === 'P2034' || code === '40001' || code === '40P01') {
    return new PurchaseRequisitionError(
      'PR_CONCURRENCY_CONFLICT',
      409,
      'به دلیل تراکنش همزمان در پایگاه داده، عملیات با تداخل مواجه شد. لطفاً مجدداً تلاش کنید.'
    );
  }
  if (code === '23514') {
    return new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      'مقادیر ارسالی با قیدهای یکپارچگی پایگاه داده سازگار نیست.'
    );
  }
  return new PurchaseRequisitionError(
    'PR_DATABASE_UNAVAILABLE',
    503,
    'خطای موقت در دسترسی به پایگاه داده هنگام پردازش درخواست خرید رخ داد.'
  );
}

// =========================================================================
// Fail-Closed RBAC Authorization (Never Fails Open)
// =========================================================================

const VALID_PR_ROLES = new Set<PrAllowedRole>([
  'ADMIN',
  'PRODUCTION_MANAGER',
  'WAREHOUSE_KEEPER',
  'QC_INSPECTOR',
  'LINE_SUPERVISOR',
]);

export const PR_ROLE_PERMISSIONS = {
  CREATE: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'] as PrAllowedRole[],
  UPDATE: ['ADMIN', 'PRODUCTION_MANAGER'] as PrAllowedRole[],
  APPROVE: ['ADMIN', 'PRODUCTION_MANAGER'] as PrAllowedRole[],
  MARK_ORDERED: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'] as PrAllowedRole[],
  CANCEL_OPEN_OR_APPROVED: ['ADMIN', 'PRODUCTION_MANAGER'] as PrAllowedRole[],
  CANCEL_ORDERED: ['ADMIN'] as PrAllowedRole[],
  RETURN_RECEIPT: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'] as PrAllowedRole[],
  READ: [
    'ADMIN',
    'PRODUCTION_MANAGER',
    'WAREHOUSE_KEEPER',
    'QC_INSPECTOR',
    'LINE_SUPERVISOR',
  ] as PrAllowedRole[],
} as const;

/**
 * Strictly fail-closed role verification for Purchase Requisition operations.
 * Missing, empty, or invalid roles are ALWAYS rejected with 403 PR_FORBIDDEN.
 */
export function assertPrRoleAuthorized(
  actor: PrActorContext | null | undefined,
  allowedRoles: readonly PrAllowedRole[],
  actionLabelFa: string
): PrAllowedRole {
  const rawRole = typeof actor?.role === 'string' ? actor.role.trim().toUpperCase() : '';
  if (!rawRole || !VALID_PR_ROLES.has(rawRole as PrAllowedRole)) {
    throw new PurchaseRequisitionError(
      'PR_FORBIDDEN',
      403,
      `دسترسی رد شد (403 Forbidden): نقش کاربری معتبر برای عملیات «${actionLabelFa}» ارائه نشده است.`
    );
  }
  const role = rawRole as PrAllowedRole;
  if (!allowedRoles.includes(role)) {
    throw new PurchaseRequisitionError(
      'PR_FORBIDDEN',
      403,
      `دسترسی رد شد (403 Forbidden): نقش «${role}» مجاز به اجرای عملیات «${actionLabelFa}» نیست.`
    );
  }
  return role;
}

// =========================================================================
// State Machine Matrix & MRP Supply Eligibility Helpers (Ready for WP-MRP-2C/2D)
// =========================================================================

export const PR_ELIGIBLE_MRP_SUPPLY_STATUSES: readonly PurchaseRequisitionLineStatus[] = [
  'APPROVED',
  'ORDERED',
  'PARTIALLY_RECEIVED',
] as const;

export function isPrStatusEligibleForMrpSupply(
  status: PurchaseRequisitionStatus | PurchaseRequisitionLineStatus
): boolean {
  return (
    status === 'APPROVED' ||
    status === 'ORDERED' ||
    status === 'PARTIALLY_RECEIVED'
  );
}

const ALLOWED_HEADER_TRANSITIONS: Record<
  PurchaseRequisitionStatus,
  readonly PurchaseRequisitionStatus[]
> = {
  OPEN: ['APPROVED', 'CANCELLED'],
  APPROVED: ['ORDERED', 'CANCELLED'],
  ORDERED: ['PARTIALLY_RECEIVED', 'CLOSED', 'CANCELLED'],
  PARTIALLY_RECEIVED: ['ORDERED', 'PARTIALLY_RECEIVED', 'CLOSED'],
  CLOSED: [],
  CANCELLED: [],
};

export function canTransitionPrStatus(
  from: PurchaseRequisitionStatus,
  to: PurchaseRequisitionStatus
): boolean {
  return ALLOWED_HEADER_TRANSITIONS[from]?.includes(to) ?? false;
}

// =========================================================================
// Atomic Jalali DocumentSequence Numbering
// =========================================================================

const BUSINESS_TIMEZONE = 'Asia/Tehran';

export function getTehranJalaliYear(referenceDate: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = formatter.formatToParts(referenceDate);
  const gy = Number(parts.find(p => p.type === 'year')?.value);
  const gm = Number(parts.find(p => p.type === 'month')?.value);
  const gd = Number(parts.find(p => p.type === 'day')?.value);
  const { jy } = gregorianToJalali(gy, gm, gd);
  return String(jy);
}

export function buildPrSequenceKey(jalaliYear: string): {
  code: string;
  prefix: string;
  padding: number;
  year: string;
} {
  return {
    code: `MRP_PR_${jalaliYear}`,
    prefix: `PR-${jalaliYear}-`,
    padding: 4,
    year: jalaliYear,
  };
}

/**
 * Atomically reserves and increments the yearly MRP Purchase Requisition sequence
 * inside the active PostgreSQL transaction.
 *
 * Uses single-statement `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` when `$queryRaw`
 * is available (PostgreSQL), preventing race collisions on both first-of-year creation
 * and high-concurrency increments. Falls back to `tx.documentSequence.upsert` for mocked
 * unit-test clients that do not implement raw SQL execution.
 */
async function allocateNextPrNumberInTx(
  tx: any,
  referenceDate: Date = new Date()
): Promise<string> {
  const jalaliYear = getTehranJalaliYear(referenceDate);
  const { code, prefix, padding, year } = buildPrSequenceKey(jalaliYear);

  if (typeof tx?.$queryRaw === 'function') {
    const seqId = crypto.randomUUID();
    const rows = await tx.$queryRaw<
      Array<{ prefix: string; currentValue: number | bigint; padding: number }>
    >`
      INSERT INTO "document_sequences" ("id", "code", "prefix", "currentValue", "step", "padding", "year", "updatedAt")
      VALUES (${seqId}, ${code}, ${prefix}, 1, 1, ${padding}, ${year}, NOW())
      ON CONFLICT ("code")
      DO UPDATE SET
        "currentValue" = "document_sequences"."currentValue" + "document_sequences"."step",
        "updatedAt" = NOW()
      RETURNING "prefix", "currentValue", "padding"
    `;
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) {
      throw new PurchaseRequisitionError(
        'PR_DATABASE_UNAVAILABLE',
        503,
        'تولید شماره اتمیک درخواست خرید از جدول توالی اسناد ناموفق بود.'
      );
    }
    const seqNum = Number(row.currentValue);
    const pad = Number(row.padding) || padding;
    const effectivePrefix = row.prefix || prefix;
    return `${effectivePrefix}${String(seqNum).padStart(pad, '0')}`;
  }

  if (typeof tx?.documentSequence?.upsert === 'function') {
    const seq = await tx.documentSequence.upsert({
      where: { code },
      create: {
        id: crypto.randomUUID(),
        code,
        prefix,
        currentValue: 1,
        step: 1,
        padding,
        year,
      },
      update: {
        currentValue: { increment: 1 },
      },
    });
    const seqNum = Number(seq.currentValue);
    const pad = Number(seq.padding) || padding;
    const effectivePrefix = seq.prefix || prefix;
    return `${effectivePrefix}${String(seqNum).padStart(pad, '0')}`;
  }

  throw new PurchaseRequisitionError(
    'PR_DATABASE_UNAVAILABLE',
    503,
    'مکانیزم شماره‌گذاری اتمیک (DocumentSequence) در کلاینت پایگاه داده در دسترس نیست.'
  );
}

// =========================================================================
// Canonical Request Fingerprinting for Idempotency
// =========================================================================

interface NormalizedPrLinePayload {
  partId: string;
  unitId: string;
  requestedQty: string;
  requestedWeightKg: string | null;
  mrpShortageAtCreation: string | null;
  requiredDate: Date;
  supplySource: PrSupplySource;
  materialContractId: string | null;
  demandTraceSnapshot?: unknown;
  notes: string | null;
}

export function buildCreatePrRequestFingerprint(payload: {
  mrpRunRef: string | null;
  mrpHorizonDays: number | null;
  mrpReferenceDate: Date | null;
  notes: string | null;
  lines: NormalizedPrLinePayload[];
}): string {
  const canonical = {
    mrpRunRef: payload.mrpRunRef ?? null,
    mrpHorizonDays: payload.mrpHorizonDays ?? null,
    mrpReferenceDate: payload.mrpReferenceDate ? payload.mrpReferenceDate.toISOString() : null,
    notes: payload.notes ?? null,
    lines: payload.lines.map((line, idx) => ({
      lineNumber: idx + 1,
      partId: line.partId,
      unitId: line.unitId,
      requestedQty: formatMicroToDecimalString(parseDecimalToMicro(line.requestedQty)),
      requestedWeightKg:
        line.requestedWeightKg !== null
          ? formatMicroToDecimalString(parseDecimalToMicro(line.requestedWeightKg))
          : null,
      mrpShortageAtCreation:
        line.mrpShortageAtCreation !== null
          ? formatMicroToDecimalString(parseDecimalToMicro(line.mrpShortageAtCreation))
          : null,
      requiredDate: line.requiredDate.toISOString(),
      supplySource: line.supplySource,
      materialContractId: line.materialContractId ?? null,
      notes: line.notes ?? null,
    })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

// =========================================================================
// Service Options & Prisma Injection (For Isolated Unit/Mocked Tests)
// =========================================================================

export interface PrServiceExecutionOptions {
  /** Optional injectable Prisma-compatible client for isolated unit/mocked tests. */
  prismaClient?: any;
  /** Bounded retry attempts for PostgreSQL serialization/deadlock errors. Default: 3. */
  maxRetries?: number;
  /** Base backoff delay in ms for retries. Default: 15. */
  retryBaseDelayMs?: number;
}

const PR_FULL_INCLUDE = {
  lines: {
    orderBy: { lineNumber: 'asc' as const },
    include: {
      part: {
        include: {
          material: true,
          unit: true,
        },
      },
      unit: true,
      materialContract: true,
      receiptLinks: {
        orderBy: { createdAt: 'asc' as const },
        include: {
          inventoryDocument: {
            select: {
              id: true,
              documentNumber: true,
              warehouseId: true,
              documentStatus: true,
              postingStatus: true,
              isReversed: true,
            },
          },
          inventoryDocumentLine: {
            select: {
              id: true,
              partId: true,
              locationId: true,
              location: { select: { id: true, code: true } },
              physicalCoilId: true,
              materialLotId: true,
              qualityStatus: true,
              ownership: true,
              contractId: true,
              contractNumber: true,
              unitId: true,
            },
          },
        },
      },
    },
  },
};

function resolvePrismaClient(options?: PrServiceExecutionOptions): any {
  if (options?.prismaClient) {
    return options.prismaClient;
  }
  if (!isDatabaseUrlConfigured()) {
    throw new PurchaseRequisitionError(
      'PR_DATABASE_UNAVAILABLE',
      503,
      'اتصال فعال به پایگاه داده PostgreSQL برای عملیات درخواست خرید برقرار نیست.'
    );
  }
  return getPrismaClient();
}

async function runInSerializableRetryableTx<T>(
  prisma: any,
  fn: (tx: any) => Promise<T>,
  options?: PrServiceExecutionOptions
): Promise<T> {
  const maxRetries = Math.max(1, options?.maxRetries ?? 3);
  const baseDelay = Math.max(0, options?.retryBaseDelayMs ?? 15);

  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await prisma.$transaction(
        async (tx: any) => fn(tx),
        { isolationLevel: 'ReadCommitted' }
      );
    } catch (err) {
      if (err instanceof PurchaseRequisitionError) {
        throw err;
      }
      lastErr = err;
      if (isRetryableConcurrencyError(err) && attempt < maxRetries) {
        const delayMs = baseDelay * attempt + Math.floor(Math.random() * 10);
        if (delayMs > 0) {
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
        continue;
      }
      throw err;
    }
  }
  throw sanitizeDatabaseError(lastErr);
}

// =========================================================================
// Actor Identity Verification & In-Transaction AuditLog Writing
// =========================================================================

interface ResolvedActorIdentity {
  role: PrAllowedRole;
  userId: string | null;
  userName: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}

async function resolveActorIdentityInTx(
  tx: any,
  actor: PrActorContext,
  role: PrAllowedRole
): Promise<ResolvedActorIdentity> {
  const rawUserId = typeof actor.userId === 'string' ? actor.userId.trim() : '';
  const rawUserName = typeof actor.userName === 'string' ? actor.userName.trim() : '';
  const ipAddress = typeof actor.ipAddress === 'string' && actor.ipAddress.trim() ? actor.ipAddress.trim().slice(0, 128) : null;
  const userAgent = typeof actor.userAgent === 'string' && actor.userAgent.trim() ? actor.userAgent.trim().slice(0, 512) : null;

  if (!rawUserId) {
    // Do NOT fabricate a user ID (never hardcode USR-ADMIN) — keep userId explicitly null.
    return {
      role,
      userId: null,
      userName: rawUserName || null,
      ipAddress,
      userAgent,
    };
  }

  if (typeof tx?.user?.findUnique === 'function') {
    const userRecord = await tx.user.findUnique({ where: { id: rawUserId } });
    if (!userRecord) {
      throw new PurchaseRequisitionError(
        'PR_INVALID_ACTOR_USER',
        400,
        'شناسه کاربر ارسالی در جدول کاربران سیستم معتبر نیست.'
      );
    }
    return {
      role,
      userId: userRecord.id,
      userName: rawUserName || userRecord.fullName || null,
      ipAddress,
      userAgent,
    };
  }

  return {
    role,
    userId: rawUserId,
    userName: rawUserName || null,
    ipAddress,
    userAgent,
  };
}

async function writePrAuditLogInTx(
  tx: any,
  params: {
    actor: ResolvedActorIdentity;
    action: PrAuditAction;
    entityId: string;
    oldValues: Record<string, unknown> | null;
    newValues: Record<string, unknown>;
  }
): Promise<void> {
  await tx.auditLog.create({
    data: {
      userId: params.actor.userId, // Strictly null if unknown; never fabricated
      action: params.action,
      entityName: 'PurchaseRequisition',
      entityId: params.entityId,
      oldValues: params.oldValues,
      newValues: {
        ...params.newValues,
        _auditMeta: {
          actorRole: params.actor.role,
          actorUserId: params.actor.userId,
          actorDisplayName: params.actor.userName,
          actorIdentityKnown: Boolean(params.actor.userId),
        },
      },
      ipAddress: params.actor.ipAddress,
      userAgent: params.actor.userAgent,
    },
  });
}

// =========================================================================
// Domain Line Validation (Active Part, Valid Unit, Exact Base-Unit Match)
// =========================================================================

interface ValidatedPrLineForDb {
  lineNumber: number;
  partId: string;
  unitId: string;
  requestedQty: string;
  requestedWeightKg: string | null;
  mrpShortageAtCreation: string | null;
  requiredDate: Date;
  supplySource: PrSupplySource;
  materialContractId: string | null;
  demandTraceSnapshot?: unknown;
  notes: string | null;
}

async function validatePrLinesInTx(
  tx: any,
  lines: NormalizedPrLinePayload[]
): Promise<ValidatedPrLineForDb[]> {
  const uniquePartIds = [...new Set(lines.map(l => l.partId))];
  const uniqueUnitIds = [...new Set(lines.map(l => l.unitId))];
  const uniqueContractIds = [
    ...new Set(lines.map(l => l.materialContractId).filter((id): id is string => Boolean(id))),
  ];

  const [parts, units, contracts] = await Promise.all([
    tx.part.findMany({
      where: { id: { in: uniquePartIds } },
      include: { unit: true },
    }),
    tx.unitOfMeasure.findMany({
      where: { id: { in: uniqueUnitIds } },
    }),
    uniqueContractIds.length > 0 && typeof tx.materialContract?.findMany === 'function'
      ? tx.materialContract.findMany({
          where: { id: { in: uniqueContractIds } },
        })
      : Promise.resolve([]),
  ]);

  const partMap = new Map<string, any>((parts || []).map((p: any) => [p.id, p]));
  const unitMap = new Map<string, any>((units || []).map((u: any) => [u.id, u]));
  const contractMap = new Map<string, any>((contracts || []).map((c: any) => [c.id, c]));

  const validated: ValidatedPrLineForDb[] = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineNum = idx + 1;

    const part = partMap.get(line.partId);
    if (!part) {
      throw new PurchaseRequisitionError(
        'PR_PART_NOT_FOUND',
        400,
        `ردیف ${lineNum}: قطعه یا ماده اولیه انتخاب‌شده در کاتالوگ قطعات یافت نشد.`,
        { lineNumber: lineNum, partId: line.partId }
      );
    }
    if (part.active === false) {
      throw new PurchaseRequisitionError(
        'PR_PART_INACTIVE',
        400,
        `ردیف ${lineNum}: قطعه «${part.partNumber || part.name || line.partId}» غیرفعال است و صدور درخواست خرید برای آن مجاز نیست.`,
        { lineNumber: lineNum, partId: line.partId }
      );
    }

    const unit = unitMap.get(line.unitId);
    if (!unit) {
      throw new PurchaseRequisitionError(
        'PR_UNIT_NOT_FOUND',
        400,
        `ردیف ${lineNum}: واحد سنجش انتخاب‌شده معتبر نیست.`,
        { lineNumber: lineNum, unitId: line.unitId }
      );
    }
    if (unit.active === false) {
      throw new PurchaseRequisitionError(
        'PR_UNIT_INACTIVE',
        400,
        `ردیف ${lineNum}: واحد سنجش «${unit.code || unit.name}» غیرفعال است.`,
        { lineNumber: lineNum, unitId: line.unitId }
      );
    }

    if (part.unitId !== unit.id) {
      throw new PurchaseRequisitionError(
        'PR_UNIT_MISMATCH',
        400,
        `ردیف ${lineNum}: واحد سنجش ردیف (${unit.code}) با واحد پایه قطعه «${part.partNumber || part.name}» (${part.unit?.code || part.unitId}) مطابقت ندارد.`,
        {
          lineNumber: lineNum,
          partId: line.partId,
          expectedUnitId: part.unitId,
          providedUnitId: unit.id,
        }
      );
    }

    const qtyMicro = parseDecimalToMicro(line.requestedQty);
    if (qtyMicro <= 0n) {
      throw new PurchaseRequisitionError(
        'PR_VALIDATION_ERROR',
        400,
        `ردیف ${lineNum}: مقدار درخواستی باید بزرگ‌تر از صفر باشد.`
      );
    }

    // Weight integrity: NEVER coerce unknown weight to 0!
    // Only persist a weight when explicitly provided as a positive decimal,
    // or remain explicitly NULL when unknown.
    let resolvedWeightFixed6: string | null = null;
    if (line.requestedWeightKg !== null && line.requestedWeightKg !== undefined) {
      const weightMicro = parseDecimalToMicro(line.requestedWeightKg);
      if (weightMicro <= 0n) {
        throw new PurchaseRequisitionError(
          'PR_VALIDATION_ERROR',
          400,
          `ردیف ${lineNum}: وزن درخواستی در صورت تعیین باید مثبت باشد؛ وزن نامعلوم باید به صورت null ثبت شود نه صفر.`
        );
      }
      resolvedWeightFixed6 = formatMicroToFixed6(weightMicro);
    }

    let shortageFixed6: string | null = null;
    if (line.mrpShortageAtCreation !== null && line.mrpShortageAtCreation !== undefined) {
      const shortageMicro = parseDecimalToMicro(line.mrpShortageAtCreation);
      if (shortageMicro < 0n) {
        throw new PurchaseRequisitionError(
          'PR_VALIDATION_ERROR',
          400,
          `ردیف ${lineNum}: مقدار کسری MRP نمی‌تواند منفی باشد.`
        );
      }
      shortageFixed6 = formatMicroToFixed6(shortageMicro);
    }

    if (line.materialContractId) {
      if (line.supplySource !== 'SAPCO_CONTRACT') {
        throw new PurchaseRequisitionError(
          'PR_VALIDATION_ERROR',
          400,
          `ردیف ${lineNum}: اتصال قرارداد فقط برای منبع تأمین SAPCO_CONTRACT مجاز است.`
        );
      }
      const contract = contractMap.get(line.materialContractId);
      if (!contract) {
        throw new PurchaseRequisitionError(
          'PR_CONTRACT_NOT_FOUND',
          400,
          `ردیف ${lineNum}: قرارداد تأمین مواد انتخاب‌شده یافت نشد.`
        );
      }
      if (contract.status === 'TERMINATED' || contract.status === 'EXPIRED') {
        throw new PurchaseRequisitionError(
          'PR_CONTRACT_INACTIVE',
          400,
          `ردیف ${lineNum}: قرارداد «${contract.contractNumber}» در وضعیت ${contract.status} است و قابل اتصال نیست.`
        );
      }
    }

    validated.push({
      lineNumber: lineNum,
      partId: part.id,
      unitId: unit.id,
      requestedQty: formatMicroToFixed6(qtyMicro),
      requestedWeightKg: resolvedWeightFixed6,
      mrpShortageAtCreation: shortageFixed6,
      requiredDate: line.requiredDate,
      supplySource: line.supplySource,
      materialContractId: line.materialContractId ?? null,
      demandTraceSnapshot: line.demandTraceSnapshot,
      notes: line.notes ?? null,
    });
  }

  return validated;
}

// =========================================================================
// DTO Mapping & Audit Snapshot Serialization
// =========================================================================

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(String(val));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function mapPurchaseRequisitionRecordToDto(
  record: any,
  reconciledByLineId?: Map<string, ReconciledPrLineResult>
): PurchaseRequisitionDto {
  const createdDate = record.createdAt instanceof Date ? record.createdAt : new Date(record.createdAt);
  const updatedDate = record.updatedAt instanceof Date ? record.updatedAt : new Date(record.updatedAt);

  const mappedLines: PurchaseRequisitionLineDto[] = (record.lines || []).map((line: any) => {
    const reqMicro = parseDecimalToMicro(line.requestedQty);
    const recMicro = parseDecimalToMicro(line.receivedQty ?? 0);
    const reconciled = reconciledByLineId?.get(line.id);
    const effectiveFulfilledMicro = reconciled ? reconciled.effectiveFulfilledMicro : recMicro;
    const remMicro = reqMicro > effectiveFulfilledMicro ? reqMicro - effectiveFulfilledMicro : 0n;

    const reqQtyStr = formatMicroToDecimalString(reqMicro);
    const recQtyStr = formatMicroToDecimalString(effectiveFulfilledMicro);
    const remQtyStr = formatMicroToDecimalString(remMicro);

    const reqWeightStr = normalizeDecimalNullable(line.requestedWeightKg);
    const recWeightStr = normalizeDecimalNullable(line.receivedWeightKg);
    const shortageStr = normalizeDecimalNullable(line.mrpShortageAtCreation);

    const reqDate = line.requiredDate instanceof Date ? line.requiredDate : new Date(line.requiredDate);
    const lineStatus = line.status as PurchaseRequisitionLineStatus;

    const receiptLinks: PurchaseRequisitionReceiptLinkDto[] | undefined = Array.isArray(line.receiptLinks)
      ? line.receiptLinks.map((rl: any) => {
          const recLink = reconciled?.links.get(rl.id);
          const credQtyStr = formatMicroToDecimalString(parseDecimalToMicro(rl.creditedQty));
          const credWeightStr = normalizeDecimalNullable(rl.creditedWeightKg);
          return {
            id: rl.id,
            requisitionLineId: rl.requisitionLineId,
            inventoryDocumentId: rl.inventoryDocumentId,
            inventoryDocumentNumber: rl.inventoryDocument?.documentNumber ?? undefined,
            inventoryDocumentLineId: rl.inventoryDocumentLineId,
            creditedQty: credQtyStr,
            creditedQtyNumber: Number(credQtyStr),
            creditedWeightKg: credWeightStr,
            creditedWeightKgNumber: credWeightStr !== null ? Number(credWeightStr) : null,
            physicalCoilId: rl.inventoryDocumentLine?.physicalCoilId ?? null,
            materialLotId: rl.inventoryDocumentLine?.materialLotId ?? null,
            initialQualityStatus: rl.inventoryDocumentLine?.qualityStatus ?? null,
            effectiveQualityStatus: recLink?.effectiveQualityStatus,
            acceptedQty: recLink?.breakdown.acceptedQty,
            acceptedQtyNumber: recLink?.breakdown.acceptedQtyNumber,
            quarantinedQty: recLink?.breakdown.quarantinedQty,
            quarantinedQtyNumber: recLink?.breakdown.quarantinedQtyNumber,
            rejectedQty: recLink?.breakdown.rejectedQty,
            rejectedQtyNumber: recLink?.breakdown.rejectedQtyNumber,
            scrapQty: recLink?.breakdown.scrapQty,
            scrapQtyNumber: recLink?.breakdown.scrapQtyNumber,
            returnedQty: recLink?.breakdown.returnedQty,
            returnedQtyNumber: recLink?.breakdown.returnedQtyNumber,
            isReversed: Boolean(rl.isReversed || rl.inventoryDocument?.isReversed),
            reversedAt: toIsoOrNull(rl.reversedAt),
            createdAt: toIsoOrNull(rl.createdAt) || new Date().toISOString(),
          };
        })
      : undefined;

    const breakdown = reconciled?.breakdown;

    return {
      id: line.id,
      requisitionId: line.requisitionId,
      lineNumber: Number(line.lineNumber),
      partId: line.partId,
      partCode: line.part?.partNumber || '',
      partName: line.part?.name || '',
      materialGrade: line.part?.material?.grade ?? null,
      unitId: line.unitId,
      unitCode: line.unit?.code || '',
      unitName: line.unit?.name || '',
      requestedQty: reqQtyStr,
      requestedQtyNumber: Number(reqQtyStr),
      requestedWeightKg: reqWeightStr, // Explicitly null when unknown (NEVER 0)
      requestedWeightKgNumber: reqWeightStr !== null ? Number(reqWeightStr) : null,
      receivedQty: recQtyStr,
      receivedQtyNumber: Number(recQtyStr),
      receivedWeightKg: recWeightStr, // Explicitly null when unknown (NEVER 0)
      receivedWeightKgNumber: recWeightStr !== null ? Number(recWeightStr) : null,
      remainingQty: remQtyStr,
      remainingQtyNumber: Number(remQtyStr),
      activeReceivedQty: breakdown?.activeReceivedQty ?? recQtyStr,
      activeReceivedQtyNumber: breakdown?.activeReceivedQtyNumber ?? Number(recQtyStr),
      acceptedQty: breakdown?.acceptedQty ?? recQtyStr,
      acceptedQtyNumber: breakdown?.acceptedQtyNumber ?? Number(recQtyStr),
      quarantinedQty: breakdown?.quarantinedQty ?? '0',
      quarantinedQtyNumber: breakdown?.quarantinedQtyNumber ?? 0,
      rejectedQty: breakdown?.rejectedQty ?? '0',
      rejectedQtyNumber: breakdown?.rejectedQtyNumber ?? 0,
      scrapQty: breakdown?.scrapQty ?? '0',
      scrapQtyNumber: breakdown?.scrapQtyNumber ?? 0,
      reversedOrReturnedQty: breakdown?.reversedOrReturnedQty ?? '0',
      reversedOrReturnedQtyNumber: breakdown?.reversedOrReturnedQtyNumber ?? 0,
      remainingSupplyNeedQty: breakdown?.remainingSupplyNeedQty ?? remQtyStr,
      remainingSupplyNeedQtyNumber: breakdown?.remainingSupplyNeedQtyNumber ?? Number(remQtyStr),
      effectiveQualityStatus: breakdown?.effectiveQualityStatus ?? (effectiveFulfilledMicro > 0n ? 'AVAILABLE' : 'NONE'),
      mrpShortageAtCreation: shortageStr,
      requiredDate: reqDate.toISOString(),
      requiredDateFa: formatToJalali(reqDate),
      supplySource: line.supplySource as PrSupplySource,
      materialContractId: line.materialContractId ?? null,
      materialContractNumber: line.materialContract?.contractNumber ?? null,
      status: lineStatus,
      isEligibleForMrpSupply: isPrStatusEligibleForMrpSupply(lineStatus),
      demandTraceSnapshot: line.demandTraceSnapshot ?? undefined,
      notes: line.notes ?? null,
      version: Number(line.version ?? 1),
      receiptLinks,
      createdAt: toIsoOrNull(line.createdAt) || createdDate.toISOString(),
      updatedAt: toIsoOrNull(line.updatedAt) || updatedDate.toISOString(),
    };
  });

  const primaryLine = mappedLines[0];

  return {
    id: record.id,
    prNumber: record.prNumber,
    status: record.status as PurchaseRequisitionStatus,
    mrpRunRef: record.mrpRunRef ?? null,
    mrpHorizonDays: record.mrpHorizonDays ?? null,
    mrpReferenceDate: toIsoOrNull(record.mrpReferenceDate),
    mrpInputSnapshot: record.mrpInputSnapshot ?? undefined,
    requestedByUserId: record.requestedByUserId ?? null,
    requestedByName: record.requestedByName ?? null,
    approvedByUserId: record.approvedByUserId ?? null,
    approvedByName: record.approvedByName ?? null,
    approvedAt: toIsoOrNull(record.approvedAt),
    orderedByUserId: record.orderedByUserId ?? null,
    orderedByName: record.orderedByName ?? null,
    orderedAt: toIsoOrNull(record.orderedAt),
    externalOrderRef: record.externalOrderRef ?? null,
    cancelledByUserId: record.cancelledByUserId ?? null,
    cancelledByName: record.cancelledByName ?? null,
    cancelledAt: toIsoOrNull(record.cancelledAt),
    cancellationReason: record.cancellationReason ?? null,
    notes: record.notes ?? null,
    idempotencyKey: record.idempotencyKey ?? null,
    version: Number(record.version ?? 1),
    createdAt: createdDate.toISOString(),
    createdAtFa: formatToJalali(createdDate, { includeTime: true }),
    updatedAt: updatedDate.toISOString(),
    lines: mappedLines,

    // Backward-compatible flat summary projections derived from primary line
    materialCode: primaryLine?.partCode,
    materialName: primaryLine?.partName,
    materialGrade: primaryLine?.materialGrade ?? undefined,
    quantity: primaryLine?.requestedQtyNumber,
    unit: primaryLine?.unitCode,
    requestedBy: record.requestedByName ?? null,
  };
}

function buildAuditSnapshot(dto: PurchaseRequisitionDto): Record<string, unknown> {
  return {
    id: dto.id,
    prNumber: dto.prNumber,
    status: dto.status,
    version: dto.version,
    mrpRunRef: dto.mrpRunRef,
    externalOrderRef: dto.externalOrderRef,
    cancellationReason: dto.cancellationReason,
    notes: dto.notes,
    lines: dto.lines.map(l => ({
      lineNumber: l.lineNumber,
      partId: l.partId,
      partCode: l.partCode,
      unitId: l.unitId,
      unitCode: l.unitCode,
      requestedQty: l.requestedQty,
      requestedWeightKg: l.requestedWeightKg,
      receivedQty: l.receivedQty,
      receivedWeightKg: l.receivedWeightKg,
      requiredDate: l.requiredDate,
      supplySource: l.supplySource,
      materialContractId: l.materialContractId,
      status: l.status,
    })),
  };
}

function formatZodIssues(issues: Array<{ path: PropertyKey[]; message: string }>): string {
  return issues
    .map(issue => {
      const pathStr = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return `${pathStr}${issue.message}`;
    })
    .join(' | ');
}

function assertExpectedVersion(currentVersion: number, expectedVersion?: number): void {
  if (expectedVersion !== undefined && Number(currentVersion) !== Number(expectedVersion)) {
    throw new PurchaseRequisitionError(
      'PR_VERSION_CONFLICT',
      409,
      'نسخه درخواست خرید با آخرین وضعیت ذخیره‌شده مطابقت ندارد (ویرایش همزمان). لطفاً اطلاعات را بازخوانی کنید.',
      { currentVersion, expectedVersion }
    );
  }
}

async function loadRequisitionByIdOrNumberInTx(tx: any, idOrPrNumber: string): Promise<any | null> {
  const key = String(idOrPrNumber || '').trim();
  if (!key) return null;
  return tx.purchaseRequisition.findFirst({
    where: {
      OR: [{ id: key }, { prNumber: key }],
    },
    include: PR_FULL_INCLUDE,
  });
}

function hasRecordedReceipts(record: any): boolean {
  for (const line of record.lines || []) {
    const recMicro = parseDecimalToMicro(line.receivedQty ?? 0);
    if (recMicro > 0n) return true;
    if (Array.isArray(line.receiptLinks)) {
      if (line.receiptLinks.some((rl: any) => !rl.isReversed && parseDecimalToMicro(rl.creditedQty ?? 0) > 0n)) {
        return true;
      }
    }
  }
  return false;
}

// =========================================================================
// Public Transactional Service Methods
// =========================================================================

/**
 * Creates a new PostgreSQL-persisted MRP Purchase Requisition in initial `OPEN` status.
 *
 * Guarantees:
 * - Fail-closed RBAC check (`ADMIN`, `PRODUCTION_MANAGER`, `WAREHOUSE_KEEPER`).
 * - Client-supplied `prNumber` / `status` rejected via strict Zod validation.
 * - Active Part, active UnitOfMeasure, exact base-unit match, positive DECIMAL(18,6) qty,
 *   and nullable unknown weight (never coerced to 0).
 * - Atomic yearly sequence `MRP_PR_<JALALI_YEAR>` -> `PR-<JALALI_YEAR>-0001`.
 * - Idempotency key + SHA-256 payload fingerprint with safe replay & 409 mismatch detection.
 * - Atomic `PR_CREATE` AuditLog in the same DB transaction.
 * - ZERO mutations to InventoryDocument, InventoryTransaction, or StockBalance.
 */
export async function createPurchaseRequisition(
  rawInput: CreatePurchaseRequisitionInput,
  actor: PrActorContext,
  options?: PrServiceExecutionOptions
): Promise<PurchaseRequisitionOperationResult> {
  const role = assertPrRoleAuthorized(actor, PR_ROLE_PERMISSIONS.CREATE, 'ثبت درخواست خرید MRP');

  // Extract optional internal test/server clock reference before strict Zod schema check
  const { sequenceReferenceDate, ...clientPayload } = rawInput;
  const parsed = CreatePurchaseRequisitionSchema.safeParse(clientPayload);
  if (!parsed.success) {
    throw new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      `خطای اعتبارسنجی درخواست خرید: ${formatZodIssues(parsed.error.issues)}`
    );
  }

  const data = parsed.data;
  const normalizedLines: NormalizedPrLinePayload[] = data.lines.map(l => ({
    partId: l.partId,
    unitId: l.unitId,
    requestedQty: l.requestedQty,
    requestedWeightKg: l.requestedWeightKg ?? null,
    mrpShortageAtCreation: l.mrpShortageAtCreation ?? null,
    requiredDate: l.requiredDate,
    supplySource: l.supplySource,
    materialContractId: l.materialContractId ?? null,
    demandTraceSnapshot: l.demandTraceSnapshot,
    notes: l.notes ?? null,
  }));

  const fingerprint = buildCreatePrRequestFingerprint({
    mrpRunRef: data.mrpRunRef ?? null,
    mrpHorizonDays: data.mrpHorizonDays ?? null,
    mrpReferenceDate: data.mrpReferenceDate ?? null,
    notes: data.notes ?? null,
    lines: normalizedLines,
  });

  const idempotencyKey = data.idempotencyKey ?? null;
  const prisma = resolvePrismaClient(options);

  try {
    return await runInSerializableRetryableTx(
      prisma,
      async tx => {
        // 1. Check idempotency BEFORE allocating a sequence number so replays don't burn numbers
        if (idempotencyKey) {
          const existing = await tx.purchaseRequisition.findUnique({
            where: { idempotencyKey },
            include: PR_FULL_INCLUDE,
          });
          if (existing) {
            if (existing.requestFingerprint === fingerprint) {
              return {
                requisition: mapPurchaseRequisitionRecordToDto(existing),
                idempotentReplay: true,
              };
            }
            throw new PurchaseRequisitionError(
              'IDEMPOTENCY_PAYLOAD_MISMATCH',
              409,
              'کلید Idempotency قبلاً با محتوای متفاوتی ثبت شده است (IDEMPOTENCY_PAYLOAD_MISMATCH).'
            );
          }
        }

        // 2. Verify optional actor userId (never fabricate userId if absent)
        const resolvedActor = await resolveActorIdentityInTx(tx, actor, role);

        // 3. Validate all lines against active master data (Part, UnitOfMeasure, MaterialContract)
        const validatedLines = await validatePrLinesInTx(tx, normalizedLines);

        // 4. Allocate atomic PR number inside this transaction
        const prNumber = await allocateNextPrNumberInTx(tx, sequenceReferenceDate || new Date());

        // 5. Persist header + lines in initial OPEN state
        const created = await tx.purchaseRequisition.create({
          data: {
            prNumber,
            status: 'OPEN',
            mrpRunRef: data.mrpRunRef ?? null,
            mrpHorizonDays: data.mrpHorizonDays ?? null,
            mrpReferenceDate: data.mrpReferenceDate ?? null,
            mrpInputSnapshot: data.mrpInputSnapshot ?? undefined,
            requestedByUserId: resolvedActor.userId,
            requestedByName: resolvedActor.userName,
            notes: data.notes ?? null,
            idempotencyKey,
            requestFingerprint: idempotencyKey ? fingerprint : null,
            version: 1,
            lines: {
              create: validatedLines.map(l => ({
                lineNumber: l.lineNumber,
                partId: l.partId,
                unitId: l.unitId,
                requestedQty: l.requestedQty,
                requestedWeightKg: l.requestedWeightKg,
                receivedQty: '0.000000',
                receivedWeightKg: null,
                mrpShortageAtCreation: l.mrpShortageAtCreation,
                requiredDate: l.requiredDate,
                supplySource: l.supplySource,
                materialContractId: l.materialContractId,
                status: 'OPEN',
                demandTraceSnapshot: l.demandTraceSnapshot ?? undefined,
                notes: l.notes,
                version: 1,
              })),
            },
          },
          include: PR_FULL_INCLUDE,
        });

        const dto = mapPurchaseRequisitionRecordToDto(created);

        // 6. Write atomic PR_CREATE AuditLog in the same transaction
        await writePrAuditLogInTx(tx, {
          actor: resolvedActor,
          action: 'PR_CREATE',
          entityId: created.id,
          oldValues: null,
          newValues: buildAuditSnapshot(dto),
        });

        return {
          requisition: dto,
          idempotentReplay: false,
        };
      },
      options
    );
  } catch (err) {
    // Handle concurrent race on unique idempotencyKey gracefully
    if (idempotencyKey && isUniqueConstraintError(err)) {
      const targets = extractUniqueTargets(err);
      if (targets.length === 0 || targets.some(t => t.includes('idempotency'))) {
        try {
          const existing = await prisma.purchaseRequisition.findUnique({
            where: { idempotencyKey },
            include: PR_FULL_INCLUDE,
          });
          if (existing) {
            if (existing.requestFingerprint === fingerprint) {
              return {
                requisition: mapPurchaseRequisitionRecordToDto(existing),
                idempotentReplay: true,
              };
            }
            throw new PurchaseRequisitionError(
              'IDEMPOTENCY_PAYLOAD_MISMATCH',
              409,
              'کلید Idempotency قبلاً با محتوای متفاوتی ثبت شده است (IDEMPOTENCY_PAYLOAD_MISMATCH).'
            );
          }
        } catch (lookupErr) {
          if (lookupErr instanceof PurchaseRequisitionError) throw lookupErr;
        }
      }
    }
    throw sanitizeDatabaseError(err);
  }
}

/**
 * Updates an existing Purchase Requisition ONLY while in `OPEN` status.
 * Approved, Ordered, Partially Received, Closed, or Cancelled PRs are strictly immutable.
 */
export async function updatePurchaseRequisition(
  idOrPrNumber: string,
  rawInput: UpdatePurchaseRequisitionInput,
  actor: PrActorContext,
  options?: PrServiceExecutionOptions
): Promise<PurchaseRequisitionDto> {
  const role = assertPrRoleAuthorized(actor, PR_ROLE_PERMISSIONS.UPDATE, 'ویرایش درخواست خرید MRP');

  const parsed = UpdatePurchaseRequisitionSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      `خطای اعتبارسنجی ویرایش درخواست خرید: ${formatZodIssues(parsed.error.issues)}`
    );
  }

  const data = parsed.data;
  const prisma = resolvePrismaClient(options);

  try {
    return await runInSerializableRetryableTx(
      prisma,
      async tx => {
        const existing = await loadRequisitionByIdOrNumberInTx(tx, idOrPrNumber);
        if (!existing) {
          throw new PurchaseRequisitionError('PR_NOT_FOUND', 404, 'درخواست خرید مورد نظر یافت نشد.');
        }

        if (existing.status !== 'OPEN') {
          throw new PurchaseRequisitionError(
            'PR_LOCKED_FOR_MODIFICATION',
            409,
            `ویرایش درخواست خرید در وضعیت «${existing.status}» مجاز نیست. درخواست خرید تأییدشده یا خارج از وضعیت OPEN قابل بازنویسی نیست.`
          );
        }

        assertExpectedVersion(existing.version, data.expectedVersion);

        const resolvedActor = await resolveActorIdentityInTx(tx, actor, role);
        const beforeDto = mapPurchaseRequisitionRecordToDto(existing);

        let validatedLines: ValidatedPrLineForDb[] | null = null;
        if (data.lines) {
          const normalizedLines: NormalizedPrLinePayload[] = data.lines.map(l => ({
            partId: l.partId,
            unitId: l.unitId,
            requestedQty: l.requestedQty,
            requestedWeightKg: l.requestedWeightKg ?? null,
            mrpShortageAtCreation: l.mrpShortageAtCreation ?? null,
            requiredDate: l.requiredDate,
            supplySource: l.supplySource,
            materialContractId: l.materialContractId ?? null,
            demandTraceSnapshot: l.demandTraceSnapshot,
            notes: l.notes ?? null,
          }));
          validatedLines = await validatePrLinesInTx(tx, normalizedLines);
        }

        if (validatedLines) {
          await tx.purchaseRequisitionLine.deleteMany({
            where: { requisitionId: existing.id },
          });
        }

        const updated = await tx.purchaseRequisition.update({
          where: { id: existing.id },
          data: {
            notes: data.notes !== undefined ? data.notes : existing.notes,
            version: existing.version + 1,
            ...(validatedLines
              ? {
                  lines: {
                    create: validatedLines.map(l => ({
                      lineNumber: l.lineNumber,
                      partId: l.partId,
                      unitId: l.unitId,
                      requestedQty: l.requestedQty,
                      requestedWeightKg: l.requestedWeightKg,
                      receivedQty: '0.000000',
                      receivedWeightKg: null,
                      mrpShortageAtCreation: l.mrpShortageAtCreation,
                      requiredDate: l.requiredDate,
                      supplySource: l.supplySource,
                      materialContractId: l.materialContractId,
                      status: 'OPEN',
                      demandTraceSnapshot: l.demandTraceSnapshot ?? undefined,
                      notes: l.notes,
                      version: 1,
                    })),
                  },
                }
              : {}),
          },
          include: PR_FULL_INCLUDE,
        });

        const afterDto = mapPurchaseRequisitionRecordToDto(updated);

        await writePrAuditLogInTx(tx, {
          actor: resolvedActor,
          action: 'PR_UPDATE',
          entityId: updated.id,
          oldValues: buildAuditSnapshot(beforeDto),
          newValues: buildAuditSnapshot(afterDto),
        });

        return afterDto;
      },
      options
    );
  } catch (err) {
    throw sanitizeDatabaseError(err);
  }
}

/**
 * Transitions a Purchase Requisition from `OPEN` -> `APPROVED`.
 * Only APPROVED/ORDERED/PARTIALLY_RECEIVED PRs are eligible for MRP planned supply netting.
 */
export async function approvePurchaseRequisition(
  idOrPrNumber: string,
  rawInput: ApprovePurchaseRequisitionInput = {},
  actor: PrActorContext,
  options?: PrServiceExecutionOptions
): Promise<PurchaseRequisitionDto> {
  const role = assertPrRoleAuthorized(actor, PR_ROLE_PERMISSIONS.APPROVE, 'تأیید درخواست خرید MRP');

  const parsed = ApprovePurchaseRequisitionSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      `خطای اعتبارسنجی تأیید درخواست خرید: ${formatZodIssues(parsed.error.issues)}`
    );
  }

  const data = parsed.data;
  const prisma = resolvePrismaClient(options);

  try {
    return await runInSerializableRetryableTx(
      prisma,
      async tx => {
        const existing = await loadRequisitionByIdOrNumberInTx(tx, idOrPrNumber);
        if (!existing) {
          throw new PurchaseRequisitionError('PR_NOT_FOUND', 404, 'درخواست خرید مورد نظر یافت نشد.');
        }

        if (!canTransitionPrStatus(existing.status, 'APPROVED')) {
          throw new PurchaseRequisitionError(
            'PR_INVALID_STATUS_TRANSITION',
            409,
            `تغییر وضعیت درخواست خرید از «${existing.status}» به «APPROVED» مجاز نیست.`
          );
        }

        assertExpectedVersion(existing.version, data.expectedVersion);

        const resolvedActor = await resolveActorIdentityInTx(tx, actor, role);
        const beforeDto = mapPurchaseRequisitionRecordToDto(existing);
        const now = new Date();

        await tx.purchaseRequisitionLine.updateMany({
          where: { requisitionId: existing.id, status: 'OPEN' },
          data: { status: 'APPROVED', version: { increment: 1 } },
        });

        const updated = await tx.purchaseRequisition.update({
          where: { id: existing.id },
          data: {
            status: 'APPROVED',
            approvedByUserId: resolvedActor.userId,
            approvedByName: resolvedActor.userName,
            approvedAt: now,
            notes: data.notes !== undefined ? data.notes : existing.notes,
            version: existing.version + 1,
          },
          include: PR_FULL_INCLUDE,
        });

        const afterDto = mapPurchaseRequisitionRecordToDto(updated);

        await writePrAuditLogInTx(tx, {
          actor: resolvedActor,
          action: 'PR_APPROVE',
          entityId: updated.id,
          oldValues: buildAuditSnapshot(beforeDto),
          newValues: buildAuditSnapshot(afterDto),
        });

        return afterDto;
      },
      options
    );
  } catch (err) {
    throw sanitizeDatabaseError(err);
  }
}

/**
 * Transitions a Purchase Requisition from `APPROVED` -> `ORDERED`.
 * Does NOT create a Purchase Order module; only records optional external order reference.
 */
export async function markPurchaseRequisitionOrdered(
  idOrPrNumber: string,
  rawInput: MarkOrderedPurchaseRequisitionInput = {},
  actor: PrActorContext,
  options?: PrServiceExecutionOptions
): Promise<PurchaseRequisitionDto> {
  const role = assertPrRoleAuthorized(
    actor,
    PR_ROLE_PERMISSIONS.MARK_ORDERED,
    'ثبت سفارش‌گذاری درخواست خرید MRP'
  );

  const parsed = MarkOrderedPurchaseRequisitionSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      `خطای اعتبارسنجی ثبت سفارش‌گذاری: ${formatZodIssues(parsed.error.issues)}`
    );
  }

  const data = parsed.data;
  const prisma = resolvePrismaClient(options);

  try {
    return await runInSerializableRetryableTx(
      prisma,
      async tx => {
        const existing = await loadRequisitionByIdOrNumberInTx(tx, idOrPrNumber);
        if (!existing) {
          throw new PurchaseRequisitionError('PR_NOT_FOUND', 404, 'درخواست خرید مورد نظر یافت نشد.');
        }

        if (!canTransitionPrStatus(existing.status, 'ORDERED')) {
          throw new PurchaseRequisitionError(
            'PR_INVALID_STATUS_TRANSITION',
            409,
            `تغییر وضعیت درخواست خرید از «${existing.status}» به «ORDERED» مجاز نیست (ابتدا باید تأیید شود).`
          );
        }

        assertExpectedVersion(existing.version, data.expectedVersion);

        const resolvedActor = await resolveActorIdentityInTx(tx, actor, role);
        const beforeDto = mapPurchaseRequisitionRecordToDto(existing);
        const now = new Date();

        await tx.purchaseRequisitionLine.updateMany({
          where: { requisitionId: existing.id, status: 'APPROVED' },
          data: { status: 'ORDERED', version: { increment: 1 } },
        });

        const updated = await tx.purchaseRequisition.update({
          where: { id: existing.id },
          data: {
            status: 'ORDERED',
            orderedByUserId: resolvedActor.userId,
            orderedByName: resolvedActor.userName,
            orderedAt: now,
            externalOrderRef: data.externalOrderRef ?? existing.externalOrderRef,
            notes: data.notes !== undefined ? data.notes : existing.notes,
            version: existing.version + 1,
          },
          include: PR_FULL_INCLUDE,
        });

        const afterDto = mapPurchaseRequisitionRecordToDto(updated);

        await writePrAuditLogInTx(tx, {
          actor: resolvedActor,
          action: 'PR_MARK_ORDERED',
          entityId: updated.id,
          oldValues: buildAuditSnapshot(beforeDto),
          newValues: buildAuditSnapshot(afterDto),
        });

        return afterDto;
      },
      options
    );
  } catch (err) {
    throw sanitizeDatabaseError(err);
  }
}

/**
 * Non-destructive cancellation of a Purchase Requisition.
 *
 * Rules:
 * - `OPEN` -> `CANCELLED`: ADMIN or PRODUCTION_MANAGER
 * - `APPROVED` -> `CANCELLED`: ADMIN or PRODUCTION_MANAGER
 * - `ORDERED` -> `CANCELLED`: ADMIN ONLY + mandatory non-empty `reason` + `forceCancelOrdered: true` + ZERO recorded receipts
 * - `PARTIALLY_RECEIVED`, `CLOSED`, `CANCELLED`, or ANY PR with recorded receipts: REJECTED (409)
 */
export async function cancelPurchaseRequisition(
  idOrPrNumber: string,
  rawInput: CancelPurchaseRequisitionInput = {},
  actor: PrActorContext,
  options?: PrServiceExecutionOptions
): Promise<PurchaseRequisitionDto> {
  // Preliminary fail-closed RBAC check against broadest cancellation roles
  const role = assertPrRoleAuthorized(
    actor,
    PR_ROLE_PERMISSIONS.CANCEL_OPEN_OR_APPROVED,
    'ابطال درخواست خرید MRP'
  );

  const parsed = CancelPurchaseRequisitionSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      `خطای اعتبارسنجی ابطال درخواست خرید: ${formatZodIssues(parsed.error.issues)}`
    );
  }

  const data = parsed.data;
  const prisma = resolvePrismaClient(options);

  try {
    return await runInSerializableRetryableTx(
      prisma,
      async tx => {
        const existing = await loadRequisitionByIdOrNumberInTx(tx, idOrPrNumber);
        if (!existing) {
          throw new PurchaseRequisitionError('PR_NOT_FOUND', 404, 'درخواست خرید مورد نظر یافت نشد.');
        }

        // Block cancellation if ANY receipt has been recorded on any line
        if (hasRecordedReceipts(existing)) {
          throw new PurchaseRequisitionError(
            'PR_CANCEL_HAS_RECEIPTS',
            409,
            'ابطال کامل درخواست خرید دارای رسید ثبت‌شده مجاز نیست. ابتدا باید اسناد رسید مرتبط برگشت (Reversal) شوند.'
          );
        }

        if (!canTransitionPrStatus(existing.status, 'CANCELLED')) {
          throw new PurchaseRequisitionError(
            'PR_INVALID_STATUS_TRANSITION',
            409,
            `ابطال درخواست خرید در وضعیت «${existing.status}» مجاز نیست.`
          );
        }

        // Stricter gate when cancelling an ORDERED PR
        if (existing.status === 'ORDERED') {
          assertPrRoleAuthorized(
            actor,
            PR_ROLE_PERMISSIONS.CANCEL_ORDERED,
            'ابطال درخواست خرید سفارش‌گذاری‌شده (ORDERED)'
          );
          if (!data.forceCancelOrdered) {
            throw new PurchaseRequisitionError(
              'PR_VALIDATION_ERROR',
              400,
              'برای ابطال درخواست خرید در وضعیت ORDERED، تأیید صریح (forceCancelOrdered: true) الزامی است.'
            );
          }
          if (!data.reason || !data.reason.trim()) {
            throw new PurchaseRequisitionError(
              'PR_VALIDATION_ERROR',
              400,
              'برای ابطال درخواست خرید در وضعیت ORDERED، ثبت علت ابطال (reason) اجباری است.'
            );
          }
        }

        assertExpectedVersion(existing.version, data.expectedVersion);

        const resolvedActor = await resolveActorIdentityInTx(tx, actor, role);
        const beforeDto = mapPurchaseRequisitionRecordToDto(existing);
        const now = new Date();

        await tx.purchaseRequisitionLine.updateMany({
          where: { requisitionId: existing.id, status: { not: 'CANCELLED' } },
          data: { status: 'CANCELLED', version: { increment: 1 } },
        });

        const updated = await tx.purchaseRequisition.update({
          where: { id: existing.id },
          data: {
            status: 'CANCELLED',
            cancelledByUserId: resolvedActor.userId,
            cancelledByName: resolvedActor.userName,
            cancelledAt: now,
            cancellationReason: data.reason ?? null,
            version: existing.version + 1,
          },
          include: PR_FULL_INCLUDE,
        });

        const afterDto = mapPurchaseRequisitionRecordToDto(updated);

        await writePrAuditLogInTx(tx, {
          actor: resolvedActor,
          action: 'PR_CANCEL',
          entityId: updated.id,
          oldValues: buildAuditSnapshot(beforeDto),
          newValues: buildAuditSnapshot(afterDto),
        });

        return afterDto;
      },
      options
    );
  } catch (err) {
    throw sanitizeDatabaseError(err);
  }
}

async function hydrateRequisitionRecordsWithBreakdowns(
  prisma: any,
  records: any[]
): Promise<PurchaseRequisitionDto[]> {
  if (!records || records.length === 0) return [];
  const allLines = records.flatMap((r: any) => r.lines || []);
  const hasAnyLinks = allLines.some(
    (l: any) => Array.isArray(l.receiptLinks) && l.receiptLinks.length > 0
  );
  if (!hasAnyLinks) {
    return records.map((r: any) => mapPurchaseRequisitionRecordToDto(r));
  }
  const partIds = new Set<string>();
  const coilIds = new Set<string>();
  const lotIds = new Set<string>();
  for (const l of allLines) {
    if (l.partId) partIds.add(l.partId);
    for (const rl of l.receiptLinks || []) {
      if (rl.inventoryDocumentLine?.partId) partIds.add(rl.inventoryDocumentLine.partId);
      if (rl.inventoryDocumentLine?.physicalCoilId) coilIds.add(rl.inventoryDocumentLine.physicalCoilId);
      if (rl.inventoryDocumentLine?.materialLotId) lotIds.add(rl.inventoryDocumentLine.materialLotId);
    }
  }
  const trackingCtx = await loadPrTrackingContextInTx(prisma, {
    partIds: [...partIds],
    physicalCoilIds: [...coilIds],
    materialLotIds: [...lotIds],
  });
  const reconciledMap = reconcilePrLinesWithTrackingContext(allLines, trackingCtx);
  return records.map((r: any) => mapPurchaseRequisitionRecordToDto(r, reconciledMap));
}

/**
 * Transactional supplier return for an active Purchase Requisition receipt link.
 * Posts an atomic `RETURN` InventoryDocument through `inventoryLedgerService` (deducting stock,
 * PhysicalCoil, MaterialLot, and MaterialContract quota where applicable), records an AuditLog,
 * and synchronously updates PR line/header receivedQty and status inside the same transaction.
 */
export async function returnPurchaseRequisitionReceipt(
  idOrPrNumber: string,
  receiptLinkId: string,
  rawInput: ReturnPurchaseRequisitionReceiptInput,
  actor: PrActorContext,
  options?: PrServiceExecutionOptions
): Promise<PurchaseRequisitionOperationResult> {
  const role = assertPrRoleAuthorized(
    actor,
    PR_ROLE_PERMISSIONS.RETURN_RECEIPT,
    'ثبت برگشت از رسید درخواست خرید به تأمین‌کننده'
  );

  const parsed = ReturnPurchaseRequisitionReceiptSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      `خطای اعتبارسنجی برگشت خرید: ${formatZodIssues(parsed.error.issues)}`
    );
  }
  const data = parsed.data;
  const prisma = resolvePrismaClient(options);

  const normalizedKey = data.idempotencyKey ? `pr-return:${data.idempotencyKey}` : undefined;
  const returnQtyMicro = parseDecimalToMicro(data.quantity);
  const returnWeightMicro = data.quantityKg ? parseDecimalToMicro(data.quantityKg) : null;

  try {
    // 1. Pre-flight read to locate the PR, receiptLink, original InventoryDocumentLine, and live stock buckets
    const record = await loadRequisitionByIdOrNumberInTx(prisma, idOrPrNumber);
    if (!record) {
      throw new PurchaseRequisitionError(
        'PR_NOT_FOUND',
        404,
        `درخواست خرید «${idOrPrNumber}» یافت نشد.`
      );
    }

    assertExpectedVersion(record.version, data.expectedVersion);

    let targetLine: any = null;
    let targetLink: any = null;
    for (const line of record.lines || []) {
      const found = (line.receiptLinks || []).find((rl: any) => rl.id === receiptLinkId);
      if (found) {
        targetLine = line;
        targetLink = found;
        break;
      }
    }

    if (!targetLine || !targetLink) {
      throw new PurchaseRequisitionError(
        'PR_RECEIPT_LINK_NOT_FOUND',
        404,
        `ردیف رسید متصل با شناسه «${receiptLinkId}» روی درخواست خرید «${record.prNumber}» یافت نشد.`
      );
    }

    if (targetLink.isReversed || targetLink.inventoryDocument?.isReversed) {
      throw new PurchaseRequisitionError(
        'PR_RETURN_EXCEEDS_RECEIPT',
        409,
        'این رسید قبلاً ابطال معکوس (Reversal) شده است و امکان برگشت مجدد آن وجود ندارد.'
      );
    }

    // Load live link reconciliation to determine exact non-returned/non-scrapped/non-reversed cap
    const trackingCtx = await loadPrTrackingContextInTx(prisma, {
      partIds: [targetLine.partId],
      physicalCoilIds: targetLink.inventoryDocumentLine?.physicalCoilId
        ? [targetLink.inventoryDocumentLine.physicalCoilId]
        : [],
      materialLotIds: targetLink.inventoryDocumentLine?.materialLotId
        ? [targetLink.inventoryDocumentLine.materialLotId]
        : [],
    });
    const reconciledMap = reconcilePrLinesWithTrackingContext([targetLine], trackingCtx);
    const linkBreakdown = reconciledMap.get(targetLine.id)?.links.get(targetLink.id);
    const returnableCapMicro = linkBreakdown
      ? linkBreakdown.acceptedMicro + linkBreakdown.quarantinedMicro + linkBreakdown.rejectedMicro
      : parseDecimalToMicro(targetLink.creditedQty);

    if (returnQtyMicro > returnableCapMicro) {
      throw new PurchaseRequisitionError(
        'PR_RETURN_EXCEEDS_RECEIPT',
        409,
        `مقدار درخواستی برگشت (${formatMicroToDecimalString(returnQtyMicro)}) از مانده قابل برگشت این رسید (${formatMicroToDecimalString(returnableCapMicro)}) بیشتر است.`
      );
    }

    const docLine = targetLink.inventoryDocumentLine;
    const origDoc = targetLink.inventoryDocument;
    const warehouseId = data.warehouseId || origDoc?.warehouseId;
    if (!warehouseId) {
      throw new PurchaseRequisitionError(
        'PR_VALIDATION_ERROR',
        400,
        'انبار مبدا برای ثبت سند برگشت خرید مشخص نیست.'
      );
    }

    const part = targetLine.part;
    const unitCode = String(targetLine.unit?.code || 'KG').toUpperCase() as UnitOfMeasure;
    const ownership = (docLine?.ownership || 'COMPANY_OWNED') as StockOwnership;
    const coilId = docLine?.physicalCoilId ?? null;
    const lotId = docLine?.materialLotId ?? null;

    // Resolve weight in kg for InventoryDocumentLine
    let returnQtyKgMicro = returnWeightMicro;
    if (returnQtyKgMicro === null) {
      if (normalizeCanonicalUnitCode(unitCode) === 'KG') {
        returnQtyKgMicro = returnQtyMicro;
      } else {
        const convertedKg = convertQuantityBetweenUnits({
          qtyMicro: returnQtyMicro,
          weightKgMicro: null,
          sourceUnitCode: unitCode,
          targetUnitCode: 'KG',
          part,
          prLine: targetLine,
        });
        returnQtyKgMicro = convertedKg.creditedQtyMicro;
      }
    }

    // Select stock quality buckets in priority order so blocked/rejected/quarantined supplier stock can be returned directly
    const stockRows = typeof prisma?.stockBalance?.findMany === 'function'
      ? await prisma.stockBalance.findMany({
          where: {
            partId: targetLine.partId,
            warehouseId,
            ...(docLine?.locationId ? { locationId: docLine.locationId } : {}),
            ...(coilId ? { physicalCoilId: coilId } : {}),
            ...(lotId ? { materialLotId: lotId } : {}),
          },
          include: {
            location: { select: { id: true, code: true } },
          },
        })
      : [];

    const fallbackLocationCode = docLine?.location?.code || docLine?.locationId || undefined;
    const qualityOrder: StockQualityStatus[] = ['REJECTED', 'QUALITY_BLOCKED', 'QUARANTINE', 'AVAILABLE'];
    const returnLineSpecs: Array<{
      qualityStatus: StockQualityStatus;
      locationCode?: string;
      qtyMicro: bigint;
      weightMicro: bigint;
    }> = [];
    let remainingToAssign = returnQtyMicro;

    for (const qs of qualityOrder) {
      if (remainingToAssign <= 0n) break;
      const bucketRows = (stockRows || []).filter(
        (sb: any) =>
          String(sb.qualityStatus || 'AVAILABLE').toUpperCase() === qs &&
          numberToMicroSafe(sb.quantityOnHand ?? 0) > 0n
      );
      const bucketSumMicro = bucketRows.reduce(
        (acc: bigint, sb: any) => acc + numberToMicroSafe(sb.quantityOnHand ?? 0),
        0n
      );
      if (bucketSumMicro <= 0n) continue;
      for (const sb of bucketRows) {
        if (remainingToAssign <= 0n) break;
        const rowQtyMicro = numberToMicroSafe(sb.quantityOnHand ?? 0);
        if (rowQtyMicro <= 0n) continue;
        const takeMicro = rowQtyMicro >= remainingToAssign ? remainingToAssign : rowQtyMicro;
        const propWeightMicro =
          returnQtyMicro > 0n && returnQtyKgMicro > 0n
            ? (takeMicro * returnQtyKgMicro + returnQtyMicro / 2n) / returnQtyMicro
            : takeMicro;
        returnLineSpecs.push({
          qualityStatus: qs,
          locationCode: sb.location?.code || sb.locationId || fallbackLocationCode,
          qtyMicro: takeMicro,
          weightMicro: propWeightMicro > 0n ? propWeightMicro : takeMicro,
        });
        remainingToAssign -= takeMicro;
      }
    }

    if (returnLineSpecs.length === 0) {
      returnLineSpecs.push({
        qualityStatus: (docLine?.qualityStatus || 'AVAILABLE') as StockQualityStatus,
        locationCode: fallbackLocationCode,
        qtyMicro: returnQtyMicro,
        weightMicro: returnQtyKgMicro,
      });
    } else if (remainingToAssign > 0n) {
      // Let ledger enforce exact insufficiency if physical balance is actually short
      returnLineSpecs[returnLineSpecs.length - 1].qtyMicro += remainingToAssign;
      returnLineSpecs[returnLineSpecs.length - 1].weightMicro =
        returnQtyKgMicro > returnLineSpecs[returnLineSpecs.length - 1].weightMicro
          ? returnQtyKgMicro
          : returnLineSpecs[returnLineSpecs.length - 1].weightMicro;
    }

    const nowIso = new Date().toISOString();
    const docNumSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const docNumber = `DOC-PR-RET-${getTehranJalaliYear()}-${docNumSuffix}`;
    const tagNote = `SUPPLIER_RETURN [PR_LINK:${targetLink.id}] [DOC_LINE:${targetLink.inventoryDocumentLineId}] ${data.reason}${data.notes ? ` — ${data.notes}` : ''}`;

    const docLines: InventoryDocumentLine[] = returnLineSpecs.map((spec, idx) => ({
      id: `ret-line-${idx + 1}`,
      documentId: `ret-doc-${docNumSuffix}`,
      lineNumber: idx + 1,
      partId: targetLine.partId,
      partCode: part?.partNumber || '',
      partName: part?.name || '',
      locationCode: spec.locationCode,
      physicalCoilId: coilId || undefined,
      materialLotId: lotId || undefined,
      ownership,
      contractId: docLine?.contractId || targetLine.materialContractId || undefined,
      contractNumber: docLine?.contractNumber || targetLine.materialContract?.contractNumber || undefined,
      quantity: microToNumber(spec.qtyMicro),
      unit: unitCode,
      quantityKg: microToNumber(spec.weightMicro),
      qualityStatus: spec.qualityStatus,
      movementType: '102',
      purchaseRequisitionLineId: targetLine.id,
      prNumber: record.prNumber,
      prLineNumber: Number(targetLine.lineNumber),
      returnOfReceiptLinkId: targetLink.id,
      returnOfDocumentLineId: targetLink.inventoryDocumentLineId,
      notes: tagNote,
    }));

    const totalWeightKg = docLines.reduce((sum, l) => sum + Number(l.quantityKg || 0), 0);

    const returnDocument: InventoryDocument = {
      id: `ret-doc-${docNumSuffix}`,
      documentNumber: docNumber,
      documentType: 'RETURN',
      movementType: '102',
      documentDate: nowIso,
      documentStatus: 'CONFIRMED',
      postingStatus: 'POSTED',
      warehouseId,
      warehouseName: warehouseId,
      ownership,
      contractId: docLine?.contractId || targetLine.materialContractId || undefined,
      contractNumber: docLine?.contractNumber || targetLine.materialContract?.contractNumber || undefined,
      referenceType: 'PURCHASE_REQUISITION',
      referenceNumber: record.prNumber,
      idempotencyKey: normalizedKey,
      adjustmentReason: data.reason,
      auditNote: tagNote,
      lines: docLines,
      totalQuantity: microToNumber(returnQtyMicro),
      totalWeightKg,
      createdByUid: actor.userId || role.toLowerCase(),
      createdByName: actor.userName || role,
      postedByUid: actor.userId || role.toLowerCase(),
      postedByName: actor.userName || role,
      postedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const postResult = await postInventoryDocumentInTransaction(
      returnDocument,
      {
        uid: actor.userId || role.toLowerCase(),
        displayName: actor.userName || role,
      },
      { prismaClient: prisma }
    );

    if (!postResult.success) {
      const statusCode = postResult.statusCode || 409;
      if (postResult.errorCode === 'IDEMPOTENCY_CONFLICT' || postResult.errorCode === 'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD') {
        throw new PurchaseRequisitionError('IDEMPOTENCY_PAYLOAD_MISMATCH', 409, postResult.error || 'تعارض کلید Idempotency در ثبت برگشت خرید.');
      }
      if (statusCode === 409) {
        throw new PurchaseRequisitionError('PR_RETURN_EXCEEDS_RECEIPT', 409, postResult.error || 'موجودی یا مانده قابل برگشت رسید کافی نیست.');
      }
      throw new PurchaseRequisitionError('PR_VALIDATION_ERROR', statusCode >= 400 ? statusCode : 400, postResult.error || 'خطا در ثبت سند برگشت خرید.');
    }

    const refreshed = await loadRequisitionByIdOrNumberInTx(prisma, record.id);
    const hydrated = refreshed ? await hydrateRequisitionRecordsWithBreakdowns(prisma, [refreshed]) : [];

    return {
      requisition: hydrated[0]!,
      idempotentReplay: Boolean(postResult.idempotentReplay),
      returnDocumentId: postResult.dbDocumentId ?? null,
      returnDocumentNumber: postResult.dbDocumentNumber ?? null,
    };
  } catch (err) {
    throw sanitizeDatabaseError(err);
  }
}

/**
 * Physical deletion of Purchase Requisitions is permanently forbidden (405 Method Not Allowed).
 */
export function deletePurchaseRequisition(_idOrPrNumber: string): never {
  throw new PurchaseRequisitionError(
    'PR_PHYSICAL_DELETE_FORBIDDEN',
    405,
    'حذف فیزیکی درخواست خرید (DELETE) به دلیل الزامات ممیزی و ردیابی ممنوع است. از عملیات ابطال غیرتخریبی (CANCEL) استفاده کنید.'
  );
}

/**
 * Read-only lookup of a single Purchase Requisition by internal ID or prNumber with live receipt/quality breakdown.
 */
export async function getPurchaseRequisitionByIdOrNumber(
  idOrPrNumber: string,
  actor: PrActorContext,
  options?: PrServiceExecutionOptions
): Promise<PurchaseRequisitionDto | null> {
  assertPrRoleAuthorized(actor, PR_ROLE_PERMISSIONS.READ, 'مشاهده درخواست خرید MRP');
  const prisma = resolvePrismaClient(options);
  try {
    const record = await loadRequisitionByIdOrNumberInTx(prisma, idOrPrNumber);
    if (!record) return null;
    const hydrated = await hydrateRequisitionRecordsWithBreakdowns(prisma, [record]);
    return hydrated[0] ?? null;
  } catch (err) {
    throw sanitizeDatabaseError(err);
  }
}

/**
 * Read-only list of Purchase Requisitions with optional status/part/mrpRunRef filtering + live receipt/quality breakdown.
 */
export async function listPurchaseRequisitions(
  filters: {
    status?: PurchaseRequisitionStatus;
    partId?: string;
    mrpRunRef?: string;
    limit?: number;
    offset?: number;
  } = {},
  actor: PrActorContext,
  options?: PrServiceExecutionOptions
): Promise<PurchaseRequisitionDto[]> {
  assertPrRoleAuthorized(actor, PR_ROLE_PERMISSIONS.READ, 'فهرست درخواست‌های خرید MRP');

  const parsed = ListPurchaseRequisitionsFilterSchema.safeParse(filters);
  if (!parsed.success) {
    throw new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      `خطای اعتبارسنجی فیلترهای جستجو: ${formatZodIssues(parsed.error.issues)}`
    );
  }

  const f = parsed.data;
  const prisma = resolvePrismaClient(options);
  try {
    const where: Record<string, unknown> = {};
    if (f.status) where.status = f.status;
    if (f.mrpRunRef) where.mrpRunRef = f.mrpRunRef;
    if (f.partId) {
      where.lines = { some: { partId: f.partId } };
    }

    const rows = await prisma.purchaseRequisition.findMany({
      where,
      include: PR_FULL_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: f.limit,
      skip: f.offset,
    });
    return await hydrateRequisitionRecordsWithBreakdowns(prisma, rows || []);
  } catch (err) {
    throw sanitizeDatabaseError(err);
  }
}
