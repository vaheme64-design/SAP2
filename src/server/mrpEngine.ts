/**
 * KPIMS - Phase 8 & 9: Material Requirements Planning (MRP) Engine
 * موتور محاسبه پیش‌بینی نیازمندی مواد و کلاف‌ها، موازنه تأمین ساپکو و بررسی پیش از حواله
 */

import {
  MrpMaterialRow,
  MrpPartRow,
  MrpRunResult,
  MoMaterialCheckResult,
  MoMaterialCheckLine,
  MrpMatchingCoilInfo,
  MrpContractCoverage,
  MrpMaterialDemandSource,
  MrpPrCoverage,
  MrpPrHorizonBucket,
  MrpPurchaseRequisitionLineSnapshot,
} from '../types/mrp';
import { INITIAL_PARTS, INITIAL_SAPCO_COILS, INITIAL_ROUTINGS } from './sampleData';
import {
  convertBomQuantityToStockQuantity,
  normalizeUomCode,
  roundQuantityByUom,
} from '../utils/uomConversion';
import { customerOrdersStore } from './productionPlanningEngine';
import { manufacturingOrdersStore, wipTransfersStore } from './productionWipEngine';
import {
  INITIAL_SAPCO_CONTRACTS,
  INITIAL_INVENTORY_RESERVATIONS,
  INITIAL_INVENTORY_DOCUMENTS,
} from './inventorySampleData';
import { calculateDetailedStockBalances } from './inventoryEngine';
import {
  Part,
  Routing,
  SapcoCoilReceipt,
  PhysicalCoil,
  SapcoContract,
  InventoryDocument,
  InventoryReservation,
  CoilIssueReturnRecord,
  StockOwnership,
  DetailedStockBalance,
  StockQualityStatus,
} from '../types/inventory';
import { CustomerOrder } from '../types/productionPlanning';
import { ManufacturingOrder, WipTransfer } from '../types/productionWip';
import { AdvancedBomDefinition } from '../types/bomAndParallelFlow';
import { toPersianDigits } from '../utils/formatters';
import { formatToJalali } from '../utils/jalali';
import { getAllBoms } from './bomAndParallelEngine';
import {
  calculateBomComponentDemand,
  validateBomContract,
} from './bomDemandCalculator';

export class MrpValidationError extends Error {
  public readonly statusCode = 400;
  public readonly code: string;

  constructor(message: string, code: string = 'MRP_VALIDATION_ERROR') {
    super(message);
    this.name = 'MrpValidationError';
    this.code = code;
  }
}

export interface MrpProductionFgReceiptRecord {
  sourceId: string;
  sourceType: 'INVENTORY_DOCUMENT' | 'PRODUCTION_TRANSACTION';
  documentId?: string;
  documentNumber?: string;
  transactionId?: string;
  manufacturingOrderId?: string;
  moNumber?: string;
  partId: string;
  partCode: string;
  warehouseId: string;
  quantity: number;
  qualityStatus: StockQualityStatus | string;
  isReversed?: boolean;
  reversalDisposition?: 'PENDING_RERECEIPT' | 'REJECTED_OR_SCRAP' | 'PHYSICAL_REVERSAL';
  reversalReason?: string;
}

import { isInMemoryDemoFallbackAllowed } from './services/demoIsolationGuard';

// Ephemeral fallback reservations store (only pre-seeded when running isolated in-memory tests without DB)
export const activeReservationsStore: InventoryReservation[] = isInMemoryDemoFallbackAllowed()
  ? JSON.parse(JSON.stringify(INITIAL_INVENTORY_RESERVATIONS))
  : [];

export interface MrpRuntimeStoresSnapshot {
  parts: Part[];
  routings: Routing[];
  coils: SapcoCoilReceipt[];
  physicalCoils: PhysicalCoil[];
  contracts: SapcoContract[];
  inventoryDocs: InventoryDocument[];
  reservations: InventoryReservation[];
  coilIssueRecords: CoilIssueReturnRecord[];
  /**
   * Authoritative stock balances loaded directly from PostgreSQL `stock_balances` when PG is active.
   * When omitted (in-memory fallback mode), MRP computes balances via `calculateDetailedStockBalances`.
   */
  stockBalances?: DetailedStockBalance[];
  customerOrders?: CustomerOrder[];
  manufacturingOrders?: ManufacturingOrder[];
  wipTransfers?: WipTransfer[];
  boms?: AdvancedBomDefinition[];
  qcHolds?: Record<string, ServerQcHoldOverride>;
  /**
   * Authoritative production-to-FG inbound ledger entries (e.g. final-operation completions posted
   * directly into `stock_balances` + `inventory_transactions` in PostgreSQL without a separate document).
   */
  productionFgReceipts?: MrpProductionFgReceiptRecord[];
  /**
   * Authoritative PostgreSQL Purchase Requisition lines loaded in the same RepeatableRead snapshot transaction.
   * When undefined (in-memory legacy fallback), legacy behavior without relational PR supply is preserved.
   */
  purchaseRequisitionLines?: MrpPurchaseRequisitionLineSnapshot[];
  /**
   * Independent active MPS ProductionPlanLines (not already tied to a CustomerOrderLine)
   * so Master Production Schedule (MPS) demand automatically flows into MRP BOM explosion.
   */
  mpsPlanLines?: Array<{
    id: string;
    planId: string;
    planNumber: string;
    planTitle: string;
    partId: string;
    partCode: string;
    partName: string;
    remainingQuantity: number;
    dueDate: string;
  }>;
  dataSource?: 'POSTGRESQL' | 'IN_MEMORY_FALLBACK';
}

let runtimeStoresProvider: (() => MrpRuntimeStoresSnapshot) | null = null;

export function registerMrpRuntimeProvider(provider: () => MrpRuntimeStoresSnapshot) {
  runtimeStoresProvider = provider;
}

const FALLBACK_PHYSICAL_COILS: PhysicalCoil[] = INITIAL_SAPCO_COILS.map((c, idx) => {
  const rem = Math.max(0, (c.receivedWeightKg || 0) - (c.consumedWeightKg || 0));
  return {
    id: `COIL-PHYS-FB-${idx + 1}`,
    coilId: c.id,
    coilPackNumber: c.coilNumber,
    partId: c.partId,
    partCode: c.partCode,
    partName: c.partName,
    materialGrade: c.materialGrade,
    heatNumber: c.heatNumber,
    thicknessMm: c.thicknessMm,
    widthMm: c.widthMm || 1140,
    originalWeightKg: c.receivedWeightKg,
    remainingWeightKg: rem,
    warehouseId: 'WH-RAW',
    warehouseName: 'انبار مرکزی رول و ورق مواد اولیه',
    warehouseLocationCode: `LOC-RAW-A${idx + 1}`,
    ownership: idx === 0 ? 'SAPCO_SUPPLIER_OWNED' : 'COMPANY_OWNED',
    qualityStatus: 'AVAILABLE',
    physicalStatus: c.consumedWeightKg > 0 && rem > 0 ? 'PARTIALLY_ISSUED' : rem <= 0 ? 'CONSUMED' : 'AVAILABLE',
    supplierName: idx === 0 ? 'ساپکو (ایران‌خودرو)' : 'فولاد مبارکه',
    receiptDate: c.receiptDate,
    allocations: [],
  };
});

function getLiveStores(): MrpRuntimeStoresSnapshot {
  if (runtimeStoresProvider) {
    return runtimeStoresProvider();
  }
  return {
    parts: INITIAL_PARTS,
    routings: INITIAL_ROUTINGS,
    coils: INITIAL_SAPCO_COILS,
    physicalCoils: FALLBACK_PHYSICAL_COILS,
    contracts: INITIAL_SAPCO_CONTRACTS,
    inventoryDocs: INITIAL_INVENTORY_DOCUMENTS,
    reservations: activeReservationsStore,
    coilIssueRecords: [],
  };
}

// Ephemeral cache for MRP Purchase Requisitions (DB-backed via purchaseRequisitionService when PG active)
export interface MrpPurchaseRequisition {
  id: string;
  prNumber: string;
  materialCode: string;
  materialName: string;
  materialGrade?: string;
  quantity: number;
  unit: string;
  status: 'OPEN' | 'APPROVED' | 'ORDERED' | 'CANCELLED';
  requestedBy: string;
  createdAt: string;
  createdAtFa: string;
  notes?: string;
}

export const mrpPurchaseRequisitionsStore: MrpPurchaseRequisition[] = [];

// Ephemeral cache for QC Hold overrides (DB-backed via StockBalance qualityStatus when PG active)
export interface ServerQcHoldOverride {
  key: string;
  partId?: string;
  partCode?: string;
  warehouseId?: string;
  materialGrade?: string;
  lotNumber?: string;
  backedByDocumentNumber?: string;
  isHeld: boolean;
  heldQty: number;
  heldWeightKg: number;
  reasonFa: string;
  updatedAt: string;
}

export const serverQcHoldStore: Record<string, ServerQcHoldOverride> = {};

// Ephemeral cache for VIP parts (only pre-populated in isolated demo/test fallback; DB stores Part.isVIP)
export const serverVipPartsStore: Record<string, boolean> = isInMemoryDemoFallbackAllowed()
  ? {
      'PRT-FGD-ECU-BRK': true,
      'SAPCO-ASY-ECU-BRK-01': true,
    }
  : {};

function getJalaliNowString(): string {
  return formatToJalali(new Date(), { includeTime: true });
}

function resolveRawMaterialForSheetComponent(
  parts: Part[],
  cmpPart: Part | undefined,
  assemblyPart: Part | undefined,
  cmpName: string,
  cmpCode: string
): {
  materialCode: string;
  materialName: string;
  grade: string;
  thicknessMm: number;
  widthMm: number;
} {
  // If BOM explicitly references a raw material part, preserve it directly
  if (cmpPart && cmpPart.category === 'RAW_MATERIAL') {
    const grade = cmpPart.materialGrade || assemblyPart?.materialGrade || 'DC01A';
    const thickness = cmpPart.thicknessMm || assemblyPart?.thicknessMm || 2.0;
    return {
      materialCode: cmpPart.code,
      materialName: cmpPart.name,
      grade,
      thicknessMm: thickness,
      widthMm: cmpPart.code.includes('1000') ? 1000 : 1140,
    };
  }

  // Try extracting grade & thickness from component metadata / name / assembly part
  const gradeMatch = (cmpName + ' ' + cmpCode).match(/\b(DC01A|DC04|ST14|ST12|DX51D|S355MC)\b/i);
  const grade = (gradeMatch ? gradeMatch[1].toUpperCase() : cmpPart?.materialGrade || assemblyPart?.materialGrade || 'DC01A');
  const thkMatch = cmpName.match(/(\d+(?:\.\d+)?)\s*mm/i);
  const thickness = thkMatch ? parseFloat(thkMatch[1]) : (cmpPart?.thicknessMm || assemblyPart?.thicknessMm || 2.0);
  const widthMatch = cmpName.match(/[×x*]\s*(1000|1140|1250)/);
  const width = widthMatch ? parseInt(widthMatch[1], 10) : 1140;

  // Match an existing RAW_MATERIAL part in catalog with the same grade & thickness
  const matchingRawPart = parts.find(
    p =>
      p.category === 'RAW_MATERIAL' &&
      p.unit === 'KG' &&
      (p.materialGrade || '').toUpperCase() === grade &&
      (!p.thicknessMm || Math.abs(p.thicknessMm - thickness) < 0.05) &&
      (!widthMatch || p.code.includes(String(width)))
  ) || parts.find(
    p =>
      p.category === 'RAW_MATERIAL' &&
      p.unit === 'KG' &&
      (p.materialGrade || '').toUpperCase() === grade
  );

  if (matchingRawPart) {
    return {
      materialCode: matchingRawPart.code,
      materialName: matchingRawPart.name,
      grade: matchingRawPart.materialGrade || grade,
      thicknessMm: matchingRawPart.thicknessMm || thickness,
      widthMm: matchingRawPart.code.includes('1000') ? 1000 : width,
    };
  }

  const normalizedKey = `RM-COIL-${grade}-${thickness.toFixed(1)}-${width}`;
  return {
    materialCode: normalizedKey,
    materialName: `رول ورق فولادی ${grade} ضخامت ${thickness}mm عرض ${width}mm`,
    grade,
    thicknessMm: thickness,
    widthMm: width,
  };
}

export function isFinishedGoodsWarehouseId(warehouseId?: string | null): boolean {
  const normalized = String(warehouseId || '').trim().toUpperCase();
  return normalized === 'WH-FINISHED' || normalized === 'WH-FIN';
}

export function isWipWarehouseId(warehouseId?: string | null): boolean {
  const normalized = String(warehouseId || '').trim().toUpperCase();
  return normalized.startsWith('WH-WIP');
}

export function isRawOrWipWarehouseId(warehouseId?: string | null): boolean {
  const normalized = String(warehouseId || '').trim().toUpperCase();
  return normalized === 'WH-RAW' || normalized.startsWith('WH-WIP');
}

function getQcHoldForMaterial(
  materialCode: string,
  partId: string | undefined,
  matchingLotNumbers: Set<string>,
  unitCode: string = 'KG',
  qcHoldsStore: Record<string, ServerQcHoldOverride> = serverQcHoldStore,
  alreadyAppliedHoldKeys: Set<string> = new Set()
): number {
  return Object.entries(qcHoldsStore).reduce((sum, [holdKey, hold]: [string, any]) => {
    // Entries with backedByDocumentNumber or already reflected in balance rows must not be double-counted
    if (!hold || !hold.isHeld || hold.backedByDocumentNumber || alreadyAppliedHoldKeys.has(holdKey)) {
      return sum;
    }
    // Strictly scope raw/WIP material holds away from finished-goods warehouse holds
    if (hold.warehouseId && !isRawOrWipWarehouseId(hold.warehouseId)) {
      return sum;
    }
    if (!hold.warehouseId && isFinishedGoodsWarehouseId(holdKey.split('-').slice(-2).join('-'))) {
      return sum;
    }
    const matchesPart =
      (hold.partCode && hold.partCode === materialCode) ||
      (partId && hold.partId && hold.partId === partId);
    const matchesLot = hold.lotNumber && matchingLotNumbers.has(hold.lotNumber);
    if (!matchesPart && !matchesLot) return sum;
    return (
      sum +
      Number(
        unitCode === 'KG'
          ? hold.heldWeightKg || hold.heldQty || 0
          : hold.heldQty || hold.heldWeightKg || 0
      )
    );
  }, 0);
}

export const KPIMS_FACTORY_TIMEZONE = 'Asia/Tehran';

const MS_PER_CALENDAR_DAY = 86_400_000;

function isValidGregorianCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() + 1 === month &&
    check.getUTCDate() === day
  );
}

/**
 * Converts a YYYY-MM-DD date-only string, ISO timestamp, or Date instance into an integer
 * Gregorian calendar day number anchored to the KPIMS business timezone (Asia/Tehran).
 * Date-only strings (YYYY-MM-DD) are parsed directly as calendar dates without UTC/local midnight shifts.
 */
export function parseCalendarDayInFactoryTimezone(
  input: string | Date,
  timeZone: string = KPIMS_FACTORY_TIMEZONE
): number {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return NaN;
    const dateOnlyMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (dateOnlyMatch) {
      const year = parseInt(dateOnlyMatch[1], 10);
      const month = parseInt(dateOnlyMatch[2], 10);
      const day = parseInt(dateOnlyMatch[3], 10);
      if (!isValidGregorianCalendarDate(year, month, day)) {
        return NaN;
      }
      return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_CALENDAR_DAY);
    }

    // Reject ISO datetime strings with impossible calendar dates (e.g. 2026-02-30T10:00:00Z)
    const isoPrefixMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T\s]/);
    if (isoPrefixMatch) {
      const year = parseInt(isoPrefixMatch[1], 10);
      const month = parseInt(isoPrefixMatch[2], 10);
      const day = parseInt(isoPrefixMatch[3], 10);
      if (!isValidGregorianCalendarDate(year, month, day)) {
        return NaN;
      }
    }

    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return NaN;
    return extractCalendarDayFromInstant(parsed, timeZone);
  }

  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return NaN;
    return extractCalendarDayFromInstant(input, timeZone);
  }

  return NaN;
}

/**
 * Strict validator for `horizonDays` across API routes and engine calls.
 * Accepts only a positive integer number or a trimmed positive integer numeric string.
 * Rejects booleans, arrays, objects, empty strings, decimals, zero, negative numbers, NaN, and Infinity.
 */
export function parseStrictHorizonDays(
  raw: unknown,
  options?: { defaultValue?: number }
): number | undefined {
  if (raw === undefined || raw === null) {
    return options?.defaultValue;
  }
  if (typeof raw === 'boolean' || Array.isArray(raw) || typeof raw === 'object') {
    throw new MrpValidationError(
      `افق زمانی برنامه‌ریزی (horizonDays) نامعتبر است؛ مقدار باید عدد صحیح و بزرگ‌تر از صفر باشد.`,
      'INVALID_HORIZON_DAYS'
    );
  }

  let numericValue: number;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || !/^[+-]?\d+$/.test(trimmed)) {
      throw new MrpValidationError(
        `افق زمانی برنامه‌ریزی (horizonDays="${raw}") نامعتبر است؛ مقدار باید یک عدد صحیح و بزرگ‌تر از صفر باشد.`,
        'INVALID_HORIZON_DAYS'
      );
    }
    numericValue = Number(trimmed);
  } else if (typeof raw === 'number') {
    numericValue = raw;
  } else {
    throw new MrpValidationError(
      `افق زمانی برنامه‌ریزی (horizonDays) نامعتبر است؛ مقدار باید یک عدد صحیح و بزرگ‌تر از صفر باشد.`,
      'INVALID_HORIZON_DAYS'
    );
  }

  if (!Number.isFinite(numericValue) || !Number.isInteger(numericValue) || numericValue <= 0) {
    throw new MrpValidationError(
      `افق زمانی برنامه‌ریزی (horizonDays=${String(raw)}) نامعتبر است؛ مقدار باید یک عدد صحیح و بزرگ‌تر از صفر باشد.`,
      'INVALID_HORIZON_DAYS'
    );
  }

  return numericValue;
}

/**
 * Strict validator for `demandGrowthPercent` across API routes and engine calls.
 * Rejects booleans, arrays, objects, empty strings, NaN, Infinity, non-numeric strings, and negative values.
 */
