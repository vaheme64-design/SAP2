/**
 * KPIMS Enterprise Advanced Production Planning & Inventory Control Service
 * -------------------------------------------------------------------------
 * 100% PostgreSQL/Prisma-backed implementation (zero SystemSetting temp JSON,
 * zero artificial take caps, zero synthetic/fabricated demand or KPIs).
 *
 * Covers PL-01 through PL-15:
 *  - PL-01..PL-03: PartInventoryPolicy (1-to-1 with Part), Real (Q,R), ABC/XYZ
 *  - PL-04..PL-05: Real Demand Forecast & S&OP Decisions (PostgreSQL tables)
 *  - PL-06..PL-08: RCCP/CRP, SMED Changeover Matrix, CONWIP/Kanban Gate Enforcement
 *  - PL-09: Real MRP Exception Messages & Relational FK Demand Pegging
 *  - PL-10: Real Three-State Stock Status via inventoryLedgerService (Serializable tx)
 *  - PL-11: Real Cycle Count linked to COUNT_ADJUSTMENT & SCRAP InventoryDocuments
 *  - PL-12: Real Standard Costing & WIP Valuation
 *  - PL-13..PL-15: Procurement 3-Way Match, Supplier OTIF & Executive Flow KPIs
 */

import { randomUUID } from 'node:crypto';
import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import {
  InventoryPostingError,
  postInventoryDocumentInTransaction,
} from './inventoryLedgerService';
import type { InventoryDocument, StockQualityStatus } from '../../types/inventory';
import { listGaugeCalibrationAlerts } from './gaugeCalibrationService';
import {
  gregorianToJalali,
  jalaliToGregorian,
  getJalaliMonthDays,
} from '../../utils/jalali';

// ============================================================================
// Domain Error & Prisma Test Injection
// ============================================================================

