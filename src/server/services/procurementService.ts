import crypto from 'node:crypto';
import { z } from 'zod';
import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import { gregorianToJalali } from '../../utils/jalali';
import {
  MICRO_SCALE,
  parseDecimalToMicro,
  numberToMicroSafe,
  formatMicroToDecimalString,
  formatMicroToFixed6,
  microToNumber,
  convertQuantityBetweenUnits,
} from './prReceiptReconciliation';
import type {
  SupplierCategory,
  SupplierStatus,
  RfqStatus,
  PurchaseOrderStatus,
  PurchaseOrderLineStatus,
  VendorInvoiceStatus,
  ThreeWayMatchStatus,
  SupplierDto,
  SupplierPartCatalogDto,
  RequestForQuotationDto,
  RfqLineDto,
  RfqVendorQuoteDto,
  PurchaseOrderDto,
  PurchaseOrderLineDto,
  PurchaseOrderReceiptLinkDto,
  VendorInvoiceDto,
  VendorInvoiceLineDto,
  ThreeWayMatchRecordDto,
  SupplierScorecardDto,
  ProcurementOverviewDto,
} from '../../types/procurement';

// =========================================================================
// Typed Domain Error & Test Hook
// =========================================================================

export type ProcurementErrorCode =
  | 'PROCUREMENT_VALIDATION_ERROR'
  | 'PROCUREMENT_NOT_FOUND'
  | 'PROCUREMENT_CONFLICT'
  | 'PROCUREMENT_INVALID_TRANSITION'
  | 'PROCUREMENT_OVER_ORDER'
  | 'PROCUREMENT_OVER_RECEIPT'
  | 'PROCUREMENT_PART_MISMATCH'
  | 'PROCUREMENT_SUPPLIER_SUSPENDED'
  | 'PROCUREMENT_DATABASE_UNAVAILABLE';

export class ProcurementError extends Error {
  public readonly code: ProcurementErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ProcurementErrorCode,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ProcurementError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

let testPrismaOverride: any = null;
export function __setProcurementPrismaForTests(prismaMock: any | null): void {
  testPrismaOverride = prismaMock;
}

function getDb(): any {
  if (testPrismaOverride) return testPrismaOverride;
  if (!isDatabaseUrlConfigured()) {
    throw new ProcurementError(
      'PROCUREMENT_DATABASE_UNAVAILABLE',
      503,
      'اتصال پایگاه داده PostgreSQL برای ماژول تدارکات فعال نیست.',
    );
  }
  return getPrismaClient();
}

export function isProcurementDbAvailable(): boolean {
  return Boolean(testPrismaOverride) || isDatabaseUrlConfigured();
}

// =========================================================================
// Jalali Formatting & Atomic DocumentSequence Allocation
// =========================================================================

const BUSINESS_TIMEZONE = 'Asia/Tehran';
const QTY_TOLERANCE_RATIO = 0.01; // 1% tolerance for 3-way qty match
const PRICE_TOLERANCE_RATIO = 0.02; // 2% tolerance for 3-way price match

function formatJalaliDate(d?: Date | string | null): string {
  if (!d) return '—';
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '—';
  const { jy, jm, jd } = gregorianToJalali(dt.getFullYear(), dt.getMonth() + 1, dt.getDate());
  return `${jy}/${String(jm).padStart(2, '0')}/${String(jd).padStart(2, '0')}`;
}

function getTehranJalaliYear(referenceDate: Date = new Date()): string {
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

export async function allocateProcurementSequenceInTx(
  tx: any,
  kind: 'SUP' | 'RFQ' | 'PO' | 'VINV',
  referenceDate: Date = new Date(),
): Promise<string> {
  const jalaliYear = getTehranJalaliYear(referenceDate);
  const code = kind === 'SUP' ? 'MM_SUPPLIER' : `MM_${kind}_${jalaliYear}`;
  const prefix = kind === 'SUP' ? 'SUP-' : `${kind}-${jalaliYear}-`;
  const padding = 4;
  const year = kind === 'SUP' ? 'ALL' : jalaliYear;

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
      throw new ProcurementError(
        'PROCUREMENT_DATABASE_UNAVAILABLE',
        503,
        'تولید شماره اتمیک از جدول توالی اسناد (DocumentSequence) ناموفق بود.',
      );
    }
    const seqNum = Number(row.currentValue);
    const pad = Number(row.padding) || padding;
    return `${row.prefix || prefix}${String(seqNum).padStart(pad, '0')}`;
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
    return `${seq.prefix || prefix}${String(seqNum).padStart(pad, '0')}`;
  }

  throw new ProcurementError(
    'PROCUREMENT_DATABASE_UNAVAILABLE',
    503,
    'مکانیزم شماره‌گذاری اتمیک (DocumentSequence) در دسترس نیست.',
  );
}