export function parseStrictDemandGrowthPercent(
  raw: unknown,
  options?: { defaultValue?: number }
): number {
  if (raw === undefined || raw === null) {
    return options?.defaultValue ?? 0;
  }
  if (typeof raw === 'boolean' || Array.isArray(raw) || typeof raw === 'object') {
    throw new MrpValidationError(
      `درصد رشد تقاضا (demandGrowthPercent) نامعتبر است؛ مقدار باید یک عدد غیرمنفی معتبر باشد.`,
      'INVALID_DEMAND_GROWTH_PERCENT'
    );
  }

  let numericValue: number;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(trimmed)) {
      throw new MrpValidationError(
        `درصد رشد تقاضا (demandGrowthPercent="${raw}") نامعتبر است؛ مقدار باید یک عدد غیرمنفی معتبر باشد.`,
        'INVALID_DEMAND_GROWTH_PERCENT'
      );
    }
    numericValue = Number(trimmed);
  } else if (typeof raw === 'number') {
    numericValue = raw;
  } else {
    throw new MrpValidationError(
      `درصد رشد تقاضا (demandGrowthPercent) نامعتبر است؛ مقدار باید یک عدد غیرمنفی معتبر باشد.`,
      'INVALID_DEMAND_GROWTH_PERCENT'
    );
  }

  if (!Number.isFinite(numericValue) || numericValue < 0) {
    throw new MrpValidationError(
      `درصد رشد تقاضا (demandGrowthPercent=${String(raw)}) نامعتبر است؛ مقادیر منفی یا غیرعددی پشتیبانی نمی‌شوند.`,
      'INVALID_DEMAND_GROWTH_PERCENT'
    );
  }

  return numericValue;
}

/**
 * Strict validator for `referenceDate` across API routes and engine calls.
 */
export function parseStrictReferenceDate(raw: unknown): string | Date | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) {
      throw new MrpValidationError(
        'تاریخ مرجع برنامه‌ریزی (referenceDate) نامعتبر است.',
        'INVALID_REFERENCE_DATE'
      );
    }
    return raw;
  }
  if (typeof raw !== 'string') {
    throw new MrpValidationError(
      'تاریخ مرجع برنامه‌ریزی (referenceDate) باید رشته تاریخ معتبر (ISO / YYYY-MM-DD) باشد.',
      'INVALID_REFERENCE_DATE'
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new MrpValidationError(
      'تاریخ مرجع برنامه‌ریزی (referenceDate) نمی‌تواند خالی باشد.',
      'INVALID_REFERENCE_DATE'
    );
  }
  const dayNum = parseCalendarDayInFactoryTimezone(trimmed, KPIMS_FACTORY_TIMEZONE);
  if (!Number.isFinite(dayNum)) {
    throw new MrpValidationError(
      `تاریخ مرجع برنامه‌ریزی (referenceDate="${raw}") نامعتبر است.`,
      'INVALID_REFERENCE_DATE'
    );
  }
  return trimmed;
}

function extractCalendarDayFromInstant(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);

  const yearStr = parts.find(p => p.type === 'year')?.value;
  const monthStr = parts.find(p => p.type === 'month')?.value;
  const dayStr = parts.find(p => p.type === 'day')?.value;
  if (!yearStr || !monthStr || !dayStr) return NaN;

  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);
  const day = parseInt(dayStr, 10);
  return Math.floor(Date.UTC(year, month - 1, day) / MS_PER_CALENDAR_DAY);
}

export function calendarDayNumberToIsoDate(dayNum: number): string {
  return new Date(dayNum * MS_PER_CALENDAR_DAY).toISOString().slice(0, 10);
}

export {
  calculateBomComponentDemand,
  validateBomContract,
  type BomComponentDemandCalculation,
  type BomContractValidationIssue,
} from './bomDemandCalculator';

const MRP_MICRO_SCALE = 1_000_000n;
const MRP_MICRO_DECIMALS = 6;

function toMicro6(value: unknown): bigint {
  if (value === null || value === undefined) return 0n;
  let raw: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 0n;
    raw = value.toFixed(MRP_MICRO_DECIMALS);
  } else if (typeof value === 'object' && value !== null && 'toString' in value) {
    raw = String((value as { toString: () => string }).toString()).trim();
  } else {
    raw = String(value).trim();
  }
  if (!raw) return 0n;
  let match = raw.match(/^([+-])?(\d+)(?:\.(\d+))?$/);
  if (!match) {
    const asNum = Number(raw);
    if (!Number.isFinite(asNum)) return 0n;
    raw = asNum.toFixed(MRP_MICRO_DECIMALS);
    match = raw.match(/^([+-])?(\d+)(?:\.(\d+))?$/);
    if (!match) return 0n;
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = BigInt(match[2]);
  const fracRaw = match[3] || '';
  const fracTrunc = fracRaw.slice(0, MRP_MICRO_DECIMALS).padEnd(MRP_MICRO_DECIMALS, '0');
  const fracPart = BigInt(fracTrunc);
  return sign * (intPart * MRP_MICRO_SCALE + fracPart);
}

function maxMicro(a: bigint, b: bigint): bigint {
  return a >= b ? a : b;
}

function minMicro(a: bigint, b: bigint): bigint {
  return a <= b ? a : b;
}

function clampZeroMicro(a: bigint): bigint {
  return a > 0n ? a : 0n;
}

function micro6ToNumber(micro: bigint): number {
  if (micro === 0n) return 0;
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const intPart = abs / MRP_MICRO_SCALE;
  const fracPart = abs % MRP_MICRO_SCALE;
  const str =
    fracPart === 0n
      ? intPart.toString()
      : `${intPart.toString()}.${fracPart.toString().padStart(MRP_MICRO_DECIMALS, '0').replace(/0+$/, '')}`;
  return Number(neg ? `-${str}` : str);
}

const PR_ELIGIBLE_STATUSES = new Set(['APPROVED', 'ORDERED', 'PARTIALLY_RECEIVED']);
const PR_RELIABLE_QUALITY_STATUSES = new Set(['AVAILABLE', 'UNRESTRICTED']);

function resolvePrLineUnitValue(
  qtyVal: string | undefined,
  weightVal: string | null | undefined,
  lineUnitCode: string,
  targetUnitCode: string
): { value: string | null; compatible: boolean } {
  const lineUnit = String(lineUnitCode || '').trim().toUpperCase();
  const targetUnit = String(targetUnitCode || '').trim().toUpperCase();

  if (targetUnit === 'KG') {
    if (lineUnit === 'KG') {
      return { value: qtyVal ?? '0', compatible: true };
    }
    if (weightVal !== null && weightVal !== undefined && String(weightVal).trim() !== '') {
      return { value: String(weightVal), compatible: true };
    }
    return { value: null, compatible: false };
  }

  if (lineUnit === targetUnit || !lineUnit) {
    return { value: qtyVal ?? '0', compatible: true };
  }
  return { value: null, compatible: false };
}

function normalizeMaterialGrade(value?: string | null): string {
  return String(value || '')
    .trim()
    .toUpperCase()
    .replace(/[\s\-_]+/g, '');
}

function normalizePartCodeForMatch(value?: string | null): string {
  return String(value || '').trim().toUpperCase();
}

function parseOptionalEpochMs(input?: string | Date | null): number {
  if (!input) return NaN;
  if (input instanceof Date) return input.getTime();
  const s = String(input).trim();
  if (!s) return NaN;
  return Date.parse(s);
}

interface ContractValidityEvaluation {
  valid: boolean;
  reason?: string;
  startDayNum: number;
  endDayNum: number;
  startMs: number;
  endMs: number;
  createdAtMs: number;
}

function evaluateSapcoContractValidity(
  contract: SapcoContract,
  todayDayNum: number
): ContractValidityEvaluation {
  const statusUpper = String(contract.status || '').trim().toUpperCase();
  const startDayNum = contract.startDate
    ? parseCalendarDayInFactoryTimezone(contract.startDate, KPIMS_FACTORY_TIMEZONE)
    : NaN;
  const endDayNum = contract.endDate
    ? parseCalendarDayInFactoryTimezone(contract.endDate, KPIMS_FACTORY_TIMEZONE)
    : NaN;
  const startMs = parseOptionalEpochMs(contract.startDate);
  const endMs = parseOptionalEpochMs(contract.endDate);
  const createdAtMs = parseOptionalEpochMs(contract.createdAt);

  if (statusUpper !== 'ACTIVE') {
    return {
      valid: false,
      reason: `وضعیت قرارداد غیرفعال است (${contract.status || 'UNKNOWN'}).`,
      startDayNum,
      endDayNum,
      startMs,
      endMs,
      createdAtMs,
    };
  }
  if (!Number.isFinite(endDayNum)) {
    return {
      valid: false,
      reason: 'تاریخ پایان قرارداد نامعتبر یا نامشخص است.',
      startDayNum,
      endDayNum,
      startMs,
      endMs,
      createdAtMs,
    };
  }
  if (endDayNum < todayDayNum) {
    return {
      valid: false,
      reason: `قرارداد در تاریخ ${String(contract.endDate).slice(0, 10)} منقضی شده است.`,
      startDayNum,
      endDayNum,
      startMs,
      endMs,
      createdAtMs,
    };
  }
  if (!Number.isFinite(startDayNum)) {
    return {
      valid: false,
      reason: 'تاریخ شروع قرارداد نامعتبر یا نامشخص است.',
      startDayNum,
      endDayNum,
      startMs,
      endMs,
      createdAtMs,
    };
  }
  if (startDayNum > todayDayNum) {
    return {
      valid: false,
      reason: `قرارداد از تاریخ ${String(contract.startDate).slice(0, 10)} معتبر می‌شود و هنوز وارد بازه اعتبار نشده است.`,
      startDayNum,
      endDayNum,
      startMs,
      endMs,
      createdAtMs,
    };
  }
  if (startDayNum > endDayNum) {
    return {
      valid: false,
      reason: 'بازه تاریخ شروع و پایان قرارداد نامعتبر است.',
      startDayNum,
      endDayNum,
      startMs,
      endMs,
      createdAtMs,
    };
  }

  return {
    valid: true,
    startDayNum,
    endDayNum,
    startMs,
    endMs,
    createdAtMs,
  };
}

interface ContractTechnicalMatchResult {
  matched: boolean;
  reason?: string;
  lineMatch?: NonNullable<SapcoContract['commercialLines']>[number];
}

function evaluateSapcoContractTechnicalMatch(
  contract: SapcoContract,
  req: {
    materialCode: string;
    grade: string;
    thicknessMm: number;
    widthMm: number;
    unitCode: string;
  },
  materialPart?: Part,
  prLine?: MrpPurchaseRequisitionLineSnapshot
): ContractTechnicalMatchResult {
  // 1. Strict normalized materialGrade equality (never use substring `.includes()`)
  const reqGradeNorm = normalizeMaterialGrade(req.grade);
  const partGradeNorm = normalizeMaterialGrade(materialPart?.materialGrade);
  const prGradeNorm = normalizeMaterialGrade(prLine?.materialGrade);

  if (prGradeNorm && reqGradeNorm && prGradeNorm !== reqGradeNorm) {
    return {
      matched: false,
      reason: `گرید ردیف PR (${prLine?.materialGrade}) با گرید ماده مورد نیاز (${req.grade}) هم‌خوانی ندارد.`,
    };
  }

  const targetGradeNorm = reqGradeNorm || partGradeNorm || prGradeNorm;
  const contractGradeNorm = normalizeMaterialGrade(contract.materialGrade);
  if (!targetGradeNorm || !contractGradeNorm) {
    return {
      matched: false,
      reason: 'اطلاعات گرید ماده یا قرارداد برای اثبات تطبیق فنی موجود نیست.',
    };
  }
  if (contractGradeNorm !== targetGradeNorm) {
    return {
      matched: false,
      reason: `عدم تطبیق گرید: قرارداد «${contract.materialGrade}» و ماده «${req.grade}».`,
    };
  }

  const coils = Array.isArray(contract.coils) ? contract.coils : [];
  const coilGrades = coils
    .map(c => normalizeMaterialGrade(c.materialGrade))
    .filter(Boolean);
  if (coilGrades.some(g => g !== contractGradeNorm || g !== targetGradeNorm)) {
    return {
      matched: false,
      reason: `تناقض گرید بین قرارداد (${contract.materialGrade}) و کلاف‌های تخصیصی وجود دارد.`,
    };
  }

  // 2. Part / commercialLines / associatedPartCodes validation (exact codes/IDs, no `.includes()`)
  const allCommercialLines = Array.isArray(contract.commercialLines) ? contract.commercialLines : [];
  const materialCommercialLines = allCommercialLines.filter(
    l => l.lineType !== 'FINISHED_PRODUCT_DELIVERY'
  );
  if (
    materialCommercialLines.length === 0 &&
    (contract.contractType === 'PRODUCT_DELIVERY' || allCommercialLines.length > 0)
  ) {
    return {
      matched: false,
      reason: 'قرارداد فاقد ردیف تجاری تأمین مواد است (فقط تحویل محصول دارد).',
    };
  }

  const normReqCode = normalizePartCodeForMatch(req.materialCode);
  const normPrCode = normalizePartCodeForMatch(prLine?.partCode);
  const lineMatch = materialCommercialLines.find(
    l =>
      (materialPart?.id && l.partId && l.partId === materialPart.id) ||
      (prLine?.partId && l.partId && l.partId === prLine.partId) ||
      (normReqCode !== '' && normalizePartCodeForMatch(l.partCode) === normReqCode) ||
      (normPrCode !== '' && normalizePartCodeForMatch(l.partCode) === normPrCode)
  );

  const assocCodes = new Set(
    (contract.associatedPartCodes || []).map(c => normalizePartCodeForMatch(c)).filter(Boolean)
  );
  const hasAssociatedPartMatch =
    (normReqCode !== '' && assocCodes.has(normReqCode)) ||
    (normPrCode !== '' && assocCodes.has(normPrCode));

  if (materialCommercialLines.length > 0 && !lineMatch && !hasAssociatedPartMatch) {
    return {
      matched: false,
      reason: `ردیف‌های تجاری قرارداد به اقلام دیگری اختصاص دارند و با قطعه ${req.materialCode} منطبق نیستند.`,
    };
  }
  if (materialCommercialLines.length === 0 && assocCodes.size > 0 && !hasAssociatedPartMatch) {
    return {
      matched: false,
      reason: `فهرست قطعات مرتبط قرارداد شامل قطعه ${req.materialCode} نیست.`,
    };
  }

  // 3. Unit check on matched commercial line when present
  if (lineMatch && lineMatch.unit) {
    const lineUnitUpper = String(lineMatch.unit).trim().toUpperCase();
    const reqUnitUpper = String(req.unitCode || '').trim().toUpperCase();
    if (reqUnitUpper === 'KG' && lineUnitUpper !== 'KG' && !(Number(lineMatch.remainingKg) > 0)) {
      return {
        matched: false,
        reason: `ردیف تجاری قرارداد فاقد مانده وزنی (KG) برای ماده ${req.materialCode} است.`,
      };
    }
    if (reqUnitUpper !== 'KG' && lineUnitUpper !== reqUnitUpper) {
      return {
        matched: false,
        reason: `واحد ردیف تجاری قرارداد (${lineUnitUpper}) با واحد ماده (${reqUnitUpper}) هم‌خوانی ندارد.`,
      };
    }
  }

  // 4. Header-vs-coil consistency checks + thicknessMm / widthMm verification
  const targetThicknessMm =
    (prLine?.thicknessMm && Number(prLine.thicknessMm) > 0 ? Number(prLine.thicknessMm) : 0) ||
    (req.thicknessMm && Number(req.thicknessMm) > 0 ? Number(req.thicknessMm) : 0) ||
    (materialPart?.thicknessMm && Number(materialPart.thicknessMm) > 0 ? Number(materialPart.thicknessMm) : 0);

  const headerThickness =
    typeof contract.thicknessMm === 'number' &&
    Number.isFinite(contract.thicknessMm) &&
    contract.thicknessMm > 0
      ? contract.thicknessMm
      : null;
  const coilThicknesses = coils
    .map(c => Number(c.thicknessMm || 0))
    .filter(t => Number.isFinite(t) && t > 0);

  if (
    headerThickness !== null &&
    coilThicknesses.some(t => Math.abs(t - headerThickness) >= 0.05)
  ) {
    return {
      matched: false,
      reason: `تناقض ضخامت بین مشخصات قرارداد (${headerThickness}mm) و کلاف‌های تخصیصی وجود دارد.`,
    };
  }

  const targetWidthMm =
    (prLine?.widthMm && Number(prLine.widthMm) > 0 ? Number(prLine.widthMm) : 0) ||
    (req.widthMm && Number(req.widthMm) > 0 ? Number(req.widthMm) : 0);
  const headerWidth =
    typeof contract.widthMm === 'number' &&
    Number.isFinite(contract.widthMm) &&
    contract.widthMm > 0
      ? contract.widthMm
      : null;
  const coilWidths = coils
    .map(c => Number(c.widthMm || 0))
    .filter(w => Number.isFinite(w) && w > 0);

  if (headerWidth !== null && coilWidths.some(w => Math.abs(w - headerWidth) >= 1)) {
    return {
      matched: false,
      reason: `تناقض عرض بین مشخصات قرارداد (${headerWidth}mm) و کلاف‌های تخصیصی وجود دارد.`,
    };
  }

  if (headerWidth !== null && targetWidthMm > 0 && Math.abs(headerWidth - targetWidthMm) >= 1) {
    return {
      matched: false,
      reason: `عدم تطبیق عرض: قرارداد ${headerWidth}mm و ماده ${targetWidthMm}mm.`,
    };
  }

  const requireCoilWidthMatch = targetWidthMm > 0 && headerWidth === null && coilWidths.length > 0;

  if (targetThicknessMm > 0) {
    if (headerThickness !== null) {
      if (Math.abs(headerThickness - targetThicknessMm) >= 0.05) {
        return {
          matched: false,
          reason: `عدم تطبیق ضخامت: قرارداد ${headerThickness}mm و ماده ${targetThicknessMm}mm.`,
        };
      }
      if (requireCoilWidthMatch) {
        const hasCoherentWidthCoil = coils.some(c => {
          const w = Number(c.widthMm || 0);
          const t = Number(c.thicknessMm || 0);
          const thkOk = !(Number.isFinite(t) && t > 0) || Math.abs(t - targetThicknessMm) < 0.05;
          return thkOk && Number.isFinite(w) && w > 0 && Math.abs(w - targetWidthMm) < 1;
        });
        if (!hasCoherentWidthCoil) {
          return {
            matched: false,
            reason: `عرض کلاف‌های قرارداد با عرض ${targetWidthMm}mm هم‌خوانی ندارد.`,
          };
        }
      }
    } else if (coilThicknesses.length > 0) {
      const hasCoherentCoil = coils.some(c => {
        const t = Number(c.thicknessMm || 0);
        const w = Number(c.widthMm || 0);
        const thkOk = Number.isFinite(t) && t > 0 && Math.abs(t - targetThicknessMm) < 0.05;
        if (!thkOk) return false;
        if (!requireCoilWidthMatch) return true;
        return Number.isFinite(w) && w > 0 && Math.abs(w - targetWidthMm) < 1;
      });
      if (!hasCoherentCoil) {
        return {
          matched: false,
          reason: requireCoilWidthMatch
            ? `هیچ‌یک از کلاف‌های قرارداد هم‌زمان ضخامت ${targetThicknessMm}mm و عرض ${targetWidthMm}mm ندارند.`
            : `ضخامت کلاف‌های قرارداد با ضخامت ${targetThicknessMm}mm هم‌خوانی ندارد.`,
        };
      }
    } else if (!lineMatch && !hasAssociatedPartMatch) {
      return {
        matched: false,
        reason: `ضخامت قرارداد برای اثبات تطبیق فنی با ماده ${targetThicknessMm}mm مشخص نیست.`,
      };
    } else if (requireCoilWidthMatch && !coilWidths.some(w => Math.abs(w - targetWidthMm) < 1)) {
      return {
        matched: false,
        reason: `عرض کلاف‌های قرارداد با عرض ${targetWidthMm}mm هم‌خوانی ندارد.`,
      };
    }
  } else {
    if (req.unitCode === 'KG' && !lineMatch && !hasAssociatedPartMatch) {
      return {
        matched: false,
        reason: 'اطلاعات ضخامت ماده یا پیوند قطعه برای اثبات تطبیق خودکار با قرارداد موجود نیست.',
      };
    }
    if (requireCoilWidthMatch && !coilWidths.some(w => Math.abs(w - targetWidthMm) < 1)) {
      return {
        matched: false,
        reason: `عرض کلاف‌های قرارداد با عرض ${targetWidthMm}mm هم‌خوانی ندارد.`,
      };
    }
  }

  return {
    matched: true,
    lineMatch,
  };
}