export class PlanningControlError extends Error {
  statusCode: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'PlanningControlError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

let testPrismaOverride: any = null;

export function __setAdvancedPlanningPrismaForTests(client: any): void {
  testPrismaOverride = client;
}

function getPlanningPrisma(): any {
  if (testPrismaOverride) return testPrismaOverride;
  if (!isDatabaseUrlConfigured()) {
    throw new PlanningControlError(
      503,
      'DATABASE_NOT_CONFIGURED',
      'اتصال PostgreSQL پیکربندی نشده است؛ اجرای منطق کنترل موجودی و برنامه‌ریزی نیازمند پایگاه داده فعال است.',
    );
  }
  return getPrismaClient() as any;
}

// ============================================================================
// Types
// ============================================================================

export type ServiceLevelPct = 90 | 95 | 98 | 99;
export type LotSizingMethod = 'EOQ' | 'L4L' | 'FOQ' | 'MOQ_MULTIPLE' | 'POQ' | 'SILVER_MEAL';
export type ForecastMethod = 'MOVING_AVG' | 'EXP_SMOOTHING' | 'SEASONAL' | 'HOLT_WINTERS';
export type StockStatusThree = 'UNRESTRICTED' | 'QUALITY_INSPECTION' | 'BLOCKED';
export type ConwipGateStatus = 'OPEN' | 'HOLD';
export type AdjustmentReasonCode =
  | 'SHRINKAGE'
  | 'QUALITY_DEFECT'
  | 'RECORDING_ERROR'
  | 'COUNT_RECONCILIATION'
  | 'COUNT_DISCREPANCY'
  | 'THEFT_DAMAGE'
  | 'UNRECORDED_SCRAP'
  | 'SYSTEM_ERROR';

export interface PartInventoryPolicyDto {
  partId: string;
  serviceLevelPct: number;
  lotSizingMethod: LotSizingMethod;
  moq: number;
  orderMultiple: number;
  orderCap: number;
  aggregationDays: number;
  orderingCostToman: number;
  holdingCostRate: number;
  reviewCycleDays: number;
  lastReviewedAt: string | null;
  demandStdDevDaily: number | null;
  leadTimeStdDevDays: number;
  unitStdMaterialCost: number | null;
  unitStdOverheadCost: number | null;
  unitActualCost: number | null;
  forecastMethod?: ForecastMethod;
  forecastAlpha?: number;
}

export interface AbcXyzRecommendation {
  cell: string;
  countCadence: string;
  suggestedServiceLevel: ServiceLevelPct;
  forecastRule: string;
  policyHint: string;
}

export interface InventoryPolicyComputedItem {
  partId: string;
  partNumber: string;
  partName: string;
  category: string;
  unitCode: string;
  onHandQty: number;
  allocatedQty: number;
  freeQty: number;
  openOrderDemandQty: number;
  hasConsumptionHistory: boolean;
  outboundTxCount: number;
  avgDailyDemand: number;
  demandStdDevDaily: number;
  leadTimeDays: number;
  leadTimeStdDevDays: number;
  serviceLevelPct: ServiceLevelPct;
  zScore: number;
  safetyStock: number;
  reorderPoint: number;
  belowRop: boolean;
  belowSafetyStock: boolean;
  annualDemand: number;
  unitCostToman: number;
  annualConsumptionValue: number;
  cv: number | null;
  lotSizingMethod: LotSizingMethod;
  moq: number;
  orderMultiple: number;
  orderCap: number;
  aggregationDays: number;
  orderingCostToman: number;
  holdingCostRate: number;
  eoqQty: number;
  recommendedLotQty: number;
  reviewCycleDays: number;
  lastReviewedAt: string | null;
  lastReviewedJalali: string | null;
  policyExpired: boolean;
  policyPersisted: boolean;
  abcClass: 'A' | 'B' | 'C';
  xyzClass: 'X' | 'Y' | 'Z' | 'N/A';
  abcXyzCell: string;
  recommendation: AbcXyzRecommendation;
}

export interface SopCycleLineDto {
  monthIndex: number;
  monthLabel: string;
  jalaliYear?: number | null;
  jalaliMonth?: number | null;
  workingDays: number;
  demandUnits: number;
  requiredHours: number;
  availableHours: number;
  capacityGapHours: number;
  utilizationPct: number;
  revenueMillionToman: number;
  costMillionToman: number;
  marginPct: number | null;
  hasGap: boolean;
}

export interface SopCycleRecord {
  id: string;
  version: string;
  monthLabel: string;
  scenario: 'BASELINE' | 'OVERTIME' | 'SUBCONTRACT' | 'SHIFT_DEMAND';
  decisionText: string;
  ownerName: string;
  lockedAt: string;
  status: 'LOCKED' | 'DRAFT';
  totalDemandUnits: number;
  totalCapacityHours: number;
  totalRequiredHours?: number;
  totalCapacityGapHours?: number;
  projectedMarginPct: number | null;
  lines?: SopCycleLineDto[];
}

export interface DieChangeoverRuleDto {
  id: string;
  fromFamily: string;
  toFamily: string;
  fromDieId?: string | null;
  toDieId?: string | null;
  changeoverMinutes: number;
  costPerMinuteToman: number;
  notes?: string | null;
}

export interface ConwipLineConfigDto {
  lineId: string;
  lineName: string;
  wipCap: number;
  currentWipCount: number;
  releasePolicy: 'CONWIP' | 'KANBAN';
  gateStatus: ConwipGateStatus;
  utilizationPct: number;
  gateMessage: string;
  isAtOrAboveCap: boolean;
  enforcementActive: boolean;
}

export interface CycleCountRecordDto {
  id: string;
  partId: string;
  partNumber: string;
  partName: string;
  warehouseId: string | null;
  warehouseName: string | null;
  abcClass: 'A' | 'B' | 'C';
  systemQty: number;
  countedQty: number;
  varianceQty: number;
  accuracyPct: number;
  reasonCode: AdjustmentReasonCode;
  countedBy: string;
  countedAt: string;
  countedAtJalali: string;
  linkedScrapQty: number;
  adjustmentDocId: string | null;
  adjustmentDocNumber: string | null;
  scrapDocId: string | null;
  scrapDocNumber: string | null;
  notes?: string;
}

export interface ConwipGateCheckResult {
  enforced: boolean;
  overridden: boolean;
  checkedHalls: Array<{
    lineId: string;
    lineName: string;
    gateStatus: ConwipGateStatus;
    wipCap: number;
    currentOpenMoCount: number;
    incomingCount: number;
  }>;
}

// ============================================================================
// Pure Math & Formatting Utilities
// ============================================================================

const EPS = 1e-6;
const OPEN_MO_STATUSES = ['PLANNED', 'RELEASED', 'IN_PROGRESS', 'SUSPENDED'];
const RECEIPT_DOC_TYPES = ['RECEIPT_RAW_MATERIAL', 'RECEIPT_FINISHED_GOODS', 'OPENING_BALANCE'];

function num(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round6(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}

const JALALI_MONTH_NAMES_FA = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
];

export interface JalaliMonthWindow {
  key: string; // e.g. "1405-09"
  jy: number;
  jm: number;
  label: string; // e.g. "آذر ۱۴۰۵"
  shortLabel: string; // e.g. "۱۴۰۵/۰۹"
  daysCount: number;
  startUtc: Date;
  endUtc: Date;
}

function toPersianDigitsLocal(v: number | string): string {
  const map: Record<string, string> = {
    '0': '۰',
    '1': '۱',
    '2': '۲',
    '3': '۳',
    '4': '۴',
    '5': '۵',
    '6': '۶',
    '7': '۷',
    '8': '۸',
    '9': '۹',
  };
  return String(v).replace(/[0-9]/g, (d) => map[d] || d);
}

function shiftJalaliMonth(jy: number, jm: number, deltaMonths: number): { jy: number; jm: number } {
  const total = jy * 12 + (jm - 1) + deltaMonths;
  const nextJy = Math.floor(total / 12);
  const nextJm = ((total % 12) + 12) % 12 + 1;
  return { jy: nextJy, jm: nextJm };
}

function makeJalaliMonthWindow(jy: number, jm: number): JalaliMonthWindow {
  const daysCount = getJalaliMonthDays(jy, jm);
  const gStart = jalaliToGregorian(jy, jm, 1);
  const gEnd = jalaliToGregorian(jy, jm, daysCount);
  const startUtc = new Date(Date.UTC(gStart.gy, gStart.gm - 1, gStart.gd, 0, 0, 0, 0));
  const endUtc = new Date(Date.UTC(gEnd.gy, gEnd.gm - 1, gEnd.gd, 23, 59, 59, 999));
  const mm = String(jm).padStart(2, '0');
  const monthName = JALALI_MONTH_NAMES_FA[jm - 1] || mm;
  return {
    key: `${jy}-${mm}`,
    jy,
    jm,
    label: `${monthName} ${toPersianDigitsLocal(jy)}`,
    shortLabel: `${toPersianDigitsLocal(jy)}/${toPersianDigitsLocal(mm)}`,
    daysCount,
    startUtc,
    endUtc,
  };
}

export function getJalaliMonthKey(dateInput: Date | string | null | undefined): string | null {
  if (!dateInput) return null;
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return null;
  const { jy, jm } = gregorianToJalali(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  return `${jy}-${String(jm).padStart(2, '0')}`;
}

export function buildPastJalaliMonths(referenceDate: Date, count = 6): JalaliMonthWindow[] {
  const { jy, jm } = gregorianToJalali(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth() + 1,
    referenceDate.getUTCDate(),
  );
  const windows: JalaliMonthWindow[] = [];
  for (let offset = -(count - 1); offset <= 0; offset++) {
    const shifted = shiftJalaliMonth(jy, jm, offset);
    windows.push(makeJalaliMonthWindow(shifted.jy, shifted.jm));
  }
  return windows;
}

export function buildFutureJalaliMonths(referenceDate: Date, count = 6): JalaliMonthWindow[] {
  const { jy, jm } = gregorianToJalali(
    referenceDate.getUTCFullYear(),
    referenceDate.getUTCMonth() + 1,
    referenceDate.getUTCDate(),
  );
  const windows: JalaliMonthWindow[] = [];
  for (let offset = 1; offset <= count; offset++) {
    const shifted = shiftJalaliMonth(jy, jm, offset);
    windows.push(makeJalaliMonthWindow(shifted.jy, shifted.jm));
  }
  return windows;
}

interface CalendarDayRecord {
  calendarDate: Date | string;
  isWorkingDay: boolean;
  isHoliday: boolean;
  holidayName?: string | null;
  availableShiftMultiplier?: any;
}

function buildCalendarDayMap(days: CalendarDayRecord[]): Map<string, CalendarDayRecord> {
  const map = new Map<string, CalendarDayRecord>();
  for (const row of days || []) {
    const d = new Date(row.calendarDate);
    if (Number.isNaN(d.getTime())) continue;
    map.set(d.toISOString().slice(0, 10), row);
  }
  return map;
}

function getWorkingDayMultiplier(
  dateUtc: Date,
  calendarMap: Map<string, CalendarDayRecord>,
): { isWorking: boolean; multiplier: number; holidayName?: string | null } {
  const isoDay = dateUtc.toISOString().slice(0, 10);
  const explicit = calendarMap.get(isoDay);
  if (explicit) {
    if (!explicit.isWorkingDay || explicit.isHoliday) {
      return { isWorking: false, multiplier: 0, holidayName: explicit.holidayName || null };
    }
    return {
      isWorking: true,
      multiplier: Math.max(0, num(explicit.availableShiftMultiplier, 1)),
    };
  }
  // Iran industrial week: Saturday..Thursday working, Friday (UTCDay === 5) holiday
  if (dateUtc.getUTCDay() === 5) {
    return { isWorking: false, multiplier: 0, holidayName: 'تعطیل رسمی جمعه' };
  }
  return { isWorking: true, multiplier: 1 };
}

function computeJalaliMonthWorkingDays(
  jy: number,
  jm: number,
  calendarMap: Map<string, CalendarDayRecord>,
): { workingDays: number; effectiveWorkingDays: number; holidaysCount: number } {
  const daysCount = getJalaliMonthDays(jy, jm);
  let workingDays = 0;
  let effectiveWorkingDays = 0;
  for (let jd = 1; jd <= daysCount; jd++) {
    const g = jalaliToGregorian(jy, jm, jd);
    const utc = new Date(Date.UTC(g.gy, g.gm - 1, g.gd, 12, 0, 0));
    const info = getWorkingDayMultiplier(utc, calendarMap);
    if (info.isWorking && info.multiplier > 0) {
      workingDays += 1;
      effectiveWorkingDays += info.multiplier;
    }
  }
  return {
    workingDays,
    effectiveWorkingDays: round2(effectiveWorkingDays),
    holidaysCount: Math.max(0, daysCount - workingDays),
  };
}

function toJalaliStr(dateInput: Date | string | null | undefined): string {
  if (!dateInput) return '—';
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return '—';
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

function clampServiceLevel(v: number): ServiceLevelPct {
  if (v >= 99) return 99;
  if (v >= 98) return 98;
  if (v >= 95) return 95;
  return 90;
}

function serviceLevelToZ(serviceLevelPct: number): number {
  if (serviceLevelPct >= 99) return 2.33;
  if (serviceLevelPct >= 98) return 2.05;
  if (serviceLevelPct >= 95) return 1.645;
  return 1.282;
}

function normalizeHallKey(name: string): string {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function mapDbQualityToThreeState(qualityStatus?: string | null): StockStatusThree {
  const q = String(qualityStatus || 'AVAILABLE').trim().toUpperCase();
  if (q === 'AVAILABLE' || q === 'UNRESTRICTED') return 'UNRESTRICTED';
  if (q === 'QUALITY_INSPECTION' || q === 'QUARANTINE') return 'QUALITY_INSPECTION';
  return 'BLOCKED';
}

function mapThreeStateToDbQuality(status: StockStatusThree): StockQualityStatus {
  if (status === 'UNRESTRICTED') return 'AVAILABLE';
  if (status === 'QUALITY_INSPECTION') return 'QUALITY_INSPECTION';
  return 'QUALITY_BLOCKED';
}

function computeLotSizeQty(params: {
  method: LotSizingMethod;
  eoq: number;
  avgDailyDemand: number;
  aggregationDays: number;
  netRequirement: number;
  moq: number;
  orderMultiple: number;
  orderCap: number;
  orderingCostToman: number;
  holdingCostPerUnitDay: number;
}): number {
  if (params.avgDailyDemand <= 0 && params.netRequirement <= 0) return 0;

  let raw = params.eoq;
  switch (params.method) {
    case 'L4L':
      raw = Math.max(params.netRequirement, params.avgDailyDemand * 7);
      break;
    case 'FOQ':
      raw = Math.max(params.moq, params.eoq || params.netRequirement);
      break;
    case 'MOQ_MULTIPLE':
      raw = Math.max(params.moq, params.netRequirement || params.avgDailyDemand * params.aggregationDays);
      break;
    case 'POQ':
      raw = Math.max(params.netRequirement, params.avgDailyDemand * Math.max(1, params.aggregationDays));
      break;
    case 'SILVER_MEAL': {
      let bestDays = 1;
      let bestCostPerDay = Number.POSITIVE_INFINITY;
      for (let t = 1; t <= Math.max(7, Math.min(45, params.aggregationDays * 2)); t++) {
        const holding =
          params.holdingCostPerUnitDay * params.avgDailyDemand * ((t * (t - 1)) / 2);
        const avgCost = (params.orderingCostToman + holding) / t;
        if (avgCost <= bestCostPerDay) {
          bestCostPerDay = avgCost;
          bestDays = t;
        } else {
          break;
        }
      }
      raw = Math.max(params.netRequirement, params.avgDailyDemand * bestDays);
      break;
    }
    case 'EOQ':
    default:
      raw = Math.max(params.eoq, params.netRequirement);
      break;
  }

  let qty = Math.max(params.moq, raw);
  const mult = Math.max(1, params.orderMultiple);
  qty = Math.ceil(qty / mult) * mult;
  if (params.orderCap > 0 && qty > params.orderCap) {
    qty = Math.floor(params.orderCap / mult) * mult || params.orderCap;
  }
  return Math.max(0, Math.round(qty));
}

function buildAbcXyzRecommendation(
  abc: 'A' | 'B' | 'C',
  xyz: 'X' | 'Y' | 'Z' | 'N/A',
  hasHistory: boolean,
): AbcXyzRecommendation {
  const cadence =
    abc === 'A' ? 'شمارش ماهانه' : abc === 'B' ? 'شمارش فصلی' : 'شمارش شش‌ماهه';
  const suggestedServiceLevel: ServiceLevelPct =
    abc === 'A' ? 98 : abc === 'B' ? 95 : 90;

  if (!hasHistory || xyz === 'N/A') {
    return {
      cell: `${abc}-NO_HIST`,
      countCadence: cadence,
      suggestedServiceLevel,
      forecastRule: 'بدون سابقه مصرف',
      policyHint: 'بدون سابقه مصرف ثبت‌شده — نیاز به پایش اولیه و تعیین سیاست پس از ثبت تراکنش‌های واقعی',
    };
  }

  const key = `${abc}${xyz}`;
  const hints: Record<string, { forecastRule: string; policyHint: string }> = {
    AX: {
      forecastRule: 'هموارسازی نمایی (α پایین)',
      policyHint: 'تأمین JIT / کانبان پیوسته با موجودی اطمینان کم و بازنگری هفتگی',
    },
    AY: {
      forecastRule: 'مدل فصلی / رونددار',
      policyHint: 'سیاست (Q,R) با پیش‌بینی فصلی، بازنگری دوهفته‌ای و کنترل دقیق Lead Time',
    },
    AZ: {
      forecastRule: 'سفارشی‌محور (MTO)',
      policyHint: 'سفارش‌گذاری L4L / تولید به سفارش (MTO) + ذخیره احتیاطی هدفمند',
    },
    BX: {
      forecastRule: 'میانگین متحرک ۳ ماهه',
      policyHint: 'سیاست EOQ / POQ خودکار با بازنگری ماهانه و تجمیع حمل',
    },
    BY: {
      forecastRule: 'هموارسازی نمایی',
      policyHint: 'سیاست (Q,R) با موجودی اطمینان پویا و پایش نوسان تأمین‌کننده',
    },
    BZ: {
      forecastRule: 'سفارش موردی MRP',
      policyHint: 'بررسی دقیق هر سفارش MRP و اجتناب از انباشت سرمایه در گردش',
    },
    CX: {
      forecastRule: 'میانگین ساده',
      policyHint: 'سیستم دوسبدی (Two-Bin Kanban) با حداقل هزینه اداری و بازنگری فصلی',
    },
    CY: {
      forecastRule: 'دوره‌ای ثابت',
      policyHint: 'سفارش‌گذاری دوره‌ای FOQ با چندبرابر بسته‌بندی استاندارد',
    },
    CZ: {
      forecastRule: 'برحسب نیاز (L4L)',
      policyHint: 'تأمین برحسب نیاز (L4L) و پایش راکدشدن و منسوخ‌شدن کالا',
    },
  };
  const info = hints[key] || {
    forecastRule: 'استاندارد',
    policyHint: 'کنترل استاندارد موجودی بر اساس نقطه سفارش (Q,R)',
  };

  return {
    cell: key,
    countCadence: cadence,
    suggestedServiceLevel,
    forecastRule: info.forecastRule,
    policyHint: info.policyHint,
  };
}

// ============================================================================
// Core Real ERP Snapshot Loader (PostgreSQL ONLY — NO take caps!)
// ============================================================================

interface CoreErpSnapshot {
  parts: any[];
  balances: any[];
  transactions: any[];
  mos: any[];
  orders: any[];
  machines: any[];
  shifts: any[];
  calendarDays: any[];
  productionReports: any[];
  partRoutes: any[];
  contracts: any[];
  prs: any[];
  plans: any[];
  scraps: any[];
  latestUnitCostByPart: Map<string, number>;
  warehouses: any[];
}

async function loadCoreErpSnapshot(prisma: any): Promise<CoreErpSnapshot> {
  const [
    parts,
    balances,
    transactions,
    mos,
    rawOrders,
    machines,
    shifts,
    calendarDays,
    productionReports,
    partRoutes,
    contracts,
    prs,
    rawPlans,
    scraps,
    receiptDocLines,
    warehouses,
  ] = await Promise.all([
    prisma.part.findMany({
      where: { active: true },
      select: {
        id: true,
        partNumber: true,
        name: true,
        category: true,
        carModel: true,
        thicknessMm: true,
        weightNetKg: true,
        weightGrossKg: true,
        minSafetyStock: true,
        leadTimeDays: true,
        targetWarehouseId: true,
        unitId: true,
        unit: { select: { id: true, code: true, name: true } },
        inventoryPolicy: true,
      },
      orderBy: { partNumber: 'asc' },
    }),
    prisma.stockBalance.findMany({
      select: {
        id: true,
        partId: true,
        warehouseId: true,
        locationId: true,
        materialLotId: true,
        physicalCoilId: true,
        ownership: true,
        contractId: true,
        qualityStatus: true,
        quantityOnHand: true,
        quantityReserved: true,
        quantityAvailable: true,
        weightKgOnHand: true,
        weightKgReserved: true,
        weightKgAvailable: true,
        updatedAt: true,
        warehouse: { select: { id: true, code: true, name: true, type: true } },
        location: { select: { id: true, code: true } },
      },
    }),
    prisma.inventoryTransaction.findMany({
      where: { isReversal: false },
      select: {
        id: true,
        partId: true,
        warehouseId: true,
        documentId: true,
        manufacturingOrderId: true,
        movementType: true,
        quantity: true,
        weightKg: true,
        qualityStatus: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.manufacturingOrder.findMany({
      select: {
        id: true,
        moNumber: true,
        partId: true,
        planId: true,
        planLineId: true,
        targetQty: true,
        completedQty: true,
        scrapQty: true,
        totalReworkQty: true,
        status: true,
        priority: true,
        scheduledStartDate: true,
        scheduledEndDate: true,
        actualStartDate: true,
        actualEndDate: true,
        createdAt: true,
        part: {
          select: {
            id: true,
            partNumber: true,
            name: true,
            carModel: true,
            category: true,
            thicknessMm: true,
            weightNetKg: true,
            weightGrossKg: true,
            leadTimeDays: true,
          },
        },
        plan: { select: { id: true, planNumber: true, status: true } },
        planLine: {
          select: {
            id: true,
            customerOrderLineId: true,
            plannedQty: true,
            plannedEndDate: true,
            plan: { select: { id: true, planNumber: true } },
          },
        },
        operations: {
          select: {
            id: true,
            operationId: true,
            stepNumber: true,
            sequence: true,
            stepCode: true,
            stepName: true,
            plannedQty: true,
            outputGoodQty: true,
            outputScrapQty: true,
            standardCycleTimeSec: true,
            status: true,
            startDate: true,
            endDate: true,
            plannedMachineId: true,
            plannedDieId: true,
            plannedMachine: {
              select: {
                id: true,
                code: true,
                name: true,
                hallLocation: true,
                machineType: true,
                tonnageCapacity: true,
              },
            },
            plannedDie: {
              select: {
                id: true,
                code: true,
                name: true,
                dieType: true,
                dieFamily: true,
                tonnageRequired: true,
              },
            },
            operation: { select: { id: true, code: true, name: true, processType: true, defaultSetupTimeMin: true } },
          },
          orderBy: [{ sequence: 'asc' }, { stepNumber: 'asc' }],
        },
        transactions: {
          where: { isReversal: false },
          select: {
            id: true,
            movementType: true,
            quantity: true,
            createdAt: true,
            document: {
              select: { id: true, documentNumber: true, documentType: true, postingStatus: true },
            },
          },
        },
      },
      orderBy: [{ priority: 'asc' }, { createdAt: 'desc' }],
    }),
    prisma.customerOrder.findMany({
      select: {
        id: true,
        orderNumber: true,
        customerId: true,
        orderDate: true,
        requestedDeliveryDate: true,
        priority: true,
        documentStatus: true,
        customer: { select: { id: true, code: true, name: true } },
        orderLines: {
          select: {
            id: true,
            partId: true,
            orderedQty: true,
            deliveredQty: true,
            unitPrice: true,
            requestedDate: true,
            status: true,
            part: {
              select: {
                id: true,
                partNumber: true,
                name: true,
                carModel: true,
                category: true,
                leadTimeDays: true,
              },
            },
            productionPlanLines: {
              select: {
                id: true,
                planId: true,
                plannedQty: true,
                plannedEndDate: true,
                plan: { select: { id: true, planNumber: true, status: true } },
                manufacturingOrders: {
                  select: {
                    id: true,
                    moNumber: true,
                    status: true,
                    targetQty: true,
                    completedQty: true,
                    scheduledEndDate: true,
                    transactions: {
                      where: { isReversal: false },
                      select: {
                        id: true,
                        movementType: true,
                        quantity: true,
                        document: {
                          select: {
                            id: true,
                            documentNumber: true,
                            documentType: true,
                            postingStatus: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { requestedDeliveryDate: 'asc' },
    }),
    prisma.machine.findMany({
      where: { active: true },
      select: {
        id: true,
        code: true,
        name: true,
        machineType: true,
        hallLocation: true,
        tonnageCapacity: true,
        status: true,
        active: true,
        capabilities: {
          select: {
            id: true,
            operationId: true,
            maxTonnage: true,
            minThicknessMm: true,
            maxThicknessMm: true,
            efficiencyFactor: true,
            isPreferred: true,
          },
        },
        dieCompatibilities: {
          select: {
            id: true,
            dieId: true,
            isOptimal: true,
            setupDifficulty: true,
          },
        },
      },
      orderBy: { code: 'asc' },
    }),
    typeof prisma.shift?.findMany === 'function'
      ? prisma.shift.findMany({
          where: { active: true },
          select: {
            id: true,
            code: true,
            name: true,
            startTime: true,
            endTime: true,
            breakDurationMin: true,
            productiveHours: true,
            active: true,
          },
          orderBy: { startTime: 'asc' },
        })
      : Promise.resolve([]),
    typeof prisma.factoryCalendarDay?.findMany === 'function'
      ? prisma.factoryCalendarDay.findMany({
          select: {
            id: true,
            calendarDate: true,
            jalaliDate: true,
            isWorkingDay: true,
            isHoliday: true,
            holidayName: true,
            availableShiftMultiplier: true,
          },
          orderBy: { calendarDate: 'asc' },
        })
      : Promise.resolve([]),
    typeof prisma.productionReport?.findMany === 'function'
      ? prisma.productionReport.findMany({
          where: { postingStatus: 'POSTED' },
          select: {
            id: true,
            manufacturingOrderId: true,
            productionOperationId: true,
            machineId: true,
            shiftId: true,
            reportDate: true,
            goodQuantity: true,
            scrapQuantity: true,
            reworkQuantity: true,
            rejectedQuantity: true,
          },
          orderBy: { reportDate: 'desc' },
        })
      : Promise.resolve([]),
    typeof prisma.partRoute?.findMany === 'function'
      ? prisma.partRoute.findMany({
          where: { active: true },
          select: {
            id: true,
            partId: true,
            isDefault: true,
            operations: {
              select: {
                id: true,
                stepNumber: true,
                setupTimeMin: true,
                standardCycleTimeSec: true,
              },
              orderBy: { stepNumber: 'asc' },
            },
          },
        })
      : Promise.resolve([]),
    prisma.materialContract.findMany({
      select: {
        id: true,
        contractNumber: true,
        title: true,
        supplierName: true,
        totalWeightKg: true,
        receivedWeightKg: true,
        consumedWeightKg: true,
        status: true,
        startDate: true,
        endDate: true,
        customer: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),
    typeof prisma.purchaseRequisition?.findMany === 'function'
      ? prisma.purchaseRequisition.findMany({
          select: {
            id: true,
            prNumber: true,
            status: true,
            createdAt: true,
            notes: true,
            lines: {
              select: {
                id: true,
                lineNumber: true,
                partId: true,
                requestedQty: true,
                receivedQty: true,
                requiredDate: true,
                supplySource: true,
                status: true,
                demandTraceSnapshot: true,
                part: { select: { id: true, partNumber: true, name: true } },
                materialContract: { select: { id: true, contractNumber: true, supplierName: true } },
                receiptLinks: {
                  where: { isReversed: false },
                  select: {
                    id: true,
                    creditedQty: true,
                    creditedWeightKg: true,
                    createdAt: true,
                    inventoryDocument: {
                      select: {
                        id: true,
                        documentNumber: true,
                        documentType: true,
                        documentDate: true,
                        postingStatus: true,
                      },
                    },
                    inventoryDocumentLine: {
                      select: {
                        id: true,
                        quantity: true,
                        unitCost: true,
                      },
                    },
                  },
                },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        })
      : Promise.resolve([]),
    typeof prisma.productionPlan?.findMany === 'function'
      ? prisma.productionPlan.findMany({
          select: {
            id: true,
            planNumber: true,
            title: true,
            startDate: true,
            endDate: true,
            status: true,
            notes: true,
            createdAt: true,
            planLines: {
              select: {
                id: true,
                partId: true,
                customerOrderLineId: true,
                plannedQty: true,
                plannedStartDate: true,
                plannedEndDate: true,
                status: true,
                part: { select: { partNumber: true, name: true } },
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        })
      : Promise.resolve([]),
    typeof prisma.productionScrap?.findMany === 'function'
      ? prisma.productionScrap.findMany({
          select: {
            id: true,
            productionReportId: true,
            productionOperationId: true,
            quantity: true,
            weightKg: true,
            createdAt: true,
          },
        })
      : Promise.resolve([]),
    typeof prisma.inventoryDocumentLine?.findMany === 'function'
      ? prisma.inventoryDocumentLine.findMany({
          where: {
            unitCost: { not: null },
            document: {
              postingStatus: 'POSTED',
              documentType: { in: RECEIPT_DOC_TYPES },
            },
          },
          select: {
            partId: true,
            unitCost: true,
            document: { select: { postedAt: true, documentDate: true } },
          },
          orderBy: { id: 'desc' },
        })
      : Promise.resolve([]),
    prisma.warehouse.findMany({
      where: { active: true },
      select: { id: true, code: true, name: true, type: true },
      orderBy: { code: 'asc' },
    }),
  ]);

  // Normalize CustomerOrder & ProductionPlan relation shapes so both real Prisma fields
  // (orderLines/orderedQty/requestedDate/documentStatus, planLines/plannedEndDate) and
  // downstream consumers work consistently with zero drift.
  const orders = (rawOrders || []).map((ord: any) => {
    const rawLines = ord.orderLines || ord.lines || [];
    const normalizedLines = rawLines.map((l: any) => ({
      ...l,
      orderedQty: l.orderedQty ?? l.quantity ?? 0,
      quantity: l.orderedQty ?? l.quantity ?? 0,
      requestedDate: l.requestedDate ?? l.dueDate ?? ord.requestedDeliveryDate ?? ord.orderDate,
      dueDate: l.requestedDate ?? l.dueDate ?? ord.requestedDeliveryDate ?? ord.orderDate,
    }));
    return {
      ...ord,
      status: ord.documentStatus ?? ord.status ?? 'DRAFT',
      dueDate: ord.requestedDeliveryDate ?? ord.dueDate ?? ord.orderDate,
      orderLines: normalizedLines,
      lines: normalizedLines,
    };
  });

  const plans = (rawPlans || []).map((p: any) => {
    const normalizedPlanLines = (p.planLines || p.lines || []).map((l: any) => ({
      ...l,
      dueDate: l.plannedEndDate ?? l.dueDate ?? p.endDate,
    }));
    return {
      ...p,
      planLines: normalizedPlanLines,
      lines: normalizedPlanLines,
    };
  });

  const latestUnitCostByPart = new Map<string, number>();
  for (const line of receiptDocLines || []) {
    if (!latestUnitCostByPart.has(line.partId)) {
      const c = num(line.unitCost);
      if (c > 0) latestUnitCostByPart.set(line.partId, c);
    }
  }

  return {
    parts: parts || [],
    balances: balances || [],
    transactions: transactions || [],
    mos: mos || [],
    orders,
    machines: machines || [],
    shifts: shifts || [],
    calendarDays: calendarDays || [],
    productionReports: productionReports || [],
    partRoutes: partRoutes || [],
    contracts: contracts || [],
    prs: prs || [],
    plans,
    scraps: scraps || [],
    latestUnitCostByPart,
    warehouses: warehouses || [],
  };
}

// ============================================================================
// PL-01, PL-02, PL-03: Inventory Policies (Q,R) & ABC/XYZ — 100% Real Data
// ============================================================================

export async function getInventoryPoliciesAndAbcXyz() {
  const prisma = getPlanningPrisma();
  const snap = await loadCoreErpSnapshot(prisma);
  const now = new Date();
  const oneYearAgoMs = now.getTime() - 365 * 86400_000;

  const onHandByPart = new Map<string, number>();
  const reservedByPart = new Map<string, number>();
  const availableByPart = new Map<string, number>();

  for (const b of snap.balances) {
    const qty = num(b.quantityOnHand);
    const res = num(b.quantityReserved);
    const avail =
      mapDbQualityToThreeState(b.qualityStatus) === 'UNRESTRICTED'
        ? Math.max(0, num(b.quantityAvailable, Math.max(0, qty - res)))
        : 0;
    onHandByPart.set(b.partId, (onHandByPart.get(b.partId) || 0) + qty);
    reservedByPart.set(b.partId, (reservedByPart.get(b.partId) || 0) + res);
    availableByPart.set(b.partId, (availableByPart.get(b.partId) || 0) + avail);
  }

  const openOrderDemandByPart = new Map<string, number>();
  for (const ord of snap.orders) {
    if (ord.status === 'CANCELLED' || ord.status === 'DELIVERED') continue;
    for (const line of ord.lines || []) {
      const rem = Math.max(0, num(line.quantity) - num(line.deliveredQty));
      if (rem > 0) {
        openOrderDemandByPart.set(line.partId, (openOrderDemandByPart.get(line.partId) || 0) + rem);
      }
    }
  }

  const outboundByPart = new Map<
    string,
    {
      txCount: number;
      totalQty12m: number;
      monthlyQty: Map<string, number>;
      dailyQty: Map<string, number>;
      earliestMs: number;
    }
  >();

  for (const t of snap.transactions) {
    if (t.movementType !== 'OUTBOUND') continue;
    const qty = Math.abs(num(t.quantity));
    if (qty <= EPS) continue;
    const createdAt = new Date(t.createdAt);
    const ts = createdAt.getTime();
    if (Number.isNaN(ts) || ts < oneYearAgoMs) continue;

    let entry = outboundByPart.get(t.partId);
    if (!entry) {
      entry = {
        txCount: 0,
        totalQty12m: 0,
        monthlyQty: new Map<string, number>(),
        dailyQty: new Map<string, number>(),
        earliestMs: ts,
      };
      outboundByPart.set(t.partId, entry);
    }
    entry.txCount += 1;
    entry.totalQty12m += qty;
    if (ts < entry.earliestMs) entry.earliestMs = ts;
    const ym = createdAt.toISOString().slice(0, 7);
    const ymd = createdAt.toISOString().slice(0, 10);
    entry.monthlyQty.set(ym, (entry.monthlyQty.get(ym) || 0) + qty);
    entry.dailyQty.set(ymd, (entry.dailyQty.get(ymd) || 0) + qty);
  }

  interface TempRow {
    part: any;
    policy: any | null;
    hasConsumptionHistory: boolean;
    outboundTxCount: number;
    annualDemand: number;
    avgDailyDemand: number;
    demandStdDevDaily: number;
    cv: number | null;
    xyzClass: 'X' | 'Y' | 'Z' | 'N/A';
    unitCostToman: number;
    annualConsumptionValue: number;
    openOrderDemandQty: number;
  }

  const tempRows: TempRow[] = snap.parts.map((part: any) => {
    const policy = part.inventoryPolicy || null;
    const ob = outboundByPart.get(part.id);
    const openOrderDemandQty = round2(openOrderDemandByPart.get(part.id) || 0);

    const policyStdCost =
      (policy?.unitStdMaterialCost != null ? num(policy.unitStdMaterialCost) : 0) +
      (policy?.unitStdOverheadCost != null ? num(policy.unitStdOverheadCost) : 0);
    const policyActual = policy?.unitActualCost != null ? num(policy.unitActualCost) : 0;
    const receiptCost = snap.latestUnitCostByPart.get(part.id) || 0;
    const unitCostToman = round2(policyActual || policyStdCost || receiptCost || 0);

    // STRICTLY NO SYNTHETIC DEMAND: when a part has zero outbound consumption transactions,
    // return hasConsumptionHistory: false and zero fabricated demand!
    if (!ob || ob.txCount === 0 || ob.totalQty12m <= EPS) {
      const manualSigma = policy?.demandStdDevDaily != null ? num(policy.demandStdDevDaily) : 0;
      return {
        part,
        policy,
        hasConsumptionHistory: false,
        outboundTxCount: 0,
        annualDemand: 0,
        avgDailyDemand: 0,
        demandStdDevDaily: round2(manualSigma),
        cv: null,
        xyzClass: 'N/A',
        unitCostToman,
        annualConsumptionValue: 0,
        openOrderDemandQty,
      };
    }

    const observedDays = Math.max(
      30,
      Math.min(365, Math.ceil((now.getTime() - ob.earliestMs) / 86400_000) + 1),
    );
    const avgDailyDemand = ob.totalQty12m / observedDays;
    const annualDemand = Math.round(avgDailyDemand * 365);

    const monthlySeries = Array.from(ob.monthlyQty.values());
    let cv = 0;
    let computedDailyStdDev = 0;
    if (monthlySeries.length >= 2) {
      const meanM = monthlySeries.reduce((a, b) => a + b, 0) / monthlySeries.length;
      const varianceM =
        monthlySeries.reduce((acc, v) => acc + Math.pow(v - meanM, 2), 0) / monthlySeries.length;
      const stdM = Math.sqrt(varianceM);
      cv = meanM > EPS ? stdM / meanM : 0;
      computedDailyStdDev = stdM / Math.sqrt(30);
    } else {
      const dailySeries = Array.from(ob.dailyQty.values());
      if (dailySeries.length >= 2) {
        const meanD = dailySeries.reduce((a, b) => a + b, 0) / dailySeries.length;
        const varianceD =
          dailySeries.reduce((acc, v) => acc + Math.pow(v - meanD, 2), 0) / dailySeries.length;
        computedDailyStdDev = Math.sqrt(varianceD);
        cv = meanD > EPS ? computedDailyStdDev / meanD : 0;
      }
    }

    const demandStdDevDaily =
      policy?.demandStdDevDaily != null ? num(policy.demandStdDevDaily) : computedDailyStdDev;
    const xyzClass: 'X' | 'Y' | 'Z' = cv <= 0.5 ? 'X' : cv <= 1.0 ? 'Y' : 'Z';
    const annualConsumptionValue = round2(annualDemand * unitCostToman);

    return {
      part,
      policy,
      hasConsumptionHistory: true,
      outboundTxCount: ob.txCount,
      annualDemand,
      avgDailyDemand,
      demandStdDevDaily,
      cv: round2(cv),
      xyzClass,
      unitCostToman,
      annualConsumptionValue,
      openOrderDemandQty,
    };
  });

  const totalAnnualValue = tempRows.reduce((s, r) => s + r.annualConsumptionValue, 0);
  const totalAnnualQty = tempRows.reduce((s, r) => s + r.annualDemand, 0);
  const useQtyForPareto = totalAnnualValue <= EPS && totalAnnualQty > EPS;
  const totalMetric = useQtyForPareto ? totalAnnualQty : totalAnnualValue;

  const sortedForAbc = [...tempRows].sort((a, b) => {
    const ma = useQtyForPareto ? a.annualDemand : a.annualConsumptionValue;
    const mb = useQtyForPareto ? b.annualDemand : b.annualConsumptionValue;
    return mb - ma;
  });

  const abcMap = new Map<string, 'A' | 'B' | 'C'>();
  let cumulative = 0;
  for (const r of sortedForAbc) {
    const metric = useQtyForPareto ? r.annualDemand : r.annualConsumptionValue;
    if (!r.hasConsumptionHistory || totalMetric <= EPS || metric <= EPS) {
      abcMap.set(r.part.id, 'C');
      continue;
    }
    cumulative += metric;
    const ratio = cumulative / totalMetric;
    if (ratio <= 0.8) abcMap.set(r.part.id, 'A');
    else if (ratio <= 0.95) abcMap.set(r.part.id, 'B');
    else abcMap.set(r.part.id, 'C');
  }

  const items: InventoryPolicyComputedItem[] = tempRows.map((item) => {
    const { part, policy } = item;
    const abcClass = abcMap.get(part.id) || 'C';
    const serviceLevelPct = clampServiceLevel(
      policy?.serviceLevelPct != null
        ? num(policy.serviceLevelPct)
        : abcClass === 'A'
          ? 98
          : abcClass === 'B'
            ? 95
            : 90,
    );
    const zScore = serviceLevelToZ(serviceLevelPct);
    const leadTimeDays = Math.max(1, num(part.leadTimeDays, 7));
    const leadTimeStdDevDays =
      policy?.leadTimeStdDevDays != null ? num(policy.leadTimeStdDevDays) : 2;
    const orderingCostToman =
      policy?.orderingCostToman != null ? num(policy.orderingCostToman) : 450_000;
    const holdingCostRate =
      policy?.holdingCostRate != null ? num(policy.holdingCostRate) : 0.24;
    const lotSizingMethod = (policy?.lotSizingMethod as LotSizingMethod) || 'EOQ';
    const moq = policy?.moq != null ? num(policy.moq) : 1;
    const orderMultiple = policy?.orderMultiple != null ? num(policy.orderMultiple) : 1;
    const orderCap = policy?.orderCap != null ? num(policy.orderCap) : 100_000;
    const aggregationDays = policy?.aggregationDays != null ? num(policy.aggregationDays) : 14;
    const reviewCycleDays =
      policy?.reviewCycleDays != null
        ? num(policy.reviewCycleDays)
        : abcClass === 'A'
          ? 30
          : abcClass === 'B'
            ? 60
            : 90;

    const statisticalSafetyStock =
      item.hasConsumptionHistory || item.demandStdDevDaily > 0
        ? Math.ceil(
            zScore *
              Math.sqrt(
                leadTimeDays * Math.pow(item.demandStdDevDaily, 2) +
                  Math.pow(item.avgDailyDemand, 2) * Math.pow(leadTimeStdDevDays, 2),
              ),
          )
        : 0;
    const configuredMinSs = Math.max(0, Math.round(num(part.minSafetyStock, 0)));
    const safetyStock = Math.max(statisticalSafetyStock, configuredMinSs);

    const reorderPoint = item.hasConsumptionHistory
      ? Math.ceil(item.avgDailyDemand * leadTimeDays + safetyStock)
      : safetyStock;

    const annualHoldingPerUnit =
      item.unitCostToman > 0 ? Math.max(1, item.unitCostToman * holdingCostRate) : 0;
    const eoqQty =
      item.hasConsumptionHistory && item.annualDemand > 0 && annualHoldingPerUnit > 0
        ? Math.ceil(Math.sqrt((2 * item.annualDemand * orderingCostToman) / annualHoldingPerUnit))
        : 0;

    const onHandQty = round2(onHandByPart.get(part.id) || 0);
    const allocatedQty = round2(reservedByPart.get(part.id) || 0);
    const freeQty = round2(availableByPart.get(part.id) || 0);
    const netRequirement = Math.max(0, Math.max(reorderPoint, item.openOrderDemandQty) - freeQty);

    const recommendedLotQty =
      item.hasConsumptionHistory || netRequirement > 0
        ? computeLotSizeQty({
            method: lotSizingMethod,
            eoq: eoqQty,
            avgDailyDemand: item.avgDailyDemand,
            aggregationDays,
            netRequirement,
            moq,
            orderMultiple,
            orderCap,
            orderingCostToman,
            holdingCostPerUnitDay: annualHoldingPerUnit > 0 ? annualHoldingPerUnit / 365 : 0,
          })
        : 0;

    // STRICTLY NO FAKE lastReviewedIso: null if never reviewed in PartInventoryPolicy
    const lastReviewedDate = policy?.lastReviewedAt ? new Date(policy.lastReviewedAt) : null;
    const lastReviewedAt = lastReviewedDate ? lastReviewedDate.toISOString() : null;
    const lastReviewedJalali = lastReviewedDate ? toJalaliStr(lastReviewedDate) : null;
    const daysSinceReview = lastReviewedDate
      ? (now.getTime() - lastReviewedDate.getTime()) / 86400_000
      : null;
    const policyExpired = daysSinceReview === null ? true : daysSinceReview > reviewCycleDays;

    const belowRop =
      (reorderPoint > 0 && freeQty <= reorderPoint) ||
      (item.openOrderDemandQty > 0 && freeQty < item.openOrderDemandQty);
    const belowSafetyStock = safetyStock > 0 && freeQty < safetyStock;
    const recommendation = buildAbcXyzRecommendation(abcClass, item.xyzClass, item.hasConsumptionHistory);

    return {
      partId: part.id,
      partNumber: part.partNumber,
      partName: part.name,
      category: part.category,
      unitCode: part.unit?.code || 'PCS',
      onHandQty: freeQty,
      allocatedQty,
      freeQty,
      openOrderDemandQty: item.openOrderDemandQty,
      hasConsumptionHistory: item.hasConsumptionHistory,
      outboundTxCount: item.outboundTxCount,
      avgDailyDemand: round2(item.avgDailyDemand),
      demandStdDevDaily: round2(item.demandStdDevDaily),
      leadTimeDays,
      leadTimeStdDevDays,
      serviceLevelPct,
      zScore,
      safetyStock,
      reorderPoint,
      belowRop,
      belowSafetyStock,
      annualDemand: item.annualDemand,
      unitCostToman: item.unitCostToman,
      annualConsumptionValue: item.annualConsumptionValue,
      cv: item.cv,
      lotSizingMethod,
      moq,
      orderMultiple,
      orderCap,
      aggregationDays,
      orderingCostToman,
      holdingCostRate,
      eoqQty,
      recommendedLotQty,
      reviewCycleDays,
      lastReviewedAt,
      lastReviewedJalali,
      policyExpired,
      policyPersisted: Boolean(policy),
      abcClass,
      xyzClass: item.xyzClass,
      abcXyzCell: item.hasConsumptionHistory ? `${abcClass}${item.xyzClass}` : `${abcClass}-NO_HIST`,
      recommendation,
    };
  });

  const matrix: Record<
    string,
    { count: number; valueToman: number; policy: AbcXyzRecommendation }
  > = {};
  for (const abc of ['A', 'B', 'C'] as const) {
    for (const xyz of ['X', 'Y', 'Z'] as const) {
      const cell = `${abc}${xyz}`;
      const matched = items.filter((r) => r.hasConsumptionHistory && r.abcClass === abc && r.xyzClass === xyz);
      matrix[cell] = {
        count: matched.length,
        valueToman: round2(matched.reduce((s, r) => s + r.annualConsumptionValue, 0)),
        policy: buildAbcXyzRecommendation(abc, xyz, true),
      };
    }
  }

  return {
    generatedAt: now.toISOString(),
    summary: {
      totalParts: items.length,
      belowRopCount: items.filter((r) => r.belowRop).length,
      expiredPoliciesCount: items.filter((r) => r.policyExpired).length,
      classACount: items.filter((r) => r.abcClass === 'A').length,
      totalAnnualValueToman: round2(items.reduce((s, r) => s + r.annualConsumptionValue, 0)),
      itemsWithHistoryCount: items.filter((r) => r.hasConsumptionHistory).length,
      itemsWithoutHistoryCount: items.filter((r) => !r.hasConsumptionHistory).length,
    },
    matrix,
    items,
  };
}

export async function savePartPolicyOverride(
  partId: string,
  patch: Partial<PartInventoryPolicyDto> & { leadTimeDays?: number; minSafetyStock?: number; updatedBy?: string },
) {
  const prisma = getPlanningPrisma();
  const part = await prisma.part.findUnique({ where: { id: partId }, select: { id: true, partNumber: true } });
  if (!part) {
    throw new PlanningControlError(404, 'PART_NOT_FOUND', `قطعه با شناسه «${partId}» در پایگاه داده یافت نشد.`);
  }

  const now = new Date();
  const updateData: Record<string, unknown> = {
    lastReviewedAt: now,
    updatedBy: patch.updatedBy || 'کاربر برنامه‌ریزی موجودی',
  };
  const createData: Record<string, unknown> = {
    partId: part.id,
    serviceLevelPct: patch.serviceLevelPct ?? 95,
    lotSizingMethod: patch.lotSizingMethod ?? 'EOQ',
    moq: patch.moq ?? 1,
    orderMultiple: patch.orderMultiple ?? 1,
    orderCap: patch.orderCap ?? 100_000,
    aggregationDays: patch.aggregationDays ?? 14,
    orderingCostToman: patch.orderingCostToman ?? 450_000,
    holdingCostRate: patch.holdingCostRate ?? 0.24,
    reviewCycleDays: patch.reviewCycleDays ?? 90,
    lastReviewedAt: now,
    demandStdDevDaily: patch.demandStdDevDaily ?? null,
    leadTimeStdDevDays: patch.leadTimeStdDevDays ?? 2,
    unitStdMaterialCost: patch.unitStdMaterialCost ?? null,
    unitStdOverheadCost: patch.unitStdOverheadCost ?? null,
    unitActualCost: patch.unitActualCost ?? null,
    forecastMethod: patch.forecastMethod ?? 'MOVING_AVG',
    forecastAlpha: patch.forecastAlpha ?? 0.35,
    updatedBy: patch.updatedBy || 'کاربر برنامه‌ریزی موجودی',
  };

  if (patch.serviceLevelPct !== undefined) updateData.serviceLevelPct = patch.serviceLevelPct;
  if (patch.lotSizingMethod !== undefined) updateData.lotSizingMethod = patch.lotSizingMethod;
  if (patch.moq !== undefined) updateData.moq = patch.moq;
  if (patch.orderMultiple !== undefined) updateData.orderMultiple = patch.orderMultiple;
  if (patch.orderCap !== undefined) updateData.orderCap = patch.orderCap;
  if (patch.aggregationDays !== undefined) updateData.aggregationDays = Math.round(patch.aggregationDays);
  if (patch.orderingCostToman !== undefined) updateData.orderingCostToman = patch.orderingCostToman;
  if (patch.holdingCostRate !== undefined) updateData.holdingCostRate = patch.holdingCostRate;
  if (patch.reviewCycleDays !== undefined) updateData.reviewCycleDays = Math.round(patch.reviewCycleDays);
  if (patch.demandStdDevDaily !== undefined) updateData.demandStdDevDaily = patch.demandStdDevDaily;
  if (patch.leadTimeStdDevDays !== undefined) updateData.leadTimeStdDevDays = patch.leadTimeStdDevDays;
  if (patch.unitStdMaterialCost !== undefined) updateData.unitStdMaterialCost = patch.unitStdMaterialCost;
  if (patch.unitStdOverheadCost !== undefined) updateData.unitStdOverheadCost = patch.unitStdOverheadCost;
  if (patch.unitActualCost !== undefined) updateData.unitActualCost = patch.unitActualCost;
  if (patch.forecastMethod !== undefined) updateData.forecastMethod = patch.forecastMethod;
  if (patch.forecastAlpha !== undefined) updateData.forecastAlpha = patch.forecastAlpha;

  const saved = await prisma.partInventoryPolicy.upsert({
    where: { partId: part.id },
    create: createData,
    update: updateData,
  });

  if (patch.leadTimeDays !== undefined || patch.minSafetyStock !== undefined) {
    const partUpdate: Record<string, unknown> = {};
    if (patch.leadTimeDays !== undefined) partUpdate.leadTimeDays = Math.max(1, Math.round(patch.leadTimeDays));
    if (patch.minSafetyStock !== undefined) partUpdate.minSafetyStock = Math.max(0, patch.minSafetyStock);
    await prisma.part.update({ where: { id: part.id }, data: partUpdate });
  }

  return {
    partId: saved.partId,
    serviceLevelPct: num(saved.serviceLevelPct),
    lotSizingMethod: saved.lotSizingMethod as LotSizingMethod,
    moq: num(saved.moq),
    orderMultiple: num(saved.orderMultiple),
    orderCap: num(saved.orderCap),
    aggregationDays: num(saved.aggregationDays),
    orderingCostToman: num(saved.orderingCostToman),
    holdingCostRate: num(saved.holdingCostRate),
    reviewCycleDays: num(saved.reviewCycleDays),
    lastReviewedAt: saved.lastReviewedAt ? new Date(saved.lastReviewedAt).toISOString() : null,
    demandStdDevDaily: saved.demandStdDevDaily != null ? num(saved.demandStdDevDaily) : null,
    leadTimeStdDevDays: num(saved.leadTimeStdDevDays),
    unitStdMaterialCost: saved.unitStdMaterialCost != null ? num(saved.unitStdMaterialCost) : null,
    unitStdOverheadCost: saved.unitStdOverheadCost != null ? num(saved.unitStdOverheadCost) : null,
    unitActualCost: saved.unitActualCost != null ? num(saved.unitActualCost) : null,
  };
}

// ============================================================================
// PL-04 & PL-05: Demand Forecast (6 Jalali Months), MPS & Relational S&OP
// ============================================================================

export async function getDemandForecastAndSop(methodOverride?: ForecastMethod, alphaOverride?: number) {
  const prisma = getPlanningPrisma();
  const [snap, savedCfg, relationalSopRows, legacySopRows] = await Promise.all([
    loadCoreErpSnapshot(prisma),
    typeof prisma.forecastConfigRecord?.findUnique === 'function'
      ? prisma.forecastConfigRecord.findUnique({ where: { id: 'default' } })
      : Promise.resolve(null),
    typeof prisma.sopCycle?.findMany === 'function'
      ? prisma.sopCycle.findMany({
          include: { lines: { orderBy: { monthIndex: 'asc' } } },
          orderBy: [{ lockedAt: 'desc' }, { createdAt: 'desc' }],
        })
      : Promise.resolve([]),
    typeof prisma.sopCycleDecision?.findMany === 'function'
      ? prisma.sopCycleDecision.findMany({ orderBy: { lockedAt: 'desc' } })
      : Promise.resolve([]),
  ]);

  const defaultMethod: ForecastMethod =
    methodOverride || (savedCfg?.method as ForecastMethod) || 'MOVING_AVG';
  const defaultAlpha = Math.min(0.95, Math.max(0.05, alphaOverride ?? num(savedCfg?.alpha, 0.35)));

  const now = new Date();
  const past6Months = buildPastJalaliMonths(now, 6);
  const future6Months = buildFutureJalaliMonths(now, 6);
  const pastKeysSet = new Set(past6Months.map((w) => w.key));
  const futureKeysSet = new Set(future6Months.map((w) => w.key));
  const calendarMap = buildCalendarDayMap(snap.calendarDays || []);

  // Build lookup maps for part metadata & warehouse types
  const partById = new Map<string, any>();
  for (const p of snap.parts) partById.set(p.id, p);
  const warehouseTypeById = new Map<string, string>();
  for (const w of snap.warehouses || []) warehouseTypeById.set(w.id, String(w.type || ''));

  // 1) Aggregate REAL demand across past 6 Jalali months:
  //    - CustomerOrderLine (by requestedDate || order.orderDate)
  //    - Outbound InventoryTransactions (prioritizing FINISHED_GOOD parts / FINISHED_GOODS warehouses)
  const orderDemandByPartMonth = new Map<string, Map<string, number>>();
  const fgOutboundByPartMonth = new Map<string, Map<string, number>>();
  const anyOutboundByPartMonth = new Map<string, Map<string, number>>();

  // Track real unit selling price from CustomerOrderLine for S&OP revenue calculations
  const priceSumByPart = new Map<string, { sum: number; weight: number }>();

  for (const ord of snap.orders || []) {
    const ordStatus = String(ord.documentStatus ?? ord.status ?? '').toUpperCase();
    if (ordStatus === 'CANCELLED') continue;
    for (const line of ord.orderLines || ord.lines || []) {
      if (String(line.status || '').toUpperCase() === 'CANCELLED') continue;
      const qty = Math.max(0, num(line.orderedQty ?? line.quantity));
      const unitPrice = num(line.unitPrice, 0);
      if (unitPrice > 0 && qty > 0) {
        const cur = priceSumByPart.get(line.partId) || { sum: 0, weight: 0 };
        cur.sum += unitPrice * qty;
        cur.weight += qty;
        priceSumByPart.set(line.partId, cur);
      }
      if (qty <= 0) continue;
      const effectiveDate = line.requestedDate || ord.orderDate;
      const mKey = getJalaliMonthKey(effectiveDate);
      if (!mKey || !pastKeysSet.has(mKey)) continue;
      if (!orderDemandByPartMonth.has(line.partId)) {
        orderDemandByPartMonth.set(line.partId, new Map());
      }
      const m = orderDemandByPartMonth.get(line.partId)!;
      m.set(mKey, (m.get(mKey) || 0) + qty);
    }
  }

  for (const t of snap.transactions || []) {
    if (t.movementType !== 'OUTBOUND' || t.isReversal) continue;
    const qty = Math.abs(num(t.quantity));
    if (qty <= 0) continue;
    const mKey = getJalaliMonthKey(t.createdAt);
    if (!mKey || !pastKeysSet.has(mKey)) continue;

    if (!anyOutboundByPartMonth.has(t.partId)) {
      anyOutboundByPartMonth.set(t.partId, new Map());
    }
    const anyM = anyOutboundByPartMonth.get(t.partId)!;
    anyM.set(mKey, (anyM.get(mKey) || 0) + qty);

    const part = partById.get(t.partId);
    const whType = warehouseTypeById.get(t.warehouseId) || '';
    if (part?.category === 'FINISHED_GOOD' || whType === 'FINISHED_GOODS') {
      if (!fgOutboundByPartMonth.has(t.partId)) {
        fgOutboundByPartMonth.set(t.partId, new Map());
      }
      const fgM = fgOutboundByPartMonth.get(t.partId)!;
      fgM.set(mKey, (fgM.get(mKey) || 0) + qty);
    }
  }

  const forecasts = snap.parts.map((part: any) => {
    const policy = part.inventoryPolicy || null;
    const method: ForecastMethod =
      (policy?.forecastMethod as ForecastMethod) || defaultMethod;
    const alpha = Math.min(0.95, Math.max(0.05, num(policy?.forecastAlpha, defaultAlpha)));

    const ordMap = orderDemandByPartMonth.get(part.id) || new Map<string, number>();
    const outMap =
      (part.category === 'FINISHED_GOOD'
        ? fgOutboundByPartMonth.get(part.id)
        : anyOutboundByPartMonth.get(part.id)) || new Map<string, number>();

    const historicalMonths = past6Months.map((w) => {
      const orderQty = Math.round(ordMap.get(w.key) || 0);
      const outboundQty = Math.round(outMap.get(w.key) || 0);
      // Avoid double-counting shipped orders while capturing both direct FG dispatches and firm orders
      const actualQty = Math.max(orderQty, outboundQty);
      return {
        month: w.label,
        key: w.key,
        orderQty,
        outboundQty,
        actualQty,
      };
    });

    const actuals = historicalMonths.map((h) => h.actualQty);
    const observedHistoryMonths = actuals.filter((v) => v > 0).length;
    const hasHistory = observedHistoryMonths > 0;
    const insufficientHistory = observedHistoryMonths < 3;

    if (!hasHistory) {
      return {
        partId: part.id,
        partNumber: part.partNumber,
        partName: part.name,
        category: part.category,
        hasHistory: false,
        observedHistoryMonths: 0,
        insufficientHistory: true,
        historicalMonths,
        method,
        alpha,
        suggestedAlpha: alpha,
        needsAutoAlphaFix: false,
        mapePct: null as number | null,
        biasPct: null as number | null,
        next3Months: future6Months.slice(0, 3).map((w) => ({ month: w.label, forecastQty: 0 })),
        next6Months: future6Months.map((w) => ({ month: w.label, key: w.key, forecastQty: 0 })),
        nextMonthQty: 0,
      };
    }

    const firstNonZeroIdx = actuals.findIndex((v) => v > 0);
    const activeSeries = actuals.slice(firstNonZeroIdx);
    const preds: number[] = new Array(actuals.length).fill(0);

    let nextBase = 0;
    let trendPerMonth = 0;

    if (method === 'MOVING_AVG') {
      for (let i = firstNonZeroIdx; i < actuals.length; i++) {
        const win = actuals.slice(Math.max(firstNonZeroIdx, i - 3), i);
        preds[i] = win.length
          ? Math.round(win.reduce((a, b) => a + b, 0) / win.length)
          : actuals[i];
      }
      const tail = activeSeries.slice(-3);
      nextBase = Math.max(0, Math.round(tail.reduce((a, b) => a + b, 0) / Math.max(1, tail.length)));
    } else if (method === 'EXP_SMOOTHING') {
      let s = actuals[firstNonZeroIdx];
      preds[firstNonZeroIdx] = s;
      for (let i = firstNonZeroIdx + 1; i < actuals.length; i++) {
        s = alpha * actuals[i - 1] + (1 - alpha) * s;
        preds[i] = Math.max(0, Math.round(s));
      }
      nextBase = Math.max(0, Math.round(alpha * actuals[actuals.length - 1] + (1 - alpha) * s));
    } else {
      // Holt linear trend (strictly data-driven; zero synthetic seasonal factors)
      const beta = 0.25;
      let level = actuals[firstNonZeroIdx];
      let trend =
        activeSeries.length > 1 ? actuals[firstNonZeroIdx + 1] - actuals[firstNonZeroIdx] : 0;
      preds[firstNonZeroIdx] = Math.max(0, Math.round(level));
      for (let i = firstNonZeroIdx + 1; i < actuals.length; i++) {
        const prevLevel = level;
        level = alpha * actuals[i - 1] + (1 - alpha) * (level + trend);
        trend = beta * (level - prevLevel) + (1 - beta) * trend;
        preds[i] = Math.max(0, Math.round(level + trend));
      }
      const prevLevel = level;
      level = alpha * actuals[actuals.length - 1] + (1 - alpha) * (level + trend);
      trend = beta * (level - prevLevel) + (1 - beta) * trend;
      nextBase = Math.max(0, Math.round(level + trend));
      trendPerMonth = trend;
    }

    let pctErrSum = 0;
    let biasPctSum = 0;
    let pctCount = 0;
    for (let i = firstNonZeroIdx + 1; i < actuals.length; i++) {
      if (actuals[i] > 0) {
        const err = actuals[i] - preds[i];
        pctErrSum += Math.abs(err) / actuals[i];
        biasPctSum += err / actuals[i];
        pctCount += 1;
      }
    }
    const mapePct = pctCount > 0 ? round1((pctErrSum / pctCount) * 100) : null;
    const biasPct = pctCount > 0 ? round1((biasPctSum / pctCount) * 100) : null;

    const needsAutoAlphaFix = !insufficientHistory && mapePct !== null && mapePct > 18;
    const suggestedAlpha = needsAutoAlphaFix
      ? round2(Math.min(0.85, Math.max(0.15, biasPct !== null && biasPct > 0 ? alpha + 0.15 : alpha - 0.1)))
      : alpha;

    const next6Months = future6Months.map((w, idx) => {
      const projected =
        method === 'HOLT_WINTERS'
          ? Math.max(0, Math.round(nextBase + trendPerMonth * idx))
          : nextBase;
      return {
        month: w.label,
        key: w.key,
        forecastQty: projected,
      };
    });

    return {
      partId: part.id,
      partNumber: part.partNumber,
      partName: part.name,
      category: part.category,
      hasHistory: true,
      observedHistoryMonths,
      insufficientHistory,
      historicalMonths,
      method,
      alpha,
      suggestedAlpha,
      needsAutoAlphaFix,
      mapePct,
      biasPct,
      next3Months: next6Months.slice(0, 3).map(({ month, forecastQty }) => ({ month, forecastQty })),
      next6Months,
      nextMonthQty: next6Months[0]?.forecastQty || 0,
    };
  });

  // Real MPS pushes stored as DRAFT ProductionPlans tagged [FORECAST] or MPS-FC-
  const pushedSnapshots = (snap.plans || [])
    .filter(
      (p: any) =>
        String(p.planNumber || '').startsWith('MPS-FC-') ||
        String(p.title || '').includes('[FORECAST]') ||
        String(p.notes || '').includes('[FORECAST]'),
    )
    .slice(0, 15)
    .map((p: any) => {
      const firstLine = (p.planLines || p.lines || [])[0];
      return {
        id: p.id,
        planNumber: p.planNumber,
        status: p.status,
        partNumber: firstLine?.part?.partNumber || p.planNumber,
        partName: firstLine?.part?.name || p.title,
        nextMonthQty: Math.round(num(firstLine?.plannedQty)),
        pushedAt: p.createdAt ? new Date(p.createdAt).toISOString() : now.toISOString(),
        pushedAtJalali: toJalaliStr(p.createdAt || now),
        pushedBy: 'واحد برنامه‌ریزی تولید',
      };
    });

  // -------------------------------------------------------------------------
  // PL-05: Real 6-Month S&OP Capacity & Financial Balance (Zero hardcoded 22*14 / 0.42)
  // -------------------------------------------------------------------------
  const activeMachines = (snap.machines || []).filter(
    (m: any) =>
      m.active !== false &&
      m.status !== 'DECOMMISSIONED' &&
      m.status !== 'OUT_OF_SERVICE' &&
      m.status !== 'RETIRED',
  );
  const activeShifts = (snap.shifts || []).filter((s: any) => s.active !== false);
  const dailyShiftHoursPerMachine = round2(
    activeShifts.reduce((s: number, sh: any) => s + Math.max(0, num(sh.productiveHours)), 0),
  );

  // Real per-unit route hours from active PartRoute.operations
  const routeHoursByPart = new Map<string, { unitCycleHours: number; setupHours: number }>();
  for (const rt of snap.partRoutes || []) {
    if (!rt.partId) continue;
    const existing = routeHoursByPart.get(rt.partId);
    if (existing && !rt.isDefault) continue;
    let cycleSec = 0;
    let setupMin = 0;
    for (const op of rt.operations || []) {
      cycleSec += Math.max(0, num(op.standardCycleTimeSec));
      setupMin += Math.max(0, num(op.setupTimeMin));
    }
    routeHoursByPart.set(rt.partId, {
      unitCycleHours: cycleSec / 3600,
      setupHours: setupMin / 60,
    });
  }

  // Real open MO remaining hours bucketed into future 6 Jalali months
  const openMoHoursByFutureMonth = new Map<string, number>();
  const firstFutureKey = future6Months[0]?.key || '';
  for (const mo of snap.mos || []) {
    if (!OPEN_MO_STATUSES.includes(mo.status)) continue;
    const rem = Math.max(0, num(mo.targetQty) - num(mo.completedQty));
    if (rem <= 0) continue;
    let moHours = 0;
    for (const op of mo.operations || []) {
      const cycleSec = Math.max(0, num(op.standardCycleTimeSec));
      const setupHr = Math.max(0, num(op.operation?.defaultSetupTimeMin)) / 60;
      moHours += (rem * cycleSec) / 3600 + setupHr;
    }
    if (moHours <= 0) {
      const rt = routeHoursByPart.get(mo.partId);
      if (rt) moHours = rem * rt.unitCycleHours + rt.setupHours;
    }
    const targetKey = getJalaliMonthKey(mo.scheduledStartDate || mo.scheduledEndDate);
    const bucketKey = targetKey && futureKeysSet.has(targetKey) ? targetKey : firstFutureKey;
    if (bucketKey) {
      openMoHoursByFutureMonth.set(bucketKey, (openMoHoursByFutureMonth.get(bucketKey) || 0) + moHours);
    }
  }

  const sopSixMonthPlan = future6Months.map((w, idx) => {
    const workingInfo = computeJalaliMonthWorkingDays(w.jy, w.jm, calendarMap);
    const availableHours = round1(
      activeMachines.length * workingInfo.effectiveWorkingDays * dailyShiftHoursPerMachine,
    );

    let demandUnits = 0;
    let forecastRequiredHours = 0;
    let revenueToman = 0;
    let costToman = 0;

    for (const fc of forecasts) {
      const qty = fc.next6Months[idx]?.forecastQty || 0;
      if (qty <= 0) continue;
      demandUnits += qty;
      const rt = routeHoursByPart.get(fc.partId);
      if (rt) {
        forecastRequiredHours += qty * rt.unitCycleHours + rt.setupHours;
      }
      const priceRec = priceSumByPart.get(fc.partId);
      const avgUnitPrice = priceRec && priceRec.weight > 0 ? priceRec.sum / priceRec.weight : 0;
      revenueToman += qty * avgUnitPrice;

      const part = partById.get(fc.partId);
      const stdCost =
        num(part?.inventoryPolicy?.stdUnitCostToman, 0) ||
        snap.latestUnitCostByPart.get(fc.partId) ||
        0;
      costToman += qty * stdCost;
    }

    const firmMoHours = openMoHoursByFutureMonth.get(w.key) || 0;
    const requiredHours = round1(Math.max(firmMoHours, forecastRequiredHours));
    const capacityGapHours = round1(requiredHours - availableHours);
    const utilizationPct =
      availableHours > 0 ? round1((requiredHours / availableHours) * 100) : 0;
    const revenueMillionToman = round2(revenueToman / 1_000_000);
    const costMillionToman = round2(costToman / 1_000_000);
    const marginPct =
      revenueToman > EPS ? round1(((revenueToman - costToman) / revenueToman) * 100) : null;

    return {
      monthIndex: idx + 1,
      month: w.label,
      key: w.key,
      jalaliYear: w.jy,
      jalaliMonth: w.jm,
      workingDays: workingInfo.workingDays,
      effectiveWorkingDays: round2(workingInfo.effectiveWorkingDays),
      holidaysCount: workingInfo.holidaysCount,
      demandUnits: Math.round(demandUnits),
      requiredHours,
      availableHours,
      capacityGapHours,
      utilizationPct,
      revenueToman: round2(revenueToman),
      costToman: round2(costToman),
      revenueMillionToman,
      costMillionToman,
      marginPct,
      hasGap: capacityGapHours > 0,
    };
  });

  const sopCycles: SopCycleRecord[] =
    (relationalSopRows || []).length > 0
      ? (relationalSopRows as any[]).map((r: any) => ({
          id: r.id,
          version: r.version,
          monthLabel: r.monthLabel,
          scenario: r.scenario as SopCycleRecord['scenario'],
          decisionText: r.decisionText,
          ownerName: r.ownerName,
          lockedAt: r.lockedAt ? new Date(r.lockedAt).toISOString() : new Date(r.createdAt).toISOString(),
          status: (r.status === 'DRAFT' ? 'DRAFT' : 'LOCKED') as 'LOCKED' | 'DRAFT',
          totalDemandUnits: num(r.totalDemandUnits),
          totalCapacityHours: num(r.totalAvailableHours),
          totalRequiredHours: num(r.totalRequiredHours),
          totalCapacityGapHours: num(r.totalCapacityGapHours),
          projectedMarginPct: r.projectedMarginPct !== null && r.projectedMarginPct !== undefined
            ? num(r.projectedMarginPct)
            : null,
          lines: (r.lines || []).map((ln: any) => ({
            monthIndex: ln.monthIndex,
            monthLabel: ln.monthLabel,
            jalaliYear: ln.jalaliYear ?? null,
            jalaliMonth: ln.jalaliMonth ?? null,
            workingDays: ln.workingDays,
            demandUnits: num(ln.demandUnits),
            requiredHours: num(ln.requiredHours),
            availableHours: num(ln.availableHours),
            capacityGapHours: num(ln.capacityGapHours),
            utilizationPct: num(ln.utilizationPct),
            revenueMillionToman: round2(num(ln.revenueToman) / 1_000_000),
            costMillionToman: round2(num(ln.costToman) / 1_000_000),
            marginPct: ln.marginPct !== null && ln.marginPct !== undefined ? num(ln.marginPct) : null,
            hasGap: Boolean(ln.hasGap),
          })),
        }))
      : (legacySopRows || []).map((r: any, idx: number) => ({
          id: r.id,
          version: `V${(legacySopRows || []).length - idx}.0`,
          monthLabel: r.monthLabel,
          scenario: r.scenario as SopCycleRecord['scenario'],
          decisionText: r.decisionText,
          ownerName: r.ownerName,
          lockedAt: new Date(r.lockedAt).toISOString(),
          status: (r.status === 'DRAFT' ? 'DRAFT' : 'LOCKED') as 'LOCKED' | 'DRAFT',
          totalDemandUnits: num(r.totalDemandUnits),
          totalCapacityHours: num(r.totalCapacityHours),
          projectedMarginPct: num(r.projectedMarginPct),
        }));

  const validMapes = forecasts.map((f) => f.mapePct).filter((v): v is number => v !== null);
  const validBiases = forecasts.map((f) => f.biasPct).filter((v): v is number => v !== null);

  return {
    summary: {
      trackedParts: forecasts.length,
      partsWithSufficientHistory: forecasts.filter((f) => !f.insufficientHistory).length,
      insufficientHistoryCount: forecasts.filter((f) => f.insufficientHistory).length,
      avgMapePct:
        validMapes.length > 0
          ? round1(validMapes.reduce((a, b) => a + b, 0) / validMapes.length)
          : null,
      avgBiasPct:
        validBiases.length > 0
          ? round1(validBiases.reduce((a, b) => a + b, 0) / validBiases.length)
          : null,
      autoFixNeededCount: forecasts.filter((f) => f.needsAutoAlphaFix).length,
      lockedSopCount: sopCycles.filter((c) => c.status === 'LOCKED').length,
      activeMachinesCount: activeMachines.length,
      activeShiftsCount: activeShifts.length,
      dailyShiftHoursPerMachine,
    },
    historyWindowMonths: past6Months.map((w) => ({ key: w.key, label: w.label })),
    forecasts,
    pushedSnapshots,
    sopSixMonthPlan,
    sopCycles,
  };
}

export async function saveForecastConfig(method: ForecastMethod, alpha: number, updatedBy?: string) {
  const prisma = getPlanningPrisma();
  const safeAlpha = Math.min(0.95, Math.max(0.05, alpha));
  const saved = await prisma.forecastConfigRecord.upsert({
    where: { id: 'default' },
    create: {
      id: 'default',
      method,
      alpha: safeAlpha,
      updatedBy: updatedBy || 'مدیر برنامه‌ریزی',
    },
    update: {
      method,
      alpha: safeAlpha,
      updatedBy: updatedBy || 'مدیر برنامه‌ریزی',
    },
  });
  return { method: saved.method as ForecastMethod, alpha: num(saved.alpha) };
}

export async function lockSopCycleDecision(
  payload: Omit<SopCycleRecord, 'id' | 'version' | 'lockedAt' | 'status'> & {
    actorUserId?: string;
    planLines?: Array<{
      monthIndex: number;
      monthLabel?: string;
      month?: string;
      jalaliYear?: number | null;
      jalaliMonth?: number | null;
      workingDays?: number;
      demandUnits: number;
      requiredHours: number;
      availableHours: number;
      capacityGapHours: number;
      utilizationPct: number;
      revenueToman?: number;
      costToman?: number;
      revenueMillionToman?: number;
      costMillionToman?: number;
      marginPct: number | null;
      hasGap: boolean;
    }>;
  },
) {
  const prisma = getPlanningPrisma();
  if (!String(payload.decisionText || '').trim()) {
    throw new PlanningControlError(400, 'INVALID_SOP_DECISION', 'متن مصوبه جلسه S&OP الزامی است.');
  }

  // Compute fresh 6-month plan lines if not explicitly provided
  let sourceLines = payload.planLines;
  if (!sourceLines || sourceLines.length === 0) {
    const fresh = await getDemandForecastAndSop();
    sourceLines = fresh.sopSixMonthPlan;
  }

  const now = new Date();
  const nowJ = gregorianToJalali(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate());

  const totalDemandUnits =
    sourceLines.length > 0
      ? round2(sourceLines.reduce((s, l) => s + num(l.demandUnits), 0))
      : num(payload.totalDemandUnits);
  const totalRequiredHours =
    sourceLines.length > 0
      ? round2(sourceLines.reduce((s, l) => s + num(l.requiredHours), 0))
      : 0;
  const totalAvailableHours =
    sourceLines.length > 0
      ? round2(sourceLines.reduce((s, l) => s + num(l.availableHours), 0))
      : num(payload.totalCapacityHours);
  const totalCapacityGapHours = round2(totalRequiredHours - totalAvailableHours);
  const totalRevenueToman = round2(
    sourceLines.reduce(
      (s, l) => s + (l.revenueToman !== undefined ? num(l.revenueToman) : num(l.revenueMillionToman) * 1_000_000),
      0,
    ),
  );
  const totalCostToman = round2(
    sourceLines.reduce(
      (s, l) => s + (l.costToman !== undefined ? num(l.costToman) : num(l.costMillionToman) * 1_000_000),
      0,
    ),
  );
  const projectedMarginPct =
    totalRevenueToman > EPS
      ? round1(((totalRevenueToman - totalCostToman) / totalRevenueToman) * 100)
      : payload.projectedMarginPct !== undefined
        ? payload.projectedMarginPct
        : null;

  if (typeof prisma.sopCycle?.create === 'function') {
    const created = await prisma.$transaction(async (tx: any) => {
      const existingCount =
        typeof tx.sopCycle?.count === 'function' ? await tx.sopCycle.count() : 0;
      const version = `V${existingCount + 1}.0`;

      const cycle = await tx.sopCycle.create({
        data: {
          version,
          monthLabel: payload.monthLabel || `${JALALI_MONTH_NAMES_FA[nowJ.jm - 1]} ${toPersianDigitsLocal(nowJ.jy)}`,
          jalaliYear: nowJ.jy,
          jalaliMonth: nowJ.jm,
          scenario: payload.scenario,
          status: 'LOCKED',
          decisionText: payload.decisionText.trim(),
          ownerName: payload.ownerName || 'کمیته مدیریت و برنامه‌ریزی',
          totalDemandUnits,
          totalRequiredHours,
          totalAvailableHours,
          totalCapacityGapHours,
          totalRevenueToman,
          totalCostToman,
          projectedMarginPct,
          lockedAt: now,
          lines: {
            create: sourceLines!.map((l, idx) => {
              const revToman =
                l.revenueToman !== undefined
                  ? num(l.revenueToman)
                  : num(l.revenueMillionToman) * 1_000_000;
              const cstToman =
                l.costToman !== undefined
                  ? num(l.costToman)
                  : num(l.costMillionToman) * 1_000_000;
              return {
                monthIndex: l.monthIndex || idx + 1,
                monthLabel: l.monthLabel || l.month || `ماه ${idx + 1}`,
                jalaliYear: l.jalaliYear ?? null,
                jalaliMonth: l.jalaliMonth ?? null,
                workingDays: Math.max(0, Math.round(num(l.workingDays))),
                demandUnits: num(l.demandUnits),
                requiredHours: num(l.requiredHours),
                availableHours: num(l.availableHours),
                capacityGapHours: num(l.capacityGapHours),
                utilizationPct: num(l.utilizationPct),
                revenueToman: round2(revToman),
                costToman: round2(cstToman),
                marginPct: l.marginPct,
                hasGap: Boolean(l.hasGap),
              };
            }),
          },
        },
        include: { lines: { orderBy: { monthIndex: 'asc' } } },
      });

      if (typeof tx.auditLog?.create === 'function') {
        await tx.auditLog.create({
          data: {
            userId: payload.actorUserId || null,
            action: 'SOP_CYCLE_LOCKED',
            entityName: 'SopCycle',
            entityId: cycle.id,
            newValues: {
              version: cycle.version,
              scenario: cycle.scenario,
              monthLabel: cycle.monthLabel,
              totalDemandUnits,
              totalRequiredHours,
              totalAvailableHours,
              totalCapacityGapHours,
              linesCount: (cycle.lines || []).length,
            },
          },
        });
      }

      return cycle;
    });

    return {
      id: created.id,
      version: created.version,
      monthLabel: created.monthLabel,
      scenario: created.scenario as SopCycleRecord['scenario'],
      decisionText: created.decisionText,
      ownerName: created.ownerName,
      lockedAt: new Date(created.lockedAt || now).toISOString(),
      status: 'LOCKED' as const,
      totalDemandUnits: num(created.totalDemandUnits),
      totalCapacityHours: num(created.totalAvailableHours),
      totalRequiredHours: num(created.totalRequiredHours),
      totalCapacityGapHours: num(created.totalCapacityGapHours),
      projectedMarginPct:
        created.projectedMarginPct !== null && created.projectedMarginPct !== undefined
          ? num(created.projectedMarginPct)
          : null,
      lines: (created.lines || []).map((ln: any) => ({
        monthIndex: ln.monthIndex,
        monthLabel: ln.monthLabel,
        jalaliYear: ln.jalaliYear ?? null,
        jalaliMonth: ln.jalaliMonth ?? null,
        workingDays: ln.workingDays,
        demandUnits: num(ln.demandUnits),
        requiredHours: num(ln.requiredHours),
        availableHours: num(ln.availableHours),
        capacityGapHours: num(ln.capacityGapHours),
        utilizationPct: num(ln.utilizationPct),
        revenueMillionToman: round2(num(ln.revenueToman) / 1_000_000),
        costMillionToman: round2(num(ln.costToman) / 1_000_000),
        marginPct: ln.marginPct !== null && ln.marginPct !== undefined ? num(ln.marginPct) : null,
        hasGap: Boolean(ln.hasGap),
      })),
    };
  }

  const created = await prisma.sopCycleDecision.create({
    data: {
      monthLabel: payload.monthLabel,
      scenario: payload.scenario,
      decisionText: payload.decisionText,
      ownerName: payload.ownerName,
      totalDemandUnits,
      totalCapacityHours: totalAvailableHours,
      projectedMarginPct: projectedMarginPct ?? 0,
      status: 'LOCKED',
      lockedAt: now,
    },
  });
  return {
    id: created.id,
    version: 'V1.0',
    monthLabel: created.monthLabel,
    scenario: created.scenario as SopCycleRecord['scenario'],
    decisionText: created.decisionText,
    ownerName: created.ownerName,
    lockedAt: new Date(created.lockedAt).toISOString(),
    status: 'LOCKED' as const,
    totalDemandUnits: num(created.totalDemandUnits),
    totalCapacityHours: num(created.totalCapacityHours),
    projectedMarginPct: num(created.projectedMarginPct),
  };
}

// ============================================================================
// PL-06, PL-07, PL-08: Real Finite Scheduling, SMED 2-Opt Solver & CONWIP Gate
// ============================================================================

export interface SmedTransitionCost {
  mins: number;
  costPerMin: number;
}

/**
 * Real SMED Sequence Optimizer using Multi-Start Greedy Nearest-Neighbor +
 * iterative 2-Opt segment reversal + Or-Opt single-item relocation over a
 * directed sequence-dependent changeover matrix (fromFamily -> toFamily).
 * Guarantees optimizedMinutes <= originalMinutes.
 */
export function solveSmedSequence2Opt<T extends { family: string }>(
  items: T[],
  getTransitionCost: (fromFamily: string, toFamily: string) => SmedTransitionCost,
): {
  sequence: T[];
  totalMinutes: number;
  totalCostToman: number;
  algorithm: 'GREEDY_NN_2OPT';
} {
  const n = items.length;
  const evalSeq = (seq: T[]): { totalMinutes: number; totalCostToman: number } => {
    let totalMinutes = 0;
    let totalCostToman = 0;
    for (let i = 1; i < seq.length; i++) {
      const c = getTransitionCost(seq[i - 1].family, seq[i].family);
      totalMinutes += c.mins;
      totalCostToman += c.mins * c.costPerMin;
    }
    return { totalMinutes, totalCostToman };
  };

  if (n <= 1) {
    return {
      sequence: [...items],
      totalMinutes: 0,
      totalCostToman: 0,
      algorithm: 'GREEDY_NN_2OPT',
    };
  }
  if (n === 2) {
    const a = [items[0], items[1]];
    const b = [items[1], items[0]];
    const ea = evalSeq(a);
    const eb = evalSeq(b);
    const better =
      eb.totalMinutes < ea.totalMinutes ||
      (eb.totalMinutes === ea.totalMinutes && eb.totalCostToman < ea.totalCostToman);
    return {
      sequence: better ? b : a,
      ...(better ? eb : ea),
      algorithm: 'GREEDY_NN_2OPT',
    };
  }

  const isBetter = (
    cand: { totalMinutes: number; totalCostToman: number },
    best: { totalMinutes: number; totalCostToman: number },
  ): boolean =>
    cand.totalMinutes < best.totalMinutes - 1e-9 ||
    (Math.abs(cand.totalMinutes - best.totalMinutes) <= 1e-9 &&
      cand.totalCostToman < best.totalCostToman - 1e-6);

  // Baseline: keep original sequence as upper bound
  let bestSeq = [...items];
  let bestEval = evalSeq(bestSeq);

  // Pick distinct starting indices (all indices if n <= 40, else first index of each distinct family)
  const startIndices: number[] = [];
  if (n <= 40) {
    for (let i = 0; i < n; i++) startIndices.push(i);
  } else {
    const seenFam = new Set<string>();
    for (let i = 0; i < n; i++) {
      if (!seenFam.has(items[i].family)) {
        seenFam.add(items[i].family);
        startIndices.push(i);
      }
    }
  }

  // Multi-start Greedy Nearest Neighbor
  for (const startIdx of startIndices) {
    const visited = new Uint8Array(n);
    const tour: T[] = [items[startIdx]];
    visited[startIdx] = 1;

    for (let step = 1; step < n; step++) {
      const prev = tour[tour.length - 1];
      let bestNext = -1;
      let bestMins = Number.POSITIVE_INFINITY;
      let bestCost = Number.POSITIVE_INFINITY;

      for (let j = 0; j < n; j++) {
        if (visited[j]) continue;
        const c = getTransitionCost(prev.family, items[j].family);
        const totalC = c.mins * c.costPerMin;
        if (c.mins < bestMins || (c.mins === bestMins && totalC < bestCost)) {
          bestMins = c.mins;
          bestCost = totalC;
          bestNext = j;
        }
      }
      if (bestNext === -1) break;
      visited[bestNext] = 1;
      tour.push(items[bestNext]);
    }

    const tourEval = evalSeq(tour);
    if (isBetter(tourEval, bestEval)) {
      bestSeq = tour;
      bestEval = tourEval;
    }
  }

  // Local Search: iterative 2-Opt segment reversal + Or-Opt single-node relocation
  const MAX_ITERATIONS = 150;
  let improved = true;
  let iter = 0;
  while (improved && iter < MAX_ITERATIONS) {
    improved = false;
    iter += 1;

    // 2-Opt segment reversals (supports full-prefix & full-suffix reversals for open path TSP)
    for (let i = 0; i < n - 1; i++) {
      for (let k = i + 1; k < n; k++) {
        const candidate = [
          ...bestSeq.slice(0, i),
          ...bestSeq.slice(i, k + 1).reverse(),
          ...bestSeq.slice(k + 1),
        ];
        const candEval = evalSeq(candidate);
        if (isBetter(candEval, bestEval)) {
          bestSeq = candidate;
          bestEval = candEval;
          improved = true;
        }
      }
    }

    // Or-Opt-1 (relocate single node i -> j) to escape asymmetric directed changeover local minima
    if (!improved && n <= 80) {
      for (let i = 0; i < n && !improved; i++) {
        const node = bestSeq[i];
        const withoutI = [...bestSeq.slice(0, i), ...bestSeq.slice(i + 1)];
        for (let j = 0; j <= withoutI.length; j++) {
          if (j === i) continue;
          const candidate = [...withoutI.slice(0, j), node, ...withoutI.slice(j)];
          const candEval = evalSeq(candidate);
          if (isBetter(candEval, bestEval)) {
            bestSeq = candidate;
            bestEval = candEval;
            improved = true;
            break;
          }
        }
      }
    }
  }

  return {
    sequence: bestSeq,
    totalMinutes: bestEval.totalMinutes,
    totalCostToman: bestEval.totalCostToman,
    algorithm: 'GREEDY_NN_2OPT',
  };
}

function checkMachineEligibilityForOp(params: {
  machine: any;
  operationId: string;
  plannedDie: any | null;
  partThicknessMm: number | null;
}): { eligible: boolean; reasonCode?: string; reasonMessage?: string } {
  const { machine, operationId, plannedDie, partThicknessMm } = params;
  if (!machine || machine.active === false || machine.status !== 'ACTIVE') {
    return {
      eligible: false,
      reasonCode: 'MACHINE_INACTIVE',
      reasonMessage: 'ماشین مقصد فعال نیست یا در وضعیت تعمیرات/توقف قرار دارد.',
    };
  }

  const capabilities = machine.capabilities || [];
  const cap = capabilities.find((c: any) => c.operationId === operationId);
  if (!cap) {
    return {
      eligible: false,
      reasonCode: 'MACHINE_CAPABILITY_MISMATCH',
      reasonMessage: `ماشین «${machine.code}» قابلیت اجرایی (MachineCapability) برای این عملیات را ندارد.`,
    };
  }

  if (partThicknessMm !== null && partThicknessMm > 0) {
    if (cap.minThicknessMm !== null && cap.minThicknessMm !== undefined && partThicknessMm < num(cap.minThicknessMm)) {
      return {
        eligible: false,
        reasonCode: 'THICKNESS_OUT_OF_RANGE',
        reasonMessage: `ضخامت ورق (${partThicknessMm}mm) کمتر از حداقل مجاز ماشین «${machine.code}» (${num(cap.minThicknessMm)}mm) است.`,
      };
    }
    if (cap.maxThicknessMm !== null && cap.maxThicknessMm !== undefined && partThicknessMm > num(cap.maxThicknessMm)) {
      return {
        eligible: false,
        reasonCode: 'THICKNESS_OUT_OF_RANGE',
        reasonMessage: `ضخامت ورق (${partThicknessMm}mm) بیشتر از حداکثر مجاز ماشین «${machine.code}» (${num(cap.maxThicknessMm)}mm) است.`,
      };
    }
  }

  if (plannedDie?.id) {
    const dieCompats = machine.dieCompatibilities || [];
    const compat = dieCompats.find((dc: any) => dc.dieId === plannedDie.id);
    if (!compat) {
      return {
        eligible: false,
        reasonCode: 'MACHINE_DIE_INCOMPATIBLE',
        reasonMessage: `قالب «${plannedDie.code || plannedDie.id}» با ماشین «${machine.code}» سازگاری ثبت‌شده (MachineDieCompatibility) ندارد.`,
      };
    }
    if (
      plannedDie.tonnageRequired !== null &&
      plannedDie.tonnageRequired !== undefined &&
      machine.tonnageCapacity !== null &&
      machine.tonnageCapacity !== undefined &&
      num(machine.tonnageCapacity) < num(plannedDie.tonnageRequired)
    ) {
      return {
        eligible: false,
        reasonCode: 'MACHINE_TONNAGE_INSUFFICIENT',
        reasonMessage: `تناژ ماشین «${machine.code}» (${num(machine.tonnageCapacity)}T) برای قالب «${plannedDie.code}» (${num(plannedDie.tonnageRequired)}T) کافی نیست.`,
      };
    }
  }

  return { eligible: true };
}

export async function getCapacitySmedConwip() {
  const prisma = getPlanningPrisma();
  const [snap, matrixRows, legacyRules, dbConwipConfigs] = await Promise.all([
    loadCoreErpSnapshot(prisma),
    typeof prisma.dieChangeoverMatrix?.findMany === 'function'
      ? prisma.dieChangeoverMatrix.findMany({
          orderBy: [{ fromFamily: 'asc' }, { toFamily: 'asc' }],
        })
      : Promise.resolve([]),
    typeof prisma.dieChangeoverRule?.findMany === 'function'
      ? prisma.dieChangeoverRule.findMany({ orderBy: [{ fromFamily: 'asc' }, { toFamily: 'asc' }] })
      : Promise.resolve([]),
    typeof prisma.conwipLineConfig?.findMany === 'function'
      ? prisma.conwipLineConfig.findMany({ orderBy: { lineName: 'asc' } })
      : Promise.resolve([]),
  ]);

  // Merge DieChangeoverMatrix (primary) + legacy DieChangeoverRule (if any)
  const rulesByPair = new Map<string, DieChangeoverRuleDto>();
  for (const r of legacyRules || []) {
    rulesByPair.set(`${r.fromFamily}__${r.toFamily}`, {
      id: r.id,
      fromFamily: r.fromFamily,
      toFamily: r.toFamily,
      changeoverMinutes: num(r.changeoverMinutes),
      costPerMinuteToman: num(r.costPerMinuteToman),
    });
  }
  for (const r of matrixRows || []) {
    rulesByPair.set(`${r.fromFamily}__${r.toFamily}`, {
      id: r.id,
      fromFamily: r.fromFamily,
      toFamily: r.toFamily,
      fromDieId: r.fromDieId ?? null,
      toDieId: r.toDieId ?? null,
      changeoverMinutes: num(r.changeoverMinutes),
      costPerMinuteToman: num(r.costPerMinuteToman),
      notes: r.notes ?? null,
    });
  }
  const rules: DieChangeoverRuleDto[] = Array.from(rulesByPair.values());

  const now = new Date();
  const nowJ = gregorianToJalali(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate());
  const calendarMap = buildCalendarDayMap(snap.calendarDays || []);
  const currentMonthCal = computeJalaliMonthWorkingDays(nowJ.jy, nowJ.jm, calendarMap);

  const activeShifts = (snap.shifts || []).filter((s: any) => s.active !== false);
  const dailyShiftCapacityHours = round2(
    activeShifts.reduce((s: number, sh: any) => s + Math.max(0, num(sh.productiveHours)), 0),
  );
  const effectiveMonthlyHoursPerMachine = round1(
    dailyShiftCapacityHours * currentMonthCal.effectiveWorkingDays,
  );

  const openMos = (snap.mos || []).filter((m: any) => OPEN_MO_STATUSES.includes(m.status));

  const hallMachineMap = new Map<string, any[]>();
  for (const m of snap.machines || []) {
    const hall = String(m.hallLocation || 'سالن تولید عمومی').trim();
    if (!hallMachineMap.has(hall)) hallMachineMap.set(hall, []);
    hallMachineMap.get(hall)!.push(m);
  }

  const machineLoadHours = new Map<string, number>();
  const hallLoadHours = new Map<string, number>();
  const hallOpenMoIds = new Map<string, Set<string>>();
  const machineOpsMap = new Map<string, Array<any>>();

  for (const mo of openMos) {
    const remainingQty = Math.max(0, num(mo.targetQty) - num(mo.completedQty));
    const moHalls = new Set<string>();
    for (const op of mo.operations || []) {
      if (op.status === 'COMPLETED' || op.status === 'CANCELLED') continue;
      const cycleSec = Math.max(0, num(op.standardCycleTimeSec, 0));
      const setupHr = Math.max(0, num(op.operation?.defaultSetupTimeMin, 0)) / 60;
      const opHours = (remainingQty * cycleSec) / 3600 + (remainingQty > 0 ? setupHr : 0);
      const machine = op.plannedMachine;
      if (machine?.id) {
        machineLoadHours.set(machine.id, (machineLoadHours.get(machine.id) || 0) + opHours);
        const hall = String(machine.hallLocation || 'سالن تولید عمومی').trim();
        hallLoadHours.set(hall, (hallLoadHours.get(hall) || 0) + opHours);
        moHalls.add(hall);

        if (!machineOpsMap.has(machine.id)) machineOpsMap.set(machine.id, []);
        machineOpsMap.get(machine.id)!.push({
          productionOperationId: op.id,
          operationId: op.operationId,
          moId: mo.id,
          moNumber: mo.moNumber,
          partId: mo.partId,
          partNumber: mo.part?.partNumber || '—',
          partName: mo.part?.name || '—',
          partThicknessMm: mo.part?.thicknessMm !== null && mo.part?.thicknessMm !== undefined
            ? num(mo.part.thicknessMm)
            : null,
          stepNumber: op.stepNumber,
          stepName: op.stepName || op.operation?.name || `مرحله ${op.stepNumber}`,
          plannedDie: op.plannedDie || null,
          remainingHours: round1(opHours),
          startDate: op.startDate ? new Date(op.startDate).toISOString() : null,
          endDate: op.endDate ? new Date(op.endDate).toISOString() : null,
          status: op.status,
        });
      }
    }
    for (const hall of moHalls) {
      if (!hallOpenMoIds.has(hall)) hallOpenMoIds.set(hall, new Set());
      hallOpenMoIds.get(hall)!.add(mo.id);
    }
  }

  const rccpByHall = Array.from(hallMachineMap.entries()).map(([hall, hallMachines]) => {
    const activeInHall = hallMachines.filter((m: any) => m.status === 'ACTIVE');
    const availableMonthlyHours = round1(activeInHall.length * effectiveMonthlyHoursPerMachine);
    const loadHours = round1(hallLoadHours.get(hall) || 0);
    const loadPct =
      availableMonthlyHours > 0 ? round1((loadHours / availableMonthlyHours) * 100) : 0;
    return {
      hall,
      machineCount: hallMachines.length,
      activeMachineCount: activeInHall.length,
      workingDays: currentMonthCal.workingDays,
      dailyShiftCapacityHours,
      availableMonthlyHours,
      loadHours,
      loadPct,
      status: (loadPct > 100 ? 'OVERLOADED' : loadPct >= 85 ? 'TIGHT' : 'BALANCED') as
        | 'OVERLOADED'
        | 'TIGHT'
        | 'BALANCED',
    };
  });

  const crpMachines = (snap.machines || []).map((m: any) => {
    const totalRemainingHours = round1(machineLoadHours.get(m.id) || 0);
    const dailyLoadHours =
      currentMonthCal.effectiveWorkingDays > 0
        ? round1(totalRemainingHours / currentMonthCal.effectiveWorkingDays)
        : totalRemainingHours;
    const loadPct =
      dailyShiftCapacityHours > 0 ? round1((dailyLoadHours / dailyShiftCapacityHours) * 100) : 0;
    return {
      machineId: m.id,
      machineCode: m.code,
      machineName: m.name,
      hall: m.hallLocation || 'سالن تولید عمومی',
      status: m.status || 'ACTIVE',
      dailyShiftCapacityHours,
      monthlyCapacityHours: effectiveMonthlyHoursPerMachine,
      totalRemainingHours,
      dailyLoadHours,
      loadPct,
      isBottleneck: loadPct >= 90,
      operationsCount: (machineOpsMap.get(m.id) || []).length,
    };
  });

  // Finite Scheduling bottleneck candidates with real MachineCapability + MachineDieCompatibility filtering
  const finiteShifts = crpMachines
    .filter((m) => m.loadPct >= 90 || (machineOpsMap.get(m.machineId) || []).length > 0)
    .filter((m) => m.loadPct > 100 || m.isBottleneck)
    .map((m) => {
      const excessHours = round1(Math.max(0, m.dailyLoadHours - m.dailyShiftCapacityHours));
      const newLoadPct =
        m.dailyShiftCapacityHours > 0
          ? round1(((m.dailyLoadHours - excessHours) / m.dailyShiftCapacityHours) * 100)
          : 0;
      const movableOperations = (machineOpsMap.get(m.machineId) || []).map((opItem) => {
        const eligibleTargetMachines = (snap.machines || [])
          .filter((cand: any) => cand.id !== m.machineId)
          .filter((cand: any) =>
            checkMachineEligibilityForOp({
              machine: cand,
              operationId: opItem.operationId,
              plannedDie: opItem.plannedDie,
              partThicknessMm: opItem.partThicknessMm,
            }).eligible,
          )
          .map((cand: any) => {
            const candCrp = crpMachines.find((c) => c.machineId === cand.id);
            return {
              machineId: cand.id,
              machineCode: cand.code,
              machineName: cand.name,
              hall: cand.hallLocation || 'سالن تولید عمومی',
              currentLoadPct: candCrp?.loadPct ?? 0,
            };
          });

        return {
          productionOperationId: opItem.productionOperationId,
          moId: opItem.moId,
          moNumber: opItem.moNumber,
          partNumber: opItem.partNumber,
          partName: opItem.partName,
          stepNumber: opItem.stepNumber,
          stepName: opItem.stepName,
          plannedDieId: opItem.plannedDie?.id || null,
          plannedDieCode: opItem.plannedDie?.code || null,
          remainingHours: opItem.remainingHours,
          eligibleTargetMachines,
        };
      });

      return {
        id: `FS-${m.machineId}`,
        machineId: m.machineId,
        machineCode: m.machineCode,
        machineName: m.machineName,
        originalLoadPct: m.loadPct,
        shiftedHours: excessHours,
        newLoadPct,
        actionTaken:
          movableOperations.some((op) => op.eligibleTargetMachines.length > 0)
            ? 'آماده انتقال عملیات گلوگاه به ماشین جایگزین سازگار و ثبت MachineAssignment'
            : 'بدون ماشین جایگزین سازگار — پیشنهاد تخصیص شیفت اضافه‌کاری روی همین ماشین',
        movableOperations,
      };
    });

  // SMED Sequence Optimization strictly on REAL open MOs using Greedy NN + 2-Opt
  const changeoverLookup = (fromFam: string, toFam: string): SmedTransitionCost => {
    if (fromFam === toFam) {
      const explicitSame = rules.find((r) => r.fromFamily === fromFam && r.toFamily === toFam);
      return explicitSame
        ? { mins: explicitSame.changeoverMinutes, costPerMin: explicitSame.costPerMinuteToman }
        : { mins: 10, costPerMin: 45_000 };
    }
    const found = rules.find((r) => r.fromFamily === fromFam && r.toFamily === toFam);
    if (found) return { mins: found.changeoverMinutes, costPerMin: found.costPerMinuteToman };
    return { mins: 45, costPerMin: 45_000 };
  };

  const originalSequence = openMos.map((m: any) => {
    const primaryOp = (m.operations || []).find((op: any) => op.plannedDie) || (m.operations || [])[0];
    const dieFamily =
      primaryOp?.plannedDie?.dieFamily ||
      primaryOp?.plannedDie?.dieType ||
      m.part?.carModel ||
      m.part?.category ||
      'عمومی';
    return {
      moId: m.id,
      moNumber: m.moNumber,
      partNumber: m.part?.partNumber || '—',
      partName: m.part?.name || '—',
      family: dieFamily,
      dieId: primaryOp?.plannedDie?.id || null,
      dieCode: primaryOp?.plannedDie?.code || null,
      machineId: primaryOp?.plannedMachine?.id || null,
      machineCode: primaryOp?.plannedMachine?.code || null,
      qty: Math.round(num(m.targetQty)),
      priority: num(m.priority, 1),
      dueDate: m.scheduledEndDate ? new Date(m.scheduledEndDate).toISOString().slice(0, 10) : '',
    };
  });

  const calcSeqMetrics = (seq: typeof originalSequence) => {
    let totalMins = 0;
    let totalCost = 0;
    for (let i = 1; i < seq.length; i++) {
      const c = changeoverLookup(seq[i - 1].family, seq[i].family);
      totalMins += c.mins;
      totalCost += c.mins * c.costPerMin;
    }
    return { totalMins, totalCost };
  };

  const beforeSmed = calcSeqMetrics(originalSequence);
  const solved = solveSmedSequence2Opt(originalSequence, changeoverLookup);
  const optimizedSequence = solved.sequence;

  // Real CONWIP / Kanban Line Gates merged from ConwipLineConfig + discovered machine halls
  const configByNormName = new Map<string, any>();
  for (const cfg of dbConwipConfigs || []) {
    configByNormName.set(normalizeHallKey(cfg.lineName), cfg);
  }

  const allHallNames = Array.from(
    new Set([
      ...Array.from(hallMachineMap.keys()),
      ...(dbConwipConfigs || []).map((c: any) => c.lineName),
    ]),
  ).sort((a, b) => a.localeCompare(b, 'fa'));

  const conwipLines: ConwipLineConfigDto[] = allHallNames.map((hallName, idx) => {
    const existing = configByNormName.get(normalizeHallKey(hallName));
    const lineId = existing?.lineId || `HALL-${idx + 1}`;
    const wipCap = existing ? Math.max(1, num(existing.wipCap, 6)) : 6;
    const releasePolicy = (existing?.releasePolicy === 'KANBAN' ? 'KANBAN' : 'CONWIP') as
      | 'CONWIP'
      | 'KANBAN';
    const currentWipCount = hallOpenMoIds.get(hallName)?.size || 0;
    const gateStatus: ConwipGateStatus = existing?.gateStatus === 'HOLD' ? 'HOLD' : 'OPEN';
    const isAtOrAboveCap = currentWipCount >= wipCap;
    const enforcementActive = gateStatus === 'HOLD' && isAtOrAboveCap;
    const utilizationPct = wipCap > 0 ? round1((currentWipCount / wipCap) * 100) : 0;

    const gateMessage = enforcementActive
      ? `قفل صدور فعال (HTTP 409): تعداد MOهای باز (${currentWipCount}) به سقف CONWIP (${wipCap}) رسیده و صدور دستور کار جدید بدون overrideConwipHold مسدود است.`
      : gateStatus === 'HOLD'
        ? `دروازه روی HOLD تنظیم شده است؛ ظرفیت باقی‌مانده تا قفل خودکار: ${Math.max(0, wipCap - currentWipCount)} دستور کار.`
        : `دروازه باز (OPEN) است — ظرفیت مجاز خط: ${currentWipCount} از ${wipCap} دستور کار فعال.`;

    return {
      lineId,
      lineName: hallName,
      wipCap,
      currentWipCount,
      releasePolicy,
      gateStatus,
      utilizationPct,
      gateMessage,
      isAtOrAboveCap,
      enforcementActive,
    };
  });

  return {
    capacityContext: {
      jalaliYear: nowJ.jy,
      jalaliMonth: nowJ.jm,
      jalaliMonthLabel: `${JALALI_MONTH_NAMES_FA[nowJ.jm - 1]} ${toPersianDigitsLocal(nowJ.jy)}`,
      workingDays: currentMonthCal.workingDays,
      effectiveWorkingDays: round2(currentMonthCal.effectiveWorkingDays),
      holidaysCount: currentMonthCal.holidaysCount,
      dailyShiftCapacityHours,
      activeShiftsCount: activeShifts.length,
    },
    availableShifts: activeShifts.map((s: any) => ({
      id: s.id,
      code: s.code,
      name: s.name,
      startTime: s.startTime,
      endTime: s.endTime,
      productiveHours: num(s.productiveHours),
    })),
    rccpByHall,
    crpMachines,
    finiteShifts,
    smed: {
      algorithm: solved.algorithm,
      matrix: rules,
      originalSequence: originalSequence.map(({ dueDate: _d, ...rest }) => rest),
      optimizedSequence: optimizedSequence.map(({ dueDate: _d, ...rest }) => rest),
      originalMinutes: beforeSmed.totalMins,
      optimizedMinutes: solved.totalMinutes,
      savedMinutes: Math.max(0, beforeSmed.totalMins - solved.totalMinutes),
      savedCostToman: Math.max(0, beforeSmed.totalCost - solved.totalCostToman),
    },
    conwipLines,
  };
}

export async function saveDieChangeoverRule(rule: DieChangeoverRuleDto) {
  const prisma = getPlanningPrisma();
  const fromFamily = String(rule.fromFamily || '').trim();
  const toFamily = String(rule.toFamily || '').trim();
  if (!fromFamily || !toFamily) {
    throw new PlanningControlError(400, 'INVALID_CHANGEOVER_RULE', 'خانواده قالب مبدأ و مقصد الزامی است.');
  }
  const changeoverMinutes = Math.max(1, Math.round(num(rule.changeoverMinutes)));
  const costPerMinuteToman = Math.max(0, num(rule.costPerMinuteToman, 45_000));

  if (typeof prisma.dieChangeoverMatrix?.upsert === 'function') {
    const saved = await prisma.dieChangeoverMatrix.upsert({
      where: {
        fromFamily_toFamily: { fromFamily, toFamily },
      },
      create: {
        fromFamily,
        toFamily,
        fromDieId: rule.fromDieId || null,
        toDieId: rule.toDieId || null,
        changeoverMinutes,
        costPerMinuteToman,
        notes: rule.notes || null,
      },
      update: {
        fromDieId: rule.fromDieId ?? undefined,
        toDieId: rule.toDieId ?? undefined,
        changeoverMinutes,
        costPerMinuteToman,
        notes: rule.notes ?? undefined,
      },
    });
    return {
      id: saved.id,
      fromFamily: saved.fromFamily,
      toFamily: saved.toFamily,
      fromDieId: saved.fromDieId ?? null,
      toDieId: saved.toDieId ?? null,
      changeoverMinutes: num(saved.changeoverMinutes),
      costPerMinuteToman: num(saved.costPerMinuteToman),
      notes: saved.notes ?? null,
    };
  }

  const saved = await prisma.dieChangeoverRule.upsert({
    where: {
      fromFamily_toFamily: { fromFamily, toFamily },
    },
    create: {
      fromFamily,
      toFamily,
      changeoverMinutes,
      costPerMinuteToman,
    },
    update: {
      changeoverMinutes,
      costPerMinuteToman,
    },
  });
  return {
    id: saved.id,
    fromFamily: saved.fromFamily,
    toFamily: saved.toFamily,
    changeoverMinutes: num(saved.changeoverMinutes),
    costPerMinuteToman: num(saved.costPerMinuteToman),
  };
}

/**
 * PL-07 Execution: Apply the SMED-optimized order directly to the live
 * ManufacturingOrder + ProductionOperation queue in an atomic PostgreSQL transaction.
 */
export async function applySmedOptimizedSequence(payload: {
  orderedMoIds: string[];
  machineId?: string;
  startDateIso?: string;
  actorUserId?: string;
  actorName?: string;
}) {
  const prisma = getPlanningPrisma();
  const orderedIds = Array.from(
    new Set((payload.orderedMoIds || []).map((id) => String(id || '').trim()).filter(Boolean)),
  );
  if (orderedIds.length === 0) {
    throw new PlanningControlError(400, 'EMPTY_SMED_SEQUENCE', 'لیست دستورات ساخت برای اعمال توالی SMED خالی است.');
  }

  const startCursor = payload.startDateIso ? new Date(payload.startDateIso) : new Date();
  if (Number.isNaN(startCursor.getTime())) {
    throw new PlanningControlError(400, 'INVALID_START_DATE', 'تاریخ شروع نامعتبر است.');
  }

  return prisma.$transaction(async (tx: any) => {
    const [mos, matrixRows, calendarDays] = await Promise.all([
      tx.manufacturingOrder.findMany({
        where: { id: { in: orderedIds } },
        include: {
          part: { select: { id: true, partNumber: true, name: true, carModel: true, category: true } },
          operations: {
            include: {
              plannedDie: { select: { id: true, code: true, dieFamily: true, dieType: true } },
              operation: { select: { defaultSetupTimeMin: true } },
            },
            orderBy: [{ sequence: 'asc' }, { stepNumber: 'asc' }],
          },
        },
      }),
      typeof tx.dieChangeoverMatrix?.findMany === 'function'
        ? tx.dieChangeoverMatrix.findMany()
        : Promise.resolve([]),
      typeof tx.factoryCalendarDay?.findMany === 'function'
        ? tx.factoryCalendarDay.findMany()
        : Promise.resolve([]),
    ]);

    const moById = new Map<string, any>();
    for (const m of mos || []) moById.set(m.id, m);

    for (const id of orderedIds) {
      const m = moById.get(id);
      if (!m) {
        throw new PlanningControlError(404, 'MO_NOT_FOUND', `دستور ساخت با شناسه ${id} یافت نشد.`);
      }
      if (!OPEN_MO_STATUSES.includes(m.status)) {
        throw new PlanningControlError(
          409,
          'MO_NOT_OPEN',
          `دستور ساخت ${m.moNumber} در وضعیت ${m.status} است و قابل تغییر صف نیست.`,
        );
      }
    }

    const calendarMap = buildCalendarDayMap(calendarDays || []);
    const advanceToWorkingDay = (d: Date): Date => {
      const cur = new Date(d.getTime());
      for (let guard = 0; guard < 30; guard++) {
        const info = getWorkingDayMultiplier(cur, calendarMap);
        if (info.isWorking && info.multiplier > 0) return cur;
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
      return cur;
    };

    const getChangeoverMin = (fromFam: string, toFam: string): number => {
      const row = (matrixRows || []).find(
        (r: any) => r.fromFamily === fromFam && r.toFamily === toFam,
      );
      if (row) return num(row.changeoverMinutes);
      return fromFam === toFam ? 10 : 45;
    };

    let cursor = advanceToWorkingDay(startCursor);
    let prevFamily: string | null = null;
    let totalChangeoverMinutes = 0;
    let updatedOpCount = 0;
    const oldOrderSnapshot: Array<{ moId: string; moNumber: string; priority: number }> = [];
    const appliedSequence: Array<{
      position: number;
      moId: string;
      moNumber: string;
      family: string;
      changeoverMinutesFromPrev: number;
      scheduledStartDate: string;
      scheduledEndDate: string;
    }> = [];

    for (let idx = 0; idx < orderedIds.length; idx++) {
      const mo = moById.get(orderedIds[idx])!;
      oldOrderSnapshot.push({
        moId: mo.id,
        moNumber: mo.moNumber,
        priority: num(mo.priority, 1),
      });

      const primaryOp = (mo.operations || []).find((op: any) => op.plannedDie) || (mo.operations || [])[0];
      const family =
        primaryOp?.plannedDie?.dieFamily ||
        primaryOp?.plannedDie?.dieType ||
        mo.part?.carModel ||
        mo.part?.category ||
        'عمومی';

      const changeoverMin = prevFamily ? getChangeoverMin(prevFamily, family) : 0;
      totalChangeoverMinutes += changeoverMin;
      cursor = new Date(cursor.getTime() + changeoverMin * 60_000);
      cursor = advanceToWorkingDay(cursor);

      const moStart = new Date(cursor.getTime());
      const remQty = Math.max(0, num(mo.targetQty) - num(mo.completedQty));
      let opCursor = new Date(moStart.getTime());

      const targetOps = (mo.operations || []).filter(
        (op: any) =>
          op.status !== 'COMPLETED' &&
          op.status !== 'CANCELLED' &&
          (!payload.machineId || op.plannedMachineId === payload.machineId),
      );

      for (let opIdx = 0; opIdx < targetOps.length; opIdx++) {
        const op = targetOps[opIdx];
        const cycleSec = Math.max(0, num(op.standardCycleTimeSec, 0));
        const setupMin = Math.max(0, num(op.operation?.defaultSetupTimeMin, 0));
        const durationMs = Math.max(
          15 * 60_000,
          Math.round(((remQty * cycleSec) / 3600 + setupMin / 60) * 3600_000),
        );
        const opStart = new Date(opCursor.getTime());
        const opEnd = new Date(opStart.getTime() + durationMs);

        await tx.productionOperation.update({
          where: { id: op.id },
          data: {
            sequence: idx * 10 + opIdx + 1,
            startDate: opStart,
            endDate: opEnd,
            version: { increment: 1 },
          },
        });
        updatedOpCount += 1;
        opCursor = opEnd;
      }

      const moEnd =
        opCursor.getTime() > moStart.getTime()
          ? opCursor
          : new Date(moStart.getTime() + 60 * 60_000);

      await tx.manufacturingOrder.update({
        where: { id: mo.id },
        data: {
          priority: idx + 1,
          scheduledStartDate: moStart,
          scheduledEndDate: moEnd,
          version: { increment: 1 },
        },
      });

      appliedSequence.push({
        position: idx + 1,
        moId: mo.id,
        moNumber: mo.moNumber,
        family,
        changeoverMinutesFromPrev: changeoverMin,
        scheduledStartDate: moStart.toISOString(),
        scheduledEndDate: moEnd.toISOString(),
      });

      cursor = moEnd;
      prevFamily = family;
    }

    if (typeof tx.auditLog?.create === 'function') {
      await tx.auditLog.create({
        data: {
          userId: payload.actorUserId || null,
          action: 'SMED_SEQUENCE_APPLIED',
          entityName: 'ManufacturingOrder',
          entityId: orderedIds[0],
          oldValues: { previousOrder: oldOrderSnapshot },
          newValues: {
            machineId: payload.machineId || null,
            actorName: payload.actorName || 'برنامه‌ریز تولید',
            totalChangeoverMinutes,
            appliedSequence,
          },
        },
      });
    }

    return {
      updatedMoCount: orderedIds.length,
      updatedOpCount,
      totalChangeoverMinutes,
      sequence: appliedSequence,
    };
  });
}

/**
 * PL-06 Execution: Real Finite Scheduling operation move across alternative machine & shift.
 * Validates MachineCapability, MachineDieCompatibility, and FactoryCalendarDay atomically
 * before persisting ProductionOperation + MachineAssignment + AuditLog.
 */
export async function moveFiniteScheduleOperation(payload: {
  productionOperationId: string;
  targetMachineId: string;
  targetShiftId: string;
  assignedDate: string;
  reason?: string;
  actorUserId?: string;
  actorName?: string;
}) {
  const prisma = getPlanningPrisma();
  const opId = String(payload.productionOperationId || '').trim();
  const targetMachineId = String(payload.targetMachineId || '').trim();
  const targetShiftId = String(payload.targetShiftId || '').trim();
  const assignedDateObj = new Date(payload.assignedDate);

  if (!opId || !targetMachineId || !targetShiftId || Number.isNaN(assignedDateObj.getTime())) {
    throw new PlanningControlError(
      400,
      'INVALID_FINITE_MOVE_PAYLOAD',
      'شناسه عملیات، ماشین مقصد، شیفت مقصد و تاریخ معتبر الزامی است.',
    );
  }

  return prisma.$transaction(async (tx: any) => {
    const [op, targetMachine, targetShift, calendarDays] = await Promise.all([
      tx.productionOperation.findUnique({
        where: { id: opId },
        include: {
          manufacturingOrder: {
            select: {
              id: true,
              moNumber: true,
              targetQty: true,
              completedQty: true,
              status: true,
              part: { select: { id: true, partNumber: true, name: true, thicknessMm: true } },
            },
          },
          plannedMachine: { select: { id: true, code: true, name: true } },
          plannedDie: { select: { id: true, code: true, name: true, tonnageRequired: true } },
          operation: { select: { id: true, code: true, name: true, defaultSetupTimeMin: true } },
        },
      }),
      tx.machine.findUnique({
        where: { id: targetMachineId },
        include: {
          capabilities: true,
          dieCompatibilities: true,
        },
      }),
      tx.shift.findUnique({ where: { id: targetShiftId } }),
      typeof tx.factoryCalendarDay?.findMany === 'function'
        ? tx.factoryCalendarDay.findMany()
        : Promise.resolve([]),
    ]);

    if (!op) {
      throw new PlanningControlError(404, 'OPERATION_NOT_FOUND', 'عملیات تولیدی مورد نظر یافت نشد.');
    }
    if (op.status === 'COMPLETED' || op.status === 'CANCELLED') {
      throw new PlanningControlError(
        409,
        'OPERATION_CLOSED',
        `عملیات در وضعیت ${op.status} است و امکان انتقال زمان‌بندی ندارد.`,
      );
    }
    if (!targetMachine) {
      throw new PlanningControlError(404, 'MACHINE_NOT_FOUND', 'ماشین مقصد یافت نشد.');
    }
    if (!targetShift) {
      throw new PlanningControlError(404, 'SHIFT_NOT_FOUND', 'شیفت مقصد یافت نشد.');
    }
    if (!targetShift.active) {
      throw new PlanningControlError(409, 'SHIFT_INACTIVE', `شیفت «${targetShift.name}» غیرفعال است.`);
    }

    // 1. FactoryCalendarDay validation
    const calMap = buildCalendarDayMap(calendarDays || []);
    const dayInfo = getWorkingDayMultiplier(assignedDateObj, calMap);
    if (!dayInfo.isWorking || dayInfo.multiplier <= 0) {
      throw new PlanningControlError(
        409,
        'NON_WORKING_DAY',
        `تاریخ انتخابی (${toJalaliStr(assignedDateObj)}) مطابق تقویم کارخانه روز تعطیل/غیرکاری است${dayInfo.holidayName ? ` (${dayInfo.holidayName})` : ''}.`,
      );
    }

    // 2. MachineCapability & MachineDieCompatibility strict validation
    const partThicknessMm =
      op.manufacturingOrder?.part?.thicknessMm !== null &&
      op.manufacturingOrder?.part?.thicknessMm !== undefined
        ? num(op.manufacturingOrder.part.thicknessMm)
        : null;

    const eligibility = checkMachineEligibilityForOp({
      machine: targetMachine,
      operationId: op.operationId,
      plannedDie: op.plannedDie || null,
      partThicknessMm,
    });
    if (!eligibility.eligible) {
      throw new PlanningControlError(
        409,
        eligibility.reasonCode || 'MACHINE_INELIGIBLE',
        eligibility.reasonMessage || 'ماشین مقصد با این عملیات یا قالب سازگار نیست.',
      );
    }

    // 3. Compute scheduled start/end bounds
    const remainingQty = Math.max(
      0,
      num(op.manufacturingOrder?.targetQty ?? op.plannedQty) -
        num(op.manufacturingOrder?.completedQty ?? op.outputGoodQty),
    );
    const cycleSec = Math.max(0, num(op.standardCycleTimeSec, 0));
    const setupHr = Math.max(0, num(op.operation?.defaultSetupTimeMin, 0)) / 60;
    const durationHours = Math.max(0.5, (remainingQty * cycleSec) / 3600 + setupHr);
    const newStartDate = new Date(assignedDateObj.getTime());
    const newEndDate = new Date(newStartDate.getTime() + durationHours * 3600_000);

    const oldValues = {
      plannedMachineId: op.plannedMachineId,
      plannedMachineCode: op.plannedMachine?.code || null,
      startDate: op.startDate ? new Date(op.startDate).toISOString() : null,
      endDate: op.endDate ? new Date(op.endDate).toISOString() : null,
    };

    const updatedOp = await tx.productionOperation.update({
      where: { id: op.id },
      data: {
        plannedMachineId: targetMachine.id,
        startDate: newStartDate,
        endDate: newEndDate,
        version: { increment: 1 },
      },
    });

    // Supersede existing scheduled assignments for this operation and create new real MachineAssignment
    if (typeof tx.machineAssignment?.updateMany === 'function') {
      await tx.machineAssignment.updateMany({
        where: {
          productionOperationId: op.id,
          status: 'SCHEDULED',
        },
        data: { status: 'CANCELLED' },
      });
    }

    const assignment = await tx.machineAssignment.create({
      data: {
        machineId: targetMachine.id,
        productionOperationId: op.id,
        shiftId: targetShift.id,
        assignedDate: newStartDate,
        status: 'SCHEDULED',
        notes:
          payload.reason?.trim() ||
          `انتقال گلوگاه از ${op.plannedMachine?.code || 'بدون ماشین'} به ${targetMachine.code} (${targetShift.name})`,
      },
    });

    if (typeof tx.auditLog?.create === 'function') {
      await tx.auditLog.create({
        data: {
          userId: payload.actorUserId || null,
          action: 'FINITE_SCHEDULE_OPERATION_MOVED',
          entityName: 'ProductionOperation',
          entityId: op.id,
          oldValues,
          newValues: {
            plannedMachineId: targetMachine.id,
            plannedMachineCode: targetMachine.code,
            shiftId: targetShift.id,
            shiftName: targetShift.name,
            assignmentId: assignment.id,
            startDate: newStartDate.toISOString(),
            endDate: newEndDate.toISOString(),
            reason: payload.reason || null,
            actorName: payload.actorName || 'برنامه‌ریز تولید',
          },
        },
      });
    }

    return {
      productionOperationId: updatedOp.id,
      moId: op.manufacturingOrder?.id || op.manufacturingOrderId,
      moNumber: op.manufacturingOrder?.moNumber || '—',
      stepNumber: op.stepNumber,
      previousMachineId: oldValues.plannedMachineId,
      previousMachineCode: oldValues.plannedMachineCode,
      targetMachineId: targetMachine.id,
      targetMachineCode: targetMachine.code,
      targetMachineName: targetMachine.name,
      targetShiftId: targetShift.id,
      targetShiftName: targetShift.name,
      assignedDate: newStartDate.toISOString(),
      assignedDateJalali: toJalaliStr(newStartDate),
      endDate: newEndDate.toISOString(),
      assignmentId: assignment.id,
      version: updatedOp.version,
    };
  });
}

export async function saveConwipCap(
  lineId: string,
  lineName: string,
  wipCap: number,
  releasePolicy: 'CONWIP' | 'KANBAN',
  gateStatus?: ConwipGateStatus,
  updatedBy?: string,
) {
  const prisma = getPlanningPrisma();
  const safeCap = Math.max(1, Math.min(100, Math.round(wipCap)));
  const cleanLineId = String(lineId).trim();
  const cleanLineName = String(lineName).trim();

  const existing = await prisma.conwipLineConfig.findFirst({
    where: {
      OR: [{ lineId: cleanLineId }, { lineName: cleanLineName }],
    },
  });

  const resolvedGate: ConwipGateStatus =
    gateStatus === 'HOLD' || gateStatus === 'OPEN'
      ? gateStatus
      : existing?.gateStatus === 'HOLD'
        ? 'HOLD'
        : 'OPEN';

  const saved = existing
    ? await prisma.conwipLineConfig.update({
        where: { id: existing.id },
        data: {
          lineName: cleanLineName,
          wipCap: safeCap,
          releasePolicy,
          gateStatus: resolvedGate,
          updatedBy: updatedBy || 'مدیر تولید',
        },
      })
    : await prisma.conwipLineConfig.create({
        data: {
          lineId: cleanLineId,
          lineName: cleanLineName,
          wipCap: safeCap,
          releasePolicy,
          gateStatus: resolvedGate,
          updatedBy: updatedBy || 'مدیر تولید',
        },
      });

  return {
    id: saved.id,
    lineId: saved.lineId,
    lineName: saved.lineName,
    wipCap: num(saved.wipCap),
    releasePolicy: saved.releasePolicy as 'CONWIP' | 'KANBAN',
    gateStatus: saved.gateStatus as ConwipGateStatus,
  };
}

/**
 * Real transactional CONWIP Gate Enforcer (PL-08).
 * Blocks with HTTP 409 when a target hall/line is in HOLD state and open MOs have reached wipCap,
 * unless `overrideConwipHold: true` is passed — in which case an AuditLog record is written.
 */
export async function enforceConwipGateInTx(
  tx: any,
  params: {
    hallIncomingCounts: Map<string, number>;
    overrideConwipHold?: boolean;
    overrideReason?: string;
    actorUserId?: string | null;
    actorName?: string;
    entityName: string;
    entityId: string;
  },
): Promise<ConwipGateCheckResult> {
  if (
    !tx?.conwipLineConfig ||
    typeof tx.conwipLineConfig.findMany !== 'function' ||
    params.hallIncomingCounts.size === 0
  ) {
    return { enforced: false, overridden: false, checkedHalls: [] };
  }

  const configs: any[] = await tx.conwipLineConfig.findMany();
  if (!configs.length) {
    return { enforced: false, overridden: false, checkedHalls: [] };
  }

  const configByNorm = new Map<string, any>();
  for (const c of configs) {
    configByNorm.set(normalizeHallKey(c.lineName), c);
    configByNorm.set(normalizeHallKey(c.lineId), c);
  }

  const matchedHalls: Array<{ hallName: string; incomingCount: number; cfg: any }> = [];
  for (const [hallName, incomingCount] of params.hallIncomingCounts.entries()) {
    if (incomingCount <= 0) continue;
    const cfg = configByNorm.get(normalizeHallKey(hallName));
    if (cfg) {
      matchedHalls.push({ hallName, incomingCount, cfg });
    }
  }

  if (matchedHalls.length === 0) {
    return { enforced: false, overridden: false, checkedHalls: [] };
  }

  const openMos: any[] = await tx.manufacturingOrder.findMany({
    where: { status: { in: OPEN_MO_STATUSES } },
    select: {
      id: true,
      operations: {
        select: {
          plannedMachine: { select: { hallLocation: true } },
        },
      },
    },
  });

  const openMoIdsByNormHall = new Map<string, Set<string>>();
  for (const mo of openMos || []) {
    for (const op of mo.operations || []) {
      const h = op?.plannedMachine?.hallLocation;
      if (!h) continue;
      const norm = normalizeHallKey(h);
      if (!openMoIdsByNormHall.has(norm)) openMoIdsByNormHall.set(norm, new Set());
      openMoIdsByNormHall.get(norm)!.add(mo.id);
    }
  }

  const checkedHalls: ConwipGateCheckResult['checkedHalls'] = [];
  const violations: Array<{
    lineId: string;
    lineName: string;
    wipCap: number;
    currentOpenMoCount: number;
    incomingCount: number;
  }> = [];

  for (const { hallName, incomingCount, cfg } of matchedHalls) {
    const normCfgName = normalizeHallKey(cfg.lineName);
    const normHall = normalizeHallKey(hallName);
    const openCount =
      openMoIdsByNormHall.get(normCfgName)?.size ??
      openMoIdsByNormHall.get(normHall)?.size ??
      0;
    const wipCap = Math.max(1, num(cfg.wipCap, 6));
    const gateStatus: ConwipGateStatus = cfg.gateStatus === 'HOLD' ? 'HOLD' : 'OPEN';

    checkedHalls.push({
      lineId: cfg.lineId,
      lineName: cfg.lineName,
      gateStatus,
      wipCap,
      currentOpenMoCount: openCount,
      incomingCount,
    });

    if (gateStatus === 'HOLD' && (openCount >= wipCap || openCount + incomingCount > wipCap)) {
      violations.push({
        lineId: cfg.lineId,
        lineName: cfg.lineName,
        wipCap,
        currentOpenMoCount: openCount,
        incomingCount,
      });
    }
  }

  if (violations.length === 0) {
    return { enforced: true, overridden: false, checkedHalls };
  }

  if (!params.overrideConwipHold) {
    const summaryText = violations
      .map(
        (v) =>
          `سالن/خط «${v.lineName}» (باز: ${v.currentOpenMoCount}، سقف CONWIP: ${v.wipCap}، جدید: ${v.incomingCount})`,
      )
      .join('؛ ');
    throw new PlanningControlError(
      409,
      'CONWIP_HOLD_EXCEEDED',
      `دروازه کنترل CONWIP در وضعیت HOLD قرار دارد و صدور دستور کار جدید مسدود شد: ${summaryText}. برای عبور اضطراری با تایید سرپرست، گزینه overrideConwipHold را ارسال کنید.`,
      { violations },
    );
  }

  if (tx?.auditLog && typeof tx.auditLog.create === 'function') {
    let resolvedUserId: string | null = null;
    if (params.actorUserId && typeof tx.user?.findUnique === 'function') {
      const u = await tx.user.findUnique({ where: { id: params.actorUserId }, select: { id: true } });
      resolvedUserId = u?.id || null;
    }
    await tx.auditLog.create({
      data: {
        userId: resolvedUserId,
        action: 'CONWIP_HOLD_OVERRIDE',
        entityName: params.entityName,
        entityId: params.entityId,
        oldValues: {
          gateStatus: 'HOLD',
          violations,
        },
        newValues: {
          overrideConwipHold: true,
          overrideReason: params.overrideReason || 'تایید سرپرست برای عبور از محدودیت CONWIP HOLD',
          actorName: params.actorName || 'سرپرست برنامه‌ریزی تولید',
        },
      },
    });
  }

  return { enforced: true, overridden: true, checkedHalls };
}

// ============================================================================
// PL-09: Real MRP Exceptions & Relational FK Demand Pegging Chain
// ============================================================================

export async function getMrpExceptionsAndPegging() {
  const prisma = getPlanningPrisma();
  const snap = await loadCoreErpSnapshot(prisma);
  const now = new Date();
  const nowMs = now.getTime();

  const stockByPart = new Map<string, number>();
  for (const b of snap.balances) {
    if (mapDbQualityToThreeState(b.qualityStatus) === 'UNRESTRICTED') {
      stockByPart.set(b.partId, (stockByPart.get(b.partId) || 0) + num(b.quantityAvailable));
    }
  }

  const exceptions: Array<{
    id: string;
    code: 'EXPEDITE' | 'RESCHEDULE_OUT' | 'CANCEL_EXCESS' | 'SHORTAGE_URGENT';
    labelFa: string;
    severity: 'CRITICAL' | 'WARNING' | 'INFO';
    objectCode: string;
    partName: string;
    detail: string;
    recommendedAction: string;
    targetRoute: { view: string; subView?: string; docQuery?: string };
  }> = [];

  const orderLineById = new Map<string, any>();
  for (const ord of snap.orders) {
    for (const line of ord.lines || []) {
      orderLineById.set(line.id, { ...line, order: ord });
    }
  }

  for (const mo of snap.mos) {
    if (!OPEN_MO_STATUSES.includes(mo.status)) continue;
    const dueMs = mo.scheduledEndDate ? new Date(mo.scheduledEndDate).getTime() : nowMs;
    const daysToDue = (dueMs - nowMs) / 86400_000;
    const linkedOrderLine = mo.planLine?.customerOrderLineId
      ? orderLineById.get(mo.planLine.customerOrderLineId)
      : null;

    if (daysToDue < 0) {
      exceptions.push({
        id: `EXP-LATE-${mo.id}`,
        code: 'EXPEDITE',
        labelFa: 'تسریع (Expedite)',
        severity: 'CRITICAL',
        objectCode: mo.moNumber,
        partName: mo.part?.name || '—',
        detail: `دستور تولید ${Math.abs(Math.round(daysToDue))} روز از سررسید گذشته است (${Math.round(num(mo.completedQty))} از ${Math.round(num(mo.targetQty))}).`,
        recommendedAction: 'انتقال به اولویت اول خط پرس/جوش یا اضافه‌کاری',
        targetRoute: { view: 'PRODUCTION_WIP', docQuery: mo.moNumber },
      });
    } else if (linkedOrderLine && linkedOrderLine.order?.status === 'CANCELLED') {
      exceptions.push({
        id: `EXP-CANCEL-${mo.id}`,
        code: 'CANCEL_EXCESS',
        labelFa: 'لغو / مازاد (Cancel)',
        severity: 'WARNING',
        objectCode: mo.moNumber,
        partName: mo.part?.name || '—',
        detail: `سفارش مشتری مرتبط (${linkedOrderLine.order.orderNumber}) لغو شده است ولی دستور کار همچنان باز است.`,
        recommendedAction: 'لغو دستور کار یا تخصیص مجدد به سفارش فعال',
        targetRoute: { view: 'PRODUCTION_WIP', docQuery: mo.moNumber },
      });
    } else if (linkedOrderLine?.dueDate) {
      const orderDueMs = new Date(linkedOrderLine.dueDate).getTime();
      const leadDiffDays = (orderDueMs - dueMs) / 86400_000;
      if (leadDiffDays > 14) {
        exceptions.push({
          id: `EXP-OUT-${mo.id}`,
          code: 'RESCHEDULE_OUT',
          labelFa: 'تعویق (Reschedule Out)',
          severity: 'INFO',
          objectCode: mo.moNumber,
          partName: mo.part?.name || '—',
          detail: `سررسید دستور کار ${Math.round(leadDiffDays)} روز زودتر از موعد سفارش ${linkedOrderLine.order?.orderNumber} است.`,
          recommendedAction: 'تعویق زمان‌بندی برای کاهش WIP و هزینه نگهداری',
          targetRoute: { view: 'PRODUCTION_WIP', docQuery: mo.moNumber },
        });
      }
    }
  }

  for (const part of snap.parts) {
    const free = stockByPart.get(part.id) || 0;
    const minSs = num(part.minSafetyStock, 0);
    if (minSs > 0 && free < minSs) {
      exceptions.push({
        id: `EXP-SS-${part.id}`,
        code: 'SHORTAGE_URGENT',
        labelFa: 'کسری فوری ذخیره اطمینان',
        severity: free <= 0 ? 'CRITICAL' : 'WARNING',
        objectCode: part.partNumber,
        partName: part.name,
        detail: `موجودی آزاد (${Math.round(free)}) کمتر از حداقل ذخیره اطمینان (${Math.round(minSs)}) است.`,
        recommendedAction: 'صدور فوری درخواست خرید (PR) یا دستور تولید جبرانی',
        targetRoute: { view: 'INVENTORY_CONTROL', docQuery: part.partNumber },
      });
    }
  }

  // Real FK Pegging Index for PurchaseRequisitionLine -> PurchaseRequisitionReceiptLink
  const prLinesIndex: Array<{
    prId: string;
    prNumber: string;
    prStatus: string;
    line: any;
    traceOrderLineIds: Set<string>;
    traceOrderNumbers: Set<string>;
    tracePlanIds: Set<string>;
  }> = [];

  for (const pr of snap.prs) {
    for (const line of pr.lines || []) {
      const trace = line.demandTraceSnapshot as any;
      const traceOrderLineIds = new Set<string>();
      const traceOrderNumbers = new Set<string>();
      const tracePlanIds = new Set<string>();
      if (trace && typeof trace === 'object') {
        const sources = Array.isArray(trace)
          ? trace
          : Array.isArray(trace.sources)
            ? trace.sources
            : [trace];
        for (const s of sources) {
          if (s?.customerOrderLineId) traceOrderLineIds.add(String(s.customerOrderLineId));
          if (s?.orderNumber) traceOrderNumbers.add(String(s.orderNumber));
          if (s?.planId) tracePlanIds.add(String(s.planId));
        }
      }
      prLinesIndex.push({
        prId: pr.id,
        prNumber: pr.prNumber,
        prStatus: pr.status,
        line,
        traceOrderLineIds,
        traceOrderNumbers,
        tracePlanIds,
      });
    }
  }

  const peggingChains: Array<{
    id: string;
    peggingSource: 'ORDER_PLAN_MO' | 'PR_RECEIPT_LINK';
    customerName: string;
    customerOrderNumber: string;
    dueDateJalali: string;
    partId: string;
    partNumber: string;
    partName: string;
    orderedQty: number;
    deliveredQty: number;
    mpsRef: string;
    supplyDocNumber: string;
    moNumbers: string[];
    prNumbers: string[];
    receiptDocNumbers: string[];
    supplyType: 'MO' | 'PR' | 'PLANNED_ORDER';
    supplyStatus: string;
    receiptRef: string;
    peggingHealth: 'COVERED' | 'IN_PROGRESS' | 'UNCOVERED';
  }> = [];

  const linkedPrLineIds = new Set<string>();

  for (const ord of snap.orders) {
    if (ord.status === 'CANCELLED' || ord.status === 'DELIVERED') continue;
    for (const line of ord.lines || []) {
      const orderedQty = Math.round(num(line.quantity));
      const deliveredQty = Math.round(num(line.deliveredQty));
      const remainingQty = Math.max(0, orderedQty - deliveredQty);
      if (remainingQty <= 0) continue;

      const planLines = line.productionPlanLines || [];
      const planNumbers = Array.from(
        new Set(planLines.map((pl: any) => pl.plan?.planNumber).filter(Boolean)),
      ) as string[];
      const planIds = new Set<string>(planLines.map((pl: any) => pl.planId).filter(Boolean));

      const linkedMos = planLines.flatMap((pl: any) => pl.manufacturingOrders || []);
      const moNumbers = linkedMos.map((m: any) => m.moNumber);
      const moPlannedTotal = linkedMos.reduce((s: number, m: any) => s + Math.max(0, num(m.targetQty)), 0);
      const moReceipts = linkedMos.flatMap((m: any) =>
        (m.transactions || [])
          .filter(
            (t: any) =>
              t.movementType === 'INBOUND' &&
              t.document?.postingStatus === 'POSTED' &&
              t.document?.documentNumber,
          )
          .map((t: any) => t.document.documentNumber),
      );

      // Strictly link PR lines that explicitly reference this order line / order number / plan id
      const matchedPrLines = prLinesIndex.filter(
        (p) =>
          p.traceOrderLineIds.has(line.id) ||
          p.traceOrderNumbers.has(ord.orderNumber) ||
          Array.from(planIds).some((pid) => p.tracePlanIds.has(pid)),
      );
      for (const mp of matchedPrLines) linkedPrLineIds.add(mp.line.id);

      const prNumbers = Array.from(new Set(matchedPrLines.map((p) => p.prNumber)));
      const prReceiptDocs = matchedPrLines.flatMap((p) =>
        (p.line.receiptLinks || [])
          .map((rl: any) => rl.inventoryDocument?.documentNumber)
          .filter(Boolean),
      );
      const prReceivedTotal = matchedPrLines.reduce((s, p) => s + num(p.line.receivedQty), 0);

      const availableStock = Math.round(stockByPart.get(line.partId) || 0);
      const coveredQty = availableStock + moPlannedTotal + prReceivedTotal;
      const shortageQty = Math.max(0, remainingQty - coveredQty);
      const allReceiptDocs = Array.from(new Set([...moReceipts, ...prReceiptDocs]));

      const supplyType: 'MO' | 'PR' | 'PLANNED_ORDER' =
        moNumbers.length > 0 ? 'MO' : prNumbers.length > 0 ? 'PR' : 'PLANNED_ORDER';
      const supplyDocNumber =
        moNumbers.length > 0
          ? moNumbers.join('، ')
          : prNumbers.length > 0
            ? prNumbers.join('، ')
            : 'بدون دستور کار/خرید متصل';
      const supplyStatus =
        linkedMos.length > 0
          ? linkedMos[0].status
          : matchedPrLines.length > 0
            ? matchedPrLines[0].line.status
            : 'UNPEGGED';
      const peggingHealth: 'COVERED' | 'IN_PROGRESS' | 'UNCOVERED' =
        shortageQty > 0
          ? 'UNCOVERED'
          : linkedMos.some((m: any) => OPEN_MO_STATUSES.includes(m.status))
            ? 'IN_PROGRESS'
            : 'COVERED';

      if (shortageQty > 0 && linkedMos.length === 0) {
        exceptions.push({
          id: `EXP-NEW-${line.id}`,
          code: 'SHORTAGE_URGENT',
          labelFa: 'سفارش بدون پوشش (Unpegged)',
          severity: 'WARNING',
          objectCode: ord.orderNumber,
          partName: line.part?.name || '—',
          detail: `سفارش مشتری به مقدار ${shortageQty} بدون برنامه تولید/دستور کار متصل باقی مانده است.`,
          recommendedAction: 'تولید پیشنهاد برنامه و صدور دستور کار جدید',
          targetRoute: { view: 'PRODUCTION_PLANNING', docQuery: ord.orderNumber },
        });
      }

      peggingChains.push({
        id: `PEG-ORD-${line.id}`,
        peggingSource: 'ORDER_PLAN_MO',
        customerName: ord.customer?.name || '—',
        customerOrderNumber: ord.orderNumber,
        dueDateJalali: toJalaliStr(line.dueDate || ord.dueDate),
        partId: line.partId,
        partNumber: line.part?.partNumber || '—',
        partName: line.part?.name || '—',
        orderedQty,
        deliveredQty,
        mpsRef: planNumbers.length > 0 ? planNumbers.join('، ') : '—',
        supplyDocNumber,
        moNumbers,
        prNumbers,
        receiptDocNumbers: allReceiptDocs,
        supplyType,
        supplyStatus,
        receiptRef: allReceiptDocs.length > 0 ? allReceiptDocs.join('، ') : '—',
        peggingHealth,
      });
    }
  }

  // Standalone PurchaseRequisitionLine -> PurchaseRequisitionReceiptLink rows
  for (const entry of prLinesIndex) {
    if (linkedPrLineIds.has(entry.line.id)) continue;
    const reqQty = Math.round(num(entry.line.requestedQty));
    const recQty = Math.round(num(entry.line.receivedQty));
    const shortageQty = Math.max(0, reqQty - recQty);
    const receiptDocNumbers = Array.from(
      new Set(
        (entry.line.receiptLinks || [])
          .map((rl: any) => rl.inventoryDocument?.documentNumber)
          .filter(Boolean),
      ),
    ) as string[];

    peggingChains.push({
      id: `PEG-PR-${entry.line.id}`,
      peggingSource: 'PR_RECEIPT_LINK',
      customerName: entry.line.materialContract?.supplierName || 'تأمین مواد (PR)',
      customerOrderNumber: entry.prNumber,
      dueDateJalali: toJalaliStr(entry.line.requiredDate),
      partId: entry.line.partId,
      partNumber: entry.line.part?.partNumber || '—',
      partName: entry.line.part?.name || '—',
      orderedQty: reqQty,
      deliveredQty: recQty,
      mpsRef: entry.line.materialContract?.contractNumber || 'PR-DIRECT',
      supplyDocNumber: entry.prNumber,
      moNumbers: [],
      prNumbers: [entry.prNumber],
      receiptDocNumbers,
      supplyType: 'PR',
      supplyStatus: entry.line.status,
      receiptRef: receiptDocNumbers.length > 0 ? receiptDocNumbers.join('، ') : '—',
      peggingHealth:
        shortageQty <= 0
          ? 'COVERED'
          : recQty > 0
            ? 'IN_PROGRESS'
            : 'UNCOVERED',
    });
  }

  return {
    summary: {
      totalExceptions: exceptions.length,
      criticalCount: exceptions.filter((e) => e.severity === 'CRITICAL').length,
      peggedChainsCount: peggingChains.length,
      uncoveredCount: peggingChains.filter((p) => p.peggingHealth === 'UNCOVERED').length,
    },
    exceptions,
    peggingChains,
  };
}

// ============================================================================
// PL-10 (Real Three-State Stock), PL-11 (Real Cycle Count), PL-12 (Costing)
// ============================================================================

export async function getStockStatusCycleCountCosting() {
  const prisma = getPlanningPrisma();
  const [snap, dbCycleCounts] = await Promise.all([
    loadCoreErpSnapshot(prisma),
    typeof prisma.cycleCountEntry?.findMany === 'function'
      ? prisma.cycleCountEntry.findMany({
          include: {
            part: { select: { id: true, partNumber: true, name: true } },
            warehouse: { select: { id: true, code: true, name: true } },
          },
          orderBy: { countedAt: 'desc' },
        })
      : Promise.resolve([]),
  ]);

  const stockByPartMap = new Map<
    string,
    {
      unrestricted: number;
      qi: number;
      blocked: number;
      primaryWarehouseId: string | null;
      primaryWarehouseName: string | null;
      primaryQty: number;
      latestUpdatedAt: string;
    }
  >();

  for (const b of snap.balances) {
    const qty = num(b.quantityOnHand);
    if (qty <= EPS) continue;
    const state = mapDbQualityToThreeState(b.qualityStatus);
    const cur = stockByPartMap.get(b.partId) || {
      unrestricted: 0,
      qi: 0,
      blocked: 0,
      primaryWarehouseId: null,
      primaryWarehouseName: null,
      primaryQty: -1,
      latestUpdatedAt: new Date(0).toISOString(),
    };
    if (state === 'UNRESTRICTED') cur.unrestricted += qty;
    else if (state === 'QUALITY_INSPECTION') cur.qi += qty;
    else cur.blocked += qty;

    if (qty > cur.primaryQty) {
      cur.primaryQty = qty;
      cur.primaryWarehouseId = b.warehouseId || null;
      cur.primaryWarehouseName = b.warehouse?.name || null;
    }
    const updIso = b.updatedAt ? new Date(b.updatedAt).toISOString() : cur.latestUpdatedAt;
    if (updIso > cur.latestUpdatedAt) cur.latestUpdatedAt = updIso;
    stockByPartMap.set(b.partId, cur);
  }

  const stockStatusRows = snap.parts.map((part: any) => {
    const agg = stockByPartMap.get(part.id);
    const unrestrictedQty = round2(agg?.unrestricted || 0);
    const qiQty = round2(agg?.qi || 0);
    const blockedQty = round2(agg?.blocked || 0);
    const totalQty = round2(unrestrictedQty + qiQty + blockedQty);
    const dominantStatus: StockStatusThree =
      blockedQty > 0 && unrestrictedQty <= 0 && qiQty <= 0
        ? 'BLOCKED'
        : qiQty > 0 && unrestrictedQty <= 0
          ? 'QUALITY_INSPECTION'
          : blockedQty > unrestrictedQty && blockedQty >= qiQty
            ? 'BLOCKED'
            : qiQty > unrestrictedQty
              ? 'QUALITY_INSPECTION'
              : 'UNRESTRICTED';
    const issueBlocked = totalQty > 0 && unrestrictedQty <= EPS && (qiQty > 0 || blockedQty > 0);
    const lastReason =
      blockedQty > 0
        ? 'بخشی از موجودی در وضعیت مسدود (Blocked) قرار دارد'
        : qiQty > 0
          ? 'موجودی در صف بازرسی کیفی (QI / قرنطینه) قرار دارد'
          : totalQty > 0
            ? 'موجودی آزاد و قابل مصرف'
            : 'بدون موجودی فیزیکی';

    return {
      partId: part.id,
      partNumber: part.partNumber,
      partName: part.name,
      category: part.category,
      unitCode: part.unit?.code || 'PCS',
      warehouseId: agg?.primaryWarehouseId || part.targetWarehouseId || null,
      warehouseName: agg?.primaryWarehouseName || null,
      unrestrictedQty,
      qiQty,
      blockedQty,
      totalQty,
      dominantStatus,
      issueBlocked,
      lastReason,
      updatedAt: agg?.latestUpdatedAt || new Date().toISOString(),
    };
  });

  const cycleCounts: CycleCountRecordDto[] = (dbCycleCounts || []).map((c: any) => ({
    id: c.id,
    partId: c.partId,
    partNumber: c.part?.partNumber || '—',
    partName: c.part?.name || '—',
    warehouseId: c.warehouseId || null,
    warehouseName: c.warehouse?.name || null,
    abcClass: (c.abcClass === 'A' || c.abcClass === 'C' ? c.abcClass : 'B') as 'A' | 'B' | 'C',
    systemQty: round2(num(c.systemQty)),
    countedQty: round2(num(c.countedQty)),
    varianceQty: round2(num(c.varianceQty)),
    accuracyPct: round2(num(c.accuracyPct)),
    reasonCode: c.reasonCode as AdjustmentReasonCode,
    countedBy: c.countedBy,
    countedAt: new Date(c.countedAt).toISOString(),
    countedAtJalali: toJalaliStr(c.countedAt),
    linkedScrapQty: round2(num(c.linkedScrapQty)),
    adjustmentDocId: c.adjustmentDocId || null,
    adjustmentDocNumber: c.adjustmentDocNumber || null,
    scrapDocId: c.scrapDocId || null,
    scrapDocNumber: c.scrapDocNumber || null,
    notes: c.notes || undefined,
  }));

  // STRICTLY NO FAKE 98.4 DEFAULT: null when zero cycle counts have been logged!
  const avgInventoryAccuracyPct: number | null =
    cycleCounts.length > 0
      ? round1(cycleCounts.reduce((s, r) => s + r.accuracyPct, 0) / cycleCounts.length)
      : null;

  const lastCountByPart = new Map<string, CycleCountRecordDto>();
  for (const entry of cycleCounts) {
    if (!lastCountByPart.has(entry.partId)) lastCountByPart.set(entry.partId, entry);
  }

  const cycleSchedule = stockStatusRows.map((s) => {
    const last = lastCountByPart.get(s.partId);
    const abcClass: 'A' | 'B' | 'C' = last?.abcClass || (s.category === 'RAW_MATERIAL' ? 'A' : 'B');
    const cadenceFa =
      abcClass === 'A' ? 'ماهانه' : abcClass === 'B' ? 'فصلی' : 'شش‌ماهه';
    return {
      partId: s.partId,
      partNumber: s.partNumber,
      partName: s.partName,
      warehouseId: s.warehouseId,
      abcClass,
      cadenceFa,
      systemQty: s.unrestrictedQty,
      lastCountedQty: last ? last.countedQty : null,
      lastVarianceQty: last ? last.varianceQty : 0,
      lastReasonCode: last ? last.reasonCode : null,
      lastCountedAt: last ? last.countedAtJalali : 'ثبت نشده',
      accuracyPct: last ? last.accuracyPct : null,
    };
  });

  // Real Standard Costing & Live WIP Valuation (ZERO fake variance/margin formulas)
  const wipQtyByPart = new Map<string, number>();
  const scrapQtyByPart = new Map<string, number>();
  const activeWipValuation: Array<{
    moNumber: string;
    partNumber: string;
    partName: string;
    wipUnits: number;
    completionPct: number;
    wipValueToman: number;
  }> = [];

  const partStdCostMap = new Map<string, number>();
  for (const part of snap.parts) {
    const policy = part.inventoryPolicy || null;
    const receiptCost = snap.latestUnitCostByPart.get(part.id) || 0;
    const stdMat =
      policy?.unitStdMaterialCost != null ? num(policy.unitStdMaterialCost) : receiptCost;
    const stdOvh =
      policy?.unitStdOverheadCost != null ? num(policy.unitStdOverheadCost) : 0;
    partStdCostMap.set(part.id, round2(stdMat + stdOvh));
  }

  for (const mo of snap.mos) {
    const sc = num(mo.scrapQty, 0);
    if (sc > 0) scrapQtyByPart.set(mo.partId, (scrapQtyByPart.get(mo.partId) || 0) + sc);
    if (!OPEN_MO_STATUSES.includes(mo.status)) continue;
    const target = num(mo.targetQty);
    const completed = num(mo.completedQty);
    const wipUnits = Math.max(0, round2(target - completed - sc));
    wipQtyByPart.set(mo.partId, (wipQtyByPart.get(mo.partId) || 0) + wipUnits);
    const unitStd = partStdCostMap.get(mo.partId) || 0;
    activeWipValuation.push({
      moNumber: mo.moNumber,
      partNumber: mo.part?.partNumber || '—',
      partName: mo.part?.name || '—',
      wipUnits,
      completionPct: target > 0 ? round1((completed / target) * 100) : 0,
      wipValueToman: Math.round(wipUnits * unitStd),
    });
  }

  const costingRows = snap.parts.map((part: any) => {
    const policy = part.inventoryPolicy || null;
    const stock = stockByPartMap.get(part.id);
    const onHandQty = round2((stock?.unrestricted || 0) + (stock?.qi || 0) + (stock?.blocked || 0));
    const wipQty = round2(wipQtyByPart.get(part.id) || 0);
    const scrapQty = round2(scrapQtyByPart.get(part.id) || 0);

    const receiptCost = snap.latestUnitCostByPart.get(part.id) || 0;
    const stdMaterialCost = round2(
      policy?.unitStdMaterialCost != null ? num(policy.unitStdMaterialCost) : receiptCost,
    );
    const stdOverheadCost = round2(
      policy?.unitStdOverheadCost != null ? num(policy.unitStdOverheadCost) : 0,
    );
    const stdTotalCost = round2(stdMaterialCost + stdOverheadCost);
    const actualUnitCost = round2(
      policy?.unitActualCost != null
        ? num(policy.unitActualCost)
        : receiptCost > 0
          ? receiptCost
          : stdTotalCost,
    );
    const ppvToman = Math.round((actualUnitCost - stdTotalCost) * (onHandQty + wipQty));
    const usageVarianceToman = Math.round(scrapQty * stdMaterialCost);
    const efficiencyVarianceToman = Math.round(scrapQty * stdOverheadCost);
    const inventoryValuationToman = Math.round(onHandQty * actualUnitCost);

    return {
      partId: part.id,
      partNumber: part.partNumber,
      partName: part.name,
      category: part.category,
      stdMaterialCost,
      stdOverheadCost,
      stdTotalCost,
      actualUnitCost,
      ppvToman,
      usageVarianceToman,
      efficiencyVarianceToman,
      inventoryValuationToman,
    };
  });

  const contractProfitability = snap.contracts.map((c: any) => {
    const receivedKg = round2(num(c.receivedWeightKg));
    return {
      contractNumber: c.contractNumber,
      title: c.title,
      customerName: c.customer?.name || c.supplierName || '—',
      receivedKg,
      estRevenueToman: 0,
      estCostToman: 0,
      profitToman: 0,
      marginPct: 0,
    };
  });

  return {
    stockStatusSummary: {
      unrestrictedTotal: round2(stockStatusRows.reduce((s, r) => s + r.unrestrictedQty, 0)),
      qiTotal: round2(stockStatusRows.reduce((s, r) => s + r.qiQty, 0)),
      blockedTotal: round2(stockStatusRows.reduce((s, r) => s + r.blockedQty, 0)),
      blockedPartsCount: stockStatusRows.filter((r) => r.qiQty > 0 || r.blockedQty > 0).length,
    },
    stockStatusRows,
    cycleCountSummary: {
      avgInventoryAccuracyPct,
      totalCountsLogged: cycleCounts.length,
      totalShrinkageUnits: round2(cycleCounts.reduce((s, r) => s + r.linkedScrapQty, 0)),
    },
    cycleSchedule,
    cycleCounts,
    costingSummary: {
      totalWipValuationToman: activeWipValuation.reduce((s, w) => s + w.wipValueToman, 0),
      totalPpvToman: costingRows.reduce((s, r) => s + r.ppvToman, 0),
      totalUsageVarianceToman: costingRows.reduce((s, r) => s + r.usageVarianceToman, 0),
      totalEfficiencyVarianceToman: costingRows.reduce((s, r) => s + r.efficiencyVarianceToman, 0),
    },
    costingRows,
    activeWipValuation,
    contractProfitability,
  };
}

/**
 * PL-10: Real Three-State Stock Transition via inventoryLedgerService (Serializable transaction).
 */
export async function transitionStockStatus(payload: {
  partId: string;
  targetStatus: StockStatusThree;
  quantity: number;
  reason: string;
  updatedBy: string;
  warehouseId?: string;
  sourceStatus?: StockStatusThree;
  actorUserId?: string;
}) {
  const prisma = getPlanningPrisma();
  const reqQty = round6(num(payload.quantity));
  if (!Number.isFinite(reqQty) || reqQty <= EPS) {
    throw new PlanningControlError(
      400,
      'INVALID_TRANSITION_QUANTITY',
      'مقدار انتقال وضعیت موجودی باید عددی مثبت باشد.',
    );
  }

  const part = await prisma.part.findUnique({
    where: { id: payload.partId },
    include: { unit: true },
  });
  if (!part) {
    throw new PlanningControlError(404, 'PART_NOT_FOUND', `قطعه با شناسه «${payload.partId}» یافت نشد.`);
  }

  const targetDbStatus = mapThreeStateToDbQuality(payload.targetStatus);

  let eligibleSourceDbStatuses: StockQualityStatus[];
  if (payload.sourceStatus) {
    if (payload.sourceStatus === 'UNRESTRICTED') eligibleSourceDbStatuses = ['AVAILABLE'];
    else if (payload.sourceStatus === 'QUALITY_INSPECTION')
      eligibleSourceDbStatuses = ['QUALITY_INSPECTION', 'QUARANTINE'];
    else eligibleSourceDbStatuses = ['QUALITY_BLOCKED', 'REJECTED'];
  } else if (payload.targetStatus === 'UNRESTRICTED') {
    eligibleSourceDbStatuses = ['QUALITY_INSPECTION', 'QUARANTINE', 'QUALITY_BLOCKED', 'REJECTED'];
  } else if (payload.targetStatus === 'QUALITY_INSPECTION') {
    eligibleSourceDbStatuses = ['AVAILABLE', 'QUALITY_BLOCKED', 'REJECTED'];
  } else {
    eligibleSourceDbStatuses = ['AVAILABLE', 'QUALITY_INSPECTION', 'QUARANTINE'];
  }

  eligibleSourceDbStatuses = eligibleSourceDbStatuses.filter((s) => s !== targetDbStatus);

  const candidateBalances: any[] = await prisma.stockBalance.findMany({
    where: {
      partId: part.id,
      ...(payload.warehouseId ? { warehouseId: payload.warehouseId } : {}),
      qualityStatus: { in: eligibleSourceDbStatuses },
      quantityOnHand: { gt: 0 },
    },
    include: {
      warehouse: true,
      location: true,
      materialLot: true,
      physicalCoil: true,
    },
    orderBy: [{ quantityOnHand: 'desc' }],
  });

  let remaining = reqQty;
  const allocatedTransfers: Array<{ balance: any; qty: number; weightKg: number }> = [];
  let totalFreeAvailable = 0;

  for (const bal of candidateBalances) {
    const onHand = num(bal.quantityOnHand);
    const reserved = num(bal.quantityReserved);
    const freeQty = round6(Math.max(0, onHand - reserved));
    if (freeQty <= EPS) continue;
    totalFreeAvailable = round6(totalFreeAvailable + freeQty);
    if (remaining <= EPS) continue;

    const takeQty = round6(Math.min(remaining, freeQty));
    const unitWeight =
      onHand > EPS && num(bal.weightKgOnHand) > 0
        ? num(bal.weightKgOnHand) / onHand
        : num(part.weightNetKg, num(part.weightGrossKg, 0));
    const takeWeightKg = round6(takeQty * unitWeight);

    allocatedTransfers.push({ balance: bal, qty: takeQty, weightKg: takeWeightKg });
    remaining = round6(remaining - takeQty);
  }

  if (remaining > EPS || allocatedTransfers.length === 0) {
    throw new PlanningControlError(
      409,
      'INSUFFICIENT_STOCK_FOR_STATUS_TRANSITION',
      `موجودی آزاد کافی برای تغییر وضعیت کیفی قطعه «${part.partNumber}» به «${payload.targetStatus}» وجود ندارد (درخواستی: ${reqQty}، قابل انتقال: ${totalFreeAvailable}).`,
      { requestedQty: reqQty, availableQty: totalFreeAvailable },
    );
  }

  const movementType: '321' | '322' | '344' =
    payload.targetStatus === 'UNRESTRICTED'
      ? '321'
      : payload.targetStatus === 'QUALITY_INSPECTION'
        ? '322'
        : '344';

  const primaryWarehouse = allocatedTransfers[0].balance.warehouse;
  const now = new Date();
  const docNumber = `QM-${movementType}-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 6).toUpperCase()}`;

  const qmDocId = randomUUID();
  const totalWeightKg = round6(allocatedTransfers.reduce((s, item) => s + item.weightKg, 0));
  const nowIso = now.toISOString();
  const qmDoc: InventoryDocument = {
    id: qmDocId,
    documentNumber: docNumber,
    documentType: 'STOCK_STATUS_TRANSFER',
    movementType,
    qmStatusTarget: payload.targetStatus,
    documentDate: nowIso.slice(0, 10),
    documentStatus: 'CONFIRMED',
    postingStatus: 'UNPOSTED',
    warehouseId: primaryWarehouse?.code || primaryWarehouse?.id || allocatedTransfers[0].balance.warehouseId,
    warehouseName: primaryWarehouse?.name || primaryWarehouse?.code || 'انبار اصلی',
    ownership: allocatedTransfers[0].balance.ownership || 'COMPANY_OWNED',
    referenceType: 'QUALITY_USAGE_DECISION',
    referenceNumber: docNumber,
    auditNote: `${payload.reason} (توسط ${payload.updatedBy})`,
    totalQuantity: reqQty,
    totalWeightKg,
    createdByUid: payload.actorUserId || 'USR-QC',
    createdByName: payload.updatedBy || 'بازرس کنترل کیفیت',
    createdAt: nowIso,
    updatedAt: nowIso,
    lines: allocatedTransfers.map((item, idx) => ({
      id: randomUUID(),
      documentId: qmDocId,
      lineNumber: idx + 1,
      partId: part.id,
      partCode: part.partNumber,
      partName: part.name,
      unit: (part.unit?.code || 'PCS') as any,
      quantity: item.qty,
      quantityKg: item.weightKg,
      locationCode: item.balance.location?.code || undefined,
      lotNumber: item.balance.materialLot?.lotNumber || undefined,
      physicalCoilId: item.balance.physicalCoilId || undefined,
      ownership: item.balance.ownership || 'COMPANY_OWNED',
      contractId: item.balance.contractId || undefined,
      qualityStatus: targetDbStatus,
      sourceQualityStatus: item.balance.qualityStatus as StockQualityStatus,
      targetQualityStatus: targetDbStatus,
      movementType,
      qmStatusTarget: payload.targetStatus,
      notes: payload.reason,
    })),
  };

  const postRes = await postInventoryDocumentInTransaction(
    qmDoc,
    {
      uid: payload.actorUserId || 'USR-QC',
      displayName: payload.updatedBy || 'بازرس کنترل کیفیت',
    },
    {
      prismaClient: prisma,
      idempotencyKey: `qm-ud-${docNumber}`,
    },
  );

  if (!postRes.success) {
    throw new PlanningControlError(
      postRes.statusCode || 409,
      postRes.errorCode || 'QM_STATUS_TRANSFER_FAILED',
      postRes.error || 'خطا در ثبت سند انتقال وضعیت کیفی موجودی در پایگاه داده.',
    );
  }

  const updatedBalances: any[] = await prisma.stockBalance.findMany({
    where: { partId: part.id, quantityOnHand: { gt: 0 } },
    select: { qualityStatus: true, quantityOnHand: true },
  });

  let unrestrictedQty = 0;
  let qiQty = 0;
  let blockedQty = 0;
  for (const b of updatedBalances) {
    const q = num(b.quantityOnHand);
    const st = mapDbQualityToThreeState(b.qualityStatus);
    if (st === 'UNRESTRICTED') unrestrictedQty += q;
    else if (st === 'QUALITY_INSPECTION') qiQty += q;
    else blockedQty += q;
  }

  return {
    partId: part.id,
    partNumber: part.partNumber,
    documentId: postRes.dbDocumentId || qmDoc.id,
    documentNumber: postRes.dbDocumentNumber || docNumber,
    movementType,
    targetStatus: payload.targetStatus,
    movedQty: reqQty,
    unrestrictedQty: round2(unrestrictedQty),
    qiQty: round2(qiQty),
    blockedQty: round2(blockedQty),
    lastReason: payload.reason,
    updatedAt: now.toISOString(),
    updatedBy: payload.updatedBy,
  };
}

/**
 * PL-11: Real Cycle Count Submission inside a SINGLE Serializable PostgreSQL Transaction.
 */
export async function submitCycleCount(payload: {
  partId: string;
  partNumber?: string;
  partName?: string;
  warehouseId?: string;
  abcClass: 'A' | 'B' | 'C';
  systemQty?: number;
  countedQty: number;
  reasonCode: AdjustmentReasonCode;
  countedBy: string;
  actorUserId?: string;
  notes?: string;
}): Promise<CycleCountRecordDto> {
  const prisma = getPlanningPrisma();
  const countedQty = round6(num(payload.countedQty));
  if (!Number.isFinite(countedQty) || countedQty < 0) {
    throw new PlanningControlError(
      400,
      'INVALID_COUNTED_QTY',
      'مقدار شمارش فیزیکی باید عددی غیرمنفی باشد.',
    );
  }

  const now = new Date();

  try {
    return await prisma.$transaction(
      async (tx: any) => {
        const part = await tx.part.findUnique({
          where: { id: payload.partId },
          include: { unit: true },
        });
        if (!part) {
          throw new PlanningControlError(
            404,
            'PART_NOT_FOUND',
            `قطعه با شناسه «${payload.partId}» در پایگاه داده یافت نشد.`,
          );
        }

        let targetWarehouse: any = null;
        if (payload.warehouseId) {
          targetWarehouse = await tx.warehouse.findFirst({
            where: { OR: [{ id: payload.warehouseId }, { code: payload.warehouseId }] },
          });
          if (!targetWarehouse) {
            throw new PlanningControlError(
              404,
              'WAREHOUSE_NOT_FOUND',
              `انبار با شناسه «${payload.warehouseId}» یافت نشد.`,
            );
          }
        } else {
          const bestBalance = await tx.stockBalance.findFirst({
            where: { partId: part.id, qualityStatus: 'AVAILABLE', quantityOnHand: { gt: 0 } },
            include: { warehouse: true },
            orderBy: { quantityOnHand: 'desc' },
          });
          if (bestBalance?.warehouse) {
            targetWarehouse = bestBalance.warehouse;
          } else if (part.targetWarehouseId) {
            targetWarehouse = await tx.warehouse.findUnique({ where: { id: part.targetWarehouseId } });
          }
          if (!targetWarehouse) {
            targetWarehouse = await tx.warehouse.findFirst({
              where: { active: true },
              orderBy: { code: 'asc' },
            });
          }
        }

        if (!targetWarehouse) {
          throw new PlanningControlError(
            400,
            'NO_ACTIVE_WAREHOUSE',
            'هیچ انبار فعالی برای ثبت سند تعدیل شمارش دوره‌ای در پایگاه داده یافت نشد.',
          );
        }

        const availableBalances: any[] = await tx.stockBalance.findMany({
          where: {
            partId: part.id,
            warehouseId: targetWarehouse.id,
            qualityStatus: 'AVAILABLE',
          },
          orderBy: { quantityOnHand: 'desc' },
        });

        const realSystemQty = round6(
          availableBalances.reduce((s, b) => s + num(b.quantityOnHand), 0),
        );
        const varianceQty = round6(countedQty - realSystemQty);
        const accuracyPct =
          realSystemQty <= EPS
            ? countedQty <= EPS
              ? 100
              : 0
            : round2(Math.max(0, 100 - (Math.abs(varianceQty) / realSystemQty) * 100));

        const scrapReasons = new Set<AdjustmentReasonCode>([
          'QUALITY_DEFECT',
          'UNRECORDED_SCRAP',
          'SHRINKAGE',
          'THEFT_DAMAGE',
        ]);
        const linkedScrapQty =
          varianceQty < -EPS && scrapReasons.has(payload.reasonCode)
            ? round6(Math.abs(varianceQty))
            : 0;

        let adjustmentDocId: string | null = null;
        let adjustmentDocNumber: string | null = null;
        let scrapDocId: string | null = null;
        let scrapDocNumber: string | null = null;

        if (Math.abs(varianceQty) > EPS) {
          let postingUser: any = null;
          if (payload.actorUserId && typeof tx.user?.findUnique === 'function') {
            postingUser = await tx.user.findUnique({ where: { id: payload.actorUserId } });
          }
          if (!postingUser && typeof tx.user?.findFirst === 'function') {
            postingUser = await tx.user.findFirst({ orderBy: { createdAt: 'asc' } });
          }
          if (!postingUser && typeof tx.user?.create === 'function') {
            postingUser = await tx.user.create({
              data: {
                username: 'system-cycle-count',
                email: 'cycle-count@kpims.local',
                passwordHash: 'SYSTEM_ACCOUNT',
                fullName: payload.countedBy || 'انباردار کنترل موجودی',
              },
            });
          }

          const unitWeightKg =
            num(part.weightNetKg) > 0
              ? num(part.weightNetKg)
              : num(part.weightGrossKg) > 0
                ? num(part.weightGrossKg)
                : 0;

          const primaryBalance = availableBalances[0] || null;
          let targetLocationId: string | null = primaryBalance?.locationId || null;
          if (!targetLocationId && typeof tx.warehouseLocation?.findFirst === 'function') {
            const loc = await tx.warehouseLocation.findFirst({
              where: { warehouseId: targetWarehouse.id, active: true },
              orderBy: { code: 'asc' },
            });
            targetLocationId = loc?.id || null;
          }

          const absVariance = Math.abs(varianceQty);
          const absWeightKg = round6(absVariance * unitWeightKg);
          const signedWeightKg = round6(varianceQty * unitWeightKg);
          const suffix = randomUUID().slice(0, 6).toUpperCase();
          adjustmentDocNumber = `ADJ-CC-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${suffix}`;

          const adjDoc = await tx.inventoryDocument.create({
            data: {
              documentNumber: adjustmentDocNumber,
              documentType: 'COUNT_ADJUSTMENT',
              documentDate: now,
              warehouseId: targetWarehouse.id,
              referenceType: 'CYCLE_COUNT',
              referenceId: part.id,
              status: 'CONFIRMED',
              postingStatus: 'POSTED',
              postedByUserId: postingUser?.id || null,
              postedAt: now,
              notes: `سند تعدیل انبارگردانی دوره‌ای (${payload.reasonCode}) — شمارش توسط ${payload.countedBy}${payload.notes ? ` | ${payload.notes}` : ''}`,
            },
          });
          adjustmentDocId = adjDoc.id;

          const adjLine = await tx.inventoryDocumentLine.create({
            data: {
              documentId: adjDoc.id,
              lineNumber: 1,
              partId: part.id,
              materialLotId: primaryBalance?.materialLotId || null,
              physicalCoilId: primaryBalance?.physicalCoilId || null,
              locationId: targetLocationId,
              quantity: absVariance,
              unitId: part.unitId,
              weightKg: absWeightKg,
              ownership: primaryBalance?.ownership || 'COMPANY_OWNED',
              contractId: primaryBalance?.contractId || null,
              qualityStatus: 'AVAILABLE',
              notes: `مغایرت شمارش: ${varianceQty > 0 ? '+' : ''}${varianceQty} (${payload.reasonCode})`,
            },
          });

          if (varianceQty > 0) {
            if (primaryBalance) {
              await tx.stockBalance.update({
                where: { id: primaryBalance.id },
                data: {
                  quantityOnHand: { increment: absVariance },
                  quantityAvailable: { increment: absVariance },
                  weightKgOnHand: { increment: absWeightKg },
                  weightKgAvailable: { increment: absWeightKg },
                  version: { increment: 1 },
                },
              });
            } else {
              await tx.stockBalance.create({
                data: {
                  partId: part.id,
                  warehouseId: targetWarehouse.id,
                  locationId: targetLocationId,
                  materialLotId: null,
                  physicalCoilId: null,
                  ownership: 'COMPANY_OWNED',
                  contractId: null,
                  qualityStatus: 'AVAILABLE',
                  quantityOnHand: absVariance,
                  quantityReserved: 0,
                  quantityAvailable: absVariance,
                  weightKgOnHand: absWeightKg,
                  weightKgReserved: 0,
                  weightKgAvailable: absWeightKg,
                },
              });
            }

            await tx.inventoryTransaction.create({
              data: {
                transactionNumber: `TRX-${adjustmentDocNumber}-L1-POS`,
                documentId: adjDoc.id,
                documentLineId: adjLine.id,
                partId: part.id,
                materialLotId: primaryBalance?.materialLotId || null,
                physicalCoilId: primaryBalance?.physicalCoilId || null,
                warehouseId: targetWarehouse.id,
                locationId: targetLocationId,
                movementType: 'ADJUSTMENT_POS',
                quantity: absVariance,
                weightKg: absWeightKg,
                unitId: part.unitId,
                ownership: primaryBalance?.ownership || 'COMPANY_OWNED',
                contractId: primaryBalance?.contractId || null,
                qualityStatus: 'AVAILABLE',
                createdByUserId: postingUser?.id,
              },
            });
          } else {
            let remDeduct = absVariance;
            let txIdx = 0;
            for (const bal of availableBalances) {
              if (remDeduct <= EPS) break;
              const balOnHand = num(bal.quantityOnHand);
              const balReserved = num(bal.quantityReserved);
              const maxDeductible = round6(Math.max(0, balOnHand - balReserved));
              if (maxDeductible <= EPS) continue;

              const deductQty = round6(Math.min(remDeduct, maxDeductible));
              const balUnitWeight =
                balOnHand > EPS && num(bal.weightKgOnHand) > 0
                  ? num(bal.weightKgOnHand) / balOnHand
                  : unitWeightKg;
              const deductWeightKg = round6(Math.min(num(bal.weightKgOnHand), deductQty * balUnitWeight));

              const newOnHand = round6(Math.max(0, balOnHand - deductQty));
              const newAvail = round6(Math.max(0, newOnHand - balReserved));
              const newWeightOnHand = round6(Math.max(0, num(bal.weightKgOnHand) - deductWeightKg));
              const newWeightAvail = round6(Math.max(0, newWeightOnHand - num(bal.weightKgReserved)));

              await tx.stockBalance.update({
                where: { id: bal.id },
                data: {
                  quantityOnHand: newOnHand,
                  quantityAvailable: newAvail,
                  weightKgOnHand: newWeightOnHand,
                  weightKgAvailable: newWeightAvail,
                  version: { increment: 1 },
                },
              });

              txIdx += 1;
              await tx.inventoryTransaction.create({
                data: {
                  transactionNumber: `TRX-${adjustmentDocNumber}-L${txIdx}-NEG`,
                  documentId: adjDoc.id,
                  documentLineId: adjLine.id,
                  partId: part.id,
                  materialLotId: bal.materialLotId || null,
                  physicalCoilId: bal.physicalCoilId || null,
                  warehouseId: targetWarehouse.id,
                  locationId: bal.locationId || null,
                  movementType: 'ADJUSTMENT_NEG',
                  quantity: -deductQty,
                  weightKg: -deductWeightKg,
                  unitId: part.unitId,
                  ownership: bal.ownership || 'COMPANY_OWNED',
                  contractId: bal.contractId || null,
                  qualityStatus: 'AVAILABLE',
                  createdByUserId: postingUser?.id,
                },
              });

              remDeduct = round6(remDeduct - deductQty);
            }

            if (remDeduct > EPS) {
              throw new PlanningControlError(
                409,
                'CYCLE_COUNT_RESERVED_LOCK',
                `بخشی از موجودی قطعه «${part.partNumber}» در انبار رزرو شده است و امکان کسر تعدیل به مقدار ${absVariance} وجود ندارد (مقدار قفل‌شده: ${remDeduct}).`,
              );
            }
          }

          if (linkedScrapQty > EPS) {
            const scrapWarehouse =
              (await tx.warehouse.findFirst({
                where: { type: 'SCRAP', active: true },
              })) || targetWarehouse;
            const scrapWeightKg = round6(linkedScrapQty * unitWeightKg);
            scrapDocNumber = `SCR-CC-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${suffix}`;

            const scrapDoc = await tx.inventoryDocument.create({
              data: {
                documentNumber: scrapDocNumber,
                documentType: 'SCRAP',
                documentDate: now,
                warehouseId: scrapWarehouse.id,
                referenceType: 'CYCLE_COUNT_SCRAP',
                referenceId: adjDoc.id,
                status: 'CONFIRMED',
                postingStatus: 'POSTED',
                postedByUserId: postingUser?.id || null,
                postedAt: now,
                notes: `ثبت ضایعات ناشی از کسری شمارش دوره‌ای (${payload.reasonCode}) — متصل به سند ${adjustmentDocNumber}`,
              },
            });
            scrapDocId = scrapDoc.id;

            const scrapLine = await tx.inventoryDocumentLine.create({
              data: {
                documentId: scrapDoc.id,
                lineNumber: 1,
                partId: part.id,
                quantity: linkedScrapQty,
                unitId: part.unitId,
                weightKg: scrapWeightKg,
                ownership: 'COMPANY_OWNED',
                qualityStatus: 'SCRAP',
                notes: `ضایعات قطعی از تعدیل ${adjustmentDocNumber}`,
              },
            });

            const existingScrapBal = await tx.stockBalance.findFirst({
              where: {
                partId: part.id,
                warehouseId: scrapWarehouse.id,
                locationId: null,
                materialLotId: null,
                physicalCoilId: null,
                ownership: 'COMPANY_OWNED',
                contractId: null,
                qualityStatus: 'SCRAP',
              },
            });

            if (existingScrapBal) {
              await tx.stockBalance.update({
                where: { id: existingScrapBal.id },
                data: {
                  quantityOnHand: { increment: linkedScrapQty },
                  weightKgOnHand: { increment: scrapWeightKg },
                  version: { increment: 1 },
                },
              });
            } else {
              await tx.stockBalance.create({
                data: {
                  partId: part.id,
                  warehouseId: scrapWarehouse.id,
                  locationId: null,
                  materialLotId: null,
                  physicalCoilId: null,
                  ownership: 'COMPANY_OWNED',
                  contractId: null,
                  qualityStatus: 'SCRAP',
                  quantityOnHand: linkedScrapQty,
                  quantityReserved: 0,
                  quantityAvailable: 0,
                  weightKgOnHand: scrapWeightKg,
                  weightKgReserved: 0,
                  weightKgAvailable: 0,
                },
              });
            }

            await tx.inventoryTransaction.create({
              data: {
                transactionNumber: `TRX-${scrapDocNumber}-L1-SCRAP`,
                documentId: scrapDoc.id,
                documentLineId: scrapLine.id,
                partId: part.id,
                warehouseId: scrapWarehouse.id,
                movementType: 'INBOUND',
                quantity: linkedScrapQty,
                weightKg: scrapWeightKg,
                unitId: part.unitId,
                ownership: 'COMPANY_OWNED',
                qualityStatus: 'SCRAP',
                createdByUserId: postingUser?.id,
              },
            });
          }

          if (tx?.auditLog && typeof tx.auditLog.create === 'function') {
            await tx.auditLog.create({
              data: {
                userId: postingUser?.id || null,
                action: 'CYCLE_COUNT_ADJUSTMENT_POSTED',
                entityName: 'InventoryDocument',
                entityId: adjDoc.id,
                oldValues: { systemQty: realSystemQty, warehouseId: targetWarehouse.id },
                newValues: {
                  countedQty,
                  varianceQty,
                  reasonCode: payload.reasonCode,
                  adjustmentDocNumber,
                  scrapDocNumber,
                  linkedScrapQty,
                  signedWeightKg,
                },
              },
            });
          }
        }

        const entry = await tx.cycleCountEntry.create({
          data: {
            partId: part.id,
            warehouseId: targetWarehouse.id,
            abcClass: payload.abcClass || 'B',
            systemQty: realSystemQty,
            countedQty,
            varianceQty,
            accuracyPct,
            reasonCode: payload.reasonCode,
            linkedScrapQty,
            adjustmentDocId,
            adjustmentDocNumber,
            scrapDocId,
            scrapDocNumber,
            countedBy: payload.countedBy || 'انباردار کنترل موجودی',
            countedAt: now,
            notes: payload.notes || null,
          },
        });

        return {
          id: entry.id,
          partId: part.id,
          partNumber: part.partNumber,
          partName: part.name,
          warehouseId: targetWarehouse.id,
          warehouseName: targetWarehouse.name,
          abcClass: entry.abcClass as 'A' | 'B' | 'C',
          systemQty: round2(realSystemQty),
          countedQty: round2(countedQty),
          varianceQty: round2(varianceQty),
          accuracyPct: round2(accuracyPct),
          reasonCode: entry.reasonCode as AdjustmentReasonCode,
          countedBy: entry.countedBy,
          countedAt: new Date(entry.countedAt).toISOString(),
          countedAtJalali: toJalaliStr(entry.countedAt),
          linkedScrapQty: round2(linkedScrapQty),
          adjustmentDocId,
          adjustmentDocNumber,
          scrapDocId,
          scrapDocNumber,
          notes: entry.notes || undefined,
        };
      },
      { isolationLevel: 'Serializable', maxWait: 10000, timeout: 30000 },
    );
  } catch (err) {
    if (err instanceof PlanningControlError || err instanceof InventoryPostingError) {
      throw err;
    }
    throw err;
  }
}

// ============================================================================
// PL-13, PL-14, PL-15: Procurement 3-Way Match, Supplier OTIF & Executive KPIs
// ============================================================================

export async function getProcurementOtifAndFlowKpi() {
  const prisma = getPlanningPrisma();
  const [snap, mmPos, dbPos, dbCycleCounts] = await Promise.all([
    loadCoreErpSnapshot(prisma),
    typeof prisma.purchaseOrder?.findMany === 'function'
      ? prisma.purchaseOrder.findMany({
          where: { status: { not: 'CANCELLED' } },
          include: {
            supplier: true,
            requisition: { select: { id: true, prNumber: true } },
            lines: {
              where: { status: { not: 'CANCELLED' } },
              include: {
                part: { select: { id: true, partNumber: true, name: true } },
                receiptLinks: { where: { isReversed: false }, orderBy: { receivedAt: 'desc' } },
              },
            },
            vendorInvoices: {
              include: {
                threeWayMatches: true,
              },
            },
          },
          orderBy: { orderDate: 'desc' },
        })
      : Promise.resolve([]),
    typeof prisma.procurementOrderRecord?.findMany === 'function'
      ? prisma.procurementOrderRecord.findMany({ orderBy: { orderDate: 'desc' } })
      : Promise.resolve([]),
    typeof prisma.cycleCountEntry?.findMany === 'function'
      ? prisma.cycleCountEntry.findMany({ select: { accuracyPct: true } })
      : Promise.resolve([]),
  ]);

  const openPrs = snap.prs
    .filter((p: any) => p.status !== 'CLOSED' && p.status !== 'CANCELLED')
    .map((p: any) => {
      const firstLine = p.lines?.[0];
      const totalRequestedQty = (p.lines || []).reduce(
        (s: number, l: any) => s + num(l.requestedQty),
        0,
      );
      return {
        id: p.id,
        prNumber: p.prNumber,
        status: p.status,
        createdAtJalali: toJalaliStr(p.createdAt),
        linesCount: (p.lines || []).length,
        firstPartNumber: firstLine?.part?.partNumber || '—',
        firstPartName: firstLine?.part?.name || '—',
        totalRequestedQty: Math.round(totalRequestedQty),
      };
    });

  const useRealMmPos = Array.isArray(mmPos) && mmPos.length > 0;

  const purchaseOrders = useRealMmPos
    ? (mmPos as any[]).flatMap((po: any) => {
        const invoices = po.vendorInvoices || [];
        const allPaid = invoices.length > 0 && invoices.every((inv: any) => inv.status === 'PAID');
        const allMatches = invoices.flatMap((inv: any) => inv.threeWayMatches || []);
        const latestInvoice = invoices[0];

        return (po.lines || []).map((line: any) => {
          const orderedQty = round2(num(line.orderedQty));
          const receivedQty = round2(num(line.receivedQty));
          const invoicedQty = round2(num(line.invoicedQty));
          const unitPriceToman = round2(num(line.unitPriceToman));
          const lineMatches = allMatches.filter((m: any) => m.purchaseOrderLineId === line.id);
          const latestMatch = lineMatches[0];
          const invoicedUnitPriceToman = latestMatch ? round2(num(latestMatch.invoicedUnitPriceToman)) : 0;

          const threeWayStatus:
            | 'PENDING_RECEIPT'
            | 'PARTIAL_RECEIPT'
            | 'MATCHED'
            | 'PRICE_VARIANCE'
            | 'QTY_VARIANCE' =
            latestMatch?.matchStatus === 'MATCHED'
              ? 'MATCHED'
              : latestMatch?.matchStatus === 'PRICE_VARIANCE'
                ? 'PRICE_VARIANCE'
                : latestMatch?.matchStatus === 'QTY_VARIANCE' || latestMatch?.matchStatus === 'BOTH_VARIANCE'
                  ? 'QTY_VARIANCE'
                  : receivedQty > 0 && receivedQty < orderedQty
                    ? 'PARTIAL_RECEIPT'
                    : 'PENDING_RECEIPT';

          const paymentStatus: 'UNPAID' | 'SCHEDULED' | 'PAID' = allPaid
            ? 'PAID'
            : threeWayStatus === 'MATCHED'
              ? 'SCHEDULED'
              : 'UNPAID';

          const lastReceiptAt =
            line.actualLastReceiptAt ||
            (line.receiptLinks?.[0]?.receivedAt ? line.receiptLinks[0].receivedAt : null);

          return {
            id: po.id,
            poNumber: po.poNumber,
            prNumber: po.requisition?.prNumber || undefined,
            supplierCode: po.supplier?.code || '',
            supplierName: po.supplier?.name || '—',
            partId: line.partId || '',
            partNumber: line.part?.partNumber || '—',
            partName: line.part?.name || '—',
            orderedQty,
            unitPriceToman,
            promisedDateJalali: toJalaliStr(line.expectedDeliveryDate || po.expectedDeliveryDate),
            deliveredDateJalali: lastReceiptAt ? toJalaliStr(lastReceiptAt) : '—',
            receivedQty,
            invoicedQty,
            invoicedUnitPriceToman,
            invoiceNumber: latestInvoice?.invoiceNumber || undefined,
            threeWayStatus,
            paymentStatus,
            totalAmountToman: Math.round(num(line.lineTotalToman) || orderedQty * unitPriceToman),
            orderDate: new Date(po.orderDate).toISOString(),
            dueDate: new Date(line.expectedDeliveryDate || po.expectedDeliveryDate).toISOString(),
            actualReceiptDate: lastReceiptAt ? new Date(lastReceiptAt).toISOString() : undefined,
          };
        });
      })
    : ((dbPos || []) as any[]).map((p: any) => {
        const orderedQty = round2(num(p.orderedQty));
        const receivedQty = round2(num(p.receivedQty));
        const invoicedQty = round2(num(p.invoicedQty));
        const unitPriceToman = round2(num(p.unitPriceToman));
        const invoicedUnitPriceToman = round2(num(p.invoicedUnitPriceToman));

        const threeWayStatus:
          | 'PENDING_RECEIPT'
          | 'PARTIAL_RECEIPT'
          | 'MATCHED'
          | 'PRICE_VARIANCE'
          | 'QTY_VARIANCE' =
          p.threeWayMatchStatus === 'MATCHED'
            ? 'MATCHED'
            : p.threeWayMatchStatus === 'PRICE_VARIANCE'
              ? 'PRICE_VARIANCE'
              : p.threeWayMatchStatus === 'QTY_VARIANCE'
                ? 'QTY_VARIANCE'
                : receivedQty > 0 && receivedQty < orderedQty
                  ? 'PARTIAL_RECEIPT'
                  : 'PENDING_RECEIPT';

        const paymentStatus: 'UNPAID' | 'SCHEDULED' | 'PAID' =
          p.status === 'PAID'
            ? 'PAID'
            : threeWayStatus === 'MATCHED'
              ? 'SCHEDULED'
              : 'UNPAID';

        return {
          id: p.id,
          poNumber: p.poNumber,
          prNumber: p.prNumber || undefined,
          supplierCode: p.supplierCode,
          supplierName: p.supplierName,
          partId: p.partId || '',
          partNumber: p.partNumber,
          partName: p.partName,
          orderedQty,
          unitPriceToman,
          promisedDateJalali: toJalaliStr(p.dueDate),
          deliveredDateJalali: p.actualReceiptDate ? toJalaliStr(p.actualReceiptDate) : '—',
          receivedQty,
          invoicedQty,
          invoicedUnitPriceToman,
          invoiceNumber: p.invoiceNumber || undefined,
          threeWayStatus,
          paymentStatus,
          totalAmountToman: Math.round(orderedQty * unitPriceToman),
          orderDate: new Date(p.orderDate).toISOString(),
          dueDate: new Date(p.dueDate).toISOString(),
          actualReceiptDate: p.actualReceiptDate ? new Date(p.actualReceiptDate).toISOString() : undefined,
        };
      });

  const unpaidCommitmentsToman = purchaseOrders
    .filter((po) => po.paymentStatus !== 'PAID')
    .reduce((s, po) => s + po.totalAmountToman, 0);

  const supplierGroup = new Map<string, { code: string; name: string; pos: typeof purchaseOrders }>();
  for (const po of purchaseOrders) {
    const key = po.supplierCode || po.supplierName;
    if (!supplierGroup.has(key)) {
      supplierGroup.set(key, { code: po.supplierCode, name: po.supplierName, pos: [] });
    }
    supplierGroup.get(key)!.pos.push(po);
  }

  const supplierScorecards = Array.from(supplierGroup.values()).map((sup) => {
    const delivered = sup.pos.filter((p) => p.receivedQty > 0);
    const onTimeCount = delivered.filter(
      (p) => p.actualReceiptDate && new Date(p.actualReceiptDate).getTime() <= new Date(p.dueDate).getTime() + 86400_000 - 1,
    ).length;
    const inFullCount = delivered.filter((p) => p.receivedQty >= p.orderedQty * 0.98).length;
    const onTimePct = delivered.length ? round1((onTimeCount / delivered.length) * 100) : null;
    const inFullPct = delivered.length ? round1((inFullCount / delivered.length) * 100) : null;
    const otifPct =
      onTimePct !== null && inFullPct !== null ? round1((onTimePct * inFullPct) / 100) : null;

    const promisedLeadTimeDays = sup.pos.length
      ? round1(
          sup.pos.reduce(
            (s, p) =>
              s +
              Math.max(1, (new Date(p.dueDate).getTime() - new Date(p.orderDate).getTime()) / 86400_000),
            0,
          ) / sup.pos.length,
        )
      : 0;
    const actualLeadTimeDays = delivered.length
      ? round1(
          delivered.reduce((s, p) => {
            const end = p.actualReceiptDate ? new Date(p.actualReceiptDate) : new Date(p.dueDate);
            return s + Math.max(0.5, (end.getTime() - new Date(p.orderDate).getTime()) / 86400_000);
          }, 0) / delivered.length,
        )
      : null;

    return {
      supplierCode: sup.code,
      supplierName: sup.name,
      totalPos: sup.pos.length,
      onTimePct,
      inFullPct,
      otifPct,
      promisedLeadTimeDays,
      actualLeadTimeDays: actualLeadTimeDays ?? promisedLeadTimeDays,
      leadTimeDriftDays: actualLeadTimeDays !== null ? round1(actualLeadTimeDays - promisedLeadTimeDays) : 0,
      linkedPartIds: Array.from(new Set(sup.pos.map((p) => p.partId).filter(Boolean))),
    };
  });

  const completedMos = snap.mos.filter((m: any) => m.status === 'COMPLETED');
  const openMos = snap.mos.filter((m: any) => OPEN_MO_STATUSES.includes(m.status));

  const onTimeCompletedMos = completedMos.filter(
    (m: any) =>
      m.actualEndDate &&
      m.scheduledEndDate &&
      new Date(m.actualEndDate) <= new Date(m.scheduledEndDate),
  );
  const otdPct =
    completedMos.length > 0 ? round1((onTimeCompletedMos.length / completedMos.length) * 100) : null;

  const avgCycleTimeDays =
    completedMos.length > 0
      ? round1(
          completedMos.reduce((s: number, m: any) => {
            const start = m.actualStartDate || m.scheduledStartDate || m.createdAt;
            const end = m.actualEndDate || m.scheduledEndDate;
            if (!start || !end) return s;
            return s + Math.max(0.1, (new Date(end).getTime() - new Date(start).getTime()) / 86400_000);
          }, 0) / completedMos.length,
        )
      : null;

  const totalOnHand = snap.balances.reduce((s, b) => s + num(b.quantityOnHand), 0);
  const oneYearAgoMs = Date.now() - 365 * 86400_000;
  const totalOutbound12m = snap.transactions
    .filter((t) => t.movementType === 'OUTBOUND' && new Date(t.createdAt).getTime() >= oneYearAgoMs)
    .reduce((s, t) => s + Math.abs(num(t.quantity)), 0);

  const inventoryTurnover =
    totalOnHand > EPS && totalOutbound12m > EPS ? round2(totalOutbound12m / totalOnHand) : null;
  const daysOfInventory =
    inventoryTurnover !== null && inventoryTurnover > EPS ? round1(365 / inventoryTurnover) : null;

  const totalOrderLines = snap.orders.reduce((s: number, o: any) => s + (o.lines?.length || 0), 0);
  const filledOrderLines = snap.orders.reduce(
    (s: number, o: any) =>
      s + (o.lines || []).filter((l: any) => num(l.deliveredQty) >= num(l.quantity) && num(l.quantity) > 0).length,
    0,
  );
  const fillRatePct = totalOrderLines > 0 ? round1((filledOrderLines / totalOrderLines) * 100) : null;

  const inventoryAccuracyPct =
    dbCycleCounts.length > 0
      ? round1(dbCycleCounts.reduce((s: number, c: any) => s + num(c.accuracyPct), 0) / dbCycleCounts.length)
      : null;

  // =========================================================================
  // PL-15: Real 6-Jalali-Month Flow KPI Trends (strictly null if no data)
  // =========================================================================
  const now = new Date();
  const past6Months = buildPastJalaliMonths(now, 6);
  const kpiLabels = past6Months.map((w) => w.label);

  // 1) Monthly Outbound -> Annualized Inventory Turnover per Jalali month
  const outboundByMonth = new Map<string, number>();
  for (const t of snap.transactions || []) {
    if (t.movementType !== 'OUTBOUND' || t.isReversal) continue;
    const mKey = getJalaliMonthKey(t.createdAt);
    if (!mKey) continue;
    outboundByMonth.set(mKey, (outboundByMonth.get(mKey) || 0) + Math.abs(num(t.quantity)));
  }
  const turnoverTrend: Array<number | null> = past6Months.map((w) => {
    const outQty = outboundByMonth.get(w.key) || 0;
    if (outQty <= EPS || totalOnHand <= EPS) return null;
    return round2((outQty * 12) / totalOnHand);
  });

  // 2) Monthly Schedule Adherence from ManufacturingOrder (scheduledEndDate / actualEndDate)
  const moByMonth = new Map<string, { total: number; onTime: number }>();
  for (const mo of snap.mos || []) {
    if (mo.status === 'CANCELLED') continue;
    const refDate = mo.scheduledEndDate || mo.actualEndDate;
    const mKey = getJalaliMonthKey(refDate);
    if (!mKey) continue;
    const bucket = moByMonth.get(mKey) || { total: 0, onTime: 0 };
    bucket.total += 1;
    const isCompletedOnTime =
      mo.status === 'COMPLETED' &&
      mo.actualEndDate &&
      mo.scheduledEndDate &&
      new Date(mo.actualEndDate).getTime() <= new Date(mo.scheduledEndDate).getTime();
    const isInProgressOnTrack =
      mo.status !== 'COMPLETED' &&
      mo.scheduledEndDate &&
      new Date(mo.scheduledEndDate).getTime() >= now.getTime() &&
      num(mo.completedQty) >= num(mo.targetQty) * 0.98 &&
      num(mo.targetQty) > 0;
    if (isCompletedOnTime || isInProgressOnTrack) {
      bucket.onTime += 1;
    }
    moByMonth.set(mKey, bucket);
  }
  const scheduleAdherenceTrend: Array<number | null> = past6Months.map((w) => {
    const b = moByMonth.get(w.key);
    if (!b || b.total === 0) return null;
    return round1((b.onTime / b.total) * 100);
  });

  // 3) Monthly First Pass Yield (FPY) from posted ProductionReport records
  const fpyByMonth = new Map<string, { good: number; total: number }>();
  let overallGood = 0;
  let overallScrap = 0;
  let overallRework = 0;
  let overallInspected = 0;
  for (const rep of snap.productionReports || []) {
    const good = Math.max(0, num(rep.goodQuantity));
    const scrap = Math.max(0, num(rep.scrapQuantity));
    const rework = Math.max(0, num(rep.reworkQuantity));
    const rejected = Math.max(0, num(rep.rejectedQuantity));
    const total = good + scrap + rework + rejected;
    if (total <= EPS) continue;
    overallGood += good;
    overallScrap += scrap;
    overallRework += rework;
    overallInspected += total;

    const mKey = getJalaliMonthKey(rep.reportDate);
    if (!mKey) continue;
    const b = fpyByMonth.get(mKey) || { good: 0, total: 0 };
    b.good += good;
    b.total += total;
    fpyByMonth.set(mKey, b);
  }
  const fpyTrend: Array<number | null> = past6Months.map((w) => {
    const b = fpyByMonth.get(w.key);
    if (!b || b.total <= EPS) return null;
    return round1((b.good / b.total) * 100);
  });
  const overallFpyPct = overallInspected > EPS ? round1((overallGood / overallInspected) * 100) : null;

  // 4) Monthly Late Order Ratio from CustomerOrderLine (requestedDate, orderedQty, deliveredQty)
  const lateOrderByMonth = new Map<string, { total: number; late: number }>();
  let totalEvalOrderLines = 0;
  let totalLateOrderLines = 0;
  for (const ord of snap.orders || []) {
    const ordStatus = String(ord.documentStatus ?? ord.status ?? '').toUpperCase();
    if (ordStatus === 'CANCELLED') continue;
    for (const line of ord.orderLines || ord.lines || []) {
      if (String(line.status || '').toUpperCase() === 'CANCELLED') continue;
      const orderedQty = num(line.orderedQty ?? line.quantity);
      if (orderedQty <= EPS) continue;
      const deliveredQty = num(line.deliveredQty);
      const reqDate = line.requestedDate || ord.requestedDeliveryDate || ord.orderDate;
      const reqMs = reqDate ? new Date(reqDate).getTime() : Number.NaN;
      const isLate =
        String(line.status || '').toUpperCase() === 'LATE' ||
        (Number.isFinite(reqMs) && reqMs < now.getTime() && deliveredQty < orderedQty * 0.99);

      totalEvalOrderLines += 1;
      if (isLate) totalLateOrderLines += 1;

      const mKey = getJalaliMonthKey(reqDate);
      if (!mKey) continue;
      const b = lateOrderByMonth.get(mKey) || { total: 0, late: 0 };
      b.total += 1;
      if (isLate) b.late += 1;
      lateOrderByMonth.set(mKey, b);
    }
  }
  const lateOrderTrend: Array<number | null> = past6Months.map((w) => {
    const b = lateOrderByMonth.get(w.key);
    if (!b || b.total === 0) return null;
    return round1((b.late / b.total) * 100);
  });
  const overallLateOrderRatioPct =
    totalEvalOrderLines > 0 ? round1((totalLateOrderLines / totalEvalOrderLines) * 100) : null;

  const latestNonNull = (arr: Array<number | null>): number | null => {
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i] !== null) return arr[i];
    }
    return null;
  };

  const headlineTurnover = inventoryTurnover ?? latestNonNull(turnoverTrend);
  const headlineDos =
    daysOfInventory ?? (headlineTurnover !== null && headlineTurnover > EPS ? round1(365 / headlineTurnover) : null);

  const flowKpis = {
    inventoryTurnover: {
      value: headlineTurnover,
      dosDays: headlineDos,
      target: 10.0,
      targetTurnover: 10.0,
      trend: turnoverTrend,
      labels: kpiLabels,
    },
    scheduleAdherence: {
      valuePct: otdPct ?? latestNonNull(scheduleAdherenceTrend),
      targetPct: 92,
      trend: scheduleAdherenceTrend,
      labels: kpiLabels,
    },
    firstPassYield: {
      valuePct: overallFpyPct ?? latestNonNull(fpyTrend),
      targetPct: 97,
      scrapQty: Math.round(overallScrap),
      reworkQty: Math.round(overallRework),
      trend: fpyTrend,
      labels: kpiLabels,
    },
    lateOrderRatio: {
      valuePct: overallLateOrderRatioPct ?? latestNonNull(lateOrderTrend),
      targetMaxPct: 5,
      lateOrdersCount: totalLateOrderLines,
      totalOrdersCount: totalEvalOrderLines,
      trend: lateOrderTrend,
      labels: kpiLabels,
    },
  };

  return {
    openPrs,
    purchaseOrders,
    unpaidCommitmentsToman,
    supplierScorecards,
    flowKpis,
    executiveKpis: {
      inventoryTurnover,
      daysOfInventory,
      fillRatePct,
      otdPct,
      firstPassYieldPct: overallFpyPct,
      lateOrderRatioPct: overallLateOrderRatioPct,
      avgCycleTimeDays,
      openWipCount: openMos.length,
      inventoryAccuracyPct,
    },
  };
}

export async function createPurchaseOrderRecord(payload: {
  prNumber?: string;
  supplierCode: string;
  supplierName: string;
  partId?: string;
  partNumber: string;
  partName: string;
  orderedQty: number;
  unitPriceToman: number;
  leadTimeDays: number;
}) {
  const prisma = getPlanningPrisma();
  const now = new Date();
  const due = new Date(now.getTime() + Math.max(1, payload.leadTimeDays) * 86400_000);
  const poNumber = `PO-${now.getFullYear()}-${String(Date.now()).slice(-5)}-${randomUUID().slice(0, 3).toUpperCase()}`;

  let validPartId: string | null = null;
  if (payload.partId) {
    const p = await prisma.part.findUnique({ where: { id: payload.partId }, select: { id: true } });
    validPartId = p?.id || null;
  }

  const created = await prisma.procurementOrderRecord.create({
    data: {
      poNumber,
      prNumber: payload.prNumber || null,
      supplierCode: payload.supplierCode,
      supplierName: payload.supplierName,
      partId: validPartId,
      partNumber: payload.partNumber,
      partName: payload.partName,
      orderedQty: payload.orderedQty,
      receivedQty: 0,
      invoicedQty: 0,
      unitPriceToman: payload.unitPriceToman,
      invoicedUnitPriceToman: 0,
      orderDate: now,
      dueDate: due,
      status: 'ISSUED',
      threeWayMatchStatus: 'PENDING',
    },
  });

  return {
    id: created.id,
    poNumber: created.poNumber,
    prNumber: created.prNumber || undefined,
    supplierCode: created.supplierCode,
    supplierName: created.supplierName,
    partId: created.partId || '',
    partNumber: created.partNumber,
    partName: created.partName,
    orderedQty: num(created.orderedQty),
    receivedQty: num(created.receivedQty),
    invoicedQty: num(created.invoicedQty),
    unitPriceToman: num(created.unitPriceToman),
    invoicedUnitPriceToman: num(created.invoicedUnitPriceToman),
    orderDate: new Date(created.orderDate).toISOString(),
    dueDate: new Date(created.dueDate).toISOString(),
    status: created.status,
    threeWayMatchStatus: created.threeWayMatchStatus,
  };
}

export async function recordThreeWayMatch(payload: {
  poId: string;
  receivedQty: number;
  invoicedQty: number;
  invoicedUnitPriceToman: number;
  invoiceNumber?: string;
  markPaid?: boolean;
}) {
  const prisma = getPlanningPrisma();
  const po = await prisma.procurementOrderRecord.findUnique({ where: { id: payload.poId } });
  if (!po) {
    throw new PlanningControlError(404, 'PO_NOT_FOUND', 'سفارش خرید مورد نظر یافت نشد.');
  }

  const orderedQty = num(po.orderedQty);
  const unitPrice = num(po.unitPriceToman);
  const qtyOk = Math.abs(payload.receivedQty - payload.invoicedQty) <= orderedQty * 0.01;
  const priceOk =
    unitPrice <= 0 ? true : Math.abs(payload.invoicedUnitPriceToman - unitPrice) <= unitPrice * 0.02;

  let threeWayMatchStatus: string;
  let status: string;
  let threeWayNote: string;

  if (!qtyOk) {
    threeWayMatchStatus = 'QTY_VARIANCE';
    status = 'DISCREPANCY';
    threeWayNote = `مغایرت تعدادی: رسید ${payload.receivedQty} در برابر فاکتور ${payload.invoicedQty}`;
  } else if (!priceOk) {
    threeWayMatchStatus = 'PRICE_VARIANCE';
    status = 'DISCREPANCY';
    threeWayNote = `مغایرت قیمتی بیش از ۲٪: قیمت PO=${unitPrice.toLocaleString('fa-IR')} در برابر فاکتور=${payload.invoicedUnitPriceToman.toLocaleString('fa-IR')}`;
  } else {
    threeWayMatchStatus = 'MATCHED';
    status = payload.markPaid ? 'PAID' : 'MATCHED';
    threeWayNote = 'تطبیق سه‌طرفه (PO / GRN / Invoice) کامل و تأییدشده';
  }

  const updated = await prisma.procurementOrderRecord.update({
    where: { id: po.id },
    data: {
      receivedQty: payload.receivedQty,
      invoicedQty: payload.invoicedQty,
      invoicedUnitPriceToman: payload.invoicedUnitPriceToman,
      invoiceNumber: payload.invoiceNumber || po.invoiceNumber,
      actualReceiptDate: po.actualReceiptDate || new Date(),
      status,
      threeWayMatchStatus,
      threeWayNote,
    },
  });

  return {
    id: updated.id,
    poNumber: updated.poNumber,
    status: updated.status,
    threeWayMatchStatus: updated.threeWayMatchStatus,
    threeWayNote: updated.threeWayNote || undefined,
  };
}

export async function applySupplierLeadTimeToMrp(
  supplierCode: string,
  actualLeadTimeDays: number,
  partIds: string[],
) {
  const prisma = getPlanningPrisma();
  const safeDays = Math.max(1, Math.min(180, Math.round(actualLeadTimeDays)));
  let updatedParts = 0;

  if (partIds.length > 0) {
    const res = await prisma.part.updateMany({
      where: { id: { in: partIds } },
      data: { leadTimeDays: safeDays },
    });
    updatedParts = res.count || 0;
  }

  return {
    supplierCode,
    appliedLeadTimeDays: safeDays,
    updatedPartsCount: updatedParts,
    appliedAt: new Date().toISOString(),
  };
}

export async function updateForecastConfig(
  partId: string,
  method: ForecastMethod,
  alpha: number,
) {
  const prisma = getPlanningPrisma();
  const safeAlpha = Math.min(0.95, Math.max(0.05, alpha));
  if (!partId || partId === 'default') {
    return saveForecastConfig(method, safeAlpha);
  }
  const part = await prisma.part.findUnique({ where: { id: partId }, select: { id: true } });
  if (!part) {
    return saveForecastConfig(method, safeAlpha);
  }
  await prisma.partInventoryPolicy.upsert({
    where: { partId: part.id },
    create: {
      partId: part.id,
      forecastMethod: method,
      forecastAlpha: safeAlpha,
      lastReviewedAt: new Date(),
    },
    update: {
      forecastMethod: method,
      forecastAlpha: safeAlpha,
    },
  });
  return { partId: part.id, method, alpha: safeAlpha };
}

export async function pushForecastToMps(payload: {
  partId?: string;
  partNumber: string;
  partName?: string;
  nextMonthQty: number;
  pushedBy?: string;
  actorUserId?: string;
}) {
  const prisma = getPlanningPrisma();
  const plannedQty = Math.round(num(payload.nextMonthQty));
  if (plannedQty <= 0) {
    throw new PlanningControlError(
      400,
      'INVALID_FORECAST_QTY',
      'مقدار پیش‌بینی برای ارسال به برنامه تولید (MPS) باید بزرگ‌تر از صفر باشد.',
    );
  }

  const now = new Date();
  const lookupOr: any[] = [];
  if (payload.partId) lookupOr.push({ id: payload.partId });
  if (payload.partNumber) {
    lookupOr.push({ partNumber: payload.partNumber });
    lookupOr.push({ id: payload.partNumber });
  }
  const part =
    lookupOr.length > 0
      ? await prisma.part.findFirst({
          where: { OR: lookupOr },
          select: { id: true, partNumber: true, name: true },
        })
      : null;

  if (!part) {
    throw new PlanningControlError(
      404,
      'PART_NOT_FOUND',
      `قطعه «${payload.partNumber || payload.partId || ''}» در دیتابیس یافت نشد.`,
    );
  }

  const nextMonthWin = buildFutureJalaliMonths(now, 1)[0];
  const startDate = nextMonthWin ? nextMonthWin.startUtc : now;
  const endDate = nextMonthWin ? nextMonthWin.endUtc : new Date(now.getTime() + 30 * 86400_000);
  const planNumber = `MPS-FC-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${randomUUID().slice(0, 4).toUpperCase()}`;
  const pushedBy = payload.pushedBy || 'واحد برنامه‌ریزی تولید';

  const result = await prisma.$transaction(async (tx: any) => {
    const plan = await tx.productionPlan.create({
      data: {
        planNumber,
        title: `[FORECAST] برنامه تولید پیشنهادی ${part.partNumber} (${nextMonthWin?.label || ''})`,
        startDate,
        endDate,
        status: 'DRAFT',
        notes: `[FORECAST] ارسال‌شده از پیش‌بینی تقاضا توسط ${pushedBy} برای قطعه ${part.partNumber} (${part.name}) به مقدار ${plannedQty}`,
        planLines: {
          create: [
            {
              partId: part.id,
              plannedQty,
              plannedStartDate: startDate,
              plannedEndDate: endDate,
              priority: 2,
              status: 'PLANNED',
            },
          ],
        },
      },
      include: {
        planLines: {
          include: {
            part: { select: { id: true, partNumber: true, name: true } },
          },
        },
      },
    });

    if (typeof tx.auditLog?.create === 'function') {
      await tx.auditLog.create({
        data: {
          userId: payload.actorUserId || null,
          action: 'FORECAST_PUSHED_TO_MPS',
          entityName: 'ProductionPlan',
          entityId: plan.id,
          newValues: {
            planNumber: plan.planNumber,
            status: plan.status,
            tag: '[FORECAST]',
            partId: part.id,
            partNumber: part.partNumber,
            plannedQty,
            pushedBy,
          },
        },
      });
    }

    return plan;
  });

  const createdLine = (result.planLines || [])[0] || null;
  return {
    planId: result.id,
    planLineId: createdLine?.id || null,
    planNumber: result.planNumber,
    status: result.status,
    tag: '[FORECAST]',
    partId: part.id,
    partNumber: part.partNumber,
    partName: part.name,
    nextMonthQty: plannedQty,
    plannedStartDate: startDate.toISOString(),
    plannedEndDate: endDate.toISOString(),
    pushedBy,
    pushedAt: now.toISOString(),
  };
}

export async function getActiveExceptions() {
  const [policies, mrp, capacity, stock, gaugeAlerts] = await Promise.all([
    getInventoryPoliciesAndAbcXyz(),
    getMrpExceptionsAndPegging(),
    getCapacitySmedConwip(),
    getStockStatusCycleCountCosting(),
    listGaugeCalibrationAlerts().catch(() => []),
  ]);

  const items: Array<{
    id: string;
    category: 'INVENTORY' | 'MRP' | 'CAPACITY' | 'QUALITY';
    severity: 'CRITICAL' | 'HIGH' | 'MEDIUM';
    title: string;
    description: string;
    reference: string;
    actionLabel: string;
  }> = [];

  for (const r of policies.items.filter((x) => x.belowSafetyStock).slice(0, 15)) {
    items.push({
      id: `EX-SS-${r.partId}`,
      category: 'INVENTORY',
      severity: r.freeQty <= 0 ? 'CRITICAL' : 'HIGH',
      title: `کسری موجودی اطمینان — ${r.partNumber}`,
      description: `موجودی آزاد (${r.freeQty}) کمتر از ذخیره اطمینان (${r.safetyStock}) است.`,
      reference: r.partNumber,
      actionLabel: 'ثبت درخواست خرید / تولید',
    });
  }

  for (const e of mrp.exceptions.slice(0, 15)) {
    items.push({
      id: e.id,
      category: 'MRP',
      severity: e.severity === 'CRITICAL' ? 'CRITICAL' : e.severity === 'WARNING' ? 'HIGH' : 'MEDIUM',
      title: `${e.labelFa} — ${e.objectCode}`,
      description: e.detail,
      reference: e.objectCode,
      actionLabel: e.recommendedAction,
    });
  }

  for (const line of capacity.conwipLines.filter((l) => l.enforcementActive)) {
    items.push({
      id: `EX-CONWIP-${line.lineId}`,
      category: 'CAPACITY',
      severity: 'HIGH',
      title: `قفل دروازه CONWIP — ${line.lineName}`,
      description: line.gateMessage,
      reference: line.lineId,
      actionLabel: 'بررسی سقف WIP یا تکمیل کارهای باز',
    });
  }

  for (const s of stock.stockStatusRows.filter((x) => x.qiQty > 0 || x.blockedQty > 0).slice(0, 15)) {
    items.push({
      id: `EX-QM-${s.partId}`,
      category: 'QUALITY',
      severity: s.blockedQty > 0 ? 'HIGH' : 'MEDIUM',
      title: `موجودی در توقف کیفی — ${s.partNumber}`,
      description: `بازرسی کیفی: ${s.qiQty} | مسدود: ${s.blockedQty}`,
      reference: s.partNumber,
      actionLabel: 'ثبت تصمیم کیفی (Usage Decision)',
    });
  }

  for (const g of gaugeAlerts) {
    items.push({
      id: g.id,
      category: 'QUALITY',
      severity: g.severity,
      title: g.title,
      description: g.description,
      reference: g.assetCode,
      actionLabel: 'ثبت گواهی کالیبراسیون ابزار',
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      total: items.length,
      critical: items.filter((i) => i.severity === 'CRITICAL').length,
      high: items.filter((i) => i.severity === 'HIGH').length,
      medium: items.filter((i) => i.severity === 'MEDIUM').length,
    },
    items,
  };
}

export function clearAdvancedPlanningControlCache(): void {
  // No-op: temporary memory/SystemSetting cache has been completely removed in favor of live PostgreSQL reads.
}
