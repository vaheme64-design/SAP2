import {
  PrEffectiveQualityStatus,
  PrLineReceiptBreakdown,
  PrReceiptLinkEffectiveBreakdown,
  PurchaseRequisitionLineStatus,
  PurchaseRequisitionStatus,
} from '../../types/mrp';

// =========================================================================
// Exact Decimal(18,6) Micro-Unit Arithmetic (Zero Floating-Point Drift)
// =========================================================================

export const MICRO_SCALE = 1_000_000n;
export const MICRO_DECIMALS = 6;
export const MAX_DECIMAL_18_6_MICRO = 999_999_999_999_999_999n;

export type PurchaseRequisitionErrorCode =
  | 'PR_VALIDATION_ERROR'
  | 'PR_FORBIDDEN'
  | 'PR_NOT_FOUND'
  | 'PR_PHYSICAL_DELETE_FORBIDDEN'
  | 'PR_PART_NOT_FOUND'
  | 'PR_PART_INACTIVE'
  | 'PR_UNIT_NOT_FOUND'
  | 'PR_UNIT_INACTIVE'
  | 'PR_UNIT_MISMATCH'
  | 'PR_CONTRACT_NOT_FOUND'
  | 'PR_CONTRACT_INACTIVE'
  | 'PR_CONTRACT_MISMATCH'
  | 'PR_INVALID_ACTOR_USER'
  | 'PR_INVALID_STATUS_TRANSITION'
  | 'PR_LOCKED_FOR_MODIFICATION'
  | 'PR_CANCEL_HAS_RECEIPTS'
  | 'PR_OVER_RECEIPT_FORBIDDEN'
  | 'PR_RETURN_EXCEEDS_RECEIPT'
  | 'PR_RECEIPT_LINK_NOT_FOUND'
  | 'PR_VERSION_CONFLICT'
  | 'IDEMPOTENCY_PAYLOAD_MISMATCH'
  | 'PR_CONCURRENCY_CONFLICT'
  | 'PR_DATABASE_UNAVAILABLE';

export class PurchaseRequisitionError extends Error {
  public readonly code: PurchaseRequisitionErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: PurchaseRequisitionErrorCode,
    statusCode: number,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'PurchaseRequisitionError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export function parseDecimalToMicro(value: unknown): bigint {
  if (value === null || value === undefined) {
    throw new PurchaseRequisitionError('PR_VALIDATION_ERROR', 400, 'مقدار عددی نامعتبر یا خالی است.');
  }
  const raw =
    typeof value === 'object' && value !== null && 'toString' in value
      ? String((value as { toString: () => string }).toString()).trim()
      : String(value).trim();

  if (!raw) {
    throw new PurchaseRequisitionError('PR_VALIDATION_ERROR', 400, 'مقدار عددی نباید خالی باشد.');
  }

  const match = raw.match(/^([+-])?(\d+)(?:\.(\d+))?$/);
  if (!match) {
    throw new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      'فرمت عدد اعشاری نامعتبر است (حداکثر ۶ رقم اعشار مجاز است).'
    );
  }

  const sign = match[1] === '-' ? -1n : 1n;
  const intPartStr = match[2];
  const fracPartRaw = match[3] || '';
  const fracTrimmed = fracPartRaw.replace(/0+$/, '');
  if (fracTrimmed.length > MICRO_DECIMALS) {
    throw new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      'دقت اعشاری مقدار نمی‌تواند بیش از ۶ رقم اعشار (DECIMAL(18,6)) باشد.'
    );
  }

  const fracPadded = fracTrimmed.padEnd(MICRO_DECIMALS, '0');
  const total = sign * (BigInt(intPartStr) * MICRO_SCALE + BigInt(fracPadded));

  if (total > MAX_DECIMAL_18_6_MICRO || total < -MAX_DECIMAL_18_6_MICRO) {
    throw new PurchaseRequisitionError(
      'PR_VALIDATION_ERROR',
      400,
      'مقدار خارج از محدوده مجاز DECIMAL(18,6) است.'
    );
  }

  return total;
}

export function parseDecimalNullableToMicro(value: unknown): bigint | null {
  if (value === null || value === undefined || value === '') return null;
  return parseDecimalToMicro(value);
}

/** Round-safe parse for floating-point numbers from external callers (clamps to 6 decimals). */
export function numberToMicroSafe(value: unknown): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new PurchaseRequisitionError('PR_VALIDATION_ERROR', 400, 'مقدار عددی نامعتبر است.');
    }
    const fixed = value.toFixed(MICRO_DECIMALS);
    return parseDecimalToMicro(fixed);
  }
  const str =
    typeof value === 'object' && value !== null && 'toString' in value
      ? String((value as { toString: () => string }).toString()).trim()
      : String(value).trim();
  if (/^[+-]?\d+(\.\d{1,6})?$/.test(str)) {
    return parseDecimalToMicro(str);
  }
  const num = Number(str);
  if (!Number.isFinite(num)) {
    throw new PurchaseRequisitionError('PR_VALIDATION_ERROR', 400, 'مقدار عددی نامعتبر است.');
  }
  return parseDecimalToMicro(num.toFixed(MICRO_DECIMALS));
}

export function formatMicroToDecimalString(micro: bigint): string {
  const negative = micro < 0n;
  const abs = negative ? -micro : micro;
  const intPart = abs / MICRO_SCALE;
  const fracPart = abs % MICRO_SCALE;
  const prefix = negative ? '-' : '';
  if (fracPart === 0n) {
    return `${prefix}${intPart.toString()}`;
  }
  const fracStr = fracPart.toString().padStart(MICRO_DECIMALS, '0').replace(/0+$/, '');
  return `${prefix}${intPart.toString()}.${fracStr}`;
}

export function formatMicroToFixed6(micro: bigint): string {
  const negative = micro < 0n;
  const abs = negative ? -micro : micro;
  const intPart = abs / MICRO_SCALE;
  const fracPart = abs % MICRO_SCALE;
  const prefix = negative ? '-' : '';
  return `${prefix}${intPart.toString()}.${fracPart.toString().padStart(MICRO_DECIMALS, '0')}`;
}

export function microToNumber(micro: bigint): number {
  return Number(formatMicroToDecimalString(micro));
}

export function normalizeDecimalNullable(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return formatMicroToDecimalString(parseDecimalToMicro(value));
}

function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new PurchaseRequisitionError('PR_VALIDATION_ERROR', 400, 'مخرج تبدیل واحد باید بزرگ‌تر از صفر باشد.');
  }
  if (numerator <= 0n) return 0n;
  return (numerator + denominator / 2n) / denominator;
}

// =========================================================================
// Unit Normalization & Exact Conversion (KG <-> PCS / TON <-> KG)
// =========================================================================

export type CanonicalPrUnit = 'KG' | 'PCS' | 'TON' | 'M' | 'L' | 'OTHER';

export function normalizeCanonicalUnitCode(raw: unknown): CanonicalPrUnit {
  const code = String(raw || '').trim().toUpperCase();
  if (!code) return 'OTHER';
  if (code === 'KG' || code === 'KGS' || code === 'KILOGRAM' || code === 'KILOGRAMS' || code === 'کیلوگرم') {
    return 'KG';
  }
  if (
    code === 'PCS' ||
    code === 'PC' ||
    code === 'PIECE' ||
    code === 'PIECES' ||
    code === 'EA' ||
    code === 'UNIT' ||
    code === 'NOS' ||
    code === 'NO' ||
    code === 'عدد'
  ) {
    return 'PCS';
  }
  if (code === 'TON' || code === 'TONS' || code === 'MT' || code === 'TONNE' || code === 'تن') {
    return 'TON';
  }
  if (code === 'M' || code === 'METER' || code === 'METRE' || code === 'متر') {
    return 'M';
  }
  if (code === 'L' || code === 'LITER' || code === 'LITRE' || code === 'لیتر') {
    return 'L';
  }
  return 'OTHER';
}

export interface PrUnitConversionResult {
  creditedQtyMicro: bigint;
  creditedWeightKgMicro: bigint | null;
}