interface ContractWorkingEntry {
  contract: SapcoContract;
  remainingMicro: bigint;
  lineMatch?: NonNullable<SapcoContract['commercialLines']>[number];
  startDayNum: number;
  endDayNum: number;
  startMs: number;
  endMs: number;
  createdAtMs: number;
}

function compareContractsFifo(a: ContractWorkingEntry, b: ContractWorkingEntry): number {
  if (a.endDayNum !== b.endDayNum) {
    return a.endDayNum - b.endDayNum;
  }
  if (Number.isFinite(a.endMs) && Number.isFinite(b.endMs) && a.endMs !== b.endMs) {
    return a.endMs - b.endMs;
  }
  if (a.startDayNum !== b.startDayNum) {
    return a.startDayNum - b.startDayNum;
  }
  if (Number.isFinite(a.startMs) && Number.isFinite(b.startMs) && a.startMs !== b.startMs) {
    return a.startMs - b.startMs;
  }
  const aCreated = Number.isFinite(a.createdAtMs) ? a.createdAtMs : Number.MAX_SAFE_INTEGER;
  const bCreated = Number.isFinite(b.createdAtMs) ? b.createdAtMs : Number.MAX_SAFE_INTEGER;
  if (aCreated !== bCreated) {
    return aCreated - bCreated;
  }
  const numCmp = String(a.contract.contractNumber || '').localeCompare(
    String(b.contract.contractNumber || '')
  );
  if (numCmp !== 0) return numCmp;
  return String(a.contract.id || '').localeCompare(String(b.contract.id || ''));
}

const NON_PRODUCTION_RECEIPT_REF_TYPES = new Set([
  'CUSTOMER_RETURN',
  'CUSTOMER_ORDER',
  'SALES_RETURN',
  'RETURN_FROM_CUSTOMER',
  'SUPPLIER_RETURN',
  'PHYSICAL_COUNT',
  'SAPCO_COIL',
  'MANUAL',
  'ADJUSTMENT',
  'OPENING_BALANCE',
]);

function isCustomerReturnReceiptDocument(doc: InventoryDocument): boolean {
  const refType = String(doc.referenceType || '').trim().toUpperCase();
  if (
    refType === 'CUSTOMER_RETURN' ||
    refType === 'CUSTOMER_ORDER' ||
    refType === 'SALES_RETURN' ||
    refType === 'RETURN_FROM_CUSTOMER'
  ) {
    return true;
  }
  const docMov = String(doc.movementType || '').trim();
  if (docMov === '651' || docMov === '602') {
    return true;
  }
  if ((doc.lines || []).some(l => String(l.movementType || '').trim() === '651' || String(l.movementType || '').trim() === '602')) {
    return true;
  }
  return false;
}

export interface MoFgReconciliationResult {
  completedAwaitingReceipt: number;
  reconciledAvailableQty: number;
  reconciledQuarantinedOrBlockedQty: number;
  reversedReceiptsBlockedQty: number;
  unlinkedProductionReceiptsQty: number;
  perMoBreakdown: Array<{
    moId: string;
    moNumber: string;
    completedQuantity: number;
    reconciledAvailableQty: number;
    reconciledQuarantinedOrBlockedQty: number;
    reversedBlockedQty: number;
    awaitingReceiptQty: number;
  }>;
  warnings: string[];
}

/**
 * Deterministic Production-to-Finished-Goods Receipt Reconciliation (WP-MRP-1C Workstream B).
 *
 * Rules enforced:
 * 1. Customer returns (referenceType=CUSTOMER_RETURN/CUSTOMER_ORDER or movement 651/602) NEVER reconcile MO output.
 * 2. Only POSTED (or explicitly tracked REVERSED) production receipts into WH-FINISHED with a valid
 *    structured MO reference (manufacturingOrderId or referenceType=MANUFACTURING_ORDER + exact MO match)
 *    reconcile an MO. Free-text substring matching on auditNote/line notes is completely prohibited.
 * 3. Unlinked receipts (missing/invalid MO reference) are NEVER arbitrarily allocated across MOs.
 * 4. Each receipt source (document line or PG production transaction) can reconcile at most one MO once.
 * 5. Partial receipts reconcile per MO independently.
 * 6. Quarantined / quality-blocked / rejected / scrap production receipts reduce unreceipted MO output
 *    (goods left shop floor into QC/quarantine) while never becoming unrestricted FG supply.
 * 7. Reversed production receipts do NOT silently resurrect phantom `completedAwaitingReceipt` supply
 *    unless the compensating reversal document explicitly carries `reversalDisposition === 'PENDING_RERECEIPT'`.
 * 8. `mo.completedQuantity` is NEVER mutated by reconciliation.
 */
export function reconcileMoCompletedOutputWithFgReceipts(params: {
  part: Pick<Part, 'id' | 'code'>;
  mosWithCompletedOutput: Array<Pick<ManufacturingOrder, 'id' | 'moNumber' | 'completedQuantity'>>;
  inventoryDocs: InventoryDocument[];
  productionFgReceipts?: MrpProductionFgReceiptRecord[];
}): MoFgReconciliationResult {
  const { part, mosWithCompletedOutput, inventoryDocs, productionFgReceipts = [] } = params;
  const warnings: string[] = [];

  if (mosWithCompletedOutput.length === 0) {
    return {
      completedAwaitingReceipt: 0,
      reconciledAvailableQty: 0,
      reconciledQuarantinedOrBlockedQty: 0,
      reversedReceiptsBlockedQty: 0,
      unlinkedProductionReceiptsQty: 0,
      perMoBreakdown: [],
      warnings,
    };
  }

  // Index reversal documents by the target document they reversed so we can inspect reversalDisposition
  const reversalDocByTargetId = new Map<string, InventoryDocument>();
  const reversalDocByTargetNum = new Map<string, InventoryDocument>();
  for (const doc of inventoryDocs) {
    if (doc.documentStatus === 'CANCELLED' || doc.postingStatus !== 'POSTED') continue;
    if (doc.reversalOfDocumentId) {
      reversalDocByTargetId.set(doc.reversalOfDocumentId, doc);
    }
    const revNum = doc.reversalOfDocNumber || doc.reversalOfDocumentNumber;
    if (revNum) {
      reversalDocByTargetNum.set(revNum, doc);
    }
  }

  // Track reconciled totals per MO
  const moStats = new Map<
    string,
    {
      mo: Pick<ManufacturingOrder, 'id' | 'moNumber' | 'completedQuantity'>;
      reconciledAvailableQty: number;
      reconciledQuarantinedOrBlockedQty: number;
      reversedBlockedQty: number;
    }
  >();
  for (const mo of mosWithCompletedOutput) {
    moStats.set(mo.id, {
      mo,
      reconciledAvailableQty: 0,
      reconciledQuarantinedOrBlockedQty: 0,
      reversedBlockedQty: 0,
    });
  }

  const findExactMoMatch = (
    explicitMoId?: string | null,
    explicitRefNumber?: string | null
  ): Pick<ManufacturingOrder, 'id' | 'moNumber' | 'completedQuantity'> | undefined => {
    const cleanMoId = String(explicitMoId || '').trim();
    if (cleanMoId) {
      const byId = mosWithCompletedOutput.find(m => m.id === cleanMoId || m.moNumber === cleanMoId);
      if (byId) return byId;
    }
    const cleanRef = String(explicitRefNumber || '').trim();
    if (cleanRef) {
      return mosWithCompletedOutput.find(m => m.moNumber === cleanRef || m.id === cleanRef);
    }
    return undefined;
  };

  const consumedSourceIds = new Set<string>();
  const seenDocumentIds = new Set<string>();
  let unlinkedProductionReceiptsQty = 0;

  // Step 1: Process InventoryDocument records (RECEIPT_FINISHED_GOODS into WH-FINISHED)
  for (const doc of inventoryDocs) {
    if (doc.documentStatus === 'CANCELLED') continue;
    if (doc.postingStatus !== 'POSTED' && doc.postingStatus !== 'REVERSED') continue;
    if (doc.documentType !== 'RECEIPT_FINISHED_GOODS') continue;
    if (isCustomerReturnReceiptDocument(doc)) continue;

    seenDocumentIds.add(doc.id);
    const refTypeUpper = String(doc.referenceType || '').trim().toUpperCase();
    const isNonProductionRefType = Boolean(refTypeUpper) && NON_PRODUCTION_RECEIPT_REF_TYPES.has(refTypeUpper);
    const isExplicitProductionRefType =
      !refTypeUpper || refTypeUpper === 'MANUFACTURING_ORDER' || refTypeUpper === 'PRODUCTION_REPORT';
    const docTargetWh = doc.warehouseId || doc.targetWarehouseId;

    const compensatingRevDoc =
      doc.postingStatus === 'REVERSED'
        ? reversalDocByTargetId.get(doc.id) || reversalDocByTargetNum.get(doc.documentNumber)
        : undefined;
    const effectiveDisposition =
      doc.reversalDisposition || compensatingRevDoc?.reversalDisposition;

    for (const line of doc.lines || []) {
      const lineTargetWh = (line as any).targetWarehouseId || docTargetWh;
      if (!isFinishedGoodsWarehouseId(lineTargetWh)) continue;
      if (line.partId !== part.id && line.partCode !== part.code) continue;

      const qty = Number(line.quantity) || 0;
      if (qty <= 0) continue;

      const sourceKey = `DOC:${doc.id}:LINE:${line.id || line.lineNumber}`;
      if (consumedSourceIds.has(sourceKey)) continue;

      if (isNonProductionRefType) {
        // Explicit non-production receipt (e.g. MANUAL / PHYSICAL_COUNT) cannot reconcile MO output
        continue;
      }

      const matchedMo = isExplicitProductionRefType
        ? findExactMoMatch(
            line.manufacturingOrderId || doc.manufacturingOrderId,
            doc.referenceNumber
          )
        : undefined;

      if (!matchedMo) {
        if (doc.postingStatus === 'POSTED') {
          unlinkedProductionReceiptsQty = Math.round((unlinkedProductionReceiptsQty + qty) * 1000) / 1000;
        }
        continue;
      }

      consumedSourceIds.add(sourceKey);
      const stat = moStats.get(matchedMo.id)!;

      if (doc.postingStatus === 'REVERSED') {
        // Only allow reversed receipt quantity back into awaiting-receipt supply if explicitly marked PENDING_RERECEIPT
        if (effectiveDisposition !== 'PENDING_RERECEIPT') {
          stat.reversedBlockedQty = Math.round((stat.reversedBlockedQty + qty) * 1000) / 1000;
        }
        continue;
      }

      const qStatus = String(line.qualityStatus || 'AVAILABLE').toUpperCase();
      if (qStatus === 'AVAILABLE' || qStatus === 'UNRESTRICTED') {
        stat.reconciledAvailableQty = Math.round((stat.reconciledAvailableQty + qty) * 1000) / 1000;
      } else {
        // QUARANTINE / QUALITY_BLOCKED / REJECTED / SCRAP / REWORK:
        // Output left shop floor into QC/quarantine -> reconciles MO completed output, NEVER becomes unrestricted stock
        stat.reconciledQuarantinedOrBlockedQty =
          Math.round((stat.reconciledQuarantinedOrBlockedQty + qty) * 1000) / 1000;
      }
    }
  }

  // Step 2: Process direct PostgreSQL production-to-FG ledger transactions (e.g. postWipProductionDb / approveOperationTransferDb)
  for (const rec of productionFgReceipts) {
    if (!isFinishedGoodsWarehouseId(rec.warehouseId)) continue;
    if (rec.partId !== part.id && rec.partCode !== part.code) continue;
    const qty = Number(rec.quantity) || 0;
    if (qty <= 0) continue;
    // Never double-consume transactions that belong to an InventoryDocument already reconciled above
    if (rec.documentId && seenDocumentIds.has(rec.documentId)) continue;

    const sourceKey = `TX:${rec.sourceId}`;
    if (consumedSourceIds.has(sourceKey)) continue;

    const matchedMo = findExactMoMatch(rec.manufacturingOrderId, rec.moNumber);
    if (!matchedMo) {
      if (!rec.isReversed) {
        unlinkedProductionReceiptsQty = Math.round((unlinkedProductionReceiptsQty + qty) * 1000) / 1000;
      }
      continue;
    }

    consumedSourceIds.add(sourceKey);
    const stat = moStats.get(matchedMo.id)!;

    if (rec.isReversed) {
      if (rec.reversalDisposition !== 'PENDING_RERECEIPT') {
        stat.reversedBlockedQty = Math.round((stat.reversedBlockedQty + qty) * 1000) / 1000;
      }
      continue;
    }

    const qStatus = String(rec.qualityStatus || 'AVAILABLE').toUpperCase();
    if (qStatus === 'AVAILABLE' || qStatus === 'UNRESTRICTED') {
      stat.reconciledAvailableQty = Math.round((stat.reconciledAvailableQty + qty) * 1000) / 1000;
    } else {
      stat.reconciledQuarantinedOrBlockedQty =
        Math.round((stat.reconciledQuarantinedOrBlockedQty + qty) * 1000) / 1000;
    }
  }

  let completedAwaitingReceipt = 0;
  let reconciledAvailableQty = 0;
  let reconciledQuarantinedOrBlockedQty = 0;
  let reversedReceiptsBlockedQty = 0;
  const perMoBreakdown: MoFgReconciliationResult['perMoBreakdown'] = [];

  for (const stat of moStats.values()) {
    const completed = Math.max(0, Number(stat.mo.completedQuantity) || 0);
    const totalAccountedForMo =
      stat.reconciledAvailableQty +
      stat.reconciledQuarantinedOrBlockedQty +
      stat.reversedBlockedQty;
    const awaiting = Math.max(0, Math.round((completed - totalAccountedForMo) * 1000) / 1000);

    completedAwaitingReceipt = Math.round((completedAwaitingReceipt + awaiting) * 1000) / 1000;
    reconciledAvailableQty =
      Math.round((reconciledAvailableQty + stat.reconciledAvailableQty) * 1000) / 1000;
    reconciledQuarantinedOrBlockedQty =
      Math.round((reconciledQuarantinedOrBlockedQty + stat.reconciledQuarantinedOrBlockedQty) * 1000) / 1000;
    reversedReceiptsBlockedQty =
      Math.round((reversedReceiptsBlockedQty + stat.reversedBlockedQty) * 1000) / 1000;

    perMoBreakdown.push({
      moId: stat.mo.id,
      moNumber: stat.mo.moNumber,
      completedQuantity: completed,
      reconciledAvailableQty: stat.reconciledAvailableQty,
      reconciledQuarantinedOrBlockedQty: stat.reconciledQuarantinedOrBlockedQty,
      reversedBlockedQty: stat.reversedBlockedQty,
      awaitingReceiptQty: awaiting,
    });
  }

  if (unlinkedProductionReceiptsQty > 0) {
    warnings.push(
      `مقدار ${unlinkedProductionReceiptsQty} عدد رسید محصول نهایی بدون ارجاع معتبر دستور کار ثبت شده است و به صورت خودکار به دستور کارها تخصیص داده نشد.`
    );
  }
  if (reversedReceiptsBlockedQty > 0) {
    warnings.push(
      `مقدار ${reversedReceiptsBlockedQty} عدد رسید محصول نهایی ابطال‌شده (REVERSED) بدون تأییدیه انتظار رسید مجدد بوده و برای جلوگیری از ایجاد موجودی موهوم از عرضه آزاد خارج شده است.`
    );
  }

  return {
    completedAwaitingReceipt,
    reconciledAvailableQty,
    reconciledQuarantinedOrBlockedQty,
    reversedReceiptsBlockedQty,
    unlinkedProductionReceiptsQty,
    perMoBreakdown,
    warnings,
  };
}