async function runSerializableTx<T>(
  prisma: any,
  fn: (tx: any) => Promise<T>,
): Promise<T> {
  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(fn, {
      isolationLevel: 'Serializable',
      maxWait: 10_000,
      timeout: 20_000,
    });
  }
  return fn(prisma);
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function num(v: unknown, fallback = 0): number {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(typeof v === 'object' && v !== null && 'toString' in v ? (v as any).toString() : v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Exact BigInt line financial computation (zero floating-point drift on qty * price):
 * returns subtotal, discount, tax, and lineTotal rounded to 2 decimal places (Toman).
 */
export function computeLineAmountsExact(args: {
  qtyMicro: bigint;
  unitPriceToman: number;
  discountPercent: number;
  taxPercent: number;
}): {
  grossToman: number;
  discountToman: number;
  netBeforeTaxToman: number;
  taxToman: number;
  lineTotalToman: number;
} {
  const unitPriceCents = BigInt(Math.round(Math.max(0, args.unitPriceToman) * 100));
  const grossCents = (args.qtyMicro * unitPriceCents + MICRO_SCALE / 2n) / MICRO_SCALE;
  const grossToman = Number(grossCents) / 100;
  const discPct = Math.min(100, Math.max(0, args.discountPercent));
  const taxPct = Math.min(100, Math.max(0, args.taxPercent));
  const discountToman = round2((grossToman * discPct) / 100);
  const netBeforeTaxToman = round2(Math.max(0, grossToman - discountToman));
  const taxToman = round2((netBeforeTaxToman * taxPct) / 100);
  const lineTotalToman = round2(netBeforeTaxToman + taxToman);
  return { grossToman: round2(grossToman), discountToman, netBeforeTaxToman, taxToman, lineTotalToman };
}

// =========================================================================
// Zod Validation Schemas
// =========================================================================

const SupplierCategoryEnum = z.enum(['STEEL_MILL_SAPCO', 'FASTENERS', 'SUBCONTRACT_SERVICE', 'GENERAL']);
const SupplierStatusEnum = z.enum(['ACTIVE', 'SUSPENDED', 'BLACKLISTED']);

export const CreateSupplierSchema = z.object({
  code: z.string().trim().min(2).max(40).optional(),
  name: z.string().trim().min(2, 'نام تامین‌کننده الزامی است.').max(160),
  nationalOrEconomicId: z.string().trim().max(40).optional().nullable(),
  category: SupplierCategoryEnum.default('GENERAL'),
  allowedGrades: z.array(z.string().trim().min(1).max(40)).default([]),
  qualityScore: z.coerce.number().min(0).max(100).default(100),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).default(30),
  contactPerson: z.string().trim().max(120).optional().nullable(),
  phone: z.string().trim().max(60).optional().nullable(),
  email: z.string().trim().max(120).optional().nullable(),
  address: z.string().trim().max(300).optional().nullable(),
  status: SupplierStatusEnum.default('ACTIVE'),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const UpdateSupplierSchema = CreateSupplierSchema.partial();

export const UpsertSupplierPartCatalogSchema = z.object({
  supplierId: z.string().trim().min(1),
  partId: z.string().trim().min(1),
  vendorPartCode: z.string().trim().max(80).optional().nullable(),
  moq: z.union([z.number(), z.string()]).default(1),
  contractLeadTimeDays: z.coerce.number().int().min(1).max(365).default(7),
  baseUnitPriceToman: z.coerce.number().min(0).default(0),
  currency: z.string().trim().max(20).default('TOMAN'),
  isPreferred: z.boolean().default(false),
  active: z.boolean().default(true),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const CreateRfqSchema = z.object({
  title: z.string().trim().min(2).max(200),
  requisitionId: z.string().trim().optional().nullable(),
  closingDate: z.string().trim().min(8),
  notes: z.string().trim().max(1000).optional().nullable(),
  createdByName: z.string().trim().max(120).optional().nullable(),
  lines: z
    .array(
      z.object({
        requisitionLineId: z.string().trim().optional().nullable(),
        partId: z.string().trim().min(1),
        unitId: z.string().trim().optional(),
        requestedQty: z.union([z.number(), z.string()]),
        requiredDate: z.string().trim().optional(),
        notes: z.string().trim().max(400).optional().nullable(),
      }),
    )
    .optional(),
});

export const SubmitRfqQuoteSchema = z.object({
  rfqLineId: z.string().trim().min(1),
  supplierId: z.string().trim().min(1),
  quotedUnitPriceToman: z.coerce.number().positive('قیمت پیشنهادی باید بزرگ‌تر از صفر باشد.'),
  quotedLeadTimeDays: z.coerce.number().int().min(1).max(365),
  minOrderQty: z.union([z.number(), z.string()]).optional().nullable(),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).optional().nullable(),
  validUntil: z.string().trim().optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const AwardRfqSchema = z.object({
  supplierId: z.string().trim().min(1),
  awardedByName: z.string().trim().max(120).optional().nullable(),
  awardNotes: z.string().trim().max(1000).optional().nullable(),
  createPurchaseOrder: z.boolean().default(true),
  materialContractId: z.string().trim().optional().nullable(),
  taxPercent: z.coerce.number().min(0).max(100).default(10),
  discountPercent: z.coerce.number().min(0).max(100).default(0),
});

export const CreatePurchaseOrderSchema = z.object({
  supplierId: z.string().trim().min(1, 'انتخاب تامین‌کننده الزامی است.'),
  requisitionId: z.string().trim().optional().nullable(),
  rfqId: z.string().trim().optional().nullable(),
  materialContractId: z.string().trim().optional().nullable(),
  expectedDeliveryDate: z.string().trim().optional(),
  leadTimeDays: z.coerce.number().int().min(1).max(365).optional(),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).default(30),
  deliveryAddress: z.string().trim().max(300).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  createdByUserId: z.string().trim().optional().nullable(),
  createdByName: z.string().trim().max(120).optional().nullable(),
  idempotencyKey: z.string().trim().max(120).optional().nullable(),
  allowOverOrderPr: z.boolean().default(false),
  lines: z
    .array(
      z.object({
        requisitionLineId: z.string().trim().optional().nullable(),
        partId: z.string().trim().min(1),
        unitId: z.string().trim().optional(),
        materialContractId: z.string().trim().optional().nullable(),
        orderedQty: z.union([z.number(), z.string()]),
        unitPriceToman: z.coerce.number().min(0),
        discountPercent: z.coerce.number().min(0).max(100).default(0),
        taxPercent: z.coerce.number().min(0).max(100).default(10),
        expectedDeliveryDate: z.string().trim().optional(),
        notes: z.string().trim().max(400).optional().nullable(),
      }),
    )
    .optional(),
});

export const CreateVendorInvoiceSchema = z.object({
  invoiceNumber: z.string().trim().min(1, 'شماره فاکتور تامین‌کننده الزامی است.').max(80),
  supplierId: z.string().trim().min(1),
  purchaseOrderId: z.string().trim().min(1),
  invoiceDate: z.string().trim().optional(),
  dueDate: z.string().trim().optional(),
  notes: z.string().trim().max(1000).optional().nullable(),
  createdByName: z.string().trim().max(120).optional().nullable(),
  lines: z
    .array(
      z.object({
        purchaseOrderLineId: z.string().trim().min(1),
        invoicedQty: z.union([z.number(), z.string()]),
        invoicedUnitPriceToman: z.coerce.number().min(0),
        discountPercent: z.coerce.number().min(0).max(100).default(0),
        taxPercent: z.coerce.number().min(0).max(100).default(10),
        notes: z.string().trim().max(400).optional().nullable(),
      }),
    )
    .min(1, 'حداقل یک ردیف صورتحساب الزامی است.'),
});

// =========================================================================
// Mappers
// =========================================================================

function mapSupplier(row: any): SupplierDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    nationalOrEconomicId: row.nationalOrEconomicId || null,
    category: row.category as SupplierCategory,
    allowedGrades: Array.isArray(row.allowedGrades) ? row.allowedGrades.map(String) : [],
    qualityScore: round2(num(row.qualityScore, 100)),
    otifScore: row.otifScore != null ? round1(num(row.otifScore)) : null,
    avgActualLeadTimeDays: row.avgActualLeadTimeDays != null ? round1(num(row.avgActualLeadTimeDays)) : null,
    paymentTermsDays: Number(row.paymentTermsDays ?? 30),
    contactPerson: row.contactPerson || null,
    phone: row.phone || null,
    email: row.email || null,
    address: row.address || null,
    status: row.status as SupplierStatus,
    notes: row.notes || null,
    catalogCount: row._count?.partCatalogs ?? (Array.isArray(row.partCatalogs) ? row.partCatalogs.length : undefined),
    activePoCount: row._count?.purchaseOrders ?? undefined,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

function mapCatalog(row: any): SupplierPartCatalogDto {
  const moqMicro = numberToMicroSafe(row.moq ?? 1);
  return {
    id: row.id,
    supplierId: row.supplierId,
    supplierCode: row.supplier?.code || '',
    supplierName: row.supplier?.name || '',
    partId: row.partId,
    partNumber: row.part?.partNumber || '',
    partName: row.part?.name || '',
    unitCode: row.part?.unit?.code || 'KG',
    vendorPartCode: row.vendorPartCode || null,
    moq: formatMicroToDecimalString(moqMicro),
    moqNumber: microToNumber(moqMicro),
    contractLeadTimeDays: Number(row.contractLeadTimeDays ?? 7),
    baseUnitPriceToman: round2(num(row.baseUnitPriceToman, 0)),
    currency: row.currency || 'TOMAN',
    isPreferred: Boolean(row.isPreferred),
    active: Boolean(row.active),
    notes: row.notes || null,
    updatedAt: new Date(row.updatedAt || row.createdAt).toISOString(),
  };
}

function mapRfq(row: any): RequestForQuotationDto {
  const lines: RfqLineDto[] = (row.lines || []).map((l: any) => {
    const qtyMicro = numberToMicroSafe(l.requestedQty ?? 0);
    const quotes: RfqVendorQuoteDto[] = (l.quotes || []).map((q: any) => ({
      id: q.id,
      rfqId: q.rfqId,
      rfqLineId: q.rfqLineId,
      supplierId: q.supplierId,
      supplierCode: q.supplier?.code || '',
      supplierName: q.supplier?.name || '',
      quotedUnitPriceToman: round2(num(q.quotedUnitPriceToman, 0)),
      quotedLeadTimeDays: Number(q.quotedLeadTimeDays ?? 7),
      minOrderQty: q.minOrderQty != null ? microToNumber(numberToMicroSafe(q.minOrderQty)) : null,
      paymentTermsDays: q.paymentTermsDays ?? null,
      validUntil: q.validUntil ? new Date(q.validUntil).toISOString() : null,
      validUntilJalali: q.validUntil ? formatJalaliDate(q.validUntil) : null,
      isWinner: Boolean(q.isWinner),
      notes: q.notes || null,
      quotedAt: new Date(q.quotedAt || q.createdAt || new Date()).toISOString(),
    }));
    return {
      id: l.id,
      lineNumber: Number(l.lineNumber),
      requisitionLineId: l.requisitionLineId || null,
      partId: l.partId,
      partNumber: l.part?.partNumber || '',
      partName: l.part?.name || '',
      unitId: l.unitId,
      unitCode: l.unit?.code || l.part?.unit?.code || 'KG',
      requestedQty: formatMicroToDecimalString(qtyMicro),
      requestedQtyNumber: microToNumber(qtyMicro),
      requiredDate: new Date(l.requiredDate).toISOString(),
      requiredDateJalali: formatJalaliDate(l.requiredDate),
      notes: l.notes || null,
      quotes,
    };
  });

  const quotesCount = lines.reduce((sum, l) => sum + l.quotes.length, 0);

  return {
    id: row.id,
    rfqNumber: row.rfqNumber,
    title: row.title,
    status: row.status as RfqStatus,
    requisitionId: row.requisitionId || null,
    prNumber: row.requisition?.prNumber || null,
    issueDate: new Date(row.issueDate).toISOString(),
    issueDateJalali: formatJalaliDate(row.issueDate),
    closingDate: new Date(row.closingDate).toISOString(),
    closingDateJalali: formatJalaliDate(row.closingDate),
    awardedSupplierId: row.awardedSupplierId || null,
    awardedSupplierName: row.awardedSupplier?.name || null,
    awardedAt: row.awardedAt ? new Date(row.awardedAt).toISOString() : null,
    awardedByName: row.awardedByName || null,
    awardNotes: row.awardNotes || null,
    createdByName: row.createdByName || null,
    notes: row.notes || null,
    lines,
    quotesCount,
    linkedPoNumbers: (row.purchaseOrders || []).map((po: any) => po.poNumber).filter(Boolean),
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function mapPurchaseOrder(row: any): PurchaseOrderDto {
  const lines: PurchaseOrderLineDto[] = (row.lines || []).map((l: any) => {
    const orderedMicro = numberToMicroSafe(l.orderedQty ?? 0);
    const receivedMicro = numberToMicroSafe(l.receivedQty ?? 0);
    const invoicedMicro = numberToMicroSafe(l.invoicedQty ?? 0);
    const remainingMicro = orderedMicro > receivedMicro ? orderedMicro - receivedMicro : 0n;

    const receiptLinks: PurchaseOrderReceiptLinkDto[] = (l.receiptLinks || []).map((rl: any) => {
      const cMicro = numberToMicroSafe(rl.creditedQty ?? 0);
      return {
        id: rl.id,
        inventoryDocumentId: rl.inventoryDocumentId,
        documentNumber: rl.inventoryDocument?.documentNumber || rl.inventoryDocumentId,
        documentDate: rl.inventoryDocument?.documentDate
          ? new Date(rl.inventoryDocument.documentDate).toISOString()
          : new Date(rl.receivedAt).toISOString(),
        documentDateJalali: formatJalaliDate(rl.inventoryDocument?.documentDate || rl.receivedAt),
        creditedQty: formatMicroToDecimalString(cMicro),
        creditedQtyNumber: microToNumber(cMicro),
        creditedWeightKg:
          rl.creditedWeightKg != null
            ? formatMicroToDecimalString(numberToMicroSafe(rl.creditedWeightKg))
            : null,
        receivedAt: new Date(rl.receivedAt).toISOString(),
        receivedAtJalali: formatJalaliDate(rl.receivedAt),
        receivedOnTime: Boolean(rl.receivedOnTime),
        actualLeadTimeDays: round1(num(rl.actualLeadTimeDays, 1)),
        isReversed: Boolean(rl.isReversed),
      };
    });

    const matches = Array.isArray(l.threeWayMatches) ? l.threeWayMatches : [];
    const latestMatch = matches.length > 0 ? matches[0] : null;
    const latestMatchStatus: ThreeWayMatchStatus = latestMatch
      ? (latestMatch.status as ThreeWayMatchStatus)
      : 'PENDING';

    return {
      id: l.id,
      lineNumber: Number(l.lineNumber),
      requisitionLineId: l.requisitionLineId || null,
      partId: l.partId,
      partNumber: l.part?.partNumber || '',
      partName: l.part?.name || '',
      unitId: l.unitId,
      unitCode: l.unit?.code || l.part?.unit?.code || 'KG',
      materialContractId: l.materialContractId || null,
      contractNumber: l.materialContract?.contractNumber || null,
      orderedQty: formatMicroToDecimalString(orderedMicro),
      orderedQtyNumber: microToNumber(orderedMicro),
      receivedQty: formatMicroToDecimalString(receivedMicro),
      receivedQtyNumber: microToNumber(receivedMicro),
      remainingQty: formatMicroToDecimalString(remainingMicro),
      remainingQtyNumber: microToNumber(remainingMicro),
      invoicedQty: formatMicroToDecimalString(invoicedMicro),
      invoicedQtyNumber: microToNumber(invoicedMicro),
      unitPriceToman: round2(num(l.unitPriceToman, 0)),
      discountPercent: round2(num(l.discountPercent, 0)),
      taxPercent: round2(num(l.taxPercent, 10)),
      lineTotalToman: round2(num(l.lineTotalToman, 0)),
      expectedDeliveryDate: new Date(l.expectedDeliveryDate).toISOString(),
      expectedDeliveryDateJalali: formatJalaliDate(l.expectedDeliveryDate),
      actualLastReceiptAt: l.actualLastReceiptAt ? new Date(l.actualLastReceiptAt).toISOString() : null,
      actualLastReceiptJalali: l.actualLastReceiptAt ? formatJalaliDate(l.actualLastReceiptAt) : null,
      status: l.status as PurchaseOrderLineStatus,
      notes: l.notes || null,
      receiptLinks,
      latestMatchStatus,
    };
  });

  const lineMatches = lines.map(l => l.latestMatchStatus);
  let threeWaySummaryStatus: ThreeWayMatchStatus = 'PENDING';
  if (lineMatches.some(s => s === 'BOTH_VARIANCE')) threeWaySummaryStatus = 'BOTH_VARIANCE';
  else if (lineMatches.some(s => s === 'QTY_VARIANCE')) threeWaySummaryStatus = 'QTY_VARIANCE';
  else if (lineMatches.some(s => s === 'PRICE_VARIANCE')) threeWaySummaryStatus = 'PRICE_VARIANCE';
  else if (lineMatches.length > 0 && lineMatches.every(s => s === 'MATCHED' || s === 'OVERRIDDEN')) {
    threeWaySummaryStatus = 'MATCHED';
  }

  const invoices = Array.isArray(row.vendorInvoices) ? row.vendorInvoices : [];
  const activeInvoices = invoices.filter((inv: any) => inv.status !== 'CANCELLED');
  const paymentStatus: 'UNPAID' | 'SCHEDULED' | 'PAID' =
    activeInvoices.length > 0 && activeInvoices.every((inv: any) => inv.status === 'PAID')
      ? 'PAID'
      : activeInvoices.some((inv: any) => inv.status === 'APPROVED_FOR_PAYMENT' || inv.status === 'MATCHED')
        ? 'SCHEDULED'
        : 'UNPAID';

  return {
    id: row.id,
    poNumber: row.poNumber,
    supplierId: row.supplierId,
    supplierCode: row.supplier?.code || '',
    supplierName: row.supplier?.name || '',
    supplierNationalId: row.supplier?.nationalOrEconomicId || null,
    supplierPhone: row.supplier?.phone || null,
    supplierAddress: row.supplier?.address || null,
    requisitionId: row.requisitionId || null,
    prNumber: row.requisition?.prNumber || null,
    rfqId: row.rfqId || null,
    rfqNumber: row.rfq?.rfqNumber || null,
    materialContractId: row.materialContractId || null,
    contractNumber: row.materialContract?.contractNumber || null,
    status: row.status as PurchaseOrderStatus,
    orderDate: new Date(row.orderDate).toISOString(),
    orderDateJalali: formatJalaliDate(row.orderDate),
    expectedDeliveryDate: new Date(row.expectedDeliveryDate).toISOString(),
    expectedDeliveryDateJalali: formatJalaliDate(row.expectedDeliveryDate),
    paymentTermsDays: Number(row.paymentTermsDays ?? 30),
    currency: row.currency || 'TOMAN',
    subtotalToman: round2(num(row.subtotalToman, 0)),
    discountTotalToman: round2(num(row.discountTotalToman, 0)),
    taxTotalToman: round2(num(row.taxTotalToman, 0)),
    grandTotalToman: round2(num(row.grandTotalToman, 0)),
    deliveryAddress: row.deliveryAddress || null,
    createdByName: row.createdByName || null,
    approvedByName: row.approvedByName || null,
    notes: row.notes || null,
    lines,
    threeWaySummaryStatus,
    paymentStatus,
    totalOrderedQty: round2(lines.reduce((s, l) => s + l.orderedQtyNumber, 0)),
    totalReceivedQty: round2(lines.reduce((s, l) => s + l.receivedQtyNumber, 0)),
    totalInvoicedQty: round2(lines.reduce((s, l) => s + l.invoicedQtyNumber, 0)),
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function mapVendorInvoice(row: any): VendorInvoiceDto {
  const lines: VendorInvoiceLineDto[] = (row.lines || []).map((l: any) => {
    const qMicro = numberToMicroSafe(l.invoicedQty ?? 0);
    return {
      id: l.id,
      lineNumber: Number(l.lineNumber),
      purchaseOrderLineId: l.purchaseOrderLineId,
      poLineNumber: l.purchaseOrderLine?.lineNumber,
      partId: l.partId,
      partNumber: l.part?.partNumber || '',
      partName: l.part?.name || '',
      invoicedQty: formatMicroToDecimalString(qMicro),
      invoicedQtyNumber: microToNumber(qMicro),
      invoicedUnitPriceToman: round2(num(l.invoicedUnitPriceToman, 0)),
      discountPercent: round2(num(l.discountPercent, 0)),
      taxPercent: round2(num(l.taxPercent, 10)),
      lineTotalToman: round2(num(l.lineTotalToman, 0)),
      notes: l.notes || null,
    };
  });

  const matches: ThreeWayMatchRecordDto[] = (row.threeWayMatches || []).map((m: any) => ({
    id: m.id,
    purchaseOrderLineId: m.purchaseOrderLineId,
    poNumber: m.purchaseOrderLine?.purchaseOrder?.poNumber || row.purchaseOrder?.poNumber || '',
    poLineNumber: Number(m.purchaseOrderLine?.lineNumber ?? 1),
    partNumber: m.purchaseOrderLine?.part?.partNumber || '',
    partName: m.purchaseOrderLine?.part?.name || '',
    inventoryDocumentId: m.inventoryDocumentId || null,
    receiptDocNumber: m.inventoryDocument?.documentNumber || null,
    vendorInvoiceId: m.vendorInvoiceId,
    vendorInvoiceLineId: m.vendorInvoiceLineId,
    poOrderedQty: microToNumber(numberToMicroSafe(m.poOrderedQty ?? 0)),
    grnReceivedQty: microToNumber(numberToMicroSafe(m.grnReceivedQty ?? 0)),
    invoicedQty: microToNumber(numberToMicroSafe(m.invoicedQty ?? 0)),
    poUnitPriceToman: round2(num(m.poUnitPriceToman, 0)),
    invoicedUnitPriceToman: round2(num(m.invoicedUnitPriceToman, 0)),
    qtyVariance: microToNumber(numberToMicroSafe(m.qtyVariance ?? 0)),
    priceVariancePct: round2(num(m.priceVariancePct, 0)),
    amountVarianceToman: round2(num(m.amountVarianceToman, 0)),
    status: m.status as ThreeWayMatchStatus,
    note: m.note || null,
    matchedByName: m.matchedByName || null,
    matchedAt: new Date(m.matchedAt).toISOString(),
    matchedAtJalali: formatJalaliDate(m.matchedAt),
  }));

  return {
    id: row.id,
    internalVoucherNumber: row.internalVoucherNumber,
    invoiceNumber: row.invoiceNumber,
    supplierId: row.supplierId,
    supplierCode: row.supplier?.code || '',
    supplierName: row.supplier?.name || '',
    purchaseOrderId: row.purchaseOrderId || null,
    poNumber: row.purchaseOrder?.poNumber || null,
    invoiceDate: new Date(row.invoiceDate).toISOString(),
    invoiceDateJalali: formatJalaliDate(row.invoiceDate),
    dueDate: new Date(row.dueDate).toISOString(),
    dueDateJalali: formatJalaliDate(row.dueDate),
    status: row.status as VendorInvoiceStatus,
    subtotalToman: round2(num(row.subtotalToman, 0)),
    taxTotalToman: round2(num(row.taxTotalToman, 0)),
    grandTotalToman: round2(num(row.grandTotalToman, 0)),
    paidAt: row.paidAt ? new Date(row.paidAt).toISOString() : null,
    paidAtJalali: row.paidAt ? formatJalaliDate(row.paidAt) : null,
    paymentRef: row.paymentRef || null,
    createdByName: row.createdByName || null,
    notes: row.notes || null,
    lines,
    matches,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

// =========================================================================
// 1. SUPPLIER MASTER & AVL CATALOG
// =========================================================================

export async function listSuppliers(filter?: {
  status?: SupplierStatus;
  category?: SupplierCategory;
  search?: string;
}): Promise<SupplierDto[]> {
  const prisma = getDb();
  const where: any = {};
  if (filter?.status) where.status = filter.status;
  if (filter?.category) where.category = filter.category;
  const rows = await prisma.supplier.findMany({
    where,
    include: {
      _count: { select: { partCatalogs: true, purchaseOrders: true } },
    },
    orderBy: [{ status: 'asc' }, { name: 'asc' }],
    take: 500,
  });
  let list: SupplierDto[] = rows.map(mapSupplier);
  if (filter?.search?.trim()) {
    const q = filter.search.trim().toLowerCase();
    list = list.filter(
      s =>
        s.code.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        (s.nationalOrEconomicId || '').toLowerCase().includes(q),
    );
  }
  return list;
}

export async function createSupplier(rawInput: unknown, actorName?: string): Promise<SupplierDto> {
  const parsed = CreateSupplierSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ProcurementError(
      'PROCUREMENT_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات تامین‌کننده نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();

  return runSerializableTx(prisma, async tx => {
    const code = input.code?.trim().toUpperCase() || (await allocateProcurementSequenceInTx(tx, 'SUP'));
    const duplicate = await tx.supplier.findUnique({ where: { code }, select: { id: true } });
    if (duplicate) {
      throw new ProcurementError(
        'PROCUREMENT_CONFLICT',
        409,
        `کد تامین‌کننده «${code}» قبلاً ثبت شده است.`,
      );
    }

    const created = await tx.supplier.create({
      data: {
        code,
        name: input.name,
        nationalOrEconomicId: input.nationalOrEconomicId || null,
        category: input.category,
        allowedGrades: input.allowedGrades,
        qualityScore: input.qualityScore,
        paymentTermsDays: input.paymentTermsDays,
        contactPerson: input.contactPerson || null,
        phone: input.phone || null,
        email: input.email || null,
        address: input.address || null,
        status: input.status,
        notes: input.notes || null,
      },
      include: { _count: { select: { partCatalogs: true, purchaseOrders: true } } },
    });

    if (tx.auditLog?.create) {
      await tx.auditLog.create({
        data: {
          action: 'SUPPLIER_CREATE',
          entityName: 'Supplier',
          entityId: created.id,
          newValues: { code: created.code, name: created.name, category: created.category, actor: actorName || 'تدارکات' },
        },
      });
    }

    return mapSupplier(created);
  });
}

export async function updateSupplier(
  id: string,
  rawInput: unknown,
  actorName?: string,
): Promise<SupplierDto> {
  const parsed = UpdateSupplierSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ProcurementError(
      'PROCUREMENT_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات ویرایش تامین‌کننده نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();

  return runSerializableTx(prisma, async tx => {
    const existing = await tx.supplier.findFirst({
      where: { OR: [{ id }, { code: id }] },
    });
    if (!existing) {
      throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'تامین‌کننده مورد نظر یافت نشد.');
    }

    const updated = await tx.supplier.update({
      where: { id: existing.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.nationalOrEconomicId !== undefined ? { nationalOrEconomicId: input.nationalOrEconomicId } : {}),
        ...(input.category !== undefined ? { category: input.category } : {}),
        ...(input.allowedGrades !== undefined ? { allowedGrades: input.allowedGrades } : {}),
        ...(input.qualityScore !== undefined ? { qualityScore: input.qualityScore } : {}),
        ...(input.paymentTermsDays !== undefined ? { paymentTermsDays: input.paymentTermsDays } : {}),
        ...(input.contactPerson !== undefined ? { contactPerson: input.contactPerson } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
      include: { _count: { select: { partCatalogs: true, purchaseOrders: true } } },
    });

    if (tx.auditLog?.create) {
      await tx.auditLog.create({
        data: {
          action: 'SUPPLIER_UPDATE',
          entityName: 'Supplier',
          entityId: updated.id,
          oldValues: { status: existing.status, qualityScore: num(existing.qualityScore) },
          newValues: { status: updated.status, qualityScore: num(updated.qualityScore), actor: actorName || 'تدارکات' },
        },
      });
    }

    return mapSupplier(updated);
  });
}

export async function listSupplierPartCatalog(filter?: {
  supplierId?: string;
  partId?: string;
}): Promise<SupplierPartCatalogDto[]> {
  const prisma = getDb();
  const where: any = {};
  if (filter?.supplierId) where.supplierId = filter.supplierId;
  if (filter?.partId) where.partId = filter.partId;
  const rows = await prisma.supplierPartCatalog.findMany({
    where,
    include: {
      supplier: { select: { id: true, code: true, name: true } },
      part: { select: { id: true, partNumber: true, name: true, unit: { select: { code: true } } } },
    },
    orderBy: [{ isPreferred: 'desc' }, { updatedAt: 'desc' }],
    take: 1000,
  });
  return rows.map(mapCatalog);
}

export async function upsertSupplierPartCatalog(rawInput: unknown): Promise<SupplierPartCatalogDto> {
  const parsed = UpsertSupplierPartCatalogSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ProcurementError(
      'PROCUREMENT_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات کاتالوگ تامین‌کننده نامعتبر است.',
    );
  }
  const input = parsed.data;
  const moqMicro = parseDecimalToMicro(input.moq);
  if (moqMicro <= 0n) {
    throw new ProcurementError('PROCUREMENT_VALIDATION_ERROR', 422, 'حداقل مقدار سفارش (MOQ) باید بزرگ‌تر از صفر باشد.');
  }

  const prisma = getDb();
  return runSerializableTx(prisma, async tx => {
    const [supplier, part] = await Promise.all([
      tx.supplier.findUnique({ where: { id: input.supplierId }, select: { id: true } }),
      tx.part.findUnique({ where: { id: input.partId }, select: { id: true } }),
    ]);
    if (!supplier) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'تامین‌کننده یافت نشد.');
    if (!part) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'قطعه در کاتالوگ اصلی یافت نشد.');

    const saved = await tx.supplierPartCatalog.upsert({
      where: { supplierId_partId: { supplierId: supplier.id, partId: part.id } },
      create: {
        supplierId: supplier.id,
        partId: part.id,
        vendorPartCode: input.vendorPartCode || null,
        moq: formatMicroToFixed6(moqMicro),
        contractLeadTimeDays: input.contractLeadTimeDays,
        baseUnitPriceToman: input.baseUnitPriceToman,
        currency: input.currency,
        isPreferred: input.isPreferred,
        active: input.active,
        notes: input.notes || null,
      },
      update: {
        vendorPartCode: input.vendorPartCode || null,
        moq: formatMicroToFixed6(moqMicro),
        contractLeadTimeDays: input.contractLeadTimeDays,
        baseUnitPriceToman: input.baseUnitPriceToman,
        currency: input.currency,
        isPreferred: input.isPreferred,
        active: input.active,
        notes: input.notes || null,
      },
      include: {
        supplier: { select: { id: true, code: true, name: true } },
        part: { select: { id: true, partNumber: true, name: true, unit: { select: { code: true } } } },
      },
    });
    return mapCatalog(saved);
  });
}

export async function deleteSupplierPartCatalog(id: string): Promise<boolean> {
  const prisma = getDb();
  const existing = await prisma.supplierPartCatalog.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return false;
  await prisma.supplierPartCatalog.delete({ where: { id } });
  return true;
}

// =========================================================================
// 2. REQUEST FOR QUOTATION (RFQ) & MULTI-VENDOR BIDDING
// =========================================================================

export async function listRfqs(): Promise<RequestForQuotationDto[]> {
  const prisma = getDb();
  const rows = await prisma.requestForQuotation.findMany({
    include: {
      requisition: { select: { id: true, prNumber: true } },
      awardedSupplier: { select: { id: true, code: true, name: true } },
      purchaseOrders: { select: { poNumber: true } },
      lines: {
        orderBy: { lineNumber: 'asc' },
        include: {
          part: { select: { id: true, partNumber: true, name: true, unit: { select: { code: true } } } },
          unit: { select: { id: true, code: true } },
          quotes: {
            include: { supplier: { select: { id: true, code: true, name: true } } },
            orderBy: { quotedUnitPriceToman: 'asc' },
          },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  return rows.map(mapRfq);
}

export async function createRfq(rawInput: unknown): Promise<RequestForQuotationDto> {
  const parsed = CreateRfqSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ProcurementError(
      'PROCUREMENT_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات استعلام قیمت نامعتبر است.',
    );
  }
  const input = parsed.data;
  const closingDate = new Date(input.closingDate);
  if (Number.isNaN(closingDate.getTime())) {
    throw new ProcurementError('PROCUREMENT_VALIDATION_ERROR', 422, 'تاریخ مهلت پاسخ استعلام نامعتبر است.');
  }

  const prisma = getDb();
  return runSerializableTx(prisma, async tx => {
    let linesToCreate: Array<{
      lineNumber: number;
      requisitionLineId: string | null;
      partId: string;
      unitId: string;
      requestedQty: string;
      requiredDate: Date;
      notes: string | null;
    }> = [];
    let resolvedRequisitionId: string | null = null;

    if (input.requisitionId && (!input.lines || input.lines.length === 0)) {
      const pr = await tx.purchaseRequisition.findUnique({
        where: { id: input.requisitionId },
        include: { lines: { orderBy: { lineNumber: 'asc' } } },
      });
      if (!pr) {
        throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'درخواست خرید (PR) برای تبدیل به استعلام یافت نشد.');
      }
      if (!['APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED'].includes(String(pr.status))) {
        throw new ProcurementError(
          'PROCUREMENT_INVALID_TRANSITION',
          409,
          `تنها درخواست‌های خرید تاییدشده (APPROVED) قابل تبدیل به استعلام قیمت هستند (وضعیت فعلی: ${pr.status}).`,
        );
      }
      resolvedRequisitionId = pr.id;
      const activePrLines = (pr.lines || []).filter((l: any) => l.status !== 'CANCELLED' && l.status !== 'CLOSED');
      if (activePrLines.length === 0) {
        throw new ProcurementError('PROCUREMENT_CONFLICT', 409, 'هیچ ردیف بازی در درخواست خرید برای استعلام وجود ندارد.');
      }
      linesToCreate = activePrLines.map((l: any, idx: number) => ({
        lineNumber: idx + 1,
        requisitionLineId: l.id,
        partId: l.partId,
        unitId: l.unitId,
        requestedQty: formatMicroToFixed6(numberToMicroSafe(l.requestedQty)),
        requiredDate: new Date(l.requiredDate),
        notes: l.notes || null,
      }));
    } else {
      if (!input.lines || input.lines.length === 0) {
        throw new ProcurementError(
          'PROCUREMENT_VALIDATION_ERROR',
          422,
          'حداقل یک ردیف قلم یا شناسه درخواست خرید تاییدشده (requisitionId) الزامی است.',
        );
      }
      if (input.requisitionId) {
        const pr = await tx.purchaseRequisition.findUnique({
          where: { id: input.requisitionId },
          select: { id: true, status: true },
        });
        if (!pr) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'درخواست خرید مرجع یافت نشد.');
        if (!['APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED'].includes(String(pr.status))) {
          throw new ProcurementError('PROCUREMENT_INVALID_TRANSITION', 409, 'درخواست خرید مرجع تایید نشده است.');
        }
        resolvedRequisitionId = pr.id;
      }

      for (let i = 0; i < input.lines.length; i++) {
        const line = input.lines[i];
        const qtyMicro = parseDecimalToMicro(line.requestedQty);
        if (qtyMicro <= 0n) {
          throw new ProcurementError('PROCUREMENT_VALIDATION_ERROR', 422, `مقدار ردیف ${i + 1} باید بزرگ‌تر از صفر باشد.`);
        }
        const part = await tx.part.findUnique({
          where: { id: line.partId },
          select: { id: true, unitId: true },
        });
        if (!part) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, `قطعه ردیف ${i + 1} یافت نشد.`);
        const reqDate = line.requiredDate ? new Date(line.requiredDate) : closingDate;
        linesToCreate.push({
          lineNumber: i + 1,
          requisitionLineId: line.requisitionLineId || null,
          partId: part.id,
          unitId: line.unitId || part.unitId,
          requestedQty: formatMicroToFixed6(qtyMicro),
          requiredDate: Number.isNaN(reqDate.getTime()) ? closingDate : reqDate,
          notes: line.notes || null,
        });
      }
    }

    const rfqNumber = await allocateProcurementSequenceInTx(tx, 'RFQ');
    const created = await tx.requestForQuotation.create({
      data: {
        rfqNumber,
        title: input.title,
        status: 'SENT',
        requisitionId: resolvedRequisitionId,
        closingDate,
        createdByName: input.createdByName || 'واحد تدارکات',
        notes: input.notes || null,
        lines: { create: linesToCreate },
      },
      include: {
        requisition: { select: { id: true, prNumber: true } },
        awardedSupplier: { select: { id: true, code: true, name: true } },
        purchaseOrders: { select: { poNumber: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: {
            part: { select: { id: true, partNumber: true, name: true, unit: { select: { code: true } } } },
            unit: { select: { id: true, code: true } },
            quotes: { include: { supplier: { select: { id: true, code: true, name: true } } } },
          },
        },
      },
    });

    if (tx.auditLog?.create) {
      await tx.auditLog.create({
        data: {
          action: 'RFQ_CREATE',
          entityName: 'RequestForQuotation',
          entityId: created.id,
          newValues: { rfqNumber: created.rfqNumber, requisitionId: resolvedRequisitionId, lineCount: linesToCreate.length },
        },
      });
    }

    return mapRfq(created);
  });
}

export async function submitRfqVendorQuote(
  rfqId: string,
  rawInput: unknown,
): Promise<RequestForQuotationDto> {
  const parsed = SubmitRfqQuoteSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ProcurementError(
      'PROCUREMENT_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات پیشنهاد قیمت نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();

  return runSerializableTx(prisma, async tx => {
    const rfq = await tx.requestForQuotation.findUnique({
      where: { id: rfqId },
      include: { lines: true },
    });
    if (!rfq) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'استعلام قیمت یافت نشد.');
    if (rfq.status === 'AWARDED' || rfq.status === 'CANCELLED') {
      throw new ProcurementError('PROCUREMENT_INVALID_TRANSITION', 409, 'این استعلام بسته یا واگذار شده است.');
    }

    const line = (rfq.lines || []).find((l: any) => l.id === input.rfqLineId);
    if (!line) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'ردیف استعلام مورد نظر یافت نشد.');

    const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
    if (!supplier) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'تامین‌کننده یافت نشد.');
    if (supplier.status !== 'ACTIVE') {
      throw new ProcurementError(
        'PROCUREMENT_SUPPLIER_SUSPENDED',
        409,
        `تامین‌کننده «${supplier.name}» در وضعیت تعلیق/مسدود است و مجاز به ثبت پیشنهاد نیست.`,
      );
    }

    const moqVal =
      input.minOrderQty !== null && input.minOrderQty !== undefined && input.minOrderQty !== ''
        ? formatMicroToFixed6(parseDecimalToMicro(input.minOrderQty))
        : null;

    await tx.rfqVendorQuote.upsert({
      where: { rfqLineId_supplierId: { rfqLineId: line.id, supplierId: supplier.id } },
      create: {
        rfqId: rfq.id,
        rfqLineId: line.id,
        supplierId: supplier.id,
        quotedUnitPriceToman: input.quotedUnitPriceToman,
        quotedLeadTimeDays: input.quotedLeadTimeDays,
        minOrderQty: moqVal,
        paymentTermsDays: input.paymentTermsDays ?? supplier.paymentTermsDays,
        validUntil: input.validUntil ? new Date(input.validUntil) : null,
        notes: input.notes || null,
      },
      update: {
        quotedUnitPriceToman: input.quotedUnitPriceToman,
        quotedLeadTimeDays: input.quotedLeadTimeDays,
        minOrderQty: moqVal,
        paymentTermsDays: input.paymentTermsDays ?? supplier.paymentTermsDays,
        validUntil: input.validUntil ? new Date(input.validUntil) : null,
        notes: input.notes || null,
        quotedAt: new Date(),
      },
    });

    if (rfq.status === 'DRAFT' || rfq.status === 'SENT') {
      await tx.requestForQuotation.update({
        where: { id: rfq.id },
        data: { status: 'EVALUATING' },
      });
    }

    const reloaded = await tx.requestForQuotation.findUnique({
      where: { id: rfq.id },
      include: {
        requisition: { select: { id: true, prNumber: true } },
        awardedSupplier: { select: { id: true, code: true, name: true } },
        purchaseOrders: { select: { poNumber: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: {
            part: { select: { id: true, partNumber: true, name: true, unit: { select: { code: true } } } },
            unit: { select: { id: true, code: true } },
            quotes: {
              include: { supplier: { select: { id: true, code: true, name: true } } },
              orderBy: { quotedUnitPriceToman: 'asc' },
            },
          },
        },
      },
    });
    return mapRfq(reloaded);
  });
}

export async function awardRfqAndCreatePo(
  rfqId: string,
  rawInput: unknown,
): Promise<{ rfq: RequestForQuotationDto; purchaseOrder: PurchaseOrderDto | null }> {
  const parsed = AwardRfqSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ProcurementError(
      'PROCUREMENT_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات انتخاب برنده استعلام نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();

  return runSerializableTx(prisma, async tx => {
    const rfq = await tx.requestForQuotation.findUnique({
      where: { id: rfqId },
      include: {
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: {
            quotes: true,
            part: { select: { id: true, partNumber: true, name: true, unitId: true } },
          },
        },
      },
    });
    if (!rfq) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'استعلام قیمت یافت نشد.');
    if (rfq.status === 'AWARDED' || rfq.status === 'CANCELLED') {
      throw new ProcurementError('PROCUREMENT_INVALID_TRANSITION', 409, 'این استعلام قبلاً تعیین‌تکلیف شده است.');
    }

    const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
    if (!supplier) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'تامین‌کننده برنده یافت نشد.');
    if (supplier.status !== 'ACTIVE') {
      throw new ProcurementError('PROCUREMENT_SUPPLIER_SUSPENDED', 409, 'تامین‌کننده انتخاب‌شده فعال نیست.');
    }

    const vendorQuotes = (rfq.lines || []).flatMap((l: any) =>
      (l.quotes || []).filter((q: any) => q.supplierId === supplier.id),
    );
    if (vendorQuotes.length === 0) {
      throw new ProcurementError(
        'PROCUREMENT_CONFLICT',
        409,
        `هیچ پیشنهاد قیمتی از تامین‌کننده «${supplier.name}» در این استعلام ثبت نشده است.`,
      );
    }

    await tx.rfqVendorQuote.updateMany({
      where: { rfqId: rfq.id },
      data: { isWinner: false },
    });
    await tx.rfqVendorQuote.updateMany({
      where: { rfqId: rfq.id, supplierId: supplier.id },
      data: { isWinner: true },
    });

    await tx.requestForQuotation.update({
      where: { id: rfq.id },
      data: {
        status: 'AWARDED',
        awardedSupplierId: supplier.id,
        awardedAt: new Date(),
        awardedByName: input.awardedByName || 'کمیسیون خرید',
        awardNotes: input.awardNotes || null,
      },
    });

    let createdPo: PurchaseOrderDto | null = null;
    if (input.createPurchaseOrder) {
      const maxLead = Math.max(1, ...vendorQuotes.map((q: any) => Number(q.quotedLeadTimeDays || 7)));
      const now = new Date();
      const poLinesInput = (rfq.lines || [])
        .map((l: any) => {
          const q = (l.quotes || []).find((x: any) => x.supplierId === supplier.id);
          if (!q) return null;
          const lineLead = Math.max(1, Number(q.quotedLeadTimeDays || maxLead));
          return {
            requisitionLineId: l.requisitionLineId || null,
            partId: l.partId,
            unitId: l.unitId,
            materialContractId: input.materialContractId || null,
            orderedQty: formatMicroToDecimalString(numberToMicroSafe(l.requestedQty)),
            unitPriceToman: num(q.quotedUnitPriceToman, 0),
            discountPercent: input.discountPercent,
            taxPercent: input.taxPercent,
            expectedDeliveryDate: new Date(now.getTime() + lineLead * 86400_000).toISOString(),
            notes: `تبدیل خودکار از استعلام ${rfq.rfqNumber}`,
          };
        })
        .filter((x: any): x is NonNullable<typeof x> => Boolean(x));

      createdPo = await createPurchaseOrderInTx(tx, {
        supplierId: supplier.id,
        requisitionId: rfq.requisitionId || null,
        rfqId: rfq.id,
        materialContractId: input.materialContractId || null,
        expectedDeliveryDate: new Date(now.getTime() + maxLead * 86400_000).toISOString(),
        paymentTermsDays: Number(vendorQuotes[0]?.paymentTermsDays ?? supplier.paymentTermsDays ?? 30),
        createdByName: input.awardedByName || 'واحد تدارکات',
        notes: `صادرشده بر اساس برنده استعلام ${rfq.rfqNumber}`,
        allowOverOrderPr: false,
        lines: poLinesInput,
      });
    }

    const reloadedRfq = await tx.requestForQuotation.findUnique({
      where: { id: rfq.id },
      include: {
        requisition: { select: { id: true, prNumber: true } },
        awardedSupplier: { select: { id: true, code: true, name: true } },
        purchaseOrders: { select: { poNumber: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: {
            part: { select: { id: true, partNumber: true, name: true, unit: { select: { code: true } } } },
            unit: { select: { id: true, code: true } },
            quotes: {
              include: { supplier: { select: { id: true, code: true, name: true } } },
              orderBy: { quotedUnitPriceToman: 'asc' },
            },
          },
        },
      },
    });

    return { rfq: mapRfq(reloadedRfq), purchaseOrder: createdPo };
  });
}

// =========================================================================
// 3. PURCHASE ORDERS (SAP ME21N / PR -> PO CONVERSION IN SERIALIZABLE TX)
// =========================================================================

const PO_FULL_INCLUDE = {
  supplier: {
    select: { id: true, code: true, name: true, nationalOrEconomicId: true, phone: true, address: true },
  },
  requisition: { select: { id: true, prNumber: true } },
  rfq: { select: { id: true, rfqNumber: true } },
  materialContract: { select: { id: true, contractNumber: true } },
  vendorInvoices: { select: { id: true, status: true, grandTotalToman: true } },
  lines: {
    orderBy: { lineNumber: 'asc' as const },
    include: {
      part: { select: { id: true, partNumber: true, name: true, unit: { select: { code: true } } } },
      unit: { select: { id: true, code: true } },
      materialContract: { select: { id: true, contractNumber: true } },
      receiptLinks: {
        orderBy: { receivedAt: 'desc' as const },
        include: {
          inventoryDocument: { select: { id: true, documentNumber: true, documentDate: true } },
        },
      },
      threeWayMatches: {
        orderBy: { matchedAt: 'desc' as const },
        take: 1,
      },
    },
  },
};

export async function listPurchaseOrders(filter?: {
  status?: PurchaseOrderStatus;
  supplierId?: string;
}): Promise<PurchaseOrderDto[]> {
  const prisma = getDb();
  const where: any = {};
  if (filter?.status) where.status = filter.status;
  if (filter?.supplierId) where.supplierId = filter.supplierId;

  const rows = await prisma.purchaseOrder.findMany({
    where,
    include: PO_FULL_INCLUDE,
    orderBy: { orderDate: 'desc' },
    take: 300,
  });
  return rows.map(mapPurchaseOrder);
}

export async function getPurchaseOrderById(idOrNumber: string): Promise<PurchaseOrderDto> {
  const prisma = getDb();
  const row = await prisma.purchaseOrder.findFirst({
    where: { OR: [{ id: idOrNumber }, { poNumber: idOrNumber }] },
    include: PO_FULL_INCLUDE,
  });
  if (!row) {
    throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'سفارش خرید مورد نظر یافت نشد.');
  }
  return mapPurchaseOrder(row);
}

async function createPurchaseOrderInTx(
  tx: any,
  input: z.infer<typeof CreatePurchaseOrderSchema>,
): Promise<PurchaseOrderDto> {
  if (input.idempotencyKey) {
    const existing = await tx.purchaseOrder.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: PO_FULL_INCLUDE,
    });
    if (existing) return mapPurchaseOrder(existing);
  }

  const supplier = await tx.supplier.findUnique({ where: { id: input.supplierId } });
  if (!supplier) {
    throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'تامین‌کننده انتخاب‌شده یافت نشد.');
  }
  if (supplier.status !== 'ACTIVE') {
    throw new ProcurementError(
      'PROCUREMENT_SUPPLIER_SUSPENDED',
      409,
      `تامین‌کننده «${supplier.name}» در وضعیت «${supplier.status}» است و امکان صدور سفارش خرید برای آن وجود ندارد.`,
    );
  }

  const now = new Date();
  const defaultExpectedDate = input.expectedDeliveryDate
    ? new Date(input.expectedDeliveryDate)
    : new Date(now.getTime() + Math.max(1, input.leadTimeDays || 7) * 86400_000);
  if (Number.isNaN(defaultExpectedDate.getTime())) {
    throw new ProcurementError('PROCUREMENT_VALIDATION_ERROR', 422, 'تاریخ موعد تحویل نامعتبر است.');
  }

  let resolvedRequisitionId: string | null = input.requisitionId || null;
  let sourcePrLines: any[] = [];
  if (resolvedRequisitionId) {
    const pr = await tx.purchaseRequisition.findUnique({
      where: { id: resolvedRequisitionId },
      include: {
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: {
            purchaseOrderLines: {
              where: { status: { not: 'CANCELLED' } },
              select: { orderedQty: true },
            },
          },
        },
      },
    });
    if (!pr) {
      throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'درخواست خرید مرجع (PR) یافت نشد.');
    }
    if (!['APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED'].includes(String(pr.status))) {
      throw new ProcurementError(
        'PROCUREMENT_INVALID_TRANSITION',
        409,
        `تنها درخواست‌های خرید تاییدشده (APPROVED) قابل تبدیل به سفارش خرید هستند (وضعیت فعلی: ${pr.status}).`,
      );
    }
    sourcePrLines = pr.lines || [];
  }

  // Auto-populate lines from PR if caller converted PR directly without explicit line array
  const rawLines =
    input.lines && input.lines.length > 0
      ? input.lines
      : await Promise.all(
          sourcePrLines
            .filter((l: any) => l.status !== 'CANCELLED' && l.status !== 'CLOSED')
            .map(async (l: any) => {
              const reqMicro = numberToMicroSafe(l.requestedQty);
              const alreadyOrderedMicro = (l.purchaseOrderLines || []).reduce(
                (acc: bigint, pol: any) => acc + numberToMicroSafe(pol.orderedQty),
                0n,
              );
              const remMicro = reqMicro > alreadyOrderedMicro ? reqMicro - alreadyOrderedMicro : 0n;
              if (remMicro <= 0n) return null;
              const catalog = tx.supplierPartCatalog?.findUnique
                ? await tx.supplierPartCatalog.findUnique({
                    where: { supplierId_partId: { supplierId: supplier.id, partId: l.partId } },
                  })
                : null;
              return {
                requisitionLineId: l.id,
                partId: l.partId,
                unitId: l.unitId,
                materialContractId: l.materialContractId || input.materialContractId || null,
                orderedQty: formatMicroToDecimalString(remMicro),
                unitPriceToman: catalog ? num(catalog.baseUnitPriceToman, 0) : 0,
                discountPercent: 0,
                taxPercent: 10,
                expectedDeliveryDate: catalog
                  ? new Date(now.getTime() + Number(catalog.contractLeadTimeDays || 7) * 86400_000).toISOString()
                  : new Date(l.requiredDate).toISOString(),
                notes: l.notes || null,
              };
            }),
        ).then(arr => arr.filter((x): x is NonNullable<typeof x> => Boolean(x)));

  if (rawLines.length === 0) {
    throw new ProcurementError(
      'PROCUREMENT_VALIDATION_ERROR',
      422,
      'هیچ ردیف قابل سفارشی برای صدور سفارش خرید وجود ندارد.',
    );
  }

  let subtotalToman = 0;
  let discountTotalToman = 0;
  let taxTotalToman = 0;
  let grandTotalToman = 0;
  const touchedPrLineIds: string[] = [];
  const touchedPrIds = new Set<string>();
  if (resolvedRequisitionId) touchedPrIds.add(resolvedRequisitionId);

  const linesToCreate: any[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    const orderedMicro = parseDecimalToMicro(line.orderedQty);
    if (orderedMicro <= 0n) {
      throw new ProcurementError('PROCUREMENT_VALIDATION_ERROR', 422, `مقدار سفارش ردیف ${i + 1} باید بزرگ‌تر از صفر باشد.`);
    }

    const part = await tx.part.findUnique({
      where: { id: line.partId },
      select: { id: true, partNumber: true, unitId: true, active: true },
    });
    if (!part) {
      throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, `قطعه ردیف ${i + 1} در کاتالوگ یافت نشد.`);
    }

    let resolvedUnitId = line.unitId || part.unitId;
    let lineContractId = line.materialContractId || input.materialContractId || null;

    if (line.requisitionLineId) {
      const prLine = await tx.purchaseRequisitionLine.findUnique({
        where: { id: line.requisitionLineId },
        include: {
          requisition: { select: { id: true, prNumber: true, status: true } },
          purchaseOrderLines: {
            where: { status: { not: 'CANCELLED' } },
            select: { orderedQty: true },
          },
        },
      });
      if (!prLine) {
        throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, `ردیف درخواست خرید مرجع در سطر ${i + 1} یافت نشد.`);
      }
      if (prLine.partId !== part.id) {
        throw new ProcurementError(
          'PROCUREMENT_PART_MISMATCH',
          400,
          `قطعه سطر ${i + 1} با قطعه ردیف درخواست خرید مطابقت ندارد.`,
        );
      }
      if (!['APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED'].includes(String(prLine.status))) {
        throw new ProcurementError(
          'PROCUREMENT_INVALID_TRANSITION',
          409,
          `ردیف ${prLine.lineNumber} درخواست خرید در وضعیت «${prLine.status}» قابل تبدیل به PO نیست.`,
        );
      }
      const reqMicro = numberToMicroSafe(prLine.requestedQty);
      const alreadyOrderedMicro = (prLine.purchaseOrderLines || []).reduce(
        (acc: bigint, pol: any) => acc + numberToMicroSafe(pol.orderedQty),
        0n,
      );
      if (!input.allowOverOrderPr && alreadyOrderedMicro + orderedMicro > reqMicro) {
        throw new ProcurementError(
          'PROCUREMENT_OVER_ORDER',
          409,
          `مجموع مقدار سفارش‌داده‌شده از مقدار درخواستی ردیف ${prLine.lineNumber} درخواست خرید «${prLine.requisition?.prNumber}» بیشتر می‌شود.`,
        );
      }
      resolvedUnitId = line.unitId || prLine.unitId;
      lineContractId = lineContractId || prLine.materialContractId || null;
      touchedPrLineIds.push(prLine.id);
      touchedPrIds.add(prLine.requisitionId);
      if (!resolvedRequisitionId) resolvedRequisitionId = prLine.requisitionId;
    }

    const amounts = computeLineAmountsExact({
      qtyMicro: orderedMicro,
      unitPriceToman: line.unitPriceToman,
      discountPercent: line.discountPercent ?? 0,
      taxPercent: line.taxPercent ?? 10,
    });
    subtotalToman = round2(subtotalToman + amounts.grossToman);
    discountTotalToman = round2(discountTotalToman + amounts.discountToman);
    taxTotalToman = round2(taxTotalToman + amounts.taxToman);
    grandTotalToman = round2(grandTotalToman + amounts.lineTotalToman);

    const lineExpectedDate = line.expectedDeliveryDate ? new Date(line.expectedDeliveryDate) : defaultExpectedDate;

    linesToCreate.push({
      lineNumber: i + 1,
      requisitionLineId: line.requisitionLineId || null,
      partId: part.id,
      unitId: resolvedUnitId,
      materialContractId: lineContractId,
      orderedQty: formatMicroToFixed6(orderedMicro),
      receivedQty: formatMicroToFixed6(0n),
      invoicedQty: formatMicroToFixed6(0n),
      unitPriceToman: round2(line.unitPriceToman),
      discountPercent: round2(line.discountPercent ?? 0),
      taxPercent: round2(line.taxPercent ?? 10),
      lineTotalToman: amounts.lineTotalToman,
      expectedDeliveryDate: Number.isNaN(lineExpectedDate.getTime()) ? defaultExpectedDate : lineExpectedDate,
      status: 'OPEN',
      notes: line.notes || null,
    });
  }

  const poNumber = await allocateProcurementSequenceInTx(tx, 'PO', now);
  const created = await tx.purchaseOrder.create({
    data: {
      poNumber,
      supplierId: supplier.id,
      requisitionId: resolvedRequisitionId,
      rfqId: input.rfqId || null,
      materialContractId: input.materialContractId || null,
      status: 'ISSUED',
      orderDate: now,
      expectedDeliveryDate: defaultExpectedDate,
      paymentTermsDays: input.paymentTermsDays ?? supplier.paymentTermsDays ?? 30,
      currency: 'TOMAN',
      subtotalToman,
      discountTotalToman,
      taxTotalToman,
      grandTotalToman,
      deliveryAddress: input.deliveryAddress || 'کارخانه کوثر پارس — انبار مرکزی',
      createdByUserId: input.createdByUserId || null,
      createdByName: input.createdByName || 'واحد تدارکات و خرید',
      notes: input.notes || null,
      idempotencyKey: input.idempotencyKey || null,
      lines: { create: linesToCreate },
    },
    include: PO_FULL_INCLUDE,
  });

  // Transition linked PurchaseRequisition & PurchaseRequisitionLines to ORDERED atomically
  if (touchedPrLineIds.length > 0 && tx.purchaseRequisitionLine?.updateMany) {
    await tx.purchaseRequisitionLine.updateMany({
      where: {
        id: { in: touchedPrLineIds },
        status: 'APPROVED',
      },
      data: {
        status: 'ORDERED',
        updatedAt: now,
      },
    });
  }
  for (const prId of touchedPrIds) {
    if (tx.purchaseRequisition?.updateMany) {
      await tx.purchaseRequisition.updateMany({
        where: { id: prId, status: 'APPROVED' },
        data: {
          status: 'ORDERED',
          externalOrderRef: poNumber,
          orderedAt: now,
          orderedByName: input.createdByName || 'واحد تدارکات و خرید',
          updatedAt: now,
        },
      });
    }
  }

  if (tx.auditLog?.create) {
    await tx.auditLog.create({
      data: {
        action: 'PO_CREATE',
        entityName: 'PurchaseOrder',
        entityId: created.id,
        newValues: {
          poNumber,
          supplierCode: supplier.code,
          requisitionId: resolvedRequisitionId,
          rfqId: input.rfqId || null,
          grandTotalToman,
          lineCount: linesToCreate.length,
        },
      },
    });
  }

  return mapPurchaseOrder(created);
}

export async function createPurchaseOrder(rawInput: unknown): Promise<PurchaseOrderDto> {
  const parsed = CreatePurchaseOrderSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ProcurementError(
      'PROCUREMENT_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات سفارش خرید نامعتبر است.',
    );
  }
  const prisma = getDb();
  return runSerializableTx(prisma, tx => createPurchaseOrderInTx(tx, parsed.data));
}

export async function cancelPurchaseOrder(id: string, reason?: string): Promise<PurchaseOrderDto> {
  const prisma = getDb();
  return runSerializableTx(prisma, async tx => {
    const existing = await tx.purchaseOrder.findFirst({
      where: { OR: [{ id }, { poNumber: id }] },
      include: { lines: true },
    });
    if (!existing) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'سفارش خرید یافت نشد.');
    const hasReceived = (existing.lines || []).some((l: any) => numberToMicroSafe(l.receivedQty) > 0n);
    if (hasReceived) {
      throw new ProcurementError(
        'PROCUREMENT_INVALID_TRANSITION',
        409,
        'سفارش خرید دارای رسید انبار ثبت‌شده قابل ابطال نیست؛ ابتدا رسید انبار را ابطال معکوس کنید.',
      );
    }

    await tx.purchaseOrderLine.updateMany({
      where: { purchaseOrderId: existing.id },
      data: { status: 'CANCELLED', updatedAt: new Date() },
    });
    const updated = await tx.purchaseOrder.update({
      where: { id: existing.id },
      data: {
        status: 'CANCELLED',
        notes: reason ? `${existing.notes ? `${existing.notes}\n` : ''}دلیل ابطال: ${reason}` : existing.notes,
      },
      include: PO_FULL_INCLUDE,
    });
    return mapPurchaseOrder(updated);
  });
}