export function convertQuantityBetweenUnits(args: {
  qtyMicro: bigint;
  weightKgMicro: bigint | null;
  sourceUnitCode: string;
  targetUnitCode: string;
  part?: {
    partNumber?: string | null;
    name?: string | null;
    weightNetKg?: unknown;
    weightGrossKg?: unknown;
    unit?: { code?: string | null } | null;
  } | null;
  prLine?: {
    requestedQty?: unknown;
    requestedWeightKg?: unknown;
  } | null;
}): PrUnitConversionResult {
  if (args.qtyMicro <= 0n) {
    throw new PurchaseRequisitionError('PR_VALIDATION_ERROR', 400, 'مقدار رسید/برگشت برای تطبیق درخواست خرید باید بزرگ‌تر از صفر باشد.');
  }

  const srcRaw = String(args.sourceUnitCode || '').trim().toUpperCase();
  const dstRaw = String(args.targetUnitCode || '').trim().toUpperCase();
  const srcCanon = normalizeCanonicalUnitCode(srcRaw);
  const dstCanon = normalizeCanonicalUnitCode(dstRaw);

  const partWeightNetMicro =
    args.part?.weightNetKg !== null && args.part?.weightNetKg !== undefined
      ? numberToMicroSafe(args.part.weightNetKg)
      : 0n;
  const partWeightGrossMicro =
    args.part?.weightGrossKg !== null && args.part?.weightGrossKg !== undefined
      ? numberToMicroSafe(args.part.weightGrossKg)
      : 0n;
  const unitWeightFromPartMicro = partWeightNetMicro > 0n ? partWeightNetMicro : partWeightGrossMicro;

  const prReqMicro =
    args.prLine?.requestedQty !== null && args.prLine?.requestedQty !== undefined
      ? numberToMicroSafe(args.prLine.requestedQty)
      : 0n;
  const prReqWeightMicro =
    args.prLine?.requestedWeightKg !== null && args.prLine?.requestedWeightKg !== undefined
      ? numberToMicroSafe(args.prLine.requestedWeightKg)
      : 0n;

  // Compute weight per 1 PCS in micro-kg (as exact numerator/denominator ratio when possible)
  const resolvePieceWeightRatio = (): { numKgMicro: bigint; denPcsMicro: bigint } | null => {
    if (unitWeightFromPartMicro > 0n) {
      return { numKgMicro: unitWeightFromPartMicro, denPcsMicro: MICRO_SCALE };
    }
    if (dstCanon === 'PCS' && prReqMicro > 0n && prReqWeightMicro > 0n) {
      return { numKgMicro: prReqWeightMicro, denPcsMicro: prReqMicro };
    }
    if (srcCanon === 'PCS' && prReqMicro > 0n && prReqWeightMicro > 0n) {
      return { numKgMicro: prReqWeightMicro, denPcsMicro: prReqMicro };
    }
    return null;
  };

  // Same canonical unit (or identical non-standard code)
  if ((srcCanon !== 'OTHER' && srcCanon === dstCanon) || (srcRaw && dstRaw && srcRaw === dstRaw)) {
    let resolvedWeightKg = args.weightKgMicro && args.weightKgMicro > 0n ? args.weightKgMicro : null;
    if (resolvedWeightKg === null) {
      if (dstCanon === 'KG') {
        resolvedWeightKg = args.qtyMicro;
      } else if (dstCanon === 'TON') {
        resolvedWeightKg = args.qtyMicro * 1000n;
      } else if (dstCanon === 'PCS') {
        const ratio = resolvePieceWeightRatio();
        if (ratio) {
          resolvedWeightKg = divRoundHalfUp(args.qtyMicro * ratio.numKgMicro, ratio.denPcsMicro);
        }
      }
    }
    return {
      creditedQtyMicro: args.qtyMicro,
      creditedWeightKgMicro: resolvedWeightKg,
    };
  }

  // TON <-> KG
  if (srcCanon === 'TON' && dstCanon === 'KG') {
    const kg = args.weightKgMicro && args.weightKgMicro > 0n ? args.weightKgMicro : args.qtyMicro * 1000n;
    return { creditedQtyMicro: kg, creditedWeightKgMicro: kg };
  }
  if (srcCanon === 'KG' && dstCanon === 'TON') {
    const ton = divRoundHalfUp(args.qtyMicro, 1000n);
    return { creditedQtyMicro: ton, creditedWeightKgMicro: args.weightKgMicro && args.weightKgMicro > 0n ? args.weightKgMicro : args.qtyMicro };
  }

  // PCS -> KG
  if (srcCanon === 'PCS' && dstCanon === 'KG') {
    if (args.weightKgMicro && args.weightKgMicro > 0n) {
      return {
        creditedQtyMicro: args.weightKgMicro,
        creditedWeightKgMicro: args.weightKgMicro,
      };
    }
    const ratio = resolvePieceWeightRatio();
    if (ratio) {
      const kgMicro = divRoundHalfUp(args.qtyMicro * ratio.numKgMicro, ratio.denPcsMicro);
      if (kgMicro > 0n) {
        return {
          creditedQtyMicro: kgMicro,
          creditedWeightKgMicro: kgMicro,
        };
      }
    }
    throw new PurchaseRequisitionError(
      'PR_UNIT_MISMATCH',
      400,
      `عدم تطابق واحد سنجش: ردیف درخواست خرید بر حسب «${args.targetUnitCode}» است اما رسید بر حسب «${args.sourceUnitCode}» بدون وزن معتبر یا وزن واحد قطعه ثبت شده است.`
    );
  }

  // KG -> PCS
  if (srcCanon === 'KG' && dstCanon === 'PCS') {
    const ratio = resolvePieceWeightRatio();
    if (!ratio || ratio.numKgMicro <= 0n || ratio.denPcsMicro <= 0n) {
      throw new PurchaseRequisitionError(
        'PR_UNIT_MISMATCH',
        400,
        `عدم تطابق واحد سنجش: تبدیل رسید کیلویی (${args.sourceUnitCode}) به واحد تعدادی درخواست خرید (${args.targetUnitCode}) بدون وزن استاندارد قطعه (weightNetKg/weightGrossKg) یا requestedWeightKg مجاز نیست.`
      );
    }
    const kgInputMicro = args.weightKgMicro && args.weightKgMicro > 0n ? args.weightKgMicro : args.qtyMicro;
    const pcsMicro = divRoundHalfUp(kgInputMicro * ratio.denPcsMicro, ratio.numKgMicro);
    if (pcsMicro <= 0n) {
      throw new PurchaseRequisitionError(
        'PR_UNIT_MISMATCH',
        400,
        'مقدار عددی معادل پس از تبدیل واحد به تعداد کمتر یا مساوی صفر است.'
      );
    }
    return {
      creditedQtyMicro: pcsMicro,
      creditedWeightKgMicro: kgInputMicro,
    };
  }

  throw new PurchaseRequisitionError(
    'PR_UNIT_MISMATCH',
    400,
    `عدم تطابق واحد سنجش بین سند انبار (${args.sourceUnitCode || 'نامشخص'}) و ردیف درخواست خرید (${args.targetUnitCode || 'نامشخص'}).`
  );
}

// =========================================================================
// PR Line & Header Status State Machine
// =========================================================================

export function computePrLineStatusFromReceipts(args: {
  currentStatus: PurchaseRequisitionLineStatus;
  requestedQty: string | number | bigint;
  receivedQty: string | number | bigint;
  acceptedQty?: string | number | bigint;
  hasExternalOrder?: boolean;
}): PurchaseRequisitionLineStatus {
  if (args.currentStatus === 'CANCELLED') {
    return 'CANCELLED';
  }
  const reqMicro =
    typeof args.requestedQty === 'bigint' ? args.requestedQty : parseDecimalToMicro(args.requestedQty);
  const recMicro =
    typeof args.receivedQty === 'bigint' ? args.receivedQty : parseDecimalToMicro(args.receivedQty);
  const accMicro =
    args.acceptedQty === undefined
      ? recMicro
      : typeof args.acceptedQty === 'bigint'
      ? args.acceptedQty
      : parseDecimalToMicro(args.acceptedQty);

  if (recMicro <= 0n) {
    if (args.currentStatus === 'OPEN') return 'OPEN';
    return args.hasExternalOrder ||
      args.currentStatus === 'ORDERED' ||
      args.currentStatus === 'PARTIALLY_RECEIVED' ||
      args.currentStatus === 'CLOSED'
      ? 'ORDERED'
      : 'APPROVED';
  }
  // Auto-close ONLY when accepted (QC-released / unrestricted) quantity >= requested quantity.
  // 100% quarantined/blocked receipts stay PARTIALLY_RECEIVED until QC release (321).
  if (accMicro >= reqMicro) {
    return 'CLOSED';
  }
  return 'PARTIALLY_RECEIVED';
}