/**
 * Run a full MRP calculation across open demand exploded through live BOMs, Stock Ledger, Coils & WIP
 */
export function runFullMrp(options?: {
  partIds?: string[];
  horizonDays?: number;
  demandGrowthPercent?: number;
  includeWip?: boolean;
  includeConsignment?: boolean;
  referenceDate?: string | Date;
  runtimeSnapshot?: MrpRuntimeStoresSnapshot;
}): MrpRunResult {
  // Explicit strict validation of horizonDays, demandGrowthPercent, and referenceDate
  const validatedHorizonDays = parseStrictHorizonDays(options?.horizonDays);
  const validatedGrowthPercent = parseStrictDemandGrowthPercent(options?.demandGrowthPercent, {
    defaultValue: 0,
  });
  const validatedReferenceDate = parseStrictReferenceDate(options?.referenceDate);

  const liveSnapshot = options?.runtimeSnapshot ?? getLiveStores();
  const {
    parts,
    routings,
    coils,
    physicalCoils,
    contracts,
    inventoryDocs,
    reservations,
  } = liveSnapshot;
  const orders = liveSnapshot.customerOrders ?? customerOrdersStore;
  const boms = liveSnapshot.boms ?? getAllBoms();
  const mos = liveSnapshot.manufacturingOrders ?? manufacturingOrdersStore;
  const wipTransfers = liveSnapshot.wipTransfers ?? wipTransfersStore;
  const qcHoldsStore = liveSnapshot.qcHolds ?? serverQcHoldStore;
  const productionFgReceipts = liveSnapshot.productionFgReceipts ?? [];
  const dataSource: 'POSTGRESQL' | 'IN_MEMORY_FALLBACK' =
    liveSnapshot.dataSource ?? (liveSnapshot.stockBalances ? 'POSTGRESQL' : 'IN_MEMORY_FALLBACK');

  const demandGrowthMultiplier = 1 + validatedGrowthPercent / 100;
  const includeWip = options?.includeWip ?? true;
  const includeConsignment = options?.includeConsignment ?? true;

  // Horizon filtering boundary setup in KPIMS factory business timezone (Asia/Tehran).
  // A 30-day horizon covers exactly 30 calendar dates including today: [todayDayNum, todayDayNum + 29].
  const hasHorizonFilter = typeof validatedHorizonDays === 'number';
  const horizonDays = hasHorizonFilter ? validatedHorizonDays : undefined;
  const todayDayNum = parseCalendarDayInFactoryTimezone(
    validatedReferenceDate ?? new Date(),
    KPIMS_FACTORY_TIMEZONE
  );
  if (!Number.isFinite(todayDayNum)) {
    throw new MrpValidationError(
      'تاریخ مرجع برنامه‌ریزی (referenceDate) نامعتبر است.',
      'INVALID_REFERENCE_DATE'
    );
  }
  const horizonCutoffDayNum =
    horizonDays !== undefined ? todayDayNum + horizonDays - 1 : Infinity;
  const todayDateIso = calendarDayNumberToIsoDate(todayDayNum);
  const horizonCutoffDateIso =
    horizonDays !== undefined ? calendarDayNumberToIsoDate(horizonCutoffDayNum) : undefined;

  // 1. Gather all open customer orders with explicit horizon, overdue, and undated segregation
  const openOrders = orders.filter(o => o.status === 'OPEN' || o.status === 'PARTIALLY_FULFILLED');
  interface DemandBreakdown {
    totalDemand: number;
    overdueDemand: number;
    futureDemand: number;
    beyondHorizonDemand: number;
    undatedDemand: number;
    totalOpenDemand: number;
    orderCount: number;
  }
  const grossDemandByPart = new Map<string, DemandBreakdown>();

  let totalOrderLines = 0;
  let overdueOrderLines = 0;
  let futureOrderLines = 0;
  let beyondHorizonOrderLines = 0;
  let undatedOrderLines = 0;

  openOrders.forEach(o => {
    o.lines.forEach(line => {
      if (options?.partIds?.length && !options.partIds.includes(line.partId) && !options.partIds.includes(line.partCode)) return;
      if (line.remainingQuantity <= 0) return;

      const rawDate = line.dueDate || o.dueDate;
      const lineDayNum = rawDate
        ? parseCalendarDayInFactoryTimezone(rawDate, KPIMS_FACTORY_TIMEZONE)
        : NaN;
      const isUndated = !rawDate || Number.isNaN(lineDayNum);
      const isOverdue = !isUndated && lineDayNum < todayDayNum;
      const isBeyondHorizon = hasHorizonFilter && !isUndated && lineDayNum > horizonCutoffDayNum;

      const key = line.partId || line.partCode;
      const current = grossDemandByPart.get(key) || {
        totalDemand: 0,
        overdueDemand: 0,
        futureDemand: 0,
        beyondHorizonDemand: 0,
        undatedDemand: 0,
        totalOpenDemand: 0,
        orderCount: 0,
      };

      const effectiveLineDemand = Math.round(line.remainingQuantity * demandGrowthMultiplier);
      current.totalOpenDemand += effectiveLineDemand;

      if (isUndated) {
        // NEVER silently classify undated demand inside every planning horizon or invent a due date.
        // Keep explicitly visible in undatedDemand + totalOpenDemand with a planning warning.
        undatedOrderLines++;
        current.undatedDemand += effectiveLineDemand;
        current.orderCount += 1;
        grossDemandByPart.set(key, current);
        return;
      }

      if (isBeyondHorizon) {
        // Excluded from current horizon requirement totals, but scaled consistently with demandGrowthMultiplier
        beyondHorizonOrderLines++;
        current.beyondHorizonDemand += effectiveLineDemand;
        grossDemandByPart.set(key, current);
        return;
      }

      totalOrderLines++;
      if (isOverdue) {
        overdueOrderLines++;
        current.overdueDemand += effectiveLineDemand;
      } else {
        futureOrderLines++;
        current.futureDemand += effectiveLineDemand;
      }

      current.totalDemand += effectiveLineDemand;
      current.orderCount += 1;
      grossDemandByPart.set(key, current);
    });
  });

  // 1b. Merge independent MPS ProductionPlanLines (not linked to CustomerOrderLines)
  // so Master Production Schedule (MPS) plans automatically explode BOMs inside MRP!
  const mpsPlanLines = liveSnapshot.mpsPlanLines ?? [];
  mpsPlanLines.forEach(line => {
    if (options?.partIds?.length && !options.partIds.includes(line.partId) && !options.partIds.includes(line.partCode)) return;
    if (!line.remainingQuantity || line.remainingQuantity <= 0) return;

    const rawDate = line.dueDate;
    const lineDayNum = rawDate
      ? parseCalendarDayInFactoryTimezone(rawDate, KPIMS_FACTORY_TIMEZONE)
      : NaN;
    const isUndated = !rawDate || Number.isNaN(lineDayNum);
    const isOverdue = !isUndated && lineDayNum < todayDayNum;
    const isBeyondHorizon = hasHorizonFilter && !isUndated && lineDayNum > horizonCutoffDayNum;

    const key = line.partId || line.partCode;
    const current = grossDemandByPart.get(key) || {
      totalDemand: 0,
      overdueDemand: 0,
      futureDemand: 0,
      beyondHorizonDemand: 0,
      undatedDemand: 0,
      totalOpenDemand: 0,
      orderCount: 0,
    };

    const effectiveLineDemand = Math.round(line.remainingQuantity * demandGrowthMultiplier);
    current.totalOpenDemand += effectiveLineDemand;

    if (isUndated) {
      undatedOrderLines++;
      current.undatedDemand += effectiveLineDemand;
      current.orderCount += 1;
      grossDemandByPart.set(key, current);
      return;
    }

    if (isBeyondHorizon) {
      beyondHorizonOrderLines++;
      current.beyondHorizonDemand += effectiveLineDemand;
      grossDemandByPart.set(key, current);
      return;
    }

    totalOrderLines++;
    if (isOverdue) {
      overdueOrderLines++;
      current.overdueDemand += effectiveLineDemand;
    } else {
      futureOrderLines++;
      current.futureDemand += effectiveLineDemand;
    }

    current.totalDemand += effectiveLineDemand;
    current.orderCount += 1;
    grossDemandByPart.set(key, current);
  });

  // Authoritative stock balances: use PostgreSQL StockBalance projection when active,
  // or unified calculateDetailedStockBalances in fallback mode (single calculation contract).
  const balances = liveSnapshot.stockBalances
    ? liveSnapshot.stockBalances
    : calculateDetailedStockBalances(inventoryDocs, reservations, parts, qcHoldsStore).balances;

  // 2. Netting at Part Level (FG stock, FG reservations, WIP, Planned MOs)
  const partRows: MrpPartRow[] = [];
  const partNetRequirementsMap = new Map<string, number>();
  const globalPlanningWarnings: string[] = [];

  grossDemandByPart.forEach((demand, partId) => {
    const part = parts.find(p => p.id === partId || p.code === partId);
    if (!part) return;

    const partWarnings: string[] = [];
    if (demand.undatedDemand > 0) {
      partWarnings.push(
        `تقاضای بدون تاریخ سررسید معتبر (${demand.undatedDemand} عدد) در افق زمانی طبقه‌بندی نشد و نیازمند تعیین تاریخ تحویل است.`
      );
    }

    // FG on-hand stock (Strictly Unrestricted stock in WH-FINISHED, never QI, Blocked, Rework, or Scrap)
    const fgRecords = balances.filter(
      b => (b.partId === part.id || b.partCode === part.code) && isFinishedGoodsWarehouseId(b.warehouseId)
    );
    const fgUnrestricted = fgRecords.reduce((sum, b) => sum + b.unrestrictedQty, 0);

    // Deduct only un-documented QC Hold overrides scoped strictly to WH-FINISHED
    // and NOT already applied inside calculateDetailedStockBalances
    const alreadyAppliedFgHoldKeys = new Set<string>();
    const fgLotNumbers = new Set<string>();
    fgRecords.forEach(b => {
      if (b.lotNumber) fgLotNumbers.add(b.lotNumber);
      if (qcHoldsStore[b.id]) alreadyAppliedFgHoldKeys.add(b.id);
      if (b.lotNumber && qcHoldsStore[b.lotNumber]) {
        const lotHold = qcHoldsStore[b.lotNumber];
        if (!lotHold.warehouseId || isFinishedGoodsWarehouseId(lotHold.warehouseId)) {
          alreadyAppliedFgHoldKeys.add(b.lotNumber);
        }
      }
      const partWhKey = `${b.partId}-${b.warehouseId}`;
      if (qcHoldsStore[partWhKey]) alreadyAppliedFgHoldKeys.add(partWhKey);
    });

    const fgBlockedFromStore = Object.entries(qcHoldsStore)
      .filter(([holdKey, h]: [string, any]) => {
        if (!h || !h.isHeld || h.backedByDocumentNumber || alreadyAppliedFgHoldKeys.has(holdKey)) {
          return false;
        }
        const matchesPart = h.partId === part.id || h.partCode === part.code;
        if (!matchesPart) return false;
        // Strict warehouse scoping: WH-WIP / WH-RAW holds MUST NEVER reduce WH-FINISHED stock
        if (h.warehouseId) {
          return isFinishedGoodsWarehouseId(h.warehouseId);
        }
        return (
          (h.lotNumber && fgLotNumbers.has(h.lotNumber)) ||
          holdKey.toUpperCase().includes('WH-FINISHED') ||
          holdKey.toUpperCase().includes('WH-FIN')
        );
      })
      .reduce((sum, [, h]: [string, any]) => sum + (Number(h.heldQty) || 0), 0);

    // FG reservations scoped to finished-goods warehouse
    const fgRes = reservations.filter(
      r =>
        (r.partId === part.id || r.partCode === part.code) &&
        r.status === 'ACTIVE' &&
        isFinishedGoodsWarehouseId(r.warehouseId)
    );
    const coveredByFgReservations = fgRes.reduce((sum, r) => sum + r.quantity, 0);
    const coveredByFgStock = Math.max(0, fgUnrestricted - fgBlockedFromStore - coveredByFgReservations);

    // WIP across active operations + in-transit transfers + strictly reconciled completed MO output
    let coveredByWip = 0;
    let completedAwaitingReceipt = 0;
    let reconciledFgReceiptsQty = 0;
    let quarantinedFgReceiptsQty = 0;
    let unlinkedFgReceiptsQty = 0;
    let reversedFgReceiptsBlockedQty = 0;

    if (includeWip) {
      const partMos = mos.filter(
        m => (m.partId === part.id || m.partCode === part.code) && (m.status === 'IN_PROGRESS' || m.status === 'RELEASED')
      );
      partMos.forEach(m => {
        // 1. Mutually exclusive physical quantities at workstations & buffers
        // (Strictly excludes scrapQty, reworkQty, and rejectedQty)
        m.operations.forEach(op => {
          coveredByWip += (op.waitingInputQty || 0) + (op.inProgressQty || 0) + (op.readyForTransferQty || 0);
        });

        // 2. Physical in-transit transfers dispatched between operations but pending approval
        const inTransitForMo = wipTransfers
          .filter(
            t =>
              t.moId === m.id &&
              (t.status === 'PENDING_APPROVAL' || (t.status as string) === 'DISPATCHED')
          )
          .reduce((sum, t) => sum + (t.quantity || 0), 0);
        coveredByWip += inTransitForMo;
      });

      // Deduct any un-documented QC holds explicitly scoped to WH-WIP* for this part
      const wipBlockedFromStore = Object.entries(qcHoldsStore)
        .filter(([, h]: [string, any]) => {
          if (!h || !h.isHeld || h.backedByDocumentNumber) return false;
          const matchesPart = h.partId === part.id || h.partCode === part.code;
          if (!matchesPart) return false;
          return isWipWarehouseId(h.warehouseId);
        })
        .reduce((sum, [, h]: [string, any]) => sum + (Number(h.heldQty) || 0), 0);
      if (wipBlockedFromStore > 0) {
        coveredByWip = Math.max(0, coveredByWip - wipBlockedFromStore);
      }

      // 3. Reconcile completed MO output against posted/reversed production FG receipts (never customer returns)
      const mosWithCompletedOutput = mos.filter(
        m =>
          (m.partId === part.id || m.partCode === part.code) &&
          (m.status === 'IN_PROGRESS' || m.status === 'RELEASED' || m.status === 'COMPLETED') &&
          (m.completedQuantity || 0) > 0
      );

      if (mosWithCompletedOutput.length > 0) {
        const recResult = reconcileMoCompletedOutputWithFgReceipts({
          part,
          mosWithCompletedOutput,
          inventoryDocs,
          productionFgReceipts,
        });
        completedAwaitingReceipt = recResult.completedAwaitingReceipt;
        reconciledFgReceiptsQty = recResult.reconciledAvailableQty;
        quarantinedFgReceiptsQty = recResult.reconciledQuarantinedOrBlockedQty;
        unlinkedFgReceiptsQty = recResult.unlinkedProductionReceiptsQty;
        reversedFgReceiptsBlockedQty = recResult.reversedReceiptsBlockedQty;
        partWarnings.push(...recResult.warnings);
        coveredByWip += completedAwaitingReceipt;
      }
    }

    // Active PLANNED MOs target quantities not yet released to WIP
    const plannedMosForPart = mos.filter(
      m => (m.partId === part.id || m.partCode === part.code) && m.status === 'PLANNED'
    );
    const coveredByActiveMos = plannedMosForPart.reduce((sum, m) => sum + m.targetQuantity, 0);

    // Net requirement for manufacturing this finished part (within horizon / dated demand)
    const netReq = Math.max(0, demand.totalDemand - coveredByFgStock - coveredByWip - coveredByActiveMos);
    partNetRequirementsMap.set(part.id, netReq);

    const matchedBom = boms.find(b => b.assemblyPartId === part.id || b.assemblyPartCode === part.code);
    const hasBom = Boolean(matchedBom);
    const hasRouting = routings.some(r => r.partId === part.id || r.partCode === part.code);
    if (matchedBom) {
      const bomIssues = validateBomContract(matchedBom, parts);
      for (const issue of bomIssues) {
        partWarnings.push(issue.message);
      }
    }

    const isVIP = Boolean(
      part.isVIP ||
      part.isPinned ||
      serverVipPartsStore[part.id] ||
      serverVipPartsStore[part.code]
    );

    partRows.push({
      partId: part.id,
      partCode: part.code,
      partName: part.name,
      carModel: part.carModel,
      isVIP,
      grossDemand: demand.totalDemand,
      overdueDemand: demand.overdueDemand,
      futureDemand: demand.futureDemand,
      beyondHorizonDemand: demand.beyondHorizonDemand,
      undatedDemand: demand.undatedDemand,
      totalOpenDemand: demand.totalOpenDemand,
      coveredByFgStock,
      coveredByFgReservations,
      coveredByWip,
      completedAwaitingReceipt,
      reconciledFgReceiptsQty,
      quarantinedFgReceiptsQty,
      unlinkedFgReceiptsQty,
      reversedFgReceiptsBlockedQty,
      coveredByActiveMos,
      netRequirement: netReq,
      hasBom,
      hasRouting,
      missingInfo: [
        ...(!hasBom ? ['عدم ثبت درخت BOM تفصیلی'] : []),
        ...(!hasRouting ? ['عدم ثبت مسیر تولید مصوب'] : []),
        ...partWarnings,
      ],
    });
  });

  partRows.sort((a, b) => {
    if (Boolean(a.isVIP) !== Boolean(b.isVIP)) return a.isVIP ? -1 : 1;
    return b.netRequirement - a.netRequirement;
  });

  // 3. Explode Net Demand through live BOMs into Raw Materials, Coils & Hardware
  interface RawRequirementAccumulator {
    materialCode: string;
    materialName: string;
    grade: string;
    thicknessMm: number;
    widthMm: number;
    unitCode: string;
    totalQuantity: number;
    totalWeightKg: number;
    demandedByParts: MrpMaterialDemandSource[];
  }

  const rawMap = new Map<string, RawRequirementAccumulator>();

  partRows.forEach(pRow => {
    const netQty = pRow.netRequirement;
    if (netQty <= 0) return;

    const bom = boms.find(b => b.assemblyPartId === pRow.partId || b.assemblyPartCode === pRow.partCode);
    const partObj = parts.find(p => p.id === pRow.partId || p.code === pRow.partCode);

    if (bom && bom.components.length > 0) {
      bom.components.forEach(cmp => {
        const cmpPart = parts.find(p => p.id === cmp.componentPartId || p.code === cmp.componentPartCode);
        const demandCalc = calculateBomComponentDemand(cmp, netQty, cmpPart);
        const rawBomQty = netQty * (Number(cmp.quantityPerAssembly) || 0);
        const scrapMult = 1 + Math.max(0, Number(cmp.scrapAllowancePercent || 0)) / 100;
        const bomConsumptionUnit = normalizeUomCode(cmp.unit || 'PCS');
        const warehouseStockUnit = normalizeUomCode(cmp.stockUnit || cmpPart?.unit || bomConsumptionUnit);
        const convertedStock = convertBomQuantityToStockQuantity(rawBomQty * scrapMult, {
          consumptionUnit: bomConsumptionUnit,
          stockUnit: warehouseStockUnit,
          packSizeValue: cmp.packSizeValue,
          packSizeUnit: cmp.packSizeUnit,
          explicitFactor: cmp.uomConversionFactor,
        });
        const componentQty = roundQuantityByUom(convertedStock.stockQty, convertedStock.stockUnit);
        const grossWeightKg = demandCalc.requiredWeightKg;
        const isNonMassRawMaterial =
          cmpPart?.category === 'RAW_MATERIAL' && cmpPart.unit !== 'KG' && bomConsumptionUnit !== 'KG';

        let materialKey = cmp.componentPartCode;
        let materialName = cmp.componentPartName;
        let grade = cmpPart?.materialGrade || partObj?.materialGrade || 'DC01A';
        let thickness = cmpPart?.thicknessMm || partObj?.thicknessMm || 0;
        let width = 0;

        if (
          (cmp.componentType === 'RAW_SHEET' && !isNonMassRawMaterial) ||
          (cmpPart?.category === 'RAW_MATERIAL' && cmpPart.unit === 'KG')
        ) {
          const resolved = resolveRawMaterialForSheetComponent(
            parts,
            cmpPart,
            partObj,
            cmp.componentPartName,
            cmp.componentPartCode
          );
          materialKey = resolved.materialCode;
          materialName = resolved.materialName;
          grade = resolved.grade;
          thickness = resolved.thicknessMm;
          width = resolved.widthMm;
        } else if (cmp.componentType === 'FASTENER_HARDWARE' || isNonMassRawMaterial) {
          grade = cmp.componentPartCode.includes('NUT') ? 'FST-NUT-M6' : cmp.componentPartCode.includes('BOLT') ? 'FST-BOLT-M6' : (cmpPart?.materialGrade || 'FASTENER');
          thickness = 0;
          width = 0;
        }

        const isWeightBased =
          bomConsumptionUnit === 'KG' ||
          (cmp.componentType === 'RAW_SHEET' && !isNonMassRawMaterial);
        const resolvedUnitCode = isWeightBased ? 'KG' : warehouseStockUnit;
        const existing = rawMap.get(materialKey) || {
          materialCode: materialKey,
          materialName,
          grade,
          thicknessMm: thickness,
          widthMm: width,
          unitCode: resolvedUnitCode,
          totalQuantity: 0,
          totalWeightKg: 0,
          demandedByParts: [],
        };

        existing.totalQuantity = Math.round((existing.totalQuantity + (isWeightBased ? grossWeightKg : componentQty)) * 1000) / 1000;
        existing.totalWeightKg = Math.round((existing.totalWeightKg + grossWeightKg) * 1000) / 1000;
        existing.demandedByParts.push({
          partId: pRow.partId,
          partCode: pRow.partCode,
          partName: `${pRow.partName} (${cmp.componentPartName})`,
          requiredQuantity: componentQty,
          weightKg: grossWeightKg,
        });

        rawMap.set(materialKey, existing);
      });
    } else {
      // Dynamic fallback derived strictly from assembly part's explicit specification.
      // Never apply a silent 15% scrap allowance or fabricated weight when no BOM exists.
      const resolved = resolveRawMaterialForSheetComponent(
        parts,
        undefined,
        partObj,
        pRow.partName,
        pRow.partCode
      );
      const unitWeight =
        typeof partObj?.weightPerUnitKg === 'number' &&
        Number.isFinite(partObj.weightPerUnitKg) &&
        partObj.weightPerUnitKg > 0
          ? partObj.weightPerUnitKg
          : 0;
      const explicitScrapNorm = Number((partObj as any)?.scrapNormPercent ?? 0);
      const validExplicitScrapRatio =
        Number.isFinite(explicitScrapNorm) && explicitScrapNorm > 0 && explicitScrapNorm < 100
          ? explicitScrapNorm / 100
          : 0;
      const perUnitGrossWeight =
        unitWeight > 0
          ? validExplicitScrapRatio > 0
            ? unitWeight / (1 - validExplicitScrapRatio)
            : unitWeight
          : 0;
      const totalWeightKg =
        perUnitGrossWeight > 0 ? Math.round(netQty * perUnitGrossWeight * 1000) / 1000 : 0;

      const existing = rawMap.get(resolved.materialCode) || {
        materialCode: resolved.materialCode,
        materialName: resolved.materialName,
        grade: resolved.grade,
        thicknessMm: resolved.thicknessMm,
        widthMm: resolved.widthMm,
        unitCode: 'KG',
        totalQuantity: 0,
        totalWeightKg: 0,
        demandedByParts: [],
      };

      existing.totalQuantity = Math.round((existing.totalQuantity + totalWeightKg) * 1000) / 1000;
      existing.totalWeightKg = Math.round((existing.totalWeightKg + totalWeightKg) * 1000) / 1000;
      existing.demandedByParts.push({
        partId: pRow.partId,
        partCode: pRow.partCode,
        partName: pRow.partName,
        requiredQuantity: netQty,
        weightKg: totalWeightKg,
      });

      rawMap.set(resolved.materialCode, existing);
    }
  });

  // Real-data-only policy: do not inject synthetic ECU/DC01A/DIN928 materials when not demanded by real plans/BOMs.

  // 4. Netting against Live On-Hand Stock (Physical Coils + Warehouse Ledger), Consignment, QC Hold,
  // Planned Purchase Requisitions (PR) & Contracts
  const materialRows: MrpMaterialRow[] = [];
  const prLinesInput = Array.isArray(liveSnapshot.purchaseRequisitionLines)
    ? liveSnapshot.purchaseRequisitionLines
    : [];
  const consumedPrLineIds = new Set<string>();
  let totalPlannedPrMaterialsCount = 0;
  let totalOverduePrLinesCount = 0;
  let totalOpenPrLinesCount = 0;
  let totalBeyondHorizonPrLinesCount = 0;
  let totalUndatedPrLinesCount = 0;
  let totalQuarantinedPrLinesCount = 0;
  let totalUnmatchedSapcoPrLinesCount = 0;
  let totalUnmatchedSapcoPrQuantityMicro = 0n;
  const sharedHeaderContractRemainingMicro = new Map<string, bigint>();

  rawMap.forEach((req) => {
    const materialPart = parts.find(p => p.code === req.materialCode);
    const matchPhysicalCoils = physicalCoils.filter(pc => {
      if (req.unitCode !== 'KG') return false;
      if (pc.partCode === req.materialCode) return true;
      const gradeMatch = (pc.materialGrade || '').toLowerCase() === req.grade.toLowerCase();
      const thkMatch = !req.thicknessMm || Math.abs((pc.thicknessMm || 0) - req.thicknessMm) < 0.05;
      const widthMatch = !req.widthMm || pc.widthMm === req.widthMm;
      return gradeMatch && thkMatch && widthMatch;
    });

    const matchLegacyCoils = coils.filter(c => {
      if (req.unitCode !== 'KG') return false;
      if (c.partCode === req.materialCode) return true;
      const gradeMatch = c.materialGrade.toLowerCase().includes(req.grade.toLowerCase());
      const thkMatch = !req.thicknessMm || Math.abs((c.thicknessMm || 0) - req.thicknessMm) < 0.05;
      const widthMatch = !req.widthMm || c.widthMm === req.widthMm;
      return gradeMatch && thkMatch && widthMatch;
    });

    let onHandConsignment = 0;
    let onHandOwned = 0;
    let onHandQuarantined = 0;
    const matchingLotNumbers = new Set<string>();
    const matchingCoilInfos: MrpMatchingCoilInfo[] = [];
    const countedCoilIds = new Set<string>();
    const blockedCoilIds = new Set<string>();

    if (matchPhysicalCoils.length > 0) {
      matchPhysicalCoils.forEach(pc => {
        if (pc.id) countedCoilIds.add(pc.id);
        if (pc.coilId) matchingLotNumbers.add(pc.coilId);
        if (pc.coilPackNumber) matchingLotNumbers.add(pc.coilPackNumber);
        const remainingKg = Math.max(0, pc.remainingWeightKg || 0);
        const isBlocked =
          pc.qualityStatus === 'QUALITY_BLOCKED' ||
          pc.qualityStatus === 'QUARANTINE' ||
          pc.qualityStatus === 'REJECTED' ||
          pc.physicalStatus === 'BLOCKED';
        if (isBlocked) {
          if (pc.id) blockedCoilIds.add(pc.id);
          onHandQuarantined += remainingKg;
        } else if (pc.physicalStatus !== 'CONSUMED' && remainingKg > 0) {
          if (pc.ownership === 'COMPANY_OWNED') {
            onHandOwned += remainingKg;
          } else {
            onHandConsignment += remainingKg;
          }
        }
        matchingCoilInfos.push({
          coilId: pc.id,
          coilNumber: pc.coilId,
          materialCode: pc.partCode || req.materialCode,
          materialGrade: pc.materialGrade,
          thicknessMm: pc.thicknessMm,
          remainingWeightKg: remainingKg,
          ownership: pc.ownership === 'COMPANY_OWNED' ? 'FACTORY_OWNED' : 'SAPCO_CONSIGNMENT',
          warehouseLocation: `${pc.warehouseName || 'انبار رول'} (${pc.warehouseLocationCode || 'LOC-RAW-A1'})`,
          status: remainingKg <= 0 ? 'CONSUMED' : remainingKg < pc.originalWeightKg ? 'PARTIAL' : 'FULL',
        });
      });
    } else if (matchLegacyCoils.length > 0) {
      matchLegacyCoils.forEach(c => {
        matchingLotNumbers.add(c.coilNumber);
        const remainingKg = Math.max(0, c.receivedWeightKg - c.consumedWeightKg);
        if (c.status !== 'DEPLETED' && remainingKg > 0) {
          if (c.partCode.includes('ALT') || c.coilNumber.includes('ALT')) {
            onHandOwned += remainingKg;
          } else {
            onHandConsignment += remainingKg;
          }
        }
        matchingCoilInfos.push({
          coilId: c.id,
          coilNumber: c.coilNumber,
          materialCode: c.partCode,
          materialGrade: c.materialGrade,
          thicknessMm: c.thicknessMm,
          remainingWeightKg: remainingKg,
          ownership: c.partCode.includes('FAC') || c.partCode.includes('ALT') ? 'FACTORY_OWNED' : 'SAPCO_CONSIGNMENT',
          warehouseLocation: 'انبار مرکزی رول ساپکو (LOC-RAW-A)',
          status: c.consumedWeightKg > 0 ? 'PARTIAL' : 'FULL',
        });
      });
    }

    // Check raw/WIP stock balances from warehouse ledger (exact source for fasteners, sheets without coils, and WIP components)
    const ledgerRaw = balances.filter(b => {
      const codeMatch = b.partCode === req.materialCode || (materialPart && b.partId === materialPart.id);
      if (!codeMatch) return false;
      return b.warehouseId === 'WH-RAW' || b.warehouseId.startsWith('WH-WIP');
    });

    const alreadyAppliedMaterialHoldKeys = new Set<string>();
    ledgerRaw.forEach(lr => {
      if (lr.lotNumber) matchingLotNumbers.add(lr.lotNumber);
      if (qcHoldsStore[lr.id]) alreadyAppliedMaterialHoldKeys.add(lr.id);
      if (lr.lotNumber && qcHoldsStore[lr.lotNumber]) {
        const h = qcHoldsStore[lr.lotNumber];
        if (!h.warehouseId || h.warehouseId === lr.warehouseId) {
          alreadyAppliedMaterialHoldKeys.add(lr.lotNumber);
        }
      }
      const partWhKey = `${lr.partId}-${lr.warehouseId}`;
      if (qcHoldsStore[partWhKey]) alreadyAppliedMaterialHoldKeys.add(partWhKey);
    });

    if (matchPhysicalCoils.length === 0 && matchLegacyCoils.length === 0 && ledgerRaw.length > 0) {
      ledgerRaw.forEach(lr => {
        if (lr.ownership === 'COMPANY_OWNED') {
          onHandOwned += Math.min(lr.ownedQty || 0, lr.unrestrictedQty ?? lr.physicalQty ?? 0);
        } else {
          onHandConsignment += Math.min(lr.supplierOwnedQty || 0, lr.unrestrictedQty ?? lr.physicalQty ?? 0);
        }
        onHandQuarantined += lr.qualityBlockedQty || 0;
      });
    } else if (ledgerRaw.length > 0) {
      ledgerRaw.forEach(lr => {
        const blockedVal = (req.unitCode === 'KG' ? (lr.qualityBlockedKg || lr.qualityBlockedQty) : lr.qualityBlockedQty) || 0;
        if (blockedVal <= 0) return;
        if (lr.physicalCoilId && blockedCoilIds.has(lr.physicalCoilId)) {
          // Entire coil remainingWeightKg was already counted as onHandQuarantined in matchPhysicalCoils.
          return;
        }
        if (lr.physicalCoilId && countedCoilIds.has(lr.physicalCoilId)) {
          // Partial hold on a coil whose aggregate status is AVAILABLE: move blocked slice from unrestricted to quarantined.
          if (lr.ownership === 'COMPANY_OWNED') {
            onHandOwned = Math.max(0, onHandOwned - blockedVal);
          } else {
            onHandConsignment = Math.max(0, onHandConsignment - blockedVal);
          }
        }
        onHandQuarantined += blockedVal;
      });
    }

    // Add un-documented QC Hold overrides scoped strictly to RAW/WIP warehouses (never double-counted)
    const legacyQcHold = getQcHoldForMaterial(
      req.materialCode,
      materialPart?.id,
      matchingLotNumbers,
      req.unitCode,
      qcHoldsStore,
      alreadyAppliedMaterialHoldKeys
    );
    onHandQuarantined += legacyQcHold;

    // Active Reservations for this material code from the unified reservations store
    const activeRes = reservations.filter(r => {
      if (r.status !== 'ACTIVE') return false;
      return r.partCode === req.materialCode || (materialPart && r.partId === materialPart.id);
    });
    const reservedActive = activeRes.reduce((sum, r) => sum + (req.unitCode === 'KG' ? r.quantityKg : r.quantity), 0);

    // Effective usable stock (ATP): Unrestricted stock (never QI or Blocked) - Reserved
    const effectiveStock = includeConsignment ? onHandOwned + onHandConsignment : onHandOwned;
    const netAvailable = Math.max(0, effectiveStock - reservedActive - legacyQcHold);

    // 4.2. Planned Supply from PostgreSQL Purchase Requisitions (strict status, QC, horizon & receipt rules)
    const normalizedReqCode = req.materialCode.trim().toUpperCase();
    const matchingPrLines = prLinesInput.filter(prLine => {
      if (consumedPrLineIds.has(prLine.id)) return false;
      if (materialPart && prLine.partId === materialPart.id) return true;
      return String(prLine.partCode || '').trim().toUpperCase() === normalizedReqCode;
    });

    let openPrMicro = 0n;
    let plannedPrMicro = 0n;
    let plannedMarketPrMicro = 0n;
    let plannedSapcoPrMicro = 0n;
    let matchedSapcoPrMicro = 0n;
    let unmatchedSapcoPrMicro = 0n;
    let overduePrMicro = 0n;
    let inHorizonFuturePrMicro = 0n;
    let beyondHorizonPrMicro = 0n;
    let undatedPrMicro = 0n;
    let quarantinedPrMicro = 0n;
    let rejectedPrMicro = 0n;
    let scrapPrMicro = 0n;
    let returnedPrMicro = 0n;
    const prInfo: MrpPrCoverage[] = [];
    const sapcoPrAllocCandidates: {
      prLine: MrpPurchaseRequisitionLineSnapshot;
      prInfoIdx: number;
      remainingMicro: bigint;
      prDayNum: number;
    }[] = [];

    for (const prLine of matchingPrLines) {
      consumedPrLineIds.add(prLine.id);

      const reqQtyResolved = resolvePrLineUnitValue(
        prLine.requestedQty,
        prLine.requestedWeightKg,
        prLine.unitCode,
        req.unitCode
      );
      if (!reqQtyResolved.compatible || reqQtyResolved.value === null) {
        globalPlanningWarnings.push(
          `هشدار PR ${prLine.prNumber} (ردیف ${prLine.lineNumber}) برای ماده ${req.materialCode}: واحد ردیف (${prLine.unitCode}) بدون وزن معادل با واحد MRP (${req.unitCode}) قابل تبدیل نبود و در عرضه لحاظ نشد.`
        );
        continue;
      }

      const recQtyResolved = resolvePrLineUnitValue(
        prLine.receivedQty,
        prLine.receivedWeightKg,
        prLine.unitCode,
        req.unitCode
      );

      const requestedMicro = clampZeroMicro(toMicro6(reqQtyResolved.value));
      const lineReceivedMicro = recQtyResolved.compatible && recQtyResolved.value !== null
        ? clampZeroMicro(toMicro6(recQtyResolved.value))
        : 0n;

      const sameCanonicalPrUnit =
        String(prLine.unitCode || '').trim().toUpperCase() ===
        String(req.unitCode || '').trim().toUpperCase();
      const rawPrReqMicro = clampZeroMicro(toMicro6(prLine.requestedQty));
      const convertPrLineMetricToReqUnit = (rawVal: string | number | undefined | null): bigint => {
        const m = clampZeroMicro(toMicro6(rawVal ?? '0'));
        if (m <= 0n) return 0n;
        if (sameCanonicalPrUnit || rawPrReqMicro <= 0n) return m;
        return (m * requestedMicro + rawPrReqMicro / 2n) / rawPrReqMicro;
      };

      // Inspect live WP-MRP-2D reconciliation breakdown (or per-link breakdown fallback)
      // so released receipts are NEVER double-counted, quarantined stock keeps remaining supply=0
      // without closing the PR, and rejected/scrapped/returned/reversed qty reopens supply need.
      let activeReceivedMicro = 0n;
      let acceptedLinkedMicro = 0n;
      let quarantinedLinkedMicro = 0n;
      let rejectedLinkedMicro = 0n;
      let scrapLinkedMicro = 0n;
      let returnedLinkedMicro = 0n;
      let effectiveConsumedMicro = 0n;

      if (prLine.effectiveBreakdown && (prLine.receiptLinks?.length || 0) > 0) {
        const bd = prLine.effectiveBreakdown;
        activeReceivedMicro = convertPrLineMetricToReqUnit(bd.activeReceivedQty);
        acceptedLinkedMicro = convertPrLineMetricToReqUnit(bd.acceptedQty);
        quarantinedLinkedMicro = convertPrLineMetricToReqUnit(bd.quarantinedQty);
        rejectedLinkedMicro = convertPrLineMetricToReqUnit(bd.rejectedQty);
        scrapLinkedMicro = convertPrLineMetricToReqUnit(bd.scrapQty);
        returnedLinkedMicro = convertPrLineMetricToReqUnit(bd.reversedOrReturnedQty);
        effectiveConsumedMicro = acceptedLinkedMicro + quarantinedLinkedMicro;
      } else {
        for (const rl of prLine.receiptLinks || []) {
          const linkResolved = resolvePrLineUnitValue(
            rl.creditedQty ?? rl.lineQuantity ?? '0',
            rl.creditedWeightKg ?? rl.lineWeightKg ?? null,
            prLine.unitCode,
            req.unitCode
          );
          const linkMicro =
            linkResolved.compatible && linkResolved.value !== null
              ? clampZeroMicro(toMicro6(linkResolved.value))
              : 0n;

          const docPosting = String(rl.postingStatus || '').trim().toUpperCase();
          if (rl.isReversed || rl.documentIsReversed || docPosting === 'REVERSED') {
            returnedLinkedMicro += linkMicro;
            continue;
          }
          if (docPosting && docPosting !== 'POSTED') continue;
          const docStatus = String(rl.documentStatus || '').trim().toUpperCase();
          if (docStatus === 'CANCELLED') continue;
          if (linkMicro <= 0n) continue;

          activeReceivedMicro += linkMicro;

          if (
            rl.effectiveAcceptedQty !== undefined ||
            rl.effectiveQuarantinedQty !== undefined ||
            rl.effectiveRejectedQty !== undefined ||
            rl.effectiveScrapQty !== undefined ||
            rl.effectiveReturnedQty !== undefined
          ) {
            acceptedLinkedMicro += convertPrLineMetricToReqUnit(rl.effectiveAcceptedQty);
            quarantinedLinkedMicro += convertPrLineMetricToReqUnit(rl.effectiveQuarantinedQty);
            rejectedLinkedMicro += convertPrLineMetricToReqUnit(rl.effectiveRejectedQty);
            scrapLinkedMicro += convertPrLineMetricToReqUnit(rl.effectiveScrapQty);
            returnedLinkedMicro += convertPrLineMetricToReqUnit(rl.effectiveReturnedQty);
            continue;
          }

          const qStatus = String(rl.lineQualityStatus || 'AVAILABLE').trim().toUpperCase();
          if (qStatus === 'REJECTED') {
            rejectedLinkedMicro += linkMicro;
          } else if (qStatus === 'SCRAP') {
            scrapLinkedMicro += linkMicro;
          } else if (qStatus === 'RETURNED') {
            returnedLinkedMicro += linkMicro;
          } else if (PR_RELIABLE_QUALITY_STATUSES.has(qStatus)) {
            acceptedLinkedMicro += linkMicro;
          } else {
            quarantinedLinkedMicro += linkMicro;
          }
        }

        const totalActiveFulfilledMicro = acceptedLinkedMicro + quarantinedLinkedMicro;
        const hasNonFulfilledOutcome =
          rejectedLinkedMicro > 0n ||
          scrapLinkedMicro > 0n ||
          (returnedLinkedMicro > 0n && activeReceivedMicro === 0n && lineReceivedMicro === 0n);
        effectiveConsumedMicro = hasNonFulfilledOutcome
          ? totalActiveFulfilledMicro
          : maxMicro(lineReceivedMicro, totalActiveFulfilledMicro);
      }

      if (quarantinedLinkedMicro > 0n) {
        quarantinedPrMicro += quarantinedLinkedMicro;
        totalQuarantinedPrLinesCount++;
      }
      if (rejectedLinkedMicro > 0n) rejectedPrMicro += rejectedLinkedMicro;
      if (scrapLinkedMicro > 0n) scrapPrMicro += scrapLinkedMicro;
      if (returnedLinkedMicro > 0n) returnedPrMicro += returnedLinkedMicro;

      const remainingMicro = clampZeroMicro(requestedMicro - effectiveConsumedMicro);

      const reqStatusUpper = String(prLine.requisitionStatus || '').trim().toUpperCase();
      const lineStatusUpper = String(prLine.lineStatus || '').trim().toUpperCase();
      const isCancelledOrClosed =
        reqStatusUpper === 'CANCELLED' ||
        reqStatusUpper === 'CLOSED' ||
        lineStatusUpper === 'CANCELLED' ||
        lineStatusUpper === 'CLOSED';
      const isOpenStatus =
        !isCancelledOrClosed &&
        (reqStatusUpper === 'OPEN' || lineStatusUpper === 'OPEN');
      const isEligibleStatus =
        !isCancelledOrClosed &&
        !isOpenStatus &&
        PR_ELIGIBLE_STATUSES.has(reqStatusUpper) &&
        PR_ELIGIBLE_STATUSES.has(lineStatusUpper);

      const prDayNum = prLine.requiredDate
        ? parseCalendarDayInFactoryTimezone(prLine.requiredDate, KPIMS_FACTORY_TIMEZONE)
        : NaN;
      const isUndated = !prLine.requiredDate || Number.isNaN(prDayNum);
      const isOverdue = !isUndated && prDayNum < todayDayNum;
      const isBeyondHorizon = hasHorizonFilter && !isUndated && prDayNum > horizonCutoffDayNum;

      const horizonBucket: MrpPrHorizonBucket = isUndated
        ? 'UNDATED'
        : isBeyondHorizon
          ? 'BEYOND_HORIZON'
          : isOverdue
            ? 'OVERDUE'
            : 'IN_HORIZON';

      let includedInPlannedSupply = false;
      let eligibleLineMicro = 0n;

      if (isOpenStatus) {
        openPrMicro += remainingMicro;
        totalOpenPrLinesCount++;
      } else if (isEligibleStatus && remainingMicro > 0n) {
        if (isUndated) {
          undatedPrMicro += remainingMicro;
          totalUndatedPrLinesCount++;
        } else if (isBeyondHorizon) {
          beyondHorizonPrMicro += remainingMicro;
          totalBeyondHorizonPrLinesCount++;
        } else {
          includedInPlannedSupply = true;
          eligibleLineMicro = remainingMicro;
          plannedPrMicro += remainingMicro;

          if (isOverdue) {
            overduePrMicro += remainingMicro;
            totalOverduePrLinesCount++;
          } else {
            inHorizonFuturePrMicro += remainingMicro;
          }

          if (prLine.supplySource === 'SAPCO_CONTRACT') {
            plannedSapcoPrMicro += remainingMicro;
          } else {
            plannedMarketPrMicro += remainingMicro;
          }
        }
      }

      const prInfoIdx = prInfo.length;
      prInfo.push({
        prNumber: prLine.prNumber,
        requisitionId: prLine.requisitionId,
        lineId: prLine.id,
        lineNumber: prLine.lineNumber,
        requisitionStatus: prLine.requisitionStatus,
        lineStatus: prLine.lineStatus,
        supplySource: prLine.supplySource,
        materialContractId: prLine.materialContractId,
        materialContractNumber: prLine.materialContractNumber ?? null,
        unitCode: prLine.unitCode,
        requestedQty: micro6ToNumber(requestedMicro),
        activeReceivedQty: micro6ToNumber(activeReceivedMicro),
        acceptedQty: micro6ToNumber(acceptedLinkedMicro),
        receivedQty: micro6ToNumber(lineReceivedMicro),
        quarantinedQty: micro6ToNumber(quarantinedLinkedMicro),
        rejectedQty: micro6ToNumber(rejectedLinkedMicro),
        scrapQty: micro6ToNumber(scrapLinkedMicro),
        reversedOrReturnedQty: micro6ToNumber(returnedLinkedMicro),
        remainingSupplyNeedQty: micro6ToNumber(remainingMicro),
        effectiveQualityStatus: prLine.effectiveBreakdown?.effectiveQualityStatus,
        eligibleQty: micro6ToNumber(eligibleLineMicro),
        requiredDate: prLine.requiredDate,
        horizonBucket,
        isIncludedInPlannedSupply: includedInPlannedSupply,
        contractMatchStatus:
          includedInPlannedSupply && prLine.supplySource === 'SAPCO_CONTRACT'
            ? 'UNMATCHED'
            : 'NOT_APPLICABLE',
      });

      if (includedInPlannedSupply && prLine.supplySource === 'SAPCO_CONTRACT' && eligibleLineMicro > 0n) {
        sapcoPrAllocCandidates.push({
          prLine,
          prInfoIdx,
          remainingMicro: eligibleLineMicro,
          prDayNum,
        });
      }
    }

    if (plannedPrMicro > 0n) {
      totalPlannedPrMaterialsCount++;
    }

    // 4.3. Open Contracts with SAPCO / Suppliers
    // Enforce contract validity window, strict normalized technical matching, and true deterministic FIFO
    // (1. endDate ASC, 2. startDate ASC, 3. createdAt ASC) before deducting bound & unlinked SAPCO PRs.
    const contractRejectionReasonsById = new Map<string, string>();
    const contractRejectionReasonsByNum = new Map<string, string>();
    const contractWorkingEntries: ContractWorkingEntry[] = [];

    for (const c of contracts) {
      const validity = evaluateSapcoContractValidity(c, todayDayNum);
      if (!validity.valid) {
        if (c.id) contractRejectionReasonsById.set(c.id, validity.reason || 'قرارداد معتبر نیست.');
        if (c.contractNumber) {
          contractRejectionReasonsByNum.set(
            c.contractNumber.trim().toUpperCase(),
            validity.reason || 'قرارداد معتبر نیست.'
          );
        }
        continue;
      }

      const techMatch = evaluateSapcoContractTechnicalMatch(c, req, materialPart, undefined);
      if (!techMatch.matched) {
        if (c.id) contractRejectionReasonsById.set(c.id, techMatch.reason || 'عدم تطبیق فنی قرارداد.');
        if (c.contractNumber) {
          contractRejectionReasonsByNum.set(
            c.contractNumber.trim().toUpperCase(),
            techMatch.reason || 'عدم تطبیق فنی قرارداد.'
          );
        }
        continue;
      }

      const rawRemaining = techMatch.lineMatch
        ? req.unitCode === 'KG'
          ? techMatch.lineMatch.remainingKg
          : techMatch.lineMatch.remainingQty
        : Math.max(0, c.allocatedWeightKg - c.totalReceivedKg);
      let remainingMicro = clampZeroMicro(toMicro6(rawRemaining));

      if (!techMatch.lineMatch && c.id) {
        if (sharedHeaderContractRemainingMicro.has(c.id)) {
          remainingMicro = minMicro(remainingMicro, sharedHeaderContractRemainingMicro.get(c.id)!);
        } else {
          sharedHeaderContractRemainingMicro.set(c.id, remainingMicro);
        }
      }

      contractWorkingEntries.push({
        contract: c,
        remainingMicro,
        lineMatch: techMatch.lineMatch,
        startDayNum: validity.startDayNum,
        endDayNum: validity.endDayNum,
        startMs: validity.startMs,
        endMs: validity.endMs,
        createdAtMs: validity.createdAtMs,
      });
    }

    // Deterministic FIFO sort: 1) endDate ASC, 2) startDate ASC, 3) createdAt ASC, 4) contractNumber/id ASC
    contractWorkingEntries.sort(compareContractsFifo);

    const comparePrCandidates = (
      a: (typeof sapcoPrAllocCandidates)[number],
      b: (typeof sapcoPrAllocCandidates)[number]
    ) => {
      if (a.prDayNum !== b.prDayNum) return a.prDayNum - b.prDayNum;
      const numCmp = String(a.prLine.prNumber || '').localeCompare(String(b.prLine.prNumber || ''));
      if (numCmp !== 0) return numCmp;
      if (a.prLine.lineNumber !== b.prLine.lineNumber) return a.prLine.lineNumber - b.prLine.lineNumber;
      return String(a.prLine.id || '').localeCompare(String(b.prLine.id || ''));
    };

    const boundSapcoCandidates = sapcoPrAllocCandidates
      .filter(c => Boolean(c.prLine.materialContractId || c.prLine.materialContractNumber))
      .sort(comparePrCandidates);
    const unlinkedSapcoCandidates = sapcoPrAllocCandidates
      .filter(c => !c.prLine.materialContractId && !c.prLine.materialContractNumber)
      .sort(comparePrCandidates);

    // Pass 1: Bound SAPCO PRs (with materialContractId / materialContractNumber) — validate contract & specs BEFORE deducting
    for (const candidate of boundSapcoCandidates) {
      const { prLine, prInfoIdx, remainingMicro } = candidate;
      const targetId = prLine.materialContractId ? String(prLine.materialContractId).trim() : '';
      const targetNumUpper = prLine.materialContractNumber
        ? String(prLine.materialContractNumber).trim().toUpperCase()
        : '';

      const matchingEntry = contractWorkingEntries.find(
        e =>
          (targetId && e.contract.id === targetId) ||
          (targetNumUpper && String(e.contract.contractNumber || '').trim().toUpperCase() === targetNumUpper)
      );

      if (!matchingEntry) {
        const specificReason =
          (targetId ? contractRejectionReasonsById.get(targetId) : undefined) ||
          (targetNumUpper ? contractRejectionReasonsByNum.get(targetNumUpper) : undefined) ||
          `قرارداد ارجاع‌شده (${prLine.materialContractNumber || prLine.materialContractId}) در فهرست قراردادهای معتبر یافت نشد.`;

        unmatchedSapcoPrMicro += remainingMicro;
        totalUnmatchedSapcoPrLinesCount++;
        prInfo[prInfoIdx] = {
          ...prInfo[prInfoIdx],
          contractMatchStatus: 'UNMATCHED',
          matchedContractNumbers: [],
          matchedSapcoQty: 0,
          unmatchedSapcoQty: micro6ToNumber(remainingMicro),
          contractMatchReason: specificReason,
        };
        globalPlanningWarnings.push(
          `هشدار عدم انطباق قرارداد PR ${prLine.prNumber} (ردیف ${prLine.lineNumber}) برای ماده ${req.materialCode}: ${specificReason}`
        );
        continue;
      }

      const prTechMatch = evaluateSapcoContractTechnicalMatch(
        matchingEntry.contract,
        req,
        materialPart,
        prLine
      );
      if (!prTechMatch.matched) {
        const reason = prTechMatch.reason || 'عدم تطبیق فنی ردیف PR با قرارداد انتخاب‌شده.';
        unmatchedSapcoPrMicro += remainingMicro;
        totalUnmatchedSapcoPrLinesCount++;
        prInfo[prInfoIdx] = {
          ...prInfo[prInfoIdx],
          contractMatchStatus: 'UNMATCHED',
          matchedContractNumbers: [],
          matchedSapcoQty: 0,
          unmatchedSapcoQty: micro6ToNumber(remainingMicro),
          contractMatchReason: reason,
        };
        globalPlanningWarnings.push(
          `هشدار عدم انطباق فنی PR ${prLine.prNumber} (ردیف ${prLine.lineNumber}) با قرارداد ${matchingEntry.contract.contractNumber}: ${reason}`
        );
        continue;
      }

      const deducted = minMicro(matchingEntry.remainingMicro, remainingMicro);
      matchingEntry.remainingMicro = clampZeroMicro(matchingEntry.remainingMicro - deducted);
      if (!matchingEntry.lineMatch && matchingEntry.contract.id) {
        sharedHeaderContractRemainingMicro.set(
          matchingEntry.contract.id,
          matchingEntry.remainingMicro
        );
      }

      const unmatchedMicro = clampZeroMicro(remainingMicro - deducted);
      matchedSapcoPrMicro += deducted;
      unmatchedSapcoPrMicro += unmatchedMicro;

      const matchStatus: MrpPrCoverage['contractMatchStatus'] =
        unmatchedMicro === 0n
          ? 'MATCHED'
          : deducted > 0n
            ? 'PARTIALLY_MATCHED'
            : 'UNMATCHED';

      if (unmatchedMicro > 0n) {
        totalUnmatchedSapcoPrLinesCount++;
        globalPlanningWarnings.push(
          `هشدار مازاد سهمیه PR ${prLine.prNumber} (ردیف ${prLine.lineNumber}) روی قرارداد ${matchingEntry.contract.contractNumber}: مقدار ${micro6ToNumber(unmatchedMicro)} ${req.unitCode} بیش از مانده سهمیه قرارداد است.`
        );
      }

      prInfo[prInfoIdx] = {
        ...prInfo[prInfoIdx],
        contractMatchStatus: matchStatus,
        matchedContractNumbers: deducted > 0n ? [matchingEntry.contract.contractNumber] : [],
        matchedSapcoQty: micro6ToNumber(deducted),
        unmatchedSapcoQty: micro6ToNumber(unmatchedMicro),
        contractMatchReason:
          unmatchedMicro > 0n
            ? 'مانده سهمیه قرارداد انتخاب‌شده برای پوشش کامل PR کافی نیست.'
            : undefined,
      };
    }

    // Pass 2: Unlinked SAPCO_CONTRACT PRs — allocate FIFO only across technically proven & valid contracts
    for (const candidate of unlinkedSapcoCandidates) {
      const { prLine, prInfoIdx, remainingMicro } = candidate;
      let unallocated = remainingMicro;
      let matchedMicro = 0n;
      const matchedContractNumbers: string[] = [];
      let hadTechnicallyEligibleContract = false;
      let firstPrMismatchReason: string | undefined;

      for (const entry of contractWorkingEntries) {
        if (unallocated <= 0n) break;
        const prTechMatch = evaluateSapcoContractTechnicalMatch(
          entry.contract,
          req,
          materialPart,
          prLine
        );
        if (!prTechMatch.matched) {
          if (!firstPrMismatchReason) firstPrMismatchReason = prTechMatch.reason;
          continue;
        }
        hadTechnicallyEligibleContract = true;
        if (entry.remainingMicro <= 0n) continue;

        const deducted = minMicro(entry.remainingMicro, unallocated);
        if (deducted <= 0n) continue;
        entry.remainingMicro = clampZeroMicro(entry.remainingMicro - deducted);
        if (!entry.lineMatch && entry.contract.id) {
          sharedHeaderContractRemainingMicro.set(entry.contract.id, entry.remainingMicro);
        }
        unallocated = clampZeroMicro(unallocated - deducted);
        matchedMicro += deducted;
        matchedContractNumbers.push(entry.contract.contractNumber);
      }

      matchedSapcoPrMicro += matchedMicro;
      unmatchedSapcoPrMicro += unallocated;

      const matchStatus: MrpPrCoverage['contractMatchStatus'] =
        unallocated === 0n
          ? 'MATCHED'
          : matchedMicro > 0n
            ? 'PARTIALLY_MATCHED'
            : 'UNMATCHED';

      let unmatchedReason: string | undefined;
      if (unallocated > 0n) {
        totalUnmatchedSapcoPrLinesCount++;
        if (!hadTechnicallyEligibleContract) {
          unmatchedReason =
            firstPrMismatchReason ||
            `قرارداد فعال و منطبق از نظر فنی (گرید، ضخامت و مشخصات قطعه) برای ماده ${req.materialCode} یافت نشد.`;
        } else {
          unmatchedReason =
            'مانده سهمیه قراردادهای معتبر و منطبق ساپکو برای پوشش کامل این PR کافی نیست.';
        }
      }

      prInfo[prInfoIdx] = {
        ...prInfo[prInfoIdx],
        contractMatchStatus: matchStatus,
        matchedContractNumbers,
        matchedSapcoQty: micro6ToNumber(matchedMicro),
        unmatchedSapcoQty: micro6ToNumber(unallocated),
        contractMatchReason: unmatchedReason,
      };
    }

    totalUnmatchedSapcoPrQuantityMicro += unmatchedSapcoPrMicro;

    let openContractMicro = 0n;
    const contractInfo: MrpContractCoverage[] = [];

    for (const entry of contractWorkingEntries) {
      if (entry.remainingMicro > 0n) {
        openContractMicro += entry.remainingMicro;
        const c = entry.contract;
        contractInfo.push({
          contractNumber: c.contractNumber,
          supplierName: c.customerName || 'شرکت ساپکو (تأمین قطعات ایران‌خودرو)',
          allocatedQuotaKg: c.allocatedWeightKg,
          remainingKg: micro6ToNumber(entry.remainingMicro),
          expectedDeliveryDate: c.endDate ? c.endDate.slice(0, 10) : 'در حال تحویل',
        });
      }
    }

    // Compare in the material's native MRP demand unit using exact DECIMAL(18,6) BigInt arithmetic
    const demandInBaseUnit = req.unitCode === 'KG' ? req.totalWeightKg : req.totalQuantity;
    const demandMicro = clampZeroMicro(toMicro6(demandInBaseUnit));
    const netAvailableMicro = clampZeroMicro(toMicro6(netAvailable));

    const shortageBeforePrMicro = clampZeroMicro(demandMicro - netAvailableMicro);
    const coveredByPrMicro = minMicro(shortageBeforePrMicro, plannedPrMicro);
    const shortageAfterPrMicro = clampZeroMicro(shortageBeforePrMicro - coveredByPrMicro);
    const coveredByContractMicro = minMicro(shortageAfterPrMicro, openContractMicro);
    const hardShortageMicro = clampZeroMicro(shortageAfterPrMicro - coveredByContractMicro);

    const openContractQuantity = micro6ToNumber(openContractMicro);
    const shortageBeforePr = micro6ToNumber(shortageBeforePrMicro);
    const coveredByPr = micro6ToNumber(coveredByPrMicro);
    const shortageQuantity = micro6ToNumber(shortageAfterPrMicro);
    const coveredByContract = micro6ToNumber(coveredByContractMicro);
    const hardShortageQuantity = micro6ToNumber(hardShortageMicro);

    let severity: 'OK' | 'SHORTAGE_COVERED_BY_CONTRACT' | 'HARD_SHORTAGE' = 'OK';
    if (shortageQuantity > 0) {
      severity = hardShortageQuantity === 0 ? 'SHORTAGE_COVERED_BY_CONTRACT' : 'HARD_SHORTAGE';
    }

    materialRows.push({
      materialId: materialPart?.id || `MAT-${req.materialCode}`,
      materialCode: req.materialCode,
      materialName: req.materialName,
      materialGrade: req.grade,
      thicknessMm: req.thicknessMm,
      widthMm: req.widthMm,
      unitCode: req.unitCode,
      requiredQuantity: req.totalQuantity,
      requiredWeightKg: req.totalWeightKg,
      onHandOwned: Math.round(onHandOwned * 10) / 10,
      onHandConsignment: Math.round(onHandConsignment * 10) / 10,
      onHandQuarantined: Math.round(onHandQuarantined * 10) / 10,
      reservedActive: Math.round(reservedActive * 10) / 10,
      netAvailable: Math.round(netAvailable * 10) / 10,
      openContractQuantity,
      shortageBeforePr,
      openPrQuantity: micro6ToNumber(openPrMicro),
      plannedPrQuantity: micro6ToNumber(plannedPrMicro),
      plannedMarketPrQuantity: micro6ToNumber(plannedMarketPrMicro),
      plannedSapcoPrQuantity: micro6ToNumber(plannedSapcoPrMicro),
      matchedSapcoPrQuantity: micro6ToNumber(matchedSapcoPrMicro),
      unmatchedSapcoPrQuantity: micro6ToNumber(unmatchedSapcoPrMicro),
      overduePrQuantity: micro6ToNumber(overduePrMicro),
      inHorizonFuturePrQuantity: micro6ToNumber(inHorizonFuturePrMicro),
      beyondHorizonPrQuantity: micro6ToNumber(beyondHorizonPrMicro),
      undatedPrQuantity: micro6ToNumber(undatedPrMicro),
      quarantinedPrQuantity: micro6ToNumber(quarantinedPrMicro),
      rejectedPrQuantity: micro6ToNumber(rejectedPrMicro),
      scrapPrQuantity: micro6ToNumber(scrapPrMicro),
      returnedPrQuantity: micro6ToNumber(returnedPrMicro),
      coveredByPr,
      shortageQuantity,
      coveredByContract,
      hardShortageQuantity,
      severity,
      demandedByParts: req.demandedByParts,
      contractInfo,
      prInfo: prInfo.length > 0 ? prInfo : undefined,
      matchingCoils: matchingCoilInfos,
    });
  });

  materialRows.sort((a, b) => {
    const sevScore = { HARD_SHORTAGE: 3, SHORTAGE_COVERED_BY_CONTRACT: 2, OK: 1 };
    return sevScore[b.severity] - sevScore[a.severity] || b.shortageQuantity - a.shortageQuantity;
  });

  const okCount = materialRows.filter(m => m.severity === 'OK').length;
  const contractCoveredCount = materialRows.filter(m => m.severity === 'SHORTAGE_COVERED_BY_CONTRACT').length;
  const hardShortagesCount = materialRows.filter(m => m.severity === 'HARD_SHORTAGE').length;
  const totalGrossWeightKg = materialRows.reduce((sum, m) => sum + m.requiredWeightKg, 0);
  const totalShortageWeightKg = materialRows.reduce(
    (sum, m) => sum + (m.unitCode === 'KG' ? m.hardShortageQuantity : m.hardShortageQuantity * 0.01),
    0
  );
  const totalFinishedGoodsDemandPieces = partRows.reduce((sum, p) => sum + p.grossDemand, 0);
  const totalUndatedDemandPieces = partRows.reduce((sum, p) => sum + (p.undatedDemand || 0), 0);
  const totalOpenDemandPieces = partRows.reduce(
    (sum, p) => sum + (p.totalOpenDemand ?? p.grossDemand),
    0
  );
  const totalNetProductionPieces = partRows.reduce((sum, p) => sum + p.netRequirement, 0);

  if (undatedOrderLines > 0) {
    globalPlanningWarnings.push(
      `هشدار برنامه‌ریزی: تعداد ${undatedOrderLines} ردیف سفارش مشتری (${totalUndatedDemandPieces} عدد) فاقد تاریخ سررسید معتبر بوده و به صورت «تقاضای بدون تاریخ (Undated)» تفکیک شدند؛ این اقلام به صورت خودکار وارد افق زمانی برنامه‌ریزی نشده‌اند.`
    );
  }
  if (totalOverduePrLinesCount > 0) {
    globalPlanningWarnings.push(
      `هشدار درخواست خرید معوق (Overdue PR): تعداد ${totalOverduePrLinesCount} ردیف درخواست خرید تأیید/سفارش‌شده دارای تاریخ نیاز سررسیدگذشته هستند و نیازمند پیگیری تدارکات می‌باشند.`
    );
  }
  if (totalOpenPrLinesCount > 0) {
    globalPlanningWarnings.push(
      `اطلاعیه PR باز (OPEN): تعداد ${totalOpenPrLinesCount} ردیف درخواست خرید در وضعیت OPEN قرار دارند و تا پیش از تأیید نهایی از کسری MRP کسر نمی‌شوند.`
    );
  }
  if (totalQuarantinedPrLinesCount > 0) {
    globalPlanningWarnings.push(
      `هشدار کنترل کیفیت PR: تعداد ${totalQuarantinedPrLinesCount} ردیف درخواست خرید دارای رسید قرنطینه‌شده/مسدود هستند که به‌عنوان عرضه قابل اتکا محسوب نشده‌اند.`
    );
  }
  if (totalBeyondHorizonPrLinesCount > 0) {
    globalPlanningWarnings.push(
      `اطلاعیه PR خارج از افق: تعداد ${totalBeyondHorizonPrLinesCount} ردیف درخواست خرید خارج از افق زمانی فعلی قرار داشته و از کسری افق جاری کسر نشده‌اند.`
    );
  }
  if (totalUndatedPrLinesCount > 0) {
    globalPlanningWarnings.push(
      `هشدار PR بدون تاریخ معتبر: تعداد ${totalUndatedPrLinesCount} ردیف درخواست خرید فاقد تاریخ نیاز معتبر بوده و در عرضه افق جاری لحاظ نشده‌اند.`
    );
  }
  if (totalUnmatchedSapcoPrLinesCount > 0) {
    globalPlanningWarnings.push(
      `هشدار SAPCO PR بدون قرارداد منطبق: تعداد ${totalUnmatchedSapcoPrLinesCount} ردیف درخواست ساپکو (مجموعاً ${micro6ToNumber(totalUnmatchedSapcoPrQuantityMicro)}) بدون قرارداد فعال و منطبق از نظر فنی بوده یا مازاد بر سهمیه قرارداد است.`
    );
  }

  const notes: string[] = [
    'محاسبه نیازمندی بر اساس سفارشات قطعی باز، موجودی زنده انبارها و انفجار چندسطحی درخت محصول (BOM) انجام شده است.',
    'موجودی امانی ساپکو در کنار موجودی ملکی کارخانه تفکیک شده و اقلام در قرنطینه کیفی (QC Hold) از موجودی آزاد کسر گردیده‌اند.',
    'رزروهای قطعی دستور کارها (Reservations) از سیستم واحد انبار خوانده شده و مانع از دوباره‌تخصیص موجودی می‌شوند.',
    ...globalPlanningWarnings,
  ];

  return {
    ranAt: new Date().toISOString(),
    ranAtFa: getJalaliNowString(),
    scope: {
      orderLinesCount: totalOrderLines,
      partsCount: partRows.length,
      withNetRequirementCount: partRows.filter(p => p.netRequirement > 0).length,
      overdueOrderLinesCount: overdueOrderLines,
      futureOrderLinesCount: futureOrderLines,
      beyondHorizonOrderLinesCount: beyondHorizonOrderLines,
      undatedOrderLinesCount: undatedOrderLines,
      horizonDays,
      todayDate: todayDateIso,
      horizonCutoffDate: horizonCutoffDateIso,
      businessTimezone: KPIMS_FACTORY_TIMEZONE,
      dataSource,
    },
    parts: partRows,
    materials: materialRows,
    summary: {
      materialsConsidered: materialRows.length,
      ok: okCount,
      contractCovered: contractCoveredCount,
      hardShortages: hardShortagesCount,
      totalGrossWeightKg: Math.round(totalGrossWeightKg * 1000) / 1000,
      totalShortageWeightKg: Math.round(totalShortageWeightKg * 10) / 10,
      totalFinishedGoodsDemandPieces,
      totalUndatedDemandPieces,
      totalOpenDemandPieces,
      totalNetProductionPieces,
      totalPlannedPrMaterialsCount,
      totalOverduePrLinesCount,
      totalOpenPrLinesCount,
      totalBeyondHorizonPrLinesCount,
      totalQuarantinedPrLinesCount,
      totalUnmatchedSapcoPrLinesCount,
      totalUnmatchedSapcoPrQuantity: micro6ToNumber(totalUnmatchedSapcoPrQuantityMicro),
    },
    notes,
  };
}