// =========================================================================
// 4. ATOMIC INVENTORY RECEIPT <-> PO RECONCILIATION & REAL SUPPLIER OTIF
// =========================================================================

export interface PoReceiptResolution {
  poId: string;
  poNumber: string;
  supplierId: string;
  poLineId: string;
  requisitionLineId: string | null;
  creditedQtyMicro: bigint;
  creditedWeightKgMicro: bigint | null;
  orderDate: Date;
  expectedDeliveryDate: Date;
}

/**
 * Validates a Goods Receipt line referencing a PurchaseOrderLine inside an active
 * `Serializable` inventory posting transaction (exact BigInt micro-unit arithmetic).
 */
export async function validatePurchaseOrderReceiptLineInTx(
  tx: any,
  args: {
    purchaseOrderLineId?: string | null;
    purchaseOrderId?: string | null;
    poNumber?: string | null;
    part: { id: string; partNumber: string; name?: string; weightNetKg?: unknown; weightGrossKg?: unknown };
    unit: { code: string };
    qty: number;
    weightKg: number;
    allowOverReceipt?: boolean;
    pendingPoCreditedByLineId: Map<string, bigint>;
  },
): Promise<PoReceiptResolution | null> {
  if (!args.purchaseOrderLineId && !args.purchaseOrderId && !args.poNumber) return null;
  if (typeof tx?.purchaseOrderLine?.findFirst !== 'function') return null;

  let poLine: any = null;
  if (args.purchaseOrderLineId) {
    poLine = await tx.purchaseOrderLine.findUnique({
      where: { id: args.purchaseOrderLineId },
      include: {
        purchaseOrder: true,
        part: { include: { unit: true } },
        unit: true,
      },
    });
  } else {
    const po = await tx.purchaseOrder.findFirst({
      where: {
        OR: [
          ...(args.purchaseOrderId ? [{ id: args.purchaseOrderId }] : []),
          ...(args.poNumber ? [{ poNumber: args.poNumber }] : []),
        ],
      },
      include: {
        lines: {
          where: { partId: args.part.id, status: { in: ['OPEN', 'PARTIALLY_RECEIVED'] } },
          orderBy: { lineNumber: 'asc' },
          include: { part: { include: { unit: true } }, unit: true },
        },
      },
    });
    if (po && po.lines?.length > 0) {
      poLine = { ...po.lines[0], purchaseOrder: po };
    }
  }

  if (!poLine || !poLine.purchaseOrder) {
    throw new ProcurementError(
      'PROCUREMENT_NOT_FOUND',
      404,
      'ردیف سفارش خرید مرتبط با رسید انبار یافت نشد.',
    );
  }

  const eligiblePoStatuses = new Set(['ISSUED', 'PARTIALLY_RECEIVED']);
  const eligibleLineStatuses = new Set(['OPEN', 'PARTIALLY_RECEIVED']);
  if (
    !eligiblePoStatuses.has(String(poLine.purchaseOrder.status)) ||
    !eligibleLineStatuses.has(String(poLine.status))
  ) {
    throw new ProcurementError(
      'PROCUREMENT_INVALID_TRANSITION',
      409,
      `امکان ثبت رسید برای سفارش خرید «${poLine.purchaseOrder.poNumber}» ردیف ${poLine.lineNumber} در وضعیت «${poLine.status}» وجود ندارد.`,
    );
  }

  if (poLine.partId !== args.part.id) {
    throw new ProcurementError(
      'PROCUREMENT_PART_MISMATCH',
      400,
      `قطعه رسید (${args.part.partNumber}) با قطعه ردیف ${poLine.lineNumber} سفارش خرید (${poLine.part?.partNumber}) مطابقت ندارد.`,
    );
  }

  const converted = convertQuantityBetweenUnits({
    qtyMicro: numberToMicroSafe(Math.abs(args.qty)),
    weightKgMicro: Math.abs(args.weightKg) > 0.000001 ? numberToMicroSafe(Math.abs(args.weightKg)) : null,
    sourceUnitCode: args.unit.code,
    targetUnitCode: poLine.unit?.code || poLine.part?.unit?.code || 'KG',
    part: poLine.part || args.part,
    prLine: null,
  });

  const orderedMicro = numberToMicroSafe(poLine.orderedQty);
  const alreadyReceivedMicro = numberToMicroSafe(poLine.receivedQty ?? 0);
  const pendingMicro = args.pendingPoCreditedByLineId.get(poLine.id) || 0n;
  const remainingMicro = orderedMicro > alreadyReceivedMicro + pendingMicro ? orderedMicro - alreadyReceivedMicro - pendingMicro : 0n;

  if (!args.allowOverReceipt && converted.creditedQtyMicro > remainingMicro) {
    throw new ProcurementError(
      'PROCUREMENT_OVER_RECEIPT',
      409,
      `مقدار رسید از مانده قابل دریافت ردیف ${poLine.lineNumber} سفارش خرید «${poLine.purchaseOrder.poNumber}» بیشتر است.`,
    );
  }

  args.pendingPoCreditedByLineId.set(poLine.id, pendingMicro + converted.creditedQtyMicro);

  return {
    poId: poLine.purchaseOrder.id,
    poNumber: poLine.purchaseOrder.poNumber,
    supplierId: poLine.purchaseOrder.supplierId,
    poLineId: poLine.id,
    requisitionLineId: poLine.requisitionLineId || null,
    creditedQtyMicro: converted.creditedQtyMicro,
    creditedWeightKgMicro: converted.creditedWeightKgMicro,
    orderDate: new Date(poLine.purchaseOrder.orderDate),
    expectedDeliveryDate: new Date(poLine.expectedDeliveryDate || poLine.purchaseOrder.expectedDeliveryDate),
  };
}