export function derivePrHeaderStatusFromLines(
  lineStatuses: readonly PurchaseRequisitionLineStatus[]
): PurchaseRequisitionStatus {
  if (lineStatuses.length === 0) return 'OPEN';
  if (lineStatuses.every(s => s === 'CANCELLED')) return 'CANCELLED';
  const active = lineStatuses.filter(s => s !== 'CANCELLED');
  if (active.every(s => s === 'CLOSED')) return 'CLOSED';
  if (active.some(s => s === 'PARTIALLY_RECEIVED' || s === 'CLOSED')) {
    return 'PARTIALLY_RECEIVED';
  }
  if (active.every(s => s === 'ORDERED')) return 'ORDERED';
  if (active.some(s => s === 'ORDERED') && !active.some(s => s === 'OPEN')) return 'ORDERED';
  if (active.every(s => s === 'APPROVED')) return 'APPROVED';
  return 'OPEN';
}

// =========================================================================
// Live Tracking Context & Quality / Scrap / Return Reconciliation
// =========================================================================

export function buildPrTargetBucketKey(target: {
  physicalCoilId?: string | null;
  materialLotId?: string | null;
  partId: string;
}): string {
  if (target.physicalCoilId) return `COIL:${target.physicalCoilId}`;
  if (target.materialLotId) return `LOT:${target.materialLotId}`;
  return `UNTRACKED:${target.partId}`;
}

export function parseLinkTagFromText(text: unknown, prefix: 'PR_LINK' | 'DOC_LINE'): string | null {
  if (typeof text !== 'string' || !text) return null;
  const re = new RegExp(`\\[${prefix}:([^\\]]+)\\]`);
  const m = text.match(re);
  return m?.[1]?.trim() || null;
}

export interface TrackingBucketState {
  sbAvailableMicro: bigint;
  sbQuarantineMicro: bigint;
  sbBlockedMicro: bigint;
  sbRejectedMicro: bigint;
  scrapMicro: bigint;
  returnMicro: bigint;
  openRejectedMicro: bigint;
  hasAnyStockBalance: boolean;
}

export interface LinkCorrelationEvent {
  id: string;
  qtyMicro: bigint;
  linkIdHint: string | null;
  docLineIdHint: string | null;
  bucketKey: string;
  unitCode: string;
  rawQtyMicro: bigint;
  rawWeightKgMicro: bigint | null;
}

export interface PrTrackingContext {
  scrapWarehouseIds: Set<string>;
  /** Raw stock balance rows (excluding SCRAP warehouses) keyed by bucket */
  stockByBucket: Map<
    string,
    Array<{
      partId: string;
      physicalCoilId: string | null;
      materialLotId: string | null;
      qualityStatus: string;
      qtyMicro: bigint;
      weightKgMicro: bigint;
    }>
  >;
  /** Negative non-reversed scrap transactions in non-SCRAP warehouses */
  scrapEvents: LinkCorrelationEvent[];
  /** Negative non-reversed supplier return transactions in non-SCRAP warehouses */
  returnEvents: LinkCorrelationEvent[];
  /** Open/non-closed REJECTED quantities from QualityInspection / QualityNonconformance */
  openRejectedEvents: Array<{
    bucketKey: string;
    partId: string;
    unitCode: string;
    qtyMicro: bigint;
    weightKgMicro: bigint | null;
  }>;
}

export function createEmptyTrackingContext(): PrTrackingContext {
  return {
    scrapWarehouseIds: new Set<string>(),
    stockByBucket: new Map(),
    scrapEvents: [],
    returnEvents: [],
    openRejectedEvents: [],
  };
}

function addToBucketMap<T>(map: Map<string, T[]>, key: string, item: T): void {
  const arr = map.get(key);
  if (arr) {
    arr.push(item);
  } else {
    map.set(key, [item]);
  }
}