/**
 * Helper: Sum actual material already issued to an MO from posted Inventory Documents and Coil Issue Records
 */
function getAlreadyIssuedQtyForMoMaterial(
  moNumber: string,
  materialCode: string,
  unitCode: string,
  inventoryDocs: InventoryDocument[],
  coilIssueRecords: CoilIssueReturnRecord[],
  physicalCoils: PhysicalCoil[] = []
): number {
  let issuedFromDocs = 0;
  for (const doc of inventoryDocs) {
    if (doc.postingStatus !== 'POSTED') continue;
    if (doc.documentType !== 'ISSUE_RAW_MATERIAL' && doc.documentType !== 'TRANSFER') continue;
    if (doc.referenceNumber !== moNumber) continue;
    for (const line of doc.lines) {
      if (line.partCode === materialCode) {
        issuedFromDocs += unitCode === 'KG' ? Number(line.quantityKg || line.quantity || 0) : Number(line.quantity || 0);
      }
    }
  }

  let issuedFromCoilRecords = 0;
  if (unitCode === 'KG' && Array.isArray(coilIssueRecords)) {
    for (const rec of coilIssueRecords) {
      const matchedCoil = physicalCoils.find(pc => pc.id === rec.coilId || pc.coilId === rec.coilId);
      if (rec.manufacturingOrderId === moNumber && (!matchedCoil || matchedCoil.partCode === materialCode)) {
        issuedFromCoilRecords += Math.max(0, Number(rec.issuedWeightKg || 0) - Number(rec.returnedWeightKg || 0));
      }
    }
  }

  return Math.round(Math.max(issuedFromDocs, issuedFromCoilRecords) * 100) / 100;
}