/**
 * Records a PurchaseOrderReceiptLink atomically during Goods Receipt posting and
 * recalculates PurchaseOrderLine.receivedQty, PO status, and real Supplier OTIF & Lead Time.
 */
export async function applyPurchaseOrderReceiptLinkInTx(
  tx: any,
  args: {
    resolution: PoReceiptResolution;
    inventoryDocumentId: string;
    inventoryDocumentLineId: string;
    receiptDate: Date;
    creditedQtyMicroOverride?: bigint;
    creditedWeightKgMicroOverride?: bigint | null;
  },
): Promise<void> {
  if (typeof tx?.purchaseOrderReceiptLink?.create !== 'function') return;

  const qtyMicro = args.creditedQtyMicroOverride ?? args.resolution.creditedQtyMicro;
  const weightMicro =
    args.creditedWeightKgMicroOverride !== undefined
      ? args.creditedWeightKgMicroOverride
      : args.resolution.creditedWeightKgMicro;

  const receiptMs = args.receiptDate.getTime();
  const orderMs = args.resolution.orderDate.getTime();
  const expectedMs = args.resolution.expectedDeliveryDate.getTime();
  // End-of-day grace on expected delivery date so same-day delivery counts as On-Time
  const expectedEndOfDayMs = expectedMs + 86400_000 - 1;
  const receivedOnTime = receiptMs <= expectedEndOfDayMs;
  const actualLeadTimeDays = round2(Math.max(0.5, (receiptMs - orderMs) / 86400_000));

  await tx.purchaseOrderReceiptLink.create({
    data: {
      purchaseOrderId: args.resolution.poId,
      purchaseOrderLineId: args.resolution.poLineId,
      inventoryDocumentId: args.inventoryDocumentId,
      inventoryDocumentLineId: args.inventoryDocumentLineId,
      creditedQty: formatMicroToFixed6(qtyMicro),
      creditedWeightKg: weightMicro !== null ? formatMicroToFixed6(weightMicro) : null,
      receivedAt: args.receiptDate,
      receivedOnTime,
      actualLeadTimeDays,
      isReversed: false,
    },
  });
}