export async function loadPrTrackingContextInTx(
  tx: any,
  scope: {
    partIds?: string[];
    physicalCoilIds?: string[];
    materialLotIds?: string[];
  }
): Promise<PrTrackingContext> {
  const ctx = createEmptyTrackingContext();
  const partIds = [...new Set((scope.partIds || []).filter(Boolean))];
  const coilIds = [...new Set((scope.physicalCoilIds || []).filter(Boolean))];
  const lotIds = [...new Set((scope.materialLotIds || []).filter(Boolean))];

  if (partIds.length === 0 && coilIds.length === 0 && lotIds.length === 0) {
    return ctx;
  }

  // 1. Identify SCRAP warehouses so WH-SCRAP is strictly excluded from stock & adjustments
  if (typeof tx?.warehouse?.findMany === 'function') {
    const warehouses = await tx.warehouse.findMany({
      select: { id: true, code: true, type: true },
    });
    for (const wh of warehouses || []) {
      if (String(wh.type || '').toUpperCase() === 'SCRAP' || String(wh.code || '').toUpperCase() === 'WH-SCRAP') {
        ctx.scrapWarehouseIds.add(wh.id);
      }
    }
  }

  const orTargets: any[] = [];
  if (partIds.length > 0) orTargets.push({ partId: { in: partIds } });
  if (coilIds.length > 0) orTargets.push({ physicalCoilId: { in: coilIds } });
  if (lotIds.length > 0) orTargets.push({ materialLotId: { in: lotIds } });

  const whereScope = orTargets.length === 1 ? orTargets[0] : { OR: orTargets };

  // 2. Load StockBalance rows (excluding SCRAP warehouses)
  if (typeof tx?.stockBalance?.findMany === 'function') {
    const balances = await tx.stockBalance.findMany({
      where: {
        ...whereScope,
        ...(ctx.scrapWarehouseIds.size > 0 ? { warehouseId: { notIn: [...ctx.scrapWarehouseIds] } } : {}),
      },
      include: {
        warehouse: { select: { id: true, code: true, type: true } },
      },
    });
    for (const sb of balances || []) {
      const whType = String(sb.warehouse?.type || '').toUpperCase();
      const whCode = String(sb.warehouse?.code || '').toUpperCase();
      if (whType === 'SCRAP' || whCode === 'WH-SCRAP' || ctx.scrapWarehouseIds.has(sb.warehouseId)) {
        continue;
      }
      const qtyMicro = numberToMicroSafe(sb.quantityOnHand ?? 0);
      const weightKgMicro = numberToMicroSafe(sb.weightKgOnHand ?? 0);
      if (qtyMicro <= 0n && weightKgMicro <= 0n) continue;
      const bucketKey = buildPrTargetBucketKey({
        partId: sb.partId,
        physicalCoilId: sb.physicalCoilId,
        materialLotId: sb.materialLotId,
      });
      addToBucketMap(ctx.stockByBucket, bucketKey, {
        partId: sb.partId,
        physicalCoilId: sb.physicalCoilId || null,
        materialLotId: sb.materialLotId || null,
        qualityStatus: String(sb.qualityStatus || 'AVAILABLE').toUpperCase(),
        qtyMicro: qtyMicro > 0n ? qtyMicro : 0n,
        weightKgMicro: weightKgMicro > 0n ? weightKgMicro : 0n,
      });
    }
  }

  // 3. Load non-reversed InventoryTransactions for SCRAP & supplier RETURN in non-SCRAP warehouses
  if (typeof tx?.inventoryTransaction?.findMany === 'function') {
    const txs = await tx.inventoryTransaction.findMany({
      where: {
        ...whereScope,
        isReversal: false,
        postingStatus: 'POSTED',
      },
      include: {
        unit: { select: { code: true } },
        warehouse: { select: { id: true, code: true, type: true } },
        document: {
          select: {
            id: true,
            documentType: true,
            referenceType: true,
            referenceNumber: true,
            postingStatus: true,
            isReversed: true,
            notes: true,
            lines: {
              select: {
                id: true,
                notes: true,
              },
            },
          },
        },
      },
    });

    // Exclude transactions that have been reversed by a reversal transaction
    const reversedOriginalTrxIds = new Set<string>();
    for (const row of txs || []) {
      if (row.isReversal && row.reversalOfTrxId) {
        reversedOriginalTrxIds.add(row.reversalOfTrxId);
      }
    }

    for (const row of txs || []) {
      if (reversedOriginalTrxIds.has(row.id)) continue;
      const whType = String(row.warehouse?.type || '').toUpperCase();
      const whCode = String(row.warehouse?.code || '').toUpperCase();
      if (whType === 'SCRAP' || whCode === 'WH-SCRAP' || ctx.scrapWarehouseIds.has(row.warehouseId)) {
        continue;
      }
      if (!row.document || row.document.isReversed || row.document.postingStatus === 'REVERSED') {
        continue;
      }
      const signedMicro = numberToMicroSafe(row.quantitySigned ?? 0);
      if (signedMicro >= 0n) continue;
      const absQtyMicro = -signedMicro;
      const signedWeightMicro = numberToMicroSafe(row.weightKgSigned ?? 0);
      const absWeightMicro = signedWeightMicro < 0n ? -signedWeightMicro : numberToMicroSafe(row.weightKg ?? 0);

      const docType = String(row.document.documentType || '').toUpperCase();
      const refType = String(row.document.referenceType || '').toUpperCase();
      const refNum = String(row.document.referenceNumber || '').toUpperCase();
      const docNotes = String(row.document.notes || '');
      const matchingDocLine = Array.isArray(row.document.lines)
        ? row.document.lines.find((dl: any) => dl.id === row.documentLineId)
        : null;
      const combinedNotes = `${matchingDocLine?.notes || ''}\n${docNotes}`;

      const linkIdHint = parseLinkTagFromText(combinedNotes, 'PR_LINK');
      const docLineIdHint = parseLinkTagFromText(combinedNotes, 'DOC_LINE');
      const bucketKey = buildPrTargetBucketKey({
        partId: row.partId,
        physicalCoilId: row.physicalCoilId || null,
        materialLotId: row.materialLotId || null,
      });

      const isScrapTx =
        docType === 'SCRAP' ||
        refType === 'SCRAP_REPORT' ||
        refNum.includes('SCRAP') ||
        docNotes.includes('QUALITY_SCRAP');
      const isReturnTx =
        !isScrapTx &&
        (docType === 'RETURN' ||
          refType === 'PURCHASE_REQUISITION' ||
          docNotes.includes('SUPPLIER_RETURN') ||
          docNotes.includes('RETURN_TO_SUPPLIER') ||
          docNotes.includes('PR_RETURN') ||
          Boolean(linkIdHint) ||
          Boolean(docLineIdHint));

      const event: LinkCorrelationEvent = {
        id: row.id,
        qtyMicro: absQtyMicro,
        linkIdHint,
        docLineIdHint,
        bucketKey,
        unitCode: String(row.unit?.code || 'KG'),
        rawQtyMicro: absQtyMicro,
        rawWeightKgMicro: absWeightMicro > 0n ? absWeightMicro : null,
      };

      if (isScrapTx) {
        ctx.scrapEvents.push(event);
      } else if (isReturnTx) {
        ctx.returnEvents.push(event);
      }
    }
  }

  // 4. Load active REJECTED QI / NCR outcomes so QUALITY_BLOCKED due to IQC REJECTED is distinguished from pending QUARANTINE
  const openNcrInspectionIds = new Set<string>();
  if (typeof tx?.qualityNonconformance?.findMany === 'function') {
    const ncrs = await tx.qualityNonconformance.findMany({
      where: {
        ...whereScope,
        status: { notIn: ['CLOSED', 'CANCELLED'] },
      },
      select: {
        id: true,
        inspectionId: true,
        partId: true,
        physicalCoilId: true,
        materialLotId: true,
        status: true,
        disposition: true,
        resultingQualityStatus: true,
        affectedQty: true,
        scrappedQty: true,
        returnedToSupplierQty: true,
        returnedToProductionQty: true,
        reworkedGoodQty: true,
        unit: true,
        weightKg: true,
      },
    });
    for (const ncr of ncrs || []) {
      if (ncr.inspectionId) openNcrInspectionIds.add(ncr.inspectionId);
      const isRejectedOutcome =
        String(ncr.resultingQualityStatus || '').toUpperCase() === 'REJECTED' ||
        String(ncr.disposition || '').toUpperCase() === 'REJECT';
      if (!isRejectedOutcome || !ncr.partId) continue;
      const affMicro = numberToMicroSafe(ncr.affectedQty ?? 0);
      const settledMicro =
        numberToMicroSafe(ncr.scrappedQty ?? 0) +
        numberToMicroSafe(ncr.returnedToSupplierQty ?? 0) +
        numberToMicroSafe(ncr.returnedToProductionQty ?? 0) +
        numberToMicroSafe(ncr.reworkedGoodQty ?? 0);
      const remainingOpenMicro = affMicro > settledMicro ? affMicro - settledMicro : 0n;
      if (remainingOpenMicro <= 0n) continue;
      const totalWeight = numberToMicroSafe(ncr.weightKg ?? 0);
      const propWeight =
        affMicro > 0n && totalWeight > 0n ? divRoundHalfUp(remainingOpenMicro * totalWeight, affMicro) : null;
      ctx.openRejectedEvents.push({
        bucketKey: buildPrTargetBucketKey({
          partId: ncr.partId,
          physicalCoilId: ncr.physicalCoilId || null,
          materialLotId: ncr.materialLotId || null,
        }),
        partId: ncr.partId,
        unitCode: String(ncr.unit || 'KG'),
        qtyMicro: remainingOpenMicro,
        weightKgMicro: propWeight,
      });
    }
  }

  if (typeof tx?.qualityInspection?.findMany === 'function') {
    const qis = await tx.qualityInspection.findMany({
      where: {
        ...whereScope,
        decision: 'REJECTED',
        status: { not: 'CANCELLED' },
      },
      select: {
        id: true,
        partId: true,
        physicalCoilId: true,
        materialLotId: true,
        rejectedQty: true,
        inspectedQty: true,
        unit: true,
        weightKg: true,
        linkedNcrId: true,
      },
    });
    for (const qi of qis || []) {
      if (!qi.partId) continue;
      if (qi.linkedNcrId || openNcrInspectionIds.has(qi.id)) {
        // Avoid double-counting if NCR already tracks this rejection (or closed it via scrap/return/rework)
        continue;
      }
      const rejMicro = numberToMicroSafe(qi.rejectedQty ?? 0);
      if (rejMicro <= 0n) continue;
      const inspMicro = numberToMicroSafe(qi.inspectedQty ?? 0);
      const totalWeight = numberToMicroSafe(qi.weightKg ?? 0);
      const propWeight =
        inspMicro > 0n && totalWeight > 0n ? divRoundHalfUp(rejMicro * totalWeight, inspMicro) : null;
      ctx.openRejectedEvents.push({
        bucketKey: buildPrTargetBucketKey({
          partId: qi.partId,
          physicalCoilId: qi.physicalCoilId || null,
          materialLotId: qi.materialLotId || null,
        }),
        partId: qi.partId,
        unitCode: String(qi.unit || 'KG'),
        qtyMicro: rejMicro,
        weightKgMicro: propWeight,
      });
    }
  }

  return ctx;
}

// =========================================================================
// Pure Live Breakdown Computation per PR Line & Receipt Link
// =========================================================================

export interface ReconciledLinkResult {
  linkId: string;
  isReversed: boolean;
  creditedMicro: bigint;
  creditedWeightMicro: bigint | null;
  acceptedMicro: bigint;
  quarantinedMicro: bigint;
  rejectedMicro: bigint;
  scrapMicro: bigint;
  returnedMicro: bigint;
  reversedMicro: bigint;
  effectiveQualityStatus: PrEffectiveQualityStatus;
  breakdown: PrReceiptLinkEffectiveBreakdown;
}

export interface ReconciledPrLineResult {
  lineId: string;
  breakdown: PrLineReceiptBreakdown;
  links: Map<string, ReconciledLinkResult>;
  effectiveFulfilledMicro: bigint;
  effectiveFulfilledWeightMicro: bigint | null;
  acceptedMicro: bigint;
}