/**
 * Pre-Issue Check: Verifies whether material for a specific Manufacturing Order is ready to issue
 */
export function checkMoMaterialAvailability(
  moId: string,
  runtimeSnapshot?: MrpRuntimeStoresSnapshot
): MoMaterialCheckResult | null {
  const liveSnapshot = runtimeSnapshot ?? getLiveStores();
  const mos = liveSnapshot.manufacturingOrders ?? manufacturingOrdersStore;
  const mo = mos.find(m => m.id === moId || m.moNumber === moId);
  if (!mo) return null;

  const {
    parts,
    physicalCoils,
    inventoryDocs,
    reservations,
    coilIssueRecords,
  } = liveSnapshot;
  const boms = liveSnapshot.boms ?? getAllBoms();
  const qcHoldsStore = liveSnapshot.qcHolds ?? serverQcHoldStore;
  const bom = boms.find(b => b.assemblyPartId === mo.partId || b.assemblyPartCode === mo.partCode);
  const moPart = parts.find(p => p.id === mo.partId || p.code === mo.partCode);
  const balances = liveSnapshot.stockBalances
    ? liveSnapshot.stockBalances
    : calculateDetailedStockBalances(inventoryDocs, reservations, parts, qcHoldsStore).balances;

  const lines: MoMaterialCheckLine[] = [];
  let allReady = true;

  if (bom && bom.components.length > 0) {
    bom.components.forEach(cmp => {
      const cmpPart = parts.find(p => p.id === cmp.componentPartId || p.code === cmp.componentPartCode);
      const isNonMassRawMaterial =
        cmpPart?.category === 'RAW_MATERIAL' && cmpPart.unit !== 'KG' && cmp.unit !== 'KG';
      const isRawSheet =
        (cmp.componentType === 'RAW_SHEET' && !isNonMassRawMaterial) ||
        (cmpPart?.category === 'RAW_MATERIAL' && cmpPart.unit === 'KG');
      const resolvedRaw = isRawSheet
        ? resolveRawMaterialForSheetComponent(parts, cmpPart, moPart, cmp.componentPartName, cmp.componentPartCode)
        : null;

      const checkPartCode = resolvedRaw ? resolvedRaw.materialCode : cmp.componentPartCode;
      const checkPartName = resolvedRaw ? `${cmp.componentPartName} → ${resolvedRaw.materialName}` : cmp.componentPartName;
      const checkUnit = resolvedRaw ? 'KG' : cmp.unit;
      const catalogPart = parts.find(p => p.code === checkPartCode || p.id === cmp.componentPartId);

      const demandCalc = calculateBomComponentDemand(cmp, mo.targetQuantity, catalogPart);
      const requiredWeightKg = demandCalc.requiredWeightKg;
      const requiredQty = checkUnit === 'KG' ? requiredWeightKg : demandCalc.requiredQuantity;

      const alreadyIssuedQuantity = getAlreadyIssuedQtyForMoMaterial(
        mo.moNumber,
        checkPartCode,
        checkUnit,
        inventoryDocs,
        coilIssueRecords,
        physicalCoils
      );
      const remainingRequired = Math.max(0, Math.round((requiredQty - alreadyIssuedQuantity) * 100) / 100);

      // On-hand approved stock in plant (Coils for KG, Raw/WIP Warehouse Ledger for PCS or sheet-without-coil)
      let onHandApproved = 0;
      const matchingLots = new Set<string>();

      if (checkUnit === 'KG') {
        const gradeToMatch = resolvedRaw?.grade || catalogPart?.materialGrade || moPart?.materialGrade || 'DC01A';
        const matchingPhysicalCoils = physicalCoils.filter(pc => {
          const isBlocked =
            pc.qualityStatus === 'QUALITY_BLOCKED' ||
            pc.qualityStatus === 'QUARANTINE' ||
            pc.physicalStatus === 'BLOCKED' ||
            pc.physicalStatus === 'CONSUMED';
          if (isBlocked || (pc.remainingWeightKg || 0) <= 0) return false;
          return (
            pc.partCode === checkPartCode ||
            (pc.materialGrade || '').toLowerCase() === gradeToMatch.toLowerCase()
          );
        });
        matchingPhysicalCoils.forEach(pc => {
          if (pc.coilId) matchingLots.add(pc.coilId);
          onHandApproved += Number(pc.remainingWeightKg || 0);
        });
      }

      let heldInQiOrBlocked = 0;
      const alreadyAppliedCheckHoldKeys = new Set<string>();
      if (onHandApproved === 0) {
        const ledgerEntries = balances.filter(b => {
          const codeMatch = b.partCode === checkPartCode || (catalogPart && b.partId === catalogPart.id);
          if (!codeMatch) return false;
          return isRawOrWipWarehouseId(b.warehouseId);
        });
        ledgerEntries.forEach(le => {
          if (le.lotNumber) matchingLots.add(le.lotNumber);
          if (qcHoldsStore[le.id]) alreadyAppliedCheckHoldKeys.add(le.id);
          if (le.lotNumber && qcHoldsStore[le.lotNumber]) {
            const h = qcHoldsStore[le.lotNumber];
            if (!h.warehouseId || h.warehouseId === le.warehouseId) {
              alreadyAppliedCheckHoldKeys.add(le.lotNumber);
            }
          }
          const partWhKey = `${le.partId}-${le.warehouseId}`;
          if (qcHoldsStore[partWhKey]) alreadyAppliedCheckHoldKeys.add(partWhKey);
          onHandApproved += Math.max(0, le.unrestrictedQty ?? ((le.physicalQty || 0) - (le.qualityBlockedQty || 0)));
          heldInQiOrBlocked += (le.qualityInspectionQty || 0) + (le.blockedQty || 0);
        });
      }

      const qcHeld = getQcHoldForMaterial(
        checkPartCode,
        catalogPart?.id,
        matchingLots,
        checkUnit,
        qcHoldsStore,
        alreadyAppliedCheckHoldKeys
      );
      onHandApproved = Math.max(0, Math.round((onHandApproved - qcHeld) * 100) / 100);
      const totalHeldForDiag = Math.round((heldInQiOrBlocked + qcHeld) * 100) / 100;

      // Reservations STRICTLY filtered to this component partCode/partId
      const matchingReservations = reservations.filter(
        r =>
          r.status === 'ACTIVE' &&
          (r.partCode === checkPartCode || (catalogPart && r.partId === catalogPart.id))
      );

      const resForThisMo = matchingReservations
        .filter(r => r.reservedFor.includes(mo.moNumber))
        .reduce((sum, r) => sum + (checkUnit === 'KG' ? (r.quantityKg || r.quantity) : r.quantity), 0);

      const resForOthers = matchingReservations
        .filter(r => !r.reservedFor.includes(mo.moNumber))
        .reduce((sum, r) => sum + (checkUnit === 'KG' ? (r.quantityKg || r.quantity) : r.quantity), 0);

      const availableForThisMo = Math.max(0, Math.round((onHandApproved - resForThisMo - resForOthers) * 100) / 100);
      const shortageQuantity = Math.max(
        0,
        Math.round((remainingRequired - resForThisMo - availableForThisMo) * 100) / 100
      );

      let status: 'NOT_REQUIRED' | 'READY' | 'SHORTAGE' = 'READY';
      if (remainingRequired <= 0) {
        status = 'NOT_REQUIRED';
      } else if (shortageQuantity > 0) {
        status = 'SHORTAGE';
        allReady = false;
      }

      lines.push({
        materialId: catalogPart?.id || cmp.componentPartId || cmp.id,
        materialCode: checkPartCode,
        materialName: checkPartName,
        materialGrade: resolvedRaw?.grade || catalogPart?.materialGrade,
        thicknessMm: resolvedRaw?.thicknessMm || catalogPart?.thicknessMm,
        unitCode: checkUnit,
        requiredQuantity: requiredQty,
        requiredWeightKg,
        alreadyIssuedQuantity,
        remainingRequired,
        onHandApproved,
        reservedForThisMo: resForThisMo,
        reservedForOthers: resForOthers,
        availableForThisMo,
        shortageQuantity,
        status,
        notes: [
          cmp.supplierSource === 'SAPCO_CONSIGNMENT' ? 'تأمین امانی ساپکو' : 'تأمین داخلی کارخانه',
          `اتصال در مرحله OP${cmp.stageJoinedStepNumber}`,
          ...(totalHeldForDiag > 0 ? [`موجودی قرنطینه/مسدود (غیرقابل تخصیص): ${totalHeldForDiag} ${checkUnit}`] : []),
        ],
      });
    });
  } else {
    // Single-part sheet metal check resolved dynamically from the MO part's explicit specification.
    // Never apply an implicit 15% scrap allowance without an explicit engineering basis.
    const resolved = resolveRawMaterialForSheetComponent(parts, undefined, moPart, mo.partName, mo.partCode);
    const rawPart = parts.find(p => p.code === resolved.materialCode);
    const unitWeight =
      typeof moPart?.weightPerUnitKg === 'number' && Number.isFinite(moPart.weightPerUnitKg) && moPart.weightPerUnitKg > 0
        ? moPart.weightPerUnitKg
        : 0;
    const explicitScrapNorm = Number((moPart as any)?.scrapNormPercent ?? 0);
    const validExplicitScrapRatio =
      Number.isFinite(explicitScrapNorm) && explicitScrapNorm > 0 && explicitScrapNorm < 100
        ? explicitScrapNorm / 100
        : 0;
    const perUnitGrossWeight =
      unitWeight > 0
        ? validExplicitScrapRatio > 0
          ? unitWeight / (1 - validExplicitScrapRatio)
          : unitWeight
        : 0;
    const requiredWeightKg =
      perUnitGrossWeight > 0 ? Math.round(mo.targetQuantity * perUnitGrossWeight * 1000) / 1000 : 0;

    const alreadyIssuedQuantity = getAlreadyIssuedQtyForMoMaterial(
      mo.moNumber,
      resolved.materialCode,
      'KG',
      inventoryDocs,
      coilIssueRecords,
      physicalCoils
    );
    const remainingRequired = Math.max(0, Math.round((requiredWeightKg - alreadyIssuedQuantity) * 100) / 100);

    const matchingPhysicalCoils = physicalCoils.filter(
      pc =>
        pc.qualityStatus !== 'QUALITY_BLOCKED' &&
        pc.qualityStatus !== 'QUARANTINE' &&
        pc.physicalStatus !== 'BLOCKED' &&
        pc.physicalStatus !== 'CONSUMED' &&
        (pc.remainingWeightKg || 0) > 0 &&
        (pc.partCode === resolved.materialCode ||
          (pc.materialGrade || '').toLowerCase() === resolved.grade.toLowerCase())
    );
    const matchingLots = new Set(matchingPhysicalCoils.map(c => c.coilId));
    let onHandApproved = matchingPhysicalCoils.reduce((s, c) => s + Number(c.remainingWeightKg || 0), 0);
    const alreadyAppliedRawHoldKeys = new Set<string>();
    if (onHandApproved === 0 && rawPart) {
      const rawBalances = balances.filter(b => b.partId === rawPart.id && b.warehouseId === 'WH-RAW');
      rawBalances.forEach(b => {
        if (b.lotNumber) matchingLots.add(b.lotNumber);
        if (qcHoldsStore[b.id]) alreadyAppliedRawHoldKeys.add(b.id);
        if (b.lotNumber && qcHoldsStore[b.lotNumber]) {
          const h = qcHoldsStore[b.lotNumber];
          if (!h.warehouseId || h.warehouseId === b.warehouseId) {
            alreadyAppliedRawHoldKeys.add(b.lotNumber);
          }
        }
        const partWhKey = `${b.partId}-${b.warehouseId}`;
        if (qcHoldsStore[partWhKey]) alreadyAppliedRawHoldKeys.add(partWhKey);
      });
      onHandApproved = rawBalances.reduce(
        (s, b) => s + Math.max(0, b.unrestrictedQty ?? (b.physicalQty - b.qualityBlockedQty)),
        0
      );
    }
    const qcHeld = getQcHoldForMaterial(
      resolved.materialCode,
      rawPart?.id,
      matchingLots,
      'KG',
      qcHoldsStore,
      alreadyAppliedRawHoldKeys
    );
    onHandApproved = Math.max(0, Math.round((onHandApproved - qcHeld) * 100) / 100);

    const matchingReservations = reservations.filter(
      r =>
        r.status === 'ACTIVE' &&
        (r.partCode === resolved.materialCode || (rawPart && r.partId === rawPart.id))
    );
    const resForThisMo = matchingReservations
      .filter(r => r.reservedFor.includes(mo.moNumber))
      .reduce((sum, r) => sum + (r.quantityKg || r.quantity), 0);
    const resForOthers = matchingReservations
      .filter(r => !r.reservedFor.includes(mo.moNumber))
      .reduce((sum, r) => sum + (r.quantityKg || r.quantity), 0);

    const availableForThisMo = Math.max(0, Math.round((onHandApproved - resForThisMo - resForOthers) * 100) / 100);
    const shortageQuantity = Math.max(
      0,
      Math.round((remainingRequired - resForThisMo - availableForThisMo) * 100) / 100
    );

    if (shortageQuantity > 0) allReady = false;

    lines.push({
      materialId: rawPart?.id || `MAT-${resolved.materialCode}`,
      materialCode: resolved.materialCode,
      materialName: resolved.materialName,
      materialGrade: resolved.grade,
      thicknessMm: resolved.thicknessMm,
      unitCode: 'KG',
      requiredQuantity: requiredWeightKg,
      requiredWeightKg,
      alreadyIssuedQuantity,
      remainingRequired,
      onHandApproved,
      reservedForThisMo: resForThisMo,
      reservedForOthers: resForOthers,
      availableForThisMo,
      shortageQuantity,
      status: remainingRequired <= 0 ? 'NOT_REQUIRED' : shortageQuantity === 0 ? 'READY' : 'SHORTAGE',
      notes: ['ماده اولیه ورق متناظر با مشخصات فنی قطعه'],
    });
  }

  return {
    moId: mo.id,
    moNumber: mo.moNumber,
    moStatus: mo.status,
    partId: mo.partId,
    partCode: mo.partCode,
    partName: mo.partName,
    targetQuantity: mo.targetQuantity,
    lines,
    readyToIssue: allReady,
    notes: allReady
      ? ['کلیه اقلام درخت محصول در انبار موجود و آماده صدور حواله خروج به خط تولید می‌باشند.']
      : ['توجه: برخی از اقلام مواد یا قطعات پیچی دارای کسری موجودی آزاد هستند.'],
  };
}