/**
 * Re-aggregates PurchaseOrderLine.receivedQty, PurchaseOrder status, and Supplier OTIF +
 * avgActualLeadTimeDays from active (non-reversed) PurchaseOrderReceiptLink rows inside `tx`.
 */
export async function syncPurchaseOrdersAndSupplierOtifInTx(
  tx: any,
  purchaseOrderIds: string[],
  now: Date = new Date(),
): Promise<void> {
  const uniquePoIds = [...new Set(purchaseOrderIds.filter(Boolean))];
  if (uniquePoIds.length === 0 || typeof tx?.purchaseOrder?.findMany !== 'function') return;

  const touchedSupplierIds = new Set<string>();

  for (const poId of uniquePoIds) {
    const po = await tx.purchaseOrder.findUnique({
      where: { id: poId },
      include: {
        lines: {
          include: {
            receiptLinks: {
              where: { isReversed: false },
              orderBy: { receivedAt: 'desc' },
            },
          },
        },
      },
    });
    if (!po) continue;
    touchedSupplierIds.add(po.supplierId);

    const nextLineStatuses: PurchaseOrderLineStatus[] = [];
    for (const line of po.lines || []) {
      if (line.status === 'CANCELLED') {
        nextLineStatuses.push('CANCELLED');
        continue;
      }
      const orderedMicro = numberToMicroSafe(line.orderedQty);
      const activeLinks = line.receiptLinks || [];
      const sumReceivedMicro = activeLinks.reduce(
        (acc: bigint, rl: any) => acc + numberToMicroSafe(rl.creditedQty),
        0n,
      );
      const latestReceiptAt = activeLinks.length > 0 ? new Date(activeLinks[0].receivedAt) : null;
      const nextLineStatus: PurchaseOrderLineStatus =
        sumReceivedMicro <= 0n
          ? 'OPEN'
          : sumReceivedMicro >= orderedMicro
            ? 'RECEIVED'
            : 'PARTIALLY_RECEIVED';

      nextLineStatuses.push(nextLineStatus);

      await tx.purchaseOrderLine.update({
        where: { id: line.id },
        data: {
          receivedQty: formatMicroToFixed6(sumReceivedMicro),
          actualLastReceiptAt: latestReceiptAt,
          status: nextLineStatus,
          version: { increment: 1 },
          updatedAt: now,
        },
      });
    }

    const activeStatuses = nextLineStatuses.filter(s => s !== 'CANCELLED');
    let nextPoStatus: PurchaseOrderStatus = po.status;
    if (po.status !== 'CANCELLED') {
      if (activeStatuses.length > 0 && activeStatuses.every(s => s === 'RECEIVED' || s === 'CLOSED')) {
        nextPoStatus = po.status === 'CLOSED' ? 'CLOSED' : 'RECEIVED';
      } else if (activeStatuses.some(s => s === 'PARTIALLY_RECEIVED' || s === 'RECEIVED' || s === 'CLOSED')) {
        nextPoStatus = 'PARTIALLY_RECEIVED';
      } else {
        nextPoStatus = 'ISSUED';
      }
    }

    await tx.purchaseOrder.update({
      where: { id: po.id },
      data: {
        status: nextPoStatus,
        version: { increment: 1 },
        updatedAt: now,
      },
    });
  }

  for (const supplierId of touchedSupplierIds) {
    await recalculateSupplierPerformanceInTx(tx, supplierId);
  }
}