function deriveEffectiveStatusFromQuantities(args: {
  isReversed: boolean;
  creditedMicro: bigint;
  acceptedMicro: bigint;
  quarantinedMicro: bigint;
  rejectedMicro: bigint;
  scrapMicro: bigint;
  returnedMicro: bigint;
  hasBlockedBucket?: boolean;
}): PrEffectiveQualityStatus {
  if (args.isReversed) return 'REVERSED';
  if (args.creditedMicro <= 0n) return 'NONE';

  const activeCategories = [
    args.acceptedMicro > 0n ? 'AVAILABLE' : null,
    args.quarantinedMicro > 0n ? (args.hasBlockedBucket ? 'QUALITY_BLOCKED' : 'QUARANTINE') : null,
    args.rejectedMicro > 0n ? 'REJECTED' : null,
    args.scrapMicro > 0n ? 'SCRAP' : null,
    args.returnedMicro > 0n ? 'RETURNED' : null,
  ].filter((x): x is Exclude<PrEffectiveQualityStatus, 'NONE' | 'MIXED' | 'REVERSED'> => Boolean(x));

  if (activeCategories.length === 0) return 'NONE';
  if (activeCategories.length === 1) return activeCategories[0];
  return 'MIXED';
}

function buildReconciledLinkResult(args: {
  linkId: string;
  isReversed: boolean;
  creditedMicro: bigint;
  creditedWeightMicro: bigint | null;
  acceptedMicro: bigint;
  quarantinedMicro: bigint;
  rejectedMicro: bigint;
  scrapMicro: bigint;
  returnedMicro: bigint;
  reversedMicro: bigint;
  hasBlockedBucket?: boolean;
}): ReconciledLinkResult {
  const effectiveQualityStatus = deriveEffectiveStatusFromQuantities({
    isReversed: args.isReversed,
    creditedMicro: args.creditedMicro,
    acceptedMicro: args.acceptedMicro,
    quarantinedMicro: args.quarantinedMicro,
    rejectedMicro: args.rejectedMicro,
    scrapMicro: args.scrapMicro,
    returnedMicro: args.returnedMicro,
    hasBlockedBucket: args.hasBlockedBucket,
  });

  return {
    linkId: args.linkId,
    isReversed: args.isReversed,
    creditedMicro: args.creditedMicro,
    creditedWeightMicro: args.creditedWeightMicro,
    acceptedMicro: args.acceptedMicro,
    quarantinedMicro: args.quarantinedMicro,
    rejectedMicro: args.rejectedMicro,
    scrapMicro: args.scrapMicro,
    returnedMicro: args.returnedMicro,
    reversedMicro: args.reversedMicro,
    effectiveQualityStatus,
    breakdown: {
      creditedQty: formatMicroToDecimalString(args.creditedMicro),
      creditedQtyNumber: microToNumber(args.creditedMicro),
      acceptedQty: formatMicroToDecimalString(args.acceptedMicro),
      acceptedQtyNumber: microToNumber(args.acceptedMicro),
      quarantinedQty: formatMicroToDecimalString(args.quarantinedMicro),
      quarantinedQtyNumber: microToNumber(args.quarantinedMicro),
      rejectedQty: formatMicroToDecimalString(args.rejectedMicro),
      rejectedQtyNumber: microToNumber(args.rejectedMicro),
      scrapQty: formatMicroToDecimalString(args.scrapMicro),
      scrapQtyNumber: microToNumber(args.scrapMicro),
      returnedQty: formatMicroToDecimalString(args.returnedMicro),
      returnedQtyNumber: microToNumber(args.returnedMicro),
      reversedQty: formatMicroToDecimalString(args.reversedMicro),
      reversedQtyNumber: microToNumber(args.reversedMicro),
      effectiveQualityStatus,
    },
  };
}

/**
 * Computes exact live quality/scrap/return/accepted breakdowns across one or more PR lines
 * sharing a tracking context without double-counting bucket balances across lines/links.
 */