/**
 * Auto-reserve materials for a specific MO directly into the unified live Inventory Reservations store
 */
export function autoReserveMoMaterials(moId: string): {
  moNumber: string;
  reserved: { created: boolean; materialCode: string; quantity: number; unitCode: string }[];
  shortages: { materialCode: string; shortage: number; unitCode: string }[];
} {
  const check = checkMoMaterialAvailability(moId);
  if (!check) throw new Error('دستور کار مورد نظر یافت نشد');

  const { parts, inventoryDocs, reservations } = getLiveStores();
  const { balances } = calculateDetailedStockBalances(inventoryDocs, reservations, parts, serverQcHoldStore);

  const reserved: { created: boolean; materialCode: string; quantity: number; unitCode: string }[] = [];
  const shortages: { materialCode: string; shortage: number; unitCode: string }[] = [];

  check.lines.forEach((line, idx) => {
    if (line.status === 'NOT_REQUIRED') return;

    const neededQty = Math.max(0, Math.round((line.remainingRequired - line.reservedForThisMo) * 100) / 100);
    if (neededQty <= 0) return;

    if (line.availableForThisMo > 0) {
      const allocatable = Math.min(neededQty, line.availableForThisMo);
      const catalogPart = parts.find(p => p.code === line.materialCode || p.id === line.materialId);
      const resolvedPartId = catalogPart?.id || line.materialId;

      const stockEntry = balances.find(
        b => (b.partId === resolvedPartId || b.partCode === line.materialCode) && b.availableQty > 0
      ) || balances.find(b => b.partId === resolvedPartId || b.partCode === line.materialCode);

      const warehouseId = stockEntry?.warehouseId || (catalogPart?.category === 'WIP_PART' ? 'WH-WIP-WELD' : 'WH-RAW');
      const warehouseName = stockEntry?.warehouseName || 'انبار مرکزی رول و ورق مواد اولیه';
      const ownership: StockOwnership =
        stockEntry?.ownership ||
        (line.unitCode === 'KG' ? 'SAPCO_SUPPLIER_OWNED' : 'COMPANY_OWNED');
      const qtyKg =
        line.unitCode === 'KG'
          ? allocatable
          : Math.round(allocatable * (catalogPart?.weightPerUnitKg || 0.01) * 1000) / 1000;

      // Update an existing active reservation for the same MO+part instead of duplicating
      const existingRes = reservations.find(
        r =>
          r.status === 'ACTIVE' &&
          (r.partCode === line.materialCode || r.partId === resolvedPartId) &&
          r.reservedFor.includes(check.moNumber)
      );

      if (existingRes) {
        existingRes.quantity = Math.round((existingRes.quantity + allocatable) * 100) / 100;
        existingRes.quantityKg = Math.round((existingRes.quantityKg + qtyKg) * 1000) / 1000;
      } else {
        const resRecord: InventoryReservation = {
          id: `RES-${Date.now()}-${idx}`,
          reservationNumber: `RES-ATP-${toPersianDigits(Date.now().toString().slice(-4))}-${idx + 1}`,
          partId: resolvedPartId,
          partCode: line.materialCode,
          partName: catalogPart?.name || line.materialName,
          warehouseId,
          warehouseName,
          ownership,
          reservedFor: `دستور کار شماره ${check.moNumber} (${check.partName})`,
          quantity: allocatable,
          quantityKg: qtyKg,
          unit: line.unitCode as InventoryReservation['unit'],
          status: 'ACTIVE',
          validUntil: new Date(Date.now() + 14 * 24 * 3600 * 1000).toISOString(),
          createdAt: new Date().toISOString(),
        };
        reservations.push(resRecord);
      }

      reserved.push({
        created: true,
        materialCode: line.materialCode,
        quantity: allocatable,
        unitCode: line.unitCode,
      });

      if (allocatable < neededQty) {
        shortages.push({
          materialCode: line.materialCode,
          shortage: Math.round((neededQty - allocatable) * 100) / 100,
          unitCode: line.unitCode,
        });
      }
    } else if (line.status === 'SHORTAGE') {
      shortages.push({
        materialCode: line.materialCode,
        shortage: line.shortageQuantity,
        unitCode: line.unitCode,
      });
    }
  });

  return {
    moNumber: check.moNumber,
    reserved,
    shortages,
  };
}