export async function reversePurchaseOrderReceiptsForDocumentInTx(
  tx: any,
  inventoryDocumentId: string,
  now: Date = new Date(),
): Promise<void> {
  if (typeof tx?.purchaseOrderReceiptLink?.findMany !== 'function') return;

  const links = await tx.purchaseOrderReceiptLink.findMany({
    where: { inventoryDocumentId, isReversed: false },
    select: { id: true, purchaseOrderId: true },
  });
  if (!links || links.length === 0) return;

  await tx.purchaseOrderReceiptLink.updateMany({
    where: { inventoryDocumentId, isReversed: false },
    data: { isReversed: true, reversedAt: now, updatedAt: now },
  });

  const poIds = links.map((l: any) => l.purchaseOrderId);
  await syncPurchaseOrdersAndSupplierOtifInTx(tx, poIds, now);
}

export async function recalculateSupplierPerformanceInTx(
  tx: any,
  supplierId: string,
): Promise<{ otifScore: number | null; avgActualLeadTimeDays: number | null }> {
  if (typeof tx?.purchaseOrder?.findMany !== 'function' || typeof tx?.supplier?.update !== 'function') {
    return { otifScore: null, avgActualLeadTimeDays: null };
  }

  const pos = await tx.purchaseOrder.findMany({
    where: { supplierId, status: { not: 'CANCELLED' } },
    include: {
      lines: {
        where: { status: { not: 'CANCELLED' } },
        include: {
          receiptLinks: { where: { isReversed: false } },
        },
      },
    },
  });

  let deliveredLines = 0;
  let onTimeLines = 0;
  let inFullLines = 0;
  let totalLeadDays = 0;
  let leadSamples = 0;

  for (const po of pos || []) {
    const orderMs = new Date(po.orderDate).getTime();
    for (const line of po.lines || []) {
      const activeLinks = line.receiptLinks || [];
      const recMicro = numberToMicroSafe(line.receivedQty ?? 0);
      if (recMicro <= 0n && activeLinks.length === 0) continue;

      deliveredLines += 1;
      const ordMicro = numberToMicroSafe(line.orderedQty);
      // In-Full: received >= 98% of ordered (using exact BigInt: rec * 100 >= ord * 98)
      if (recMicro * 100n >= ordMicro * 98n) {
        inFullLines += 1;
      }

      const expectedEndMs = new Date(line.expectedDeliveryDate || po.expectedDeliveryDate).getTime() + 86400_000 - 1;
      const lastReceiptMs =
        activeLinks.length > 0
          ? Math.max(...activeLinks.map((rl: any) => new Date(rl.receivedAt).getTime()))
          : line.actualLastReceiptAt
            ? new Date(line.actualLastReceiptAt).getTime()
            : 0;

      if (lastReceiptMs > 0 && lastReceiptMs <= expectedEndMs) {
        onTimeLines += 1;
      }
      if (lastReceiptMs > 0 && orderMs > 0) {
        totalLeadDays += Math.max(0.5, (lastReceiptMs - orderMs) / 86400_000);
        leadSamples += 1;
      }
    }
  }

  const onTimePct = deliveredLines > 0 ? round1((onTimeLines / deliveredLines) * 100) : null;
  const inFullPct = deliveredLines > 0 ? round1((inFullLines / deliveredLines) * 100) : null;
  const otifScore = onTimePct !== null && inFullPct !== null ? round1((onTimePct * inFullPct) / 100) : null;
  const avgActualLeadTimeDays = leadSamples > 0 ? round1(totalLeadDays / leadSamples) : null;

  await tx.supplier.update({
    where: { id: supplierId },
    data: {
      otifScore,
      avgActualLeadTimeDays,
    },
  });

  return { otifScore, avgActualLeadTimeDays };
}