export function reconcilePrLinesWithTrackingContext(
  lines: Array<{
    id: string;
    partId: string;
    unit?: { code?: string | null } | null;
    unitCode?: string | null;
    part?: {
      partNumber?: string | null;
      name?: string | null;
      weightNetKg?: unknown;
      weightGrossKg?: unknown;
      unit?: { code?: string | null } | null;
    } | null;
    requestedQty: unknown;
    requestedWeightKg?: unknown;
    receiptLinks?: Array<{
      id: string;
      inventoryDocumentId: string;
      inventoryDocumentLineId: string;
      creditedQty: unknown;
      creditedWeightKg?: unknown;
      isReversed?: boolean;
      createdAt?: unknown;
      inventoryDocument?: {
        id?: string;
        isReversed?: boolean;
        postingStatus?: string;
      } | null;
      inventoryDocumentLine?: {
        id?: string;
        partId?: string;
        physicalCoilId?: string | null;
        materialLotId?: string | null;
        qualityStatus?: string | null;
      } | null;
      physicalCoilId?: string | null;
      materialLotId?: string | null;
      lineQualityStatus?: string | null;
      documentIsReversed?: boolean;
      postingStatus?: string;
    }>;
  }>,
  ctx: PrTrackingContext | null | undefined
): Map<string, ReconciledPrLineResult> {
  const effectiveCtx = ctx || createEmptyTrackingContext();

  interface NormalizedLinkWorkItem {
    lineIdx: number;
    lineId: string;
    unitCode: string;
    part: any;
    prLineRef: { requestedQty: unknown; requestedWeightKg?: unknown };
    linkId: string;
    docLineId: string;
    bucketKey: string;
    initialQuality: string;
    isReversed: boolean;
    creditedMicro: bigint;
    creditedWeightMicro: bigint | null;
    createdAtMs: number;
    // Allocated in PR line unit:
    returnedMicro: bigint;
    scrapMicro: bigint;
    rejectedMicro: bigint;
    quarantinedMicro: bigint;
    acceptedMicro: bigint;
    hasBlockedBucket: boolean;
  }

  const allLinks: NormalizedLinkWorkItem[] = [];
  const lineWorkMeta = lines.map((line, lineIdx) => {
    const unitCode = String(line.unit?.code || line.unitCode || line.part?.unit?.code || 'KG');
    const requestedMicro = numberToMicroSafe(line.requestedQty);
    const links = Array.isArray(line.receiptLinks) ? line.receiptLinks : [];
    for (let i = 0; i < links.length; i++) {
      const rl = links[i];
      const docIsReversed =
        Boolean(rl.isReversed) ||
        Boolean(rl.inventoryDocument?.isReversed) ||
        Boolean(rl.documentIsReversed) ||
        String(rl.inventoryDocument?.postingStatus || rl.postingStatus || '').toUpperCase() === 'REVERSED';
      const creditedMicro = numberToMicroSafe(rl.creditedQty ?? 0);
      const creditedWeightMicro =
        rl.creditedWeightKg !== null && rl.creditedWeightKg !== undefined
          ? numberToMicroSafe(rl.creditedWeightKg)
          : null;
      const coilId = rl.inventoryDocumentLine?.physicalCoilId ?? rl.physicalCoilId ?? null;
      const lotId = rl.inventoryDocumentLine?.materialLotId ?? rl.materialLotId ?? null;
      const partId = rl.inventoryDocumentLine?.partId ?? line.partId;
      const initialQuality = String(
        rl.inventoryDocumentLine?.qualityStatus || rl.lineQualityStatus || 'AVAILABLE'
      ).toUpperCase();
      const createdAtDate = rl.createdAt ? new Date(String(rl.createdAt)) : null;
      const createdAtMs = createdAtDate && !Number.isNaN(createdAtDate.getTime()) ? createdAtDate.getTime() : i;

      allLinks.push({
        lineIdx,
        lineId: line.id,
        unitCode,
        part: line.part,
        prLineRef: { requestedQty: line.requestedQty, requestedWeightKg: line.requestedWeightKg },
        linkId: rl.id,
        docLineId: rl.inventoryDocumentLineId,
        bucketKey: buildPrTargetBucketKey({ partId, physicalCoilId: coilId, materialLotId: lotId }),
        initialQuality,
        isReversed: docIsReversed,
        creditedMicro,
        creditedWeightMicro,
        createdAtMs,
        returnedMicro: 0n,
        scrapMicro: 0n,
        rejectedMicro: 0n,
        quarantinedMicro: 0n,
        acceptedMicro: 0n,
        hasBlockedBucket: false,
      });
    }
    return {
      line,
      unitCode,
      requestedMicro,
    };
  });

  const activeLinks = allLinks.filter(l => !l.isReversed && l.creditedMicro > 0n);

  const linkRemainingCap = (item: NormalizedLinkWorkItem): bigint => {
    const used = item.returnedMicro + item.scrapMicro + item.rejectedMicro + item.quarantinedMicro;
    return item.creditedMicro > used ? item.creditedMicro - used : 0n;
  };

  const convertEventToLinkUnit = (
    event: { qtyMicro: bigint; weightKgMicro?: bigint | null; rawWeightKgMicro?: bigint | null; unitCode: string },
    sampleLink: NormalizedLinkWorkItem
  ): bigint => {
    if (event.qtyMicro <= 0n) return 0n;
    const srcCanon = normalizeCanonicalUnitCode(event.unitCode);
    const dstCanon = normalizeCanonicalUnitCode(sampleLink.unitCode);
    if (srcCanon === dstCanon) return event.qtyMicro;
    try {
      const converted = convertQuantityBetweenUnits({
        qtyMicro: event.qtyMicro,
        weightKgMicro: event.weightKgMicro ?? event.rawWeightKgMicro ?? null,
        sourceUnitCode: event.unitCode,
        targetUnitCode: sampleLink.unitCode,
        part: sampleLink.part,
        prLine: sampleLink.prLineRef,
      });
      return converted.creditedQtyMicro;
    } catch {
      return event.qtyMicro;
    }
  };

  // Helper to allocate a non-negative deduction across candidate links (newest first or matching quality first)
  const allocateDeduction = (
    candidates: NormalizedLinkWorkItem[],
    totalNeedMicro: bigint,
    applyFn: (link: NormalizedLinkWorkItem, takeMicro: bigint) => void
  ): void => {
    let rem = totalNeedMicro;
    for (const item of candidates) {
      if (rem <= 0n) break;
      const cap = linkRemainingCap(item);
      if (cap <= 0n) continue;
      const take = cap >= rem ? rem : cap;
      applyFn(item, take);
      rem -= take;
    }
  };

  // Group active links by tracking bucket
  const activeLinksByBucket = new Map<string, NormalizedLinkWorkItem[]>();
  const linkById = new Map<string, NormalizedLinkWorkItem>();
  const linkByDocLineId = new Map<string, NormalizedLinkWorkItem>();

  for (const item of activeLinks) {
    addToBucketMap(activeLinksByBucket, item.bucketKey, item);
    linkById.set(item.linkId, item);
    if (item.docLineId) linkByDocLineId.set(item.docLineId, item);
  }

  // Step 1: Allocate explicit link-targeted return/scrap events first
  const bucketUnmatchedReturnMicro = new Map<string, bigint>();
  for (const ev of effectiveCtx.returnEvents) {
    const targeted =
      (ev.linkIdHint ? linkById.get(ev.linkIdHint) : undefined) ||
      (ev.docLineIdHint ? linkByDocLineId.get(ev.docLineIdHint) : undefined);
    if (targeted && !targeted.isReversed) {
      const qtyInUnit = convertEventToLinkUnit(
        { qtyMicro: ev.rawQtyMicro, weightKgMicro: ev.rawWeightKgMicro, unitCode: ev.unitCode },
        targeted
      );
      const cap = linkRemainingCap(targeted);
      const take = cap >= qtyInUnit ? qtyInUnit : cap;
      targeted.returnedMicro += take;
      const leftover = qtyInUnit - take;
      if (leftover > 0n) {
        bucketUnmatchedReturnMicro.set(
          ev.bucketKey,
          (bucketUnmatchedReturnMicro.get(ev.bucketKey) || 0n) + leftover
        );
      }
      continue;
    }
    const bucketLinks = activeLinksByBucket.get(ev.bucketKey);
    if (!bucketLinks || bucketLinks.length === 0) continue;
    const qtyInUnit = convertEventToLinkUnit(
      { qtyMicro: ev.rawQtyMicro, weightKgMicro: ev.rawWeightKgMicro, unitCode: ev.unitCode },
      bucketLinks[0]
    );
    bucketUnmatchedReturnMicro.set(
      ev.bucketKey,
      (bucketUnmatchedReturnMicro.get(ev.bucketKey) || 0n) + qtyInUnit
    );
  }

  const bucketUnmatchedScrapMicro = new Map<string, bigint>();
  for (const ev of effectiveCtx.scrapEvents) {
    const targeted =
      (ev.linkIdHint ? linkById.get(ev.linkIdHint) : undefined) ||
      (ev.docLineIdHint ? linkByDocLineId.get(ev.docLineIdHint) : undefined);
    if (targeted && !targeted.isReversed) {
      const qtyInUnit = convertEventToLinkUnit(
        { qtyMicro: ev.rawQtyMicro, weightKgMicro: ev.rawWeightKgMicro, unitCode: ev.unitCode },
        targeted
      );
      const cap = linkRemainingCap(targeted);
      const take = cap >= qtyInUnit ? qtyInUnit : cap;
      targeted.scrapMicro += take;
      const leftover = qtyInUnit - take;
      if (leftover > 0n) {
        bucketUnmatchedScrapMicro.set(
          ev.bucketKey,
          (bucketUnmatchedScrapMicro.get(ev.bucketKey) || 0n) + leftover
        );
      }
      continue;
    }
    const bucketLinks = activeLinksByBucket.get(ev.bucketKey);
    if (!bucketLinks || bucketLinks.length === 0) continue;
    const qtyInUnit = convertEventToLinkUnit(
      { qtyMicro: ev.rawQtyMicro, weightKgMicro: ev.rawWeightKgMicro, unitCode: ev.unitCode },
      bucketLinks[0]
    );
    bucketUnmatchedScrapMicro.set(
      ev.bucketKey,
      (bucketUnmatchedScrapMicro.get(ev.bucketKey) || 0n) + qtyInUnit
    );
  }

  // Step 2: Reconcile each bucket using StockBalance + openRejectedEvents + unmatched return/scrap
  for (const [bucketKey, bucketLinks] of activeLinksByBucket.entries()) {
    const sample = bucketLinks[0];
    const stockRows = effectiveCtx.stockByBucket.get(bucketKey) || [];
    const hasStockRows = stockRows.length > 0;

    let sbQuarantineMicro = 0n;
    let sbBlockedMicro = 0n;
    let sbRejectedMicro = 0n;

    for (const row of stockRows) {
      const rowCanonicalTarget = normalizeCanonicalUnitCode(sample.unitCode);
      const partUnitCode = String(sample.part?.unit?.code || sample.unitCode || 'KG');
      const partCanon = normalizeCanonicalUnitCode(partUnitCode);
      let rowValMicro = row.qtyMicro;
      if (rowCanonicalTarget !== partCanon) {
        if (rowCanonicalTarget === 'KG' && row.weightKgMicro > 0n) {
          rowValMicro = row.weightKgMicro;
        } else {
          rowValMicro = convertEventToLinkUnit(
            { qtyMicro: row.qtyMicro, weightKgMicro: row.weightKgMicro, unitCode: partUnitCode },
            sample
          );
        }
      }
      if (row.qualityStatus === 'QUARANTINE') {
        sbQuarantineMicro += rowValMicro;
      } else if (row.qualityStatus === 'QUALITY_BLOCKED') {
        sbBlockedMicro += rowValMicro;
      } else if (row.qualityStatus === 'REJECTED') {
        sbRejectedMicro += rowValMicro;
      }
    }

    let openRejectedMicro = 0n;
    for (const rejEv of effectiveCtx.openRejectedEvents) {
      if (rejEv.bucketKey !== bucketKey) continue;
      openRejectedMicro += convertEventToLinkUnit(
        { qtyMicro: rejEv.qtyMicro, weightKgMicro: rejEv.weightKgMicro, unitCode: rejEv.unitCode },
        sample
      );
    }

    // Allocate unmatched returns (newest receipts or non-available first)
    const linksNewestFirst = [...bucketLinks].sort((a, b) => b.createdAtMs - a.createdAtMs);
    const unmatchedReturn = bucketUnmatchedReturnMicro.get(bucketKey) || 0n;
    if (unmatchedReturn > 0n) {
      allocateDeduction(linksNewestFirst, unmatchedReturn, (link, take) => {
        link.returnedMicro += take;
      });
    }

    // Allocate unmatched scrap
    const unmatchedScrap = bucketUnmatchedScrapMicro.get(bucketKey) || 0n;
    if (unmatchedScrap > 0n) {
      allocateDeduction(linksNewestFirst, unmatchedScrap, (link, take) => {
        link.scrapMicro += take;
      });
    }

    // Determine effective bucket rejected & quarantined quantities
    let bucketRejectedMicro = sbRejectedMicro;
    // Open REJECTED QI/NCR holds physical stock in QUALITY_BLOCKED (via movement 344)
    const blockedClaimedByReject =
      openRejectedMicro > 0n ? (sbBlockedMicro >= openRejectedMicro ? openRejectedMicro : sbBlockedMicro) : 0n;
    bucketRejectedMicro += blockedClaimedByReject;
    const remainingBlockedMicro = sbBlockedMicro - blockedClaimedByReject;
    const bucketQuarantinedMicro = sbQuarantineMicro + remainingBlockedMicro;

    // Fallback when no StockBalance rows were present (e.g. unit test without stockBalances populated)
    // AND no return/scrap consumed the entire bucket:
    if (!hasStockRows && unmatchedReturn === 0n && unmatchedScrap === 0n) {
      // Only fall back to initial line quality when no stock rows exist at all in this bucket
      // and there were no tracked transactions on this bucket.
      const totalTargetedAlready = bucketLinks.reduce(
        (sum, l) => sum + l.returnedMicro + l.scrapMicro,
        0n
      );
      if (totalTargetedAlready === 0n) {
        for (const l of bucketLinks) {
          if (l.initialQuality === 'REJECTED') {
            l.rejectedMicro = linkRemainingCap(l);
          } else if (l.initialQuality === 'QUARANTINE' || l.initialQuality === 'QUALITY_BLOCKED') {
            l.quarantinedMicro = linkRemainingCap(l);
            l.hasBlockedBucket = l.initialQuality === 'QUALITY_BLOCKED';
          }
        }
      }
    } else {
      // Prioritize matching quality-held links (initialQuality non-AVAILABLE), then newest links
      const rejectPriority = [...bucketLinks].sort((a, b) => {
        const score = (q: string) => (q === 'REJECTED' ? 3 : q === 'QUALITY_BLOCKED' ? 2 : q === 'QUARANTINE' ? 1 : 0);
        const diff = score(b.initialQuality) - score(a.initialQuality);
        return diff !== 0 ? diff : b.createdAtMs - a.createdAtMs;
      });
      if (bucketRejectedMicro > 0n) {
        allocateDeduction(rejectPriority, bucketRejectedMicro, (link, take) => {
          link.rejectedMicro += take;
        });
      }

      const quarantinePriority = [...bucketLinks].sort((a, b) => {
        const score = (q: string) => (q === 'QUARANTINE' ? 3 : q === 'QUALITY_BLOCKED' ? 2 : q === 'REJECTED' ? 1 : 0);
        const diff = score(b.initialQuality) - score(a.initialQuality);
        return diff !== 0 ? diff : b.createdAtMs - a.createdAtMs;
      });
      if (bucketQuarantinedMicro > 0n) {
        allocateDeduction(quarantinePriority, bucketQuarantinedMicro, (link, take) => {
          link.quarantinedMicro += take;
          if (remainingBlockedMicro > 0n && sbQuarantineMicro === 0n) {
            link.hasBlockedBucket = true;
          }
        });
      }
    }
  }

  // Finalize acceptedMicro on every link & aggregate per PR line
  const resultMap = new Map<string, ReconciledPrLineResult>();
  const linksByLine = new Map<string, NormalizedLinkWorkItem[]>();
  for (const item of allLinks) {
    addToBucketMap(linksByLine, item.lineId, item);
  }

  for (const meta of lineWorkMeta) {
    const lineLinks = linksByLine.get(meta.line.id) || [];
    const linkResults = new Map<string, ReconciledLinkResult>();

    let activeReceivedMicro = 0n;
    let acceptedMicro = 0n;
    let quarantinedMicro = 0n;
    let rejectedMicro = 0n;
    let scrapMicro = 0n;
    let returnedMicro = 0n;
    let reversedMicro = 0n;
    let fulfilledWeightMicro = 0n;
    let hasAnyWeight = false;
    let hasBlocked = false;

    for (const item of lineLinks) {
      if (item.isReversed) {
        reversedMicro += item.creditedMicro;
        linkResults.set(
          item.linkId,
          buildReconciledLinkResult({
            linkId: item.linkId,
            isReversed: true,
            creditedMicro: item.creditedMicro,
            creditedWeightMicro: item.creditedWeightMicro,
            acceptedMicro: 0n,
            quarantinedMicro: 0n,
            rejectedMicro: 0n,
            scrapMicro: 0n,
            returnedMicro: 0n,
            reversedMicro: item.creditedMicro,
          })
        );
        continue;
      }

      const nonAccepted = item.returnedMicro + item.scrapMicro + item.rejectedMicro + item.quarantinedMicro;
      item.acceptedMicro = item.creditedMicro > nonAccepted ? item.creditedMicro - nonAccepted : 0n;

      activeReceivedMicro += item.creditedMicro;
      acceptedMicro += item.acceptedMicro;
      quarantinedMicro += item.quarantinedMicro;
      rejectedMicro += item.rejectedMicro;
      scrapMicro += item.scrapMicro;
      returnedMicro += item.returnedMicro;
      if (item.hasBlockedBucket) hasBlocked = true;

      const itemFulfilled = item.acceptedMicro + item.quarantinedMicro;
      if (item.creditedWeightMicro !== null && item.creditedWeightMicro > 0n && item.creditedMicro > 0n && itemFulfilled > 0n) {
        hasAnyWeight = true;
        fulfilledWeightMicro += divRoundHalfUp(itemFulfilled * item.creditedWeightMicro, item.creditedMicro);
      }

      linkResults.set(
        item.linkId,
        buildReconciledLinkResult({
          linkId: item.linkId,
          isReversed: false,
          creditedMicro: item.creditedMicro,
          creditedWeightMicro: item.creditedWeightMicro,
          acceptedMicro: item.acceptedMicro,
          quarantinedMicro: item.quarantinedMicro,
          rejectedMicro: item.rejectedMicro,
          scrapMicro: item.scrapMicro,
          returnedMicro: item.returnedMicro,
          reversedMicro: 0n,
          hasBlockedBucket: item.hasBlockedBucket,
        })
      );
    }

    const effectiveFulfilledMicro = acceptedMicro + quarantinedMicro;
    const reversedOrReturnedMicro = reversedMicro + returnedMicro;
    const remainingSupplyNeedMicro =
      meta.requestedMicro > effectiveFulfilledMicro ? meta.requestedMicro - effectiveFulfilledMicro : 0n;

    const lineEffectiveQuality = deriveEffectiveStatusFromQuantities({
      isReversed: lineLinks.length > 0 && activeLinks.filter(l => l.lineId === meta.line.id).length === 0 && reversedMicro > 0n,
      creditedMicro: activeReceivedMicro > 0n ? activeReceivedMicro : reversedMicro,
      acceptedMicro,
      quarantinedMicro,
      rejectedMicro,
      scrapMicro,
      returnedMicro,
      hasBlockedBucket: hasBlocked,
    });

    const breakdown: PrLineReceiptBreakdown = {
      requestedQty: formatMicroToDecimalString(meta.requestedMicro),
      requestedQtyNumber: microToNumber(meta.requestedMicro),
      activeReceivedQty: formatMicroToDecimalString(activeReceivedMicro),
      activeReceivedQtyNumber: microToNumber(activeReceivedMicro),
      acceptedQty: formatMicroToDecimalString(acceptedMicro),
      acceptedQtyNumber: microToNumber(acceptedMicro),
      quarantinedQty: formatMicroToDecimalString(quarantinedMicro),
      quarantinedQtyNumber: microToNumber(quarantinedMicro),
      rejectedQty: formatMicroToDecimalString(rejectedMicro),
      rejectedQtyNumber: microToNumber(rejectedMicro),
      scrapQty: formatMicroToDecimalString(scrapMicro),
      scrapQtyNumber: microToNumber(scrapMicro),
      reversedOrReturnedQty: formatMicroToDecimalString(reversedOrReturnedMicro),
      reversedOrReturnedQtyNumber: microToNumber(reversedOrReturnedMicro),
      effectiveFulfilledQty: formatMicroToDecimalString(effectiveFulfilledMicro),
      effectiveFulfilledQtyNumber: microToNumber(effectiveFulfilledMicro),
      remainingSupplyNeedQty: formatMicroToDecimalString(remainingSupplyNeedMicro),
      remainingSupplyNeedQtyNumber: microToNumber(remainingSupplyNeedMicro),
      effectiveQualityStatus: lineEffectiveQuality,
    };

    resultMap.set(meta.line.id, {
      lineId: meta.line.id,
      breakdown,
      links: linkResults,
      effectiveFulfilledMicro,
      effectiveFulfilledWeightMicro: hasAnyWeight ? fulfilledWeightMicro : null,
      acceptedMicro,
    });
  }

  return resultMap;
}