export function cascadePartUpdateInMrpEngine(params: {
  partId: string;
  newCode: string;
  newName: string;
  materialGrade?: string;
  oldCode?: string;
}): number {
  const { partId, newCode, newName, materialGrade, oldCode } = params;
  const oldUpper = oldCode ? oldCode.trim().toUpperCase() : '';
  const newUpper = newCode.trim().toUpperCase();
  let updated = 0;

  for (const pr of mrpPurchaseRequisitionsStore) {
    const matUpper = String(pr.materialCode || '').trim().toUpperCase();
    if ((oldUpper && matUpper === oldUpper) || matUpper === newUpper) {
      if (
        pr.materialCode !== newCode ||
        pr.materialName !== newName ||
        (materialGrade && pr.materialGrade !== materialGrade)
      ) {
        pr.materialCode = newCode;
        pr.materialName = newName;
        if (materialGrade) pr.materialGrade = materialGrade;
        updated++;
      }
    }
  }

  for (const hold of Object.values(serverQcHoldStore)) {
    const holdCodeUpper = String(hold.partCode || '').trim().toUpperCase();
    if (
      hold.partId === partId ||
      (oldUpper && holdCodeUpper === oldUpper) ||
      holdCodeUpper === newUpper
    ) {
      if (hold.partId !== partId || hold.partCode !== newCode) {
        hold.partId = partId;
        hold.partCode = newCode;
        updated++;
      }
    }
  }

  if (oldCode && oldCode !== newCode && oldCode in serverVipPartsStore) {
    const vipVal = Boolean(serverVipPartsStore[oldCode]);
    serverVipPartsStore[partId] = vipVal;
    serverVipPartsStore[newCode] = vipVal;
    delete serverVipPartsStore[oldCode];
  }

  return updated;
}

export function reconcileMrpEngineWithParts(parts: Part[]): number {
  let changes = 0;
  const byId = new Map(parts.map(p => [p.id, p]));
  const byCode = new Map(parts.map(p => [String(p.code || '').trim().toUpperCase(), p]));

  for (const pr of mrpPurchaseRequisitionsStore) {
    const p = byCode.get(String(pr.materialCode || '').trim().toUpperCase());
    if (p && pr.materialName !== p.name) {
      pr.materialName = p.name;
      if (p.materialGrade) pr.materialGrade = p.materialGrade;
      changes++;
    }
  }

  for (const hold of Object.values(serverQcHoldStore)) {
    const p =
      (hold.partId ? byId.get(hold.partId) : undefined) ||
      (hold.partCode ? byCode.get(String(hold.partCode).trim().toUpperCase()) : undefined);
    if (p && (hold.partId !== p.id || hold.partCode !== p.code)) {
      hold.partId = p.id;
      hold.partCode = p.code;
      changes++;
    }
  }

  return changes;
}