// =========================================================================
// 5. VENDOR INVOICES & TRUE THREE-WAY MATCH (PO <-> GRN RECEIPT <-> INVOICE)
// =========================================================================

export async function listVendorInvoices(): Promise<VendorInvoiceDto[]> {
  const prisma = getDb();
  const rows = await prisma.vendorInvoice.findMany({
    include: {
      supplier: { select: { id: true, code: true, name: true } },
      purchaseOrder: { select: { id: true, poNumber: true } },
      lines: {
        orderBy: { lineNumber: 'asc' },
        include: {
          part: { select: { id: true, partNumber: true, name: true } },
          purchaseOrderLine: { select: { lineNumber: true } },
        },
      },
      threeWayMatches: {
        include: {
          inventoryDocument: { select: { id: true, documentNumber: true } },
          purchaseOrderLine: {
            select: {
              lineNumber: true,
              purchaseOrder: { select: { poNumber: true } },
              part: { select: { partNumber: true, name: true } },
            },
          },
        },
      },
    },
    orderBy: { invoiceDate: 'desc' },
    take: 250,
  });
  return rows.map(mapVendorInvoice);
}

export async function createVendorInvoiceAndMatch(rawInput: unknown): Promise<VendorInvoiceDto> {
  const parsed = CreateVendorInvoiceSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ProcurementError(
      'PROCUREMENT_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات صورتحساب تامین‌کننده نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();

  return runSerializableTx(prisma, async tx => {
    const po = await tx.purchaseOrder.findUnique({
      where: { id: input.purchaseOrderId },
      include: {
        supplier: true,
        lines: {
          include: {
            part: { select: { id: true, partNumber: true, name: true } },
            receiptLinks: {
              where: { isReversed: false },
              orderBy: { receivedAt: 'desc' },
              include: {
                inventoryDocument: {
                  select: { id: true, documentNumber: true, documentType: true, postingStatus: true, isReversed: true },
                },
              },
            },
          },
        },
      },
    });
    if (!po) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'سفارش خرید مرجع یافت نشد.');
    if (po.supplierId !== input.supplierId) {
      throw new ProcurementError(
        'PROCUREMENT_CONFLICT',
        409,
        'تامین‌کننده صورتحساب با تامین‌کننده سفارش خرید مطابقت ندارد.',
      );
    }

    const dupInv = await tx.vendorInvoice.findUnique({
      where: { supplierId_invoiceNumber: { supplierId: po.supplierId, invoiceNumber: input.invoiceNumber } },
      select: { id: true },
    });
    if (dupInv) {
      throw new ProcurementError(
        'PROCUREMENT_CONFLICT',
        409,
        `صورتحساب شماره «${input.invoiceNumber}» قبلاً برای این تامین‌کننده ثبت شده است.`,
      );
    }

    const now = new Date();
    const invoiceDate = input.invoiceDate ? new Date(input.invoiceDate) : now;
    const dueDate = input.dueDate
      ? new Date(input.dueDate)
      : new Date(invoiceDate.getTime() + Number(po.paymentTermsDays || 30) * 86400_000);

    let subtotalToman = 0;
    let taxTotalToman = 0;
    let grandTotalToman = 0;

    const poLineById = new Map<string, any>((po.lines || []).map((l: any) => [l.id, l]));
    const preparedLines: Array<{
      lineNumber: number;
      poLine: any;
      invoicedQtyMicro: bigint;
      invoicedUnitPriceToman: number;
      discountPercent: number;
      taxPercent: number;
      lineTotalToman: number;
      notes: string | null;
    }> = [];

    for (let i = 0; i < input.lines.length; i++) {
      const row = input.lines[i];
      const poLine = poLineById.get(row.purchaseOrderLineId);
      if (!poLine) {
        throw new ProcurementError(
          'PROCUREMENT_NOT_FOUND',
          404,
          `ردیف سفارش خرید مرتبط با سطر ${i + 1} صورتحساب یافت نشد.`,
        );
      }
      const invQtyMicro = parseDecimalToMicro(row.invoicedQty);
      if (invQtyMicro <= 0n) {
        throw new ProcurementError('PROCUREMENT_VALIDATION_ERROR', 422, `تعداد فاکتور در سطر ${i + 1} باید بزرگ‌تر از صفر باشد.`);
      }
      const amounts = computeLineAmountsExact({
        qtyMicro: invQtyMicro,
        unitPriceToman: row.invoicedUnitPriceToman,
        discountPercent: row.discountPercent ?? 0,
        taxPercent: row.taxPercent ?? 10,
      });
      subtotalToman = round2(subtotalToman + amounts.netBeforeTaxToman);
      taxTotalToman = round2(taxTotalToman + amounts.taxToman);
      grandTotalToman = round2(grandTotalToman + amounts.lineTotalToman);

      preparedLines.push({
        lineNumber: i + 1,
        poLine,
        invoicedQtyMicro: invQtyMicro,
        invoicedUnitPriceToman: round2(row.invoicedUnitPriceToman),
        discountPercent: round2(row.discountPercent ?? 0),
        taxPercent: round2(row.taxPercent ?? 10),
        lineTotalToman: amounts.lineTotalToman,
        notes: row.notes || null,
      });
    }

    const internalVoucherNumber = await allocateProcurementSequenceInTx(tx, 'VINV', now);
    const createdInvoice = await tx.vendorInvoice.create({
      data: {
        internalVoucherNumber,
        invoiceNumber: input.invoiceNumber,
        supplierId: po.supplierId,
        purchaseOrderId: po.id,
        invoiceDate,
        dueDate,
        status: 'DRAFT',
        subtotalToman,
        taxTotalToman,
        grandTotalToman,
        createdByName: input.createdByName || 'حسابداری تدارکات',
        notes: input.notes || null,
        lines: {
          create: preparedLines.map(pl => ({
            lineNumber: pl.lineNumber,
            purchaseOrderLineId: pl.poLine.id,
            partId: pl.poLine.partId,
            invoicedQty: formatMicroToFixed6(pl.invoicedQtyMicro),
            invoicedUnitPriceToman: pl.invoicedUnitPriceToman,
            discountPercent: pl.discountPercent,
            taxPercent: pl.taxPercent,
            lineTotalToman: pl.lineTotalToman,
            notes: pl.notes,
          })),
        },
      },
      include: { lines: { orderBy: { lineNumber: 'asc' } } },
    });

    let allLinesMatched = true;

    for (let i = 0; i < preparedLines.length; i++) {
      const pl = preparedLines[i];
      const createdInvLine = createdInvoice.lines[i];
      const poLine = pl.poLine;

      // Real posted RECEIPT docs linked to this PO line
      const postedReceiptLinks = (poLine.receiptLinks || []).filter(
        (rl: any) =>
          !rl.isReversed &&
          (!rl.inventoryDocument ||
            (rl.inventoryDocument.postingStatus === 'POSTED' && !rl.inventoryDocument.isReversed)),
      );
      const grnReceivedMicro =
        postedReceiptLinks.length > 0
          ? postedReceiptLinks.reduce((acc: bigint, rl: any) => acc + numberToMicroSafe(rl.creditedQty), 0n)
          : numberToMicroSafe(poLine.receivedQty ?? 0);

      const latestReceiptDocId = postedReceiptLinks[0]?.inventoryDocumentId || null;
      const poOrderedMicro = numberToMicroSafe(poLine.orderedQty);
      const prevInvoicedMicro = numberToMicroSafe(poLine.invoicedQty ?? 0);
      const cumulativeInvoicedMicro = prevInvoicedMicro + pl.invoicedQtyMicro;

      const qtyVarianceMicro = cumulativeInvoicedMicro - grnReceivedMicro;
      const absQtyVarianceMicro = qtyVarianceMicro < 0n ? -qtyVarianceMicro : qtyVarianceMicro;
      const allowedQtyTolMicro = (poOrderedMicro * BigInt(Math.round(QTY_TOLERANCE_RATIO * 10_000))) / 10_000n;
      const qtyOk = grnReceivedMicro > 0n && absQtyVarianceMicro <= allowedQtyTolMicro;

      const poUnitPrice = num(poLine.unitPriceToman, 0);
      const priceDiff = pl.invoicedUnitPriceToman - poUnitPrice;
      const priceVariancePct = poUnitPrice > 0 ? round2((priceDiff / poUnitPrice) * 100) : 0;
      const priceOk = poUnitPrice <= 0 || Math.abs(priceDiff) <= poUnitPrice * PRICE_TOLERANCE_RATIO;

      const amountVarianceToman = round2(
        microToNumber(pl.invoicedQtyMicro) * pl.invoicedUnitPriceToman -
          microToNumber(grnReceivedMicro) * poUnitPrice,
      );

      let matchStatus: ThreeWayMatchStatus;
      let matchNote: string;
      if (!qtyOk && !priceOk) {
        matchStatus = 'BOTH_VARIANCE';
        matchNote = `مغایرت همزمان تعداد (رسید ${formatMicroToDecimalString(grnReceivedMicro)} در برابر فاکتور ${formatMicroToDecimalString(cumulativeInvoicedMicro)}) و قیمت (${priceVariancePct}٪)`;
        allLinesMatched = false;
      } else if (!qtyOk) {
        matchStatus = 'QTY_VARIANCE';
        matchNote =
          grnReceivedMicro <= 0n
            ? 'هنوز رسید قطعی انبار (RECEIPT) برای این ردیف سفارش خرید ثبت نشده است.'
            : `مغایرت تعدادی: رسید قطعی ${formatMicroToDecimalString(grnReceivedMicro)} در برابر کل فاکتورشده ${formatMicroToDecimalString(cumulativeInvoicedMicro)}`;
        allLinesMatched = false;
      } else if (!priceOk) {
        matchStatus = 'PRICE_VARIANCE';
        matchNote = `مغایرت قیمتی بیش از ۲٪: نرخ PO=${poUnitPrice.toLocaleString('fa-IR')} در برابر فاکتور=${pl.invoicedUnitPriceToman.toLocaleString('fa-IR')}`;
        allLinesMatched = false;
      } else {
        matchStatus = 'MATCHED';
        matchNote = 'تطبیق سه‌طرفه (PO / رسید قطعی انبار / فاکتور) کامل و تاییدشده';
      }

      await tx.threeWayMatchRecord.create({
        data: {
          purchaseOrderLineId: poLine.id,
          inventoryDocumentId: latestReceiptDocId,
          vendorInvoiceId: createdInvoice.id,
          vendorInvoiceLineId: createdInvLine.id,
          poOrderedQty: formatMicroToFixed6(poOrderedMicro),
          grnReceivedQty: formatMicroToFixed6(grnReceivedMicro),
          invoicedQty: formatMicroToFixed6(cumulativeInvoicedMicro),
          poUnitPriceToman: poUnitPrice,
          invoicedUnitPriceToman: pl.invoicedUnitPriceToman,
          qtyVariance: formatMicroToFixed6(qtyVarianceMicro),
          priceVariancePct,
          amountVarianceToman,
          status: matchStatus,
          note: matchNote,
          matchedByName: input.createdByName || 'حسابداری تدارکات',
        },
      });

      await tx.purchaseOrderLine.update({
        where: { id: poLine.id },
        data: {
          invoicedQty: formatMicroToFixed6(cumulativeInvoicedMicro),
          version: { increment: 1 },
          updatedAt: now,
        },
      });
    }

    const finalInvoiceStatus: VendorInvoiceStatus = allLinesMatched ? 'MATCHED' : 'DISCREPANCY';
    await tx.vendorInvoice.update({
      where: { id: createdInvoice.id },
      data: { status: finalInvoiceStatus },
    });

    if (tx.auditLog?.create) {
      await tx.auditLog.create({
        data: {
          action: 'VENDOR_INVOICE_3WAY_MATCH',
          entityName: 'VendorInvoice',
          entityId: createdInvoice.id,
          newValues: {
            internalVoucherNumber,
            invoiceNumber: input.invoiceNumber,
            poNumber: po.poNumber,
            status: finalInvoiceStatus,
            grandTotalToman,
          },
        },
      });
    }

    const fullInvoice = await tx.vendorInvoice.findUnique({
      where: { id: createdInvoice.id },
      include: {
        supplier: { select: { id: true, code: true, name: true } },
        purchaseOrder: { select: { id: true, poNumber: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: {
            part: { select: { id: true, partNumber: true, name: true } },
            purchaseOrderLine: { select: { lineNumber: true } },
          },
        },
        threeWayMatches: {
          include: {
            inventoryDocument: { select: { id: true, documentNumber: true } },
            purchaseOrderLine: {
              select: {
                lineNumber: true,
                purchaseOrder: { select: { poNumber: true } },
                part: { select: { partNumber: true, name: true } },
              },
            },
          },
        },
      },
    });
    return mapVendorInvoice(fullInvoice);
  });
}

export async function updateVendorInvoicePaymentStatus(
  invoiceId: string,
  payload: {
    status: 'APPROVED_FOR_PAYMENT' | 'PAID' | 'CANCELLED';
    paymentRef?: string;
    overrideReason?: string;
    actorName?: string;
  },
): Promise<VendorInvoiceDto> {
  const prisma = getDb();
  return runSerializableTx(prisma, async tx => {
    const inv = await tx.vendorInvoice.findUnique({
      where: { id: invoiceId },
      include: { threeWayMatches: true, lines: true },
    });
    if (!inv) throw new ProcurementError('PROCUREMENT_NOT_FOUND', 404, 'صورتحساب تامین‌کننده یافت نشد.');

    if (
      (payload.status === 'APPROVED_FOR_PAYMENT' || payload.status === 'PAID') &&
      inv.status === 'DISCREPANCY' &&
      !payload.overrideReason?.trim()
    ) {
      throw new ProcurementError(
        'PROCUREMENT_CONFLICT',
        409,
        'این صورتحساب دارای مغایرت تطبیق سه‌طرفه است؛ برای تایید پرداخت، ثبت علت تایید مدیریتی (overrideReason) الزامی است.',
      );
    }

    if (inv.status === 'DISCREPANCY' && payload.overrideReason?.trim()) {
      await tx.threeWayMatchRecord.updateMany({
        where: { vendorInvoiceId: inv.id, status: { in: ['QTY_VARIANCE', 'PRICE_VARIANCE', 'BOTH_VARIANCE'] } },
        data: {
          status: 'OVERRIDDEN',
          note: `تایید مدیریتی مغایرت توسط ${payload.actorName || 'مدیر مالی'}: ${payload.overrideReason.trim()}`,
        },
      });
    }

    const updated = await tx.vendorInvoice.update({
      where: { id: inv.id },
      data: {
        status: payload.status,
        ...(payload.status === 'PAID' ? { paidAt: new Date(), paymentRef: payload.paymentRef || inv.paymentRef } : {}),
      },
      include: {
        supplier: { select: { id: true, code: true, name: true } },
        purchaseOrder: { select: { id: true, poNumber: true } },
        lines: {
          orderBy: { lineNumber: 'asc' },
          include: {
            part: { select: { id: true, partNumber: true, name: true } },
            purchaseOrderLine: { select: { lineNumber: true } },
          },
        },
        threeWayMatches: {
          include: {
            inventoryDocument: { select: { id: true, documentNumber: true } },
            purchaseOrderLine: {
              select: {
                lineNumber: true,
                purchaseOrder: { select: { poNumber: true } },
                part: { select: { partNumber: true, name: true } },
              },
            },
          },
        },
      },
    });

    // If paid and PO fully received, optionally close PO
    if (payload.status === 'PAID' && updated.purchaseOrderId) {
      const po = await tx.purchaseOrder.findUnique({
        where: { id: updated.purchaseOrderId },
        select: { id: true, status: true },
      });
      if (po?.status === 'RECEIVED') {
        await tx.purchaseOrder.update({ where: { id: po.id }, data: { status: 'CLOSED' } });
      }
    }

    return mapVendorInvoice(updated);
  });
}

// =========================================================================
// 6. REAL SUPPLIER OTIF SCORECARDS & FULL OVERVIEW DASHBOARD
// =========================================================================

export async function getRealSupplierScorecards(): Promise<SupplierScorecardDto[]> {
  const prisma = getDb();
  const [suppliers, pos] = await Promise.all([
    prisma.supplier.findMany({ orderBy: { name: 'asc' }, take: 500 }),
    prisma.purchaseOrder.findMany({
      where: { status: { not: 'CANCELLED' } },
      include: {
        vendorInvoices: { select: { status: true, grandTotalToman: true } },
        lines: {
          where: { status: { not: 'CANCELLED' } },
          include: {
            receiptLinks: { where: { isReversed: false } },
          },
        },
      },
      take: 1000,
    }),
  ]);

  const posBySupplier = new Map<string, any[]>();
  for (const po of pos || []) {
    const arr = posBySupplier.get(po.supplierId) || [];
    arr.push(po);
    posBySupplier.set(po.supplierId, arr);
  }

  return (suppliers || []).map((sup: any) => {
    const supPos = posBySupplier.get(sup.id) || [];
    let deliveredLines = 0;
    let onTimeLines = 0;
    let inFullLines = 0;
    let promisedSum = 0;
    let promisedCount = 0;
    let actualSum = 0;
    let actualCount = 0;
    let unpaidCommitmentsToman = 0;
    const linkedParts = new Set<string>();

    for (const po of supPos) {
      const orderMs = new Date(po.orderDate).getTime();
      const invs = (po.vendorInvoices || []).filter((i: any) => i.status !== 'CANCELLED');
      const isPaid = invs.length > 0 && invs.every((i: any) => i.status === 'PAID');
      if (!isPaid) {
        unpaidCommitmentsToman += num(po.grandTotalToman, 0);
      }

      for (const line of po.lines || []) {
        if (line.partId) linkedParts.add(line.partId);
        const expMs = new Date(line.expectedDeliveryDate || po.expectedDeliveryDate).getTime();
        promisedSum += Math.max(1, (expMs - orderMs) / 86400_000);
        promisedCount += 1;

        const recMicro = numberToMicroSafe(line.receivedQty ?? 0);
        const activeLinks = line.receiptLinks || [];
        if (recMicro <= 0n && activeLinks.length === 0) continue;

        deliveredLines += 1;
        const ordMicro = numberToMicroSafe(line.orderedQty);
        if (recMicro * 100n >= ordMicro * 98n) inFullLines += 1;

        const lastReceiptMs =
          activeLinks.length > 0
            ? Math.max(...activeLinks.map((rl: any) => new Date(rl.receivedAt).getTime()))
            : line.actualLastReceiptAt
              ? new Date(line.actualLastReceiptAt).getTime()
              : 0;
        if (lastReceiptMs > 0 && lastReceiptMs <= expMs + 86400_000 - 1) {
          onTimeLines += 1;
        }
        if (lastReceiptMs > 0) {
          actualSum += Math.max(0.5, (lastReceiptMs - orderMs) / 86400_000);
          actualCount += 1;
        }
      }
    }

    const onTimePct = deliveredLines > 0 ? round1((onTimeLines / deliveredLines) * 100) : null;
    const inFullPct = deliveredLines > 0 ? round1((inFullLines / deliveredLines) * 100) : null;
    const otifPct = onTimePct !== null && inFullPct !== null ? round1((onTimePct * inFullPct) / 100) : null;
    const promisedLeadTimeDays = promisedCount > 0 ? round1(promisedSum / promisedCount) : 0;
    const actualLeadTimeDays = actualCount > 0 ? round1(actualSum / actualCount) : null;

    return {
      supplierId: sup.id,
      supplierCode: sup.code,
      supplierName: sup.name,
      category: sup.category as SupplierCategory,
      status: sup.status as SupplierStatus,
      qualityScore: round2(num(sup.qualityScore, 100)),
      totalPos: supPos.length,
      deliveredPoLines: deliveredLines,
      onTimePct,
      inFullPct,
      otifPct,
      promisedLeadTimeDays,
      actualLeadTimeDays,
      leadTimeDriftDays: actualLeadTimeDays !== null ? round1(actualLeadTimeDays - promisedLeadTimeDays) : null,
      linkedPartIds: Array.from(linkedParts),
      unpaidCommitmentsToman: round2(unpaidCommitmentsToman),
    };
  });
}

export async function applySupplierLeadTimeToMrpParts(args: {
  supplierId?: string;
  supplierCode?: string;
  actualLeadTimeDays: number;
  partIds?: string[];
}): Promise<{
  supplierCode: string;
  appliedLeadTimeDays: number;
  updatedPartsCount: number;
  appliedAt: string;
}> {
  const prisma = getDb();
  const safeDays = Math.max(1, Math.min(180, Math.round(args.actualLeadTimeDays)));

  let targetPartIds = Array.isArray(args.partIds) ? args.partIds.filter(Boolean) : [];
  let resolvedCode = args.supplierCode || '';

  if (args.supplierId || args.supplierCode) {
    const sup = await prisma.supplier.findFirst({
      where: {
        OR: [
          ...(args.supplierId ? [{ id: args.supplierId }] : []),
          ...(args.supplierCode ? [{ code: args.supplierCode }] : []),
        ],
      },
      include: {
        partCatalogs: { select: { partId: true } },
        purchaseOrders: { select: { lines: { select: { partId: true } } } },
      },
    });
    if (sup) {
      resolvedCode = sup.code;
      if (targetPartIds.length === 0) {
        const set = new Set<string>();
        for (const c of sup.partCatalogs || []) set.add(c.partId);
        for (const po of sup.purchaseOrders || []) {
          for (const l of po.lines || []) set.add(l.partId);
        }
        targetPartIds = Array.from(set);
      }
      await prisma.supplier.update({
        where: { id: sup.id },
        data: { avgActualLeadTimeDays: safeDays },
      });
    }
  }

  let updatedPartsCount = 0;
  if (targetPartIds.length > 0) {
    const res = await prisma.part.updateMany({
      where: { id: { in: targetPartIds } },
      data: { leadTimeDays: safeDays },
    });
    updatedPartsCount = res.count || 0;
  }

  return {
    supplierCode: resolvedCode || 'SUP',
    appliedLeadTimeDays: safeDays,
    updatedPartsCount,
    appliedAt: new Date().toISOString(),
  };
}

export async function getProcurementOverview(): Promise<ProcurementOverviewDto> {
  const prisma = getDb();
  const [suppliers, catalogs, rfqs, purchaseOrders, vendorInvoices, scorecards, openPrRows] =
    await Promise.all([
      listSuppliers(),
      listSupplierPartCatalog(),
      listRfqs(),
      listPurchaseOrders(),
      listVendorInvoices(),
      getRealSupplierScorecards(),
      prisma.purchaseRequisition.findMany({
        where: { status: { in: ['APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED'] } },
        include: {
          lines: {
            orderBy: { lineNumber: 'asc' },
            include: {
              part: { select: { id: true, partNumber: true, name: true } },
              unit: { select: { id: true, code: true } },
              materialContract: { select: { id: true, contractNumber: true } },
              purchaseOrderLines: {
                where: { status: { not: 'CANCELLED' } },
                select: { orderedQty: true },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);

  const eligiblePrs = (openPrRows || []).map((pr: any) => ({
    id: pr.id,
    prNumber: pr.prNumber,
    status: String(pr.status),
    createdAtJalali: formatJalaliDate(pr.createdAt),
    lines: (pr.lines || []).map((l: any) => {
      const reqMicro = numberToMicroSafe(l.requestedQty);
      const ordMicro = (l.purchaseOrderLines || []).reduce(
        (acc: bigint, pol: any) => acc + numberToMicroSafe(pol.orderedQty),
        0n,
      );
      const remMicro = reqMicro > ordMicro ? reqMicro - ordMicro : 0n;
      const recMicro = numberToMicroSafe(l.receivedQty ?? 0);
      return {
        id: l.id,
        lineNumber: Number(l.lineNumber),
        partId: l.partId,
        partNumber: l.part?.partNumber || '',
        partName: l.part?.name || '',
        unitId: l.unitId,
        unitCode: l.unit?.code || 'KG',
        requestedQty: formatMicroToDecimalString(reqMicro),
        requestedQtyNumber: microToNumber(reqMicro),
        orderedQtyNumber: microToNumber(ordMicro),
        remainingToOrderNumber: microToNumber(remMicro),
        receivedQtyNumber: microToNumber(recMicro),
        requiredDate: new Date(l.requiredDate).toISOString(),
        requiredDateJalali: formatJalaliDate(l.requiredDate),
        materialContractId: l.materialContractId || null,
        contractNumber: l.materialContract?.contractNumber || null,
        status: String(l.status),
      };
    }),
  }));

  const otifSamples = scorecards.map(s => s.otifPct).filter((v): v is number => v !== null);
  const avgSupplierOtifPct =
    otifSamples.length > 0 ? round1(otifSamples.reduce((a, b) => a + b, 0) / otifSamples.length) : null;

  const unpaidCommitmentsToman = round2(
    purchaseOrders
      .filter(po => po.status !== 'CANCELLED' && po.paymentStatus !== 'PAID')
      .reduce((s, po) => s + po.grandTotalToman, 0),
  );

  return {
    kpis: {
      activeSuppliersCount: suppliers.filter(s => s.status === 'ACTIVE').length,
      openPrsCount: eligiblePrs.length,
      openRfqsCount: rfqs.filter(r => r.status !== 'AWARDED' && r.status !== 'CANCELLED').length,
      openPosCount: purchaseOrders.filter(p => p.status !== 'CLOSED' && p.status !== 'CANCELLED').length,
      pendingInvoicesCount: vendorInvoices.filter(i => i.status !== 'PAID' && i.status !== 'CANCELLED').length,
      discrepancyMatchesCount: vendorInvoices.filter(i => i.status === 'DISCREPANCY').length,
      unpaidCommitmentsToman,
      avgSupplierOtifPct,
    },
    suppliers,
    catalogs,
    rfqs,
    purchaseOrders,
    vendorInvoices,
    scorecards,
    eligiblePrs,
  };
}