// =========================================================================
// In-Transaction PR Line & Header Sync
// =========================================================================

export async function syncPrRequisitionsInTx(
  tx: any,
  requisitionIds: string[],
  options?: {
    actorUserId?: string | null;
    reason?: string;
    auditAction?: 'PR_RECEIPT_SYNC' | 'PR_RETURN';
  }
): Promise<void> {
  const uniquePrIds = [...new Set(requisitionIds.filter(Boolean))];
  if (uniquePrIds.length === 0) return;
  if (typeof tx?.purchaseRequisition?.findMany !== 'function') return;

  const prs = await tx.purchaseRequisition.findMany({
    where: { id: { in: uniquePrIds } },
    include: {
      lines: {
        orderBy: { lineNumber: 'asc' },
        include: {
          part: { include: { unit: true } },
          unit: true,
          receiptLinks: {
            orderBy: { createdAt: 'asc' },
            include: {
              inventoryDocument: {
                select: { id: true, isReversed: true, postingStatus: true },
              },
              inventoryDocumentLine: {
                select: {
                  id: true,
                  partId: true,
                  physicalCoilId: true,
                  materialLotId: true,
                  qualityStatus: true,
                },
              },
            },
          },
        },
      },
    },
  });

  if (!prs || prs.length === 0) return;

  // Gather all target scopes across lines so bucket accounting across PRs sharing a lot/coil is exact
  const allLines = prs.flatMap((pr: any) => pr.lines || []);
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

  const ctx = await loadPrTrackingContextInTx(tx, {
    partIds: [...partIds],
    physicalCoilIds: [...coilIds],
    materialLotIds: [...lotIds],
  });

  const reconciledMap = reconcilePrLinesWithTrackingContext(allLines, ctx);

  for (const pr of prs) {
    const newLineStatuses: PurchaseRequisitionLineStatus[] = [];
    let anyLineChanged = false;

    for (const line of pr.lines || []) {
      const reconciled = reconciledMap.get(line.id);
      if (!reconciled) {
        newLineStatuses.push(line.status as PurchaseRequisitionLineStatus);
        continue;
      }

      const nextReceivedQtyFixed6 = formatMicroToFixed6(reconciled.effectiveFulfilledMicro);
      const nextReceivedWeightFixed6 =
        reconciled.effectiveFulfilledWeightMicro !== null && reconciled.effectiveFulfilledWeightMicro > 0n
          ? formatMicroToFixed6(reconciled.effectiveFulfilledWeightMicro)
          : null;

      const nextLineStatus = computePrLineStatusFromReceipts({
        currentStatus: line.status as PurchaseRequisitionLineStatus,
        requestedQty: reconciled.breakdown.requestedQty,
        receivedQty: reconciled.effectiveFulfilledMicro,
        acceptedQty: reconciled.acceptedMicro,
        hasExternalOrder: Boolean(pr.externalOrderRef || pr.orderedAt),
      });

      newLineStatuses.push(nextLineStatus);

      const prevReceivedFixed6 = formatMicroToFixed6(numberToMicroSafe(line.receivedQty ?? 0));
      const prevWeightFixed6 =
        line.receivedWeightKg !== null && line.receivedWeightKg !== undefined
          ? formatMicroToFixed6(numberToMicroSafe(line.receivedWeightKg))
          : null;

      if (
        prevReceivedFixed6 !== nextReceivedQtyFixed6 ||
        prevWeightFixed6 !== nextReceivedWeightFixed6 ||
        line.status !== nextLineStatus
      ) {
        anyLineChanged = true;
        await tx.purchaseRequisitionLine.update({
          where: { id: line.id },
          data: {
            receivedQty: nextReceivedQtyFixed6,
            receivedWeightKg: nextReceivedWeightFixed6,
            status: nextLineStatus,
            version: { increment: 1 },
          },
        });
      }
    }

    const nextHeaderStatus = derivePrHeaderStatusFromLines(newLineStatuses);
    if (anyLineChanged || pr.status !== nextHeaderStatus) {
      await tx.purchaseRequisition.update({
        where: { id: pr.id },
        data: {
          status: nextHeaderStatus,
          version: { increment: 1 },
        },
      });

      if (typeof tx?.auditLog?.create === 'function') {
        await tx.auditLog.create({
          data: {
            action: options?.auditAction || 'PR_RECEIPT_SYNC',
            entityType: 'PurchaseRequisition',
            entityId: pr.id,
            userId: options?.actorUserId ?? null,
            oldValues: { status: pr.status },
            newValues: {
              status: nextHeaderStatus,
              reason: options?.reason || 'همگام‌سازی خودکار وضعیت درخواست خرید با رسیدها/کیفیت انبار',
            },
          },
        });
      }
    }
  }
}

/**
 * Finds every PurchaseRequisition linked to any of the affected inventory targets
 * (documentIds, receiptLinkIds, coilIds, lotIds, or untracked partIds) and re-syncs
 * their lines and header statuses atomically inside the active DB transaction.
 */
export async function syncAffectedPrLinesForInventoryTargetsInTx(
  tx: any,
  targets: {
    documentIds?: Array<string | null | undefined>;
    receiptLinkIds?: Array<string | null | undefined>;
    requisitionIds?: Array<string | null | undefined>;
    physicalCoilIds?: Array<string | null | undefined>;
    materialLotIds?: Array<string | null | undefined>;
    partIds?: Array<string | null | undefined>;
    actorUserId?: string | null;
    reason?: string;
    auditAction?: 'PR_RECEIPT_SYNC' | 'PR_RETURN';
  }
): Promise<void> {
  if (typeof tx?.purchaseRequisitionReceiptLink?.findMany !== 'function') {
    return;
  }

  const prIds = new Set<string>(
    (targets.requisitionIds || []).filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))
  );

  const docIds = [...new Set((targets.documentIds || []).filter((x): x is string => Boolean(x)))];
  const linkIds = [...new Set((targets.receiptLinkIds || []).filter((x): x is string => Boolean(x)))];
  const coilIds = [...new Set((targets.physicalCoilIds || []).filter((x): x is string => Boolean(x)))];
  const lotIds = [...new Set((targets.materialLotIds || []).filter((x): x is string => Boolean(x)))];
  const partIds = [...new Set((targets.partIds || []).filter((x): x is string => Boolean(x)))];

  const orConditions: any[] = [];
  if (docIds.length > 0) orConditions.push({ inventoryDocumentId: { in: docIds } });
  if (linkIds.length > 0) orConditions.push({ id: { in: linkIds } });
  if (coilIds.length > 0) orConditions.push({ inventoryDocumentLine: { physicalCoilId: { in: coilIds } } });
  if (lotIds.length > 0) orConditions.push({ inventoryDocumentLine: { materialLotId: { in: lotIds } } });
  if (partIds.length > 0) orConditions.push({ requisitionLine: { partId: { in: partIds } } });

  if (orConditions.length > 0) {
    const links = await tx.purchaseRequisitionReceiptLink.findMany({
      where: orConditions.length === 1 ? orConditions[0] : { OR: orConditions },
      select: {
        requisitionLine: {
          select: { requisitionId: true },
        },
      },
    });
    for (const l of links || []) {
      if (l.requisitionLine?.requisitionId) {
        prIds.add(l.requisitionLine.requisitionId);
      }
    }
  }

  if (prIds.size > 0) {
    await syncPrRequisitionsInTx(tx, [...prIds], {
      actorUserId: targets.actorUserId,
      reason: targets.reason,
      auditAction: targets.auditAction,
    });
  }
}
