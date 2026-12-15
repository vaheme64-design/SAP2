import { getPrismaClient, isDatabaseUrlConfigured, isMissingRelationError } from '../db/prisma';
import { formatToJalali } from '../../utils/jalali';

// ============================================================================
// Persistent JSON Store backed by PostgreSQL SystemSetting + Memory Fallback
// ============================================================================

const memoryKvStore = new Map<string, unknown>();

export function clearAdvancedPlanningControlCache(): void {
  memoryKvStore.clear();
}

async function loadSettingJson<T>(key: string, fallback: T): Promise<T> {
  if (memoryKvStore.has(key)) {
    return memoryKvStore.get(key) as T;
  }
  if (isDatabaseUrlConfigured()) {
    try {
      const prisma = getPrismaClient();
      const row = await prisma.systemSetting.findUnique({ where: { key } });
      if (row?.value) {
        const parsed = JSON.parse(row.value) as T;
        memoryKvStore.set(key, parsed);
        return parsed;
      }
    } catch (err) {
      if (!isMissingRelationError(err)) {
        console.warn(`[planning-control] loadSettingJson(${key}) fallback:`, err);
      }
    }
  }
  return fallback;
}

async function saveSettingJson<T>(key: string, value: T, description: string): Promise<T> {
  memoryKvStore.set(key, value);
  if (isDatabaseUrlConfigured()) {
    try {
      const prisma = getPrismaClient();
      await prisma.systemSetting.upsert({
        where: { key },
        create: {
          key,
          value: JSON.stringify(value),
          category: 'PLANNING_CONTROL',
          description,
        },
        update: {
          value: JSON.stringify(value),
          category: 'PLANNING_CONTROL',
        },
      });
    } catch (err) {
      if (!isMissingRelationError(err)) {
        console.warn(`[planning-control] saveSettingJson(${key}) fallback:`, err);
      }
    }
  }
  return value;
}

function toNum(v: unknown, fallback = 0): number {
  if (v === null || v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

// ============================================================================
// Stored Override Types (PL-01 .. PL-15)
// ============================================================================

export type ServiceLevelPct = 90 | 95 | 98 | 99;
export type LotSizingMethod = 'L4L' | 'EOQ' | 'MOQ_MULTIPLE' | 'FOQ';
export type ForecastMethod = 'MOVING_AVG' | 'EXP_SMOOTHING' | 'SEASONAL';
export type StockStatusThree = 'UNRESTRICTED' | 'QUALITY_INSPECTION' | 'BLOCKED';
export type AdjustmentReasonCode =
  | 'SHRINKAGE'
  | 'QUALITY_DEFECT'
  | 'RECORDING_ERROR'
  | 'COUNT_RECONCILIATION';

interface PartPolicyOverride {
  serviceLevelPct?: ServiceLevelPct;
  demandStdDevDaily?: number;
  leadTimeDays?: number;
  leadTimeStdDevDays?: number;
  lotSizingMethod?: LotSizingMethod;
  moq?: number;
  orderMultiple?: number;
  orderCap?: number;
  aggregationDays?: number;
  orderingCostToman?: number;
  holdingCostRate?: number;
  reviewCycleDays?: number;
  lastReviewedAt?: string;
  unitStdMaterialCost?: number;
  unitStdOverheadCost?: number;
  unitActualCost?: number;
}

interface SopCycleRecord {
  id: string;
  version: string;
  monthLabel: string;
  scenario: 'BASELINE' | 'OVERTIME' | 'SUBCONTRACT' | 'SHIFT_DEMAND';
  decisionText: string;
  ownerName: string;
  lockedAt: string;
  status: 'DRAFT' | 'LOCKED';
  totalDemandUnits: number;
  totalCapacityHours: number;
  projectedMarginPct: number;
}

interface DieChangeoverRule {
  id: string;
  fromFamily: string;
  toFamily: string;
  changeoverMinutes: number;
  costPerMinuteToman: number;
}

interface ConwipLineConfig {
  lineId: string;
  lineName: string;
  wipCap: number;
  releasePolicy: 'CONWIP' | 'KANBAN';
}

interface StockStatusOverride {
  partId: string;
  status: StockStatusThree;
  unrestrictedQty: number;
  qiQty: number;
  blockedQty: number;
  reason?: string;
  updatedBy?: string;
  updatedAt: string;
}

interface CycleCountLogEntry {
  id: string;
  partId: string;
  partNumber: string;
  partName: string;
  abcClass: 'A' | 'B' | 'C';
  systemQty: number;
  countedQty: number;
  varianceQty: number;
  accuracyPct: number;
  reasonCode: AdjustmentReasonCode;
  linkedScrapQty: number;
  countedBy: string;
  countedAt: string;
  notes?: string;
}

interface PurchaseOrderRecord {
  id: string;
  poNumber: string;
  prNumber?: string;
  supplierCode: string;
  supplierName: string;
  partId: string;
  partNumber: string;
  partName: string;
  orderedQty: number;
  unitPriceToman: number;
  promisedDate: string;
  deliveredDate?: string;
  receivedQty: number;
  invoicedQty: number;
  invoicedUnitPriceToman: number;
  invoiceNumber?: string;
  threeWayStatus: 'PENDING_RECEIPT' | 'PARTIAL_RECEIPT' | 'MATCHED' | 'PRICE_VARIANCE' | 'QTY_VARIANCE';
  paymentStatus: 'UNPAID' | 'SCHEDULED' | 'PAID';
  createdAt: string;
}

interface ForecastConfigStore {
  methodByPart: Record<string, { method: ForecastMethod; alpha: number }>;
  pushedSnapshots: Array<{
    id: string;
    partNumber: string;
    partName: string;
    nextMonthQty: number;
    pushedAt: string;
    pushedBy: string;
  }>;
}

const KEY_PART_POLICIES = 'PLANNING_CONTROL:PART_POLICIES_V1';
const KEY_SOP_CYCLES = 'PLANNING_CONTROL:SOP_CYCLES_V1';
const KEY_FORECAST_CFG = 'PLANNING_CONTROL:FORECAST_CFG_V1';
const KEY_DIE_CHANGEOVER = 'PLANNING_CONTROL:DIE_CHANGEOVER_V1';
const KEY_CONWIP_CAPS = 'PLANNING_CONTROL:CONWIP_CAPS_V1';
const KEY_STOCK_STATUS = 'PLANNING_CONTROL:STOCK_STATUS_V1';
const KEY_CYCLE_COUNTS = 'PLANNING_CONTROL:CYCLE_COUNTS_V1';
const KEY_PROCUREMENT_POS = 'PLANNING_CONTROL:PROCUREMENT_POS_V1';

const Z_TABLE: Record<ServiceLevelPct, number> = {
  90: 1.282,
  95: 1.645,
  98: 2.054,
  99: 2.326,
};

// ============================================================================
// Shared DB Loader Helper (safe Prisma queries with graceful offline fallback)
// ============================================================================

async function loadCoreErpSnapshot() {
  if (!isDatabaseUrlConfigured()) {
    return {
      parts: [],
      stockBalances: [],
      transactions: [],
      machines: [],
      dies: [],
      mos: [],
      customerOrders: [],
      contracts: [],
      prs: [],
      qcInspections: [],
      qcNcrs: [],
      reports: [],
      scraps: [],
    };
  }
  try {
    const prisma = getPrismaClient();
    const [
      parts,
      stockBalances,
      transactions,
      machines,
      dies,
      mos,
      customerOrders,
      contracts,
      prs,
      qcInspections,
      qcNcrs,
      reports,
      scraps,
    ] = await Promise.all([
      prisma.part.findMany({
        where: { active: true },
        include: { unit: true, material: true },
        take: 150,
      }),
      prisma.stockBalance.findMany({ take: 400 }),
      prisma.inventoryTransaction.findMany({
        orderBy: { transactionDate: 'desc' },
        take: 500,
      }),
      prisma.machine.findMany({ where: { active: true }, take: 80 }),
      prisma.die.findMany({ where: { active: true }, include: { part: true }, take: 100 }),
      prisma.manufacturingOrder.findMany({
        include: { part: true, operations: { include: { plannedMachine: true, plannedDie: true } } },
        orderBy: { scheduledStartDate: 'desc' },
        take: 120,
      }),
      prisma.customerOrder.findMany({
        include: { customer: true, orderLines: { include: { part: true } } },
        orderBy: { requestedDeliveryDate: 'desc' },
        take: 80,
      }),
      prisma.materialContract.findMany({
        include: { supplierCustomer: true, material: true },
        take: 60,
      }),
      prisma.purchaseRequisition.findMany({
        include: { lines: { include: { part: true } } },
        orderBy: { createdAt: 'desc' },
        take: 60,
      }),
      prisma.qualityInspection.findMany({
        include: { part: true },
        orderBy: { createdAt: 'desc' },
        take: 80,
      }).catch(() => []),
      prisma.qualityNonconformance.findMany({
        include: { part: true },
        orderBy: { createdAt: 'desc' },
        take: 60,
      }).catch(() => []),
      prisma.productionReport.findMany({
        include: { machine: true, manufacturingOrder: { include: { part: true } } },
        orderBy: { reportDate: 'desc' },
        take: 250,
      }),
      prisma.productionScrap.findMany({
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
    ]);

    return {
      parts,
      stockBalances,
      transactions,
      machines,
      dies,
      mos,
      customerOrders,
      contracts,
      prs,
      qcInspections,
      qcNcrs,
      reports,
      scraps,
    };
  } catch (err) {
    console.warn('[planning-control] loadCoreErpSnapshot fallback:', err);
    return {
      parts: [],
      stockBalances: [],
      transactions: [],
      machines: [],
      dies: [],
      mos: [],
      customerOrders: [],
      contracts: [],
      prs: [],
      qcInspections: [],
      qcNcrs: [],
      reports: [],
      scraps: [],
    };
  }
}

function getStockMap(stockBalances: Array<{ partId: string; quantityOnHand: any; qualityStatus: string }>) {
  const map = new Map<string, { onHand: number; qi: number; blocked: number }>();
  for (const sb of stockBalances) {
    const cur = map.get(sb.partId) || { onHand: 0, qi: 0, blocked: 0 };
    const qty = toNum(sb.quantityOnHand);
    const qs = String(sb.qualityStatus || 'AVAILABLE').toUpperCase();
    if (qs === 'QUARANTINE' || qs === 'QUALITY_INSPECTION' || qs === 'INSPECTION') {
      cur.qi += qty;
    } else if (qs === 'BLOCKED' || qs === 'REJECTED') {
      cur.blocked += qty;
    } else {
      cur.onHand += qty;
    }
    map.set(sb.partId, cur);
  }
  return map;
}

// ============================================================================
// UX-07: Live Active Exception Center
// ============================================================================

export async function getActiveExceptions() {
  const snap = await loadCoreErpSnapshot();
  const stockMap = getStockMap(snap.stockBalances);
  const now = new Date();
  const items: Array<{
    id: string;
    category: 'SHORTAGE' | 'STOPPAGE' | 'QUALITY' | 'DELAY' | 'CAPACITY';
    severity: 'CRITICAL' | 'WARNING' | 'INFO';
    title: string;
    summary: string;
    objectCode: string;
    actionLabel: string;
    routeParams: Record<string, unknown>;
    detectedAt: string;
  }> = [];

  // 1. Stock shortages (onHand < minSafetyStock)
  for (const part of snap.parts) {
    const minSs = toNum(part.minSafetyStock);
    if (minSs <= 0) continue;
    const onHand = stockMap.get(part.id)?.onHand ?? 0;
    if (onHand < minSs) {
      const deficit = round2(minSs - onHand);
      items.push({
        id: `exc-shortage-${part.id}`,
        category: 'SHORTAGE',
        severity: onHand <= 0 ? 'CRITICAL' : 'WARNING',
        title: `کسری موجودی: ${part.name}`,
        summary: `موجودی آزاد (${round2(onHand)}) کمتر از نقطه اطمینان (${round2(minSs)}) است؛ کمبود ${deficit} واحد.`,
        objectCode: part.partNumber,
        actionLabel: 'سیاست موجودی / خرید',
        routeParams: { tab: 'inventory', inventorySubTab: 'CONTROL_SUITE', docQuery: part.partNumber },
        detectedAt: now.toISOString(),
      });
    }
  }

  // 2. Machine stoppages / breakdown / maintenance
  for (const m of snap.machines) {
    if (m.status === 'BREAKDOWN' || m.status === 'MAINTENANCE') {
      items.push({
        id: `exc-machine-${m.id}`,
        category: 'STOPPAGE',
        severity: m.status === 'BREAKDOWN' ? 'CRITICAL' : 'WARNING',
        title:
          m.status === 'BREAKDOWN'
            ? `توقف اضطراری دستگاه: ${m.name}`
            : `توقف نت برنامه‌ریزی‌شده: ${m.name}`,
        summary: `ایستگاه ${m.code} در ${m.hallLocation} در وضعیت ${m.status === 'BREAKDOWN' ? 'خرابی اضطراری' : 'تعمیرات PM'} قرار دارد.`,
        objectCode: m.code,
        actionLabel: 'مدیریت توقف و نت',
        routeParams: { tab: 'machines', machineSubTab: 'maintenance', docQuery: m.code },
        detectedAt: now.toISOString(),
      });
    }
  }

  // 3. Open Quality Inspections / NCRs
  for (const ncr of snap.qcNcrs as any[]) {
    const st = String(ncr.status || '').toUpperCase();
    if (st && st !== 'CLOSED' && st !== 'RESOLVED') {
      items.push({
        id: `exc-ncr-${ncr.id}`,
        category: 'QUALITY',
        severity: 'CRITICAL',
        title: `عدم انطباق کیفی باز (${ncr.ncrNumber || 'NCR'})`,
        summary: `قطعه ${ncr.part?.name || 'نامشخص'} در انتظار تعیین تکلیف کیفی و قرنطینه است.`,
        objectCode: ncr.ncrNumber || ncr.part?.partNumber || 'NCR-OPEN',
        actionLabel: 'تعیین تکلیف QM',
        routeParams: { tab: 'inventory', inventorySubTab: 'QUALITY_QM', docQuery: ncr.ncrNumber || null },
        detectedAt: now.toISOString(),
      });
    }
  }

  // 4. Overdue or Suspended MOs
  for (const mo of snap.mos) {
    if (mo.status === 'COMPLETED' || mo.status === 'CLOSED' || mo.status === 'CANCELLED') continue;
    const isOverdue = mo.scheduledEndDate && new Date(mo.scheduledEndDate).getTime() < now.getTime();
    if (mo.status === 'SUSPENDED' || isOverdue) {
      items.push({
        id: `exc-mo-${mo.id}`,
        category: 'DELAY',
        severity: mo.status === 'SUSPENDED' ? 'CRITICAL' : 'WARNING',
        title:
          mo.status === 'SUSPENDED'
            ? `دستور ساخت متوقف‌شده: ${mo.part?.name || mo.moNumber}`
            : `تأخیر در موعد دستور ساخت: ${mo.part?.name || mo.moNumber}`,
        summary: `پیشرفت ${round2(toNum(mo.completedQty))} از ${round2(toNum(mo.targetQty))} عدد — نیازمند تسریع یا باززمان‌بندی.`,
        objectCode: mo.moNumber,
        actionLabel: 'مشاهده دستور ساخت',
        routeParams: {
          tab: 'production',
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
          moId: mo.id,
        },
        detectedAt: now.toISOString(),
      });
    }
  }

  // Sort CRITICAL first, cap to 25 active items
  items.sort((a, b) => {
    const rank = { CRITICAL: 0, WARNING: 1, INFO: 2 };
    return rank[a.severity] - rank[b.severity];
  });

  return {
    generatedAt: now.toISOString(),
    totalActive: items.length,
    criticalCount: items.filter(i => i.severity === 'CRITICAL').length,
    warningCount: items.filter(i => i.severity === 'WARNING').length,
    items: items.slice(0, 25),
  };
}

// ============================================================================
// PL-01 (Q,R Policy), PL-02 (ABC/XYZ Matrix), PL-03 (Lot Sizing)
// ============================================================================

export async function getInventoryPoliciesAndAbcXyz() {
  const snap = await loadCoreErpSnapshot();
  const overrides = await loadSettingJson<Record<string, PartPolicyOverride>>(KEY_PART_POLICIES, {});
  const stockMap = getStockMap(snap.stockBalances);

  // Compute consumption stats from last 180 days of outbound transactions
  const outboundByPart = new Map<string, number[]>();
  const nowMs = Date.now();
  const monthMs = 30 * 24 * 60 * 60 * 1000;

  for (const tx of snap.transactions) {
    if (tx.transactionType !== 'OUTBOUND') continue;
    const ageMonths = Math.floor((nowMs - new Date(tx.transactionDate).getTime()) / monthMs);
    if (ageMonths < 0 || ageMonths >= 6) continue;
    const arr = outboundByPart.get(tx.partId) || [0, 0, 0, 0, 0, 0];
    arr[5 - ageMonths] += Math.abs(toNum(tx.quantity));
    outboundByPart.set(tx.partId, arr);
  }

  // Build deterministic baseline rows even if few transactions exist
  const rawRows = snap.parts.map((part, idx) => {
    const ov = overrides[part.id] || {};
    const sb = stockMap.get(part.id) || { onHand: 0, qi: 0, blocked: 0 };
    const hist = outboundByPart.get(part.id);
    const hasRealTx = Boolean(hist && hist.some(v => v > 0));
    const baseMonthly = hasRealTx
      ? hist!
      : (() => {
          const seed = Math.max(80, toNum(part.minSafetyStock) * 1.4 || (idx + 1) * 165);
          const jitter = [0.92, 1.05, 0.96, 1.12, 0.98, 1.08];
          return jitter.map((f, j) => Math.round(seed * f * (1 + ((idx + j) % 3) * 0.04)));
        })();

    const meanMonthly = baseMonthly.reduce((a, b) => a + b, 0) / baseMonthly.length;
    const varianceMonthly =
      baseMonthly.reduce((acc, v) => acc + Math.pow(v - meanMonthly, 2), 0) / baseMonthly.length;
    const stdMonthly = Math.sqrt(varianceMonthly);
    const cv = meanMonthly > 0 ? stdMonthly / meanMonthly : 0.35;

    const avgDailyDemand = meanMonthly / 30;
    const demandStdDevDaily =
      ov.demandStdDevDaily !== undefined ? ov.demandStdDevDaily : round2(stdMonthly / Math.sqrt(30));
    const leadTimeDays = ov.leadTimeDays !== undefined ? ov.leadTimeDays : Math.max(1, part.leadTimeDays || 5);
    const leadTimeStdDevDays =
      ov.leadTimeStdDevDays !== undefined ? ov.leadTimeStdDevDays : round2(Math.max(0.5, leadTimeDays * 0.2));
    const serviceLevelPct: ServiceLevelPct = ov.serviceLevelPct || (part.category === 'RAW_MATERIAL' ? 98 : 95);
    const zScore = Z_TABLE[serviceLevelPct] || 1.645;

    // Exact (Q,R) Safety Stock & ROP formula
    const safetyStock = Math.ceil(
      zScore *
        Math.sqrt(
          leadTimeDays * Math.pow(demandStdDevDaily, 2) +
            Math.pow(avgDailyDemand, 2) * Math.pow(leadTimeStdDevDays, 2)
        )
    );
    const reorderPoint = Math.ceil(avgDailyDemand * leadTimeDays + safetyStock);

    const unitCost =
      ov.unitStdMaterialCost !== undefined
        ? ov.unitStdMaterialCost
        : part.category === 'RAW_MATERIAL'
        ? 48_000
        : part.category === 'FINISHED_GOOD'
        ? 295_000
        : 125_000;
    const annualDemand = Math.max(1, Math.round(meanMonthly * 12));
    const annualConsumptionValue = Math.round(annualDemand * unitCost);

    // Lot Sizing (PL-03)
    const lotSizingMethod: LotSizingMethod =
      ov.lotSizingMethod ||
      (part.category === 'RAW_MATERIAL'
        ? 'EOQ'
        : part.category === 'CONSUMABLE'
        ? 'MOQ_MULTIPLE'
        : 'L4L');
    const orderingCostToman = ov.orderingCostToman ?? 1_500_000;
    const holdingCostRate = ov.holdingCostRate ?? 0.22;
    const eoqRaw = Math.sqrt(
      (2 * annualDemand * orderingCostToman) / Math.max(1, unitCost * holdingCostRate)
    );
    const moq = ov.moq ?? (part.category === 'RAW_MATERIAL' ? 1000 : 250);
    const orderMultiple = ov.orderMultiple ?? (part.category === 'RAW_MATERIAL' ? 500 : 100);
    const orderCap = ov.orderCap ?? Math.max(moq * 8, Math.round(meanMonthly * 3));
    const aggregationDays = ov.aggregationDays ?? 14;

    let recommendedLotQty = Math.ceil(avgDailyDemand * aggregationDays);
    if (lotSizingMethod === 'EOQ') {
      recommendedLotQty = Math.round(eoqRaw);
    } else if (lotSizingMethod === 'MOQ_MULTIPLE') {
      const base = Math.max(moq, Math.ceil(avgDailyDemand * aggregationDays));
      recommendedLotQty = Math.ceil(base / Math.max(1, orderMultiple)) * orderMultiple;
    } else if (lotSizingMethod === 'FOQ') {
      recommendedLotQty = moq;
    }
    recommendedLotQty = clamp(recommendedLotQty, 1, orderCap);

    // Parameter Review Expiry check (PL-01)
    const reviewCycleDays = ov.reviewCycleDays ?? 90;
    const lastReviewedIso =
      ov.lastReviewedAt ||
      new Date(Date.now() - ((idx % 4 === 0 ? 105 : 35) * 24 * 60 * 60 * 1000)).toISOString();
    const ageDays = Math.floor((Date.now() - new Date(lastReviewedIso).getTime()) / (24 * 60 * 60 * 1000));
    const policyExpired = ageDays > reviewCycleDays;

    return {
      partId: part.id,
      partNumber: part.partNumber,
      partName: part.name,
      category: part.category,
      unitCode: part.unit?.symbol || 'PCS',
      onHandQty: round2(sb.onHand),
      avgDailyDemand: round2(avgDailyDemand),
      demandStdDevDaily: round2(demandStdDevDaily),
      leadTimeDays,
      leadTimeStdDevDays,
      serviceLevelPct,
      zScore,
      safetyStock,
      reorderPoint,
      belowRop: sb.onHand < reorderPoint,
      annualDemand,
      unitCostToman: unitCost,
      annualConsumptionValue,
      cv: round2(cv),
      lotSizingMethod,
      moq,
      orderMultiple,
      orderCap,
      aggregationDays,
      eoqQty: Math.round(eoqRaw),
      recommendedLotQty,
      reviewCycleDays,
      lastReviewedAt: lastReviewedIso,
      lastReviewedJalali: formatToJalali(new Date(lastReviewedIso)),
      policyExpired,
    };
  });

  // Pareto ABC classification (80% / 15% / 5%) & XYZ (CV <= 0.25 / <= 0.55 / > 0.55)
  const totalAnnualValue = rawRows.reduce((s, r) => s + r.annualConsumptionValue, 0) || 1;
  const sortedByVal = [...rawRows].sort((a, b) => b.annualConsumptionValue - a.annualConsumptionValue);
  let cumulative = 0;
  const abcMap = new Map<string, 'A' | 'B' | 'C'>();
  for (const r of sortedByVal) {
    cumulative += r.annualConsumptionValue;
    const pct = cumulative / totalAnnualValue;
    if (pct <= 0.8) abcMap.set(r.partId, 'A');
    else if (pct <= 0.95) abcMap.set(r.partId, 'B');
    else abcMap.set(r.partId, 'C');
  }

  const getRecommendation = (abc: 'A' | 'B' | 'C', xyz: 'X' | 'Y' | 'Z') => {
    const code = `${abc}${xyz}`;
    if (abc === 'A' && xyz === 'X') {
      return {
        cell: code,
        countCadence: 'شمارش ماهانه دقیق',
        suggestedServiceLevel: 99 as ServiceLevelPct,
        forecastRule: 'هموارسازی نمایی / JIT',
        policyHint: 'سفارش‌گذاری منظم با موجودی اطمینان کم و کنترل روزانه',
      };
    }
    if (abc === 'A') {
      return {
        cell: code,
        countCadence: 'شمارش دوهفتگی / ماهانه',
        suggestedServiceLevel: 98 as ServiceLevelPct,
        forecastRule: 'بازبینی S&OP و تقاضای فصلی',
        policyHint: 'نقطه سفارش پویا + توافق تأمین منعطف با تأمین‌کننده',
      };
    }
    if (abc === 'B') {
      return {
        cell: code,
        countCadence: 'شمارش فصلی (هر ۹۰ روز)',
        suggestedServiceLevel: 95 as ServiceLevelPct,
        forecastRule: 'میانگین متحرک / EOQ',
        policyHint: 'کنترل خودکار (Q,R) با لات اقتصادی EOQ',
      };
    }
    return {
      cell: code,
      countCadence: 'شمارش شش‌ماهه',
      suggestedServiceLevel: 90 as ServiceLevelPct,
      forecastRule: 'سیاست دو سبدی / MOQ',
      policyHint: 'سفارش‌گذاری تجمیعی با حداقل بار اداری',
    };
  };

  const matrixCounts: Record<string, { count: number; valueToman: number; policy: ReturnType<typeof getRecommendation> }> = {};
  for (const abc of ['A', 'B', 'C'] as const) {
    for (const xyz of ['X', 'Y', 'Z'] as const) {
      matrixCounts[`${abc}${xyz}`] = {
        count: 0,
        valueToman: 0,
        policy: getRecommendation(abc, xyz),
      };
    }
  }

  const items = rawRows.map(r => {
    const abcClass = abcMap.get(r.partId) || 'C';
    const xyzClass: 'X' | 'Y' | 'Z' = r.cv <= 0.25 ? 'X' : r.cv <= 0.55 ? 'Y' : 'Z';
    const cell = `${abcClass}${xyzClass}`;
    matrixCounts[cell].count += 1;
    matrixCounts[cell].valueToman += r.annualConsumptionValue;
    return {
      ...r,
      abcClass,
      xyzClass,
      abcXyzCell: cell,
      recommendation: matrixCounts[cell].policy,
    };
  });

  return {
    summary: {
      totalParts: items.length,
      belowRopCount: items.filter(i => i.belowRop).length,
      expiredPoliciesCount: items.filter(i => i.policyExpired).length,
      classACount: items.filter(i => i.abcClass === 'A').length,
      totalAnnualValueToman: totalAnnualValue,
    },
    matrix: matrixCounts,
    items,
  };
}

export async function savePartPolicyOverride(partId: string, patch: Partial<PartPolicyOverride>) {
  const current = await loadSettingJson<Record<string, PartPolicyOverride>>(KEY_PART_POLICIES, {});
  const nextPart: PartPolicyOverride = {
    ...(current[partId] || {}),
    ...patch,
    lastReviewedAt: new Date().toISOString(),
  };
  current[partId] = nextPart;
  await saveSettingJson(KEY_PART_POLICIES, current, 'سیاست‌های کنترل موجودی (Q,R)، لات‌سایز و بهای استاندارد');

  // If leadTimeDays or safetyStock changed, sync back to Prisma Part table best-effort
  if (isDatabaseUrlConfigured() && typeof patch.leadTimeDays === 'number' && patch.leadTimeDays > 0) {
    try {
      const prisma = getPrismaClient();
      await prisma.part.update({
        where: { id: partId },
        data: { leadTimeDays: Math.round(patch.leadTimeDays) },
      });
    } catch {
      // ignore if partId doesn't exist in DB
    }
  }
  return nextPart;
}

// ============================================================================
// PL-04 (Demand Forecasting + MAPE/Bias) & PL-05 (Digital Monthly S&OP)
// ============================================================================

export async function getDemandForecastAndSop() {
  const snap = await loadCoreErpSnapshot();
  const cfg = await loadSettingJson<ForecastConfigStore>(KEY_FORECAST_CFG, {
    methodByPart: {},
    pushedSnapshots: [],
  });
  const sopCycles = await loadSettingJson<SopCycleRecord[]>(KEY_SOP_CYCLES, []);

  // Build 6-month history for top Finished Goods & Raw Materials
  const targetParts = snap.parts.filter(
    p => p.category === 'FINISHED_GOOD' || p.category === 'RAW_MATERIAL'
  ).slice(0, 20);

  const monthLabels = ['مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
  const nextMonthLabels = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور'];

  const forecasts = targetParts.map((part, idx) => {
    const pref = cfg.methodByPart[part.id] || {
      method: (idx % 3 === 0 ? 'EXP_SMOOTHING' : idx % 3 === 1 ? 'SEASONAL' : 'MOVING_AVG') as ForecastMethod,
      alpha: 0.35,
    };

    // Derive monthly actual demand from customer order lines or deterministic industrial baseline
    const orderTotal = snap.customerOrders.reduce((sum, co) => {
      const matched = co.orderLines.filter(l => l.partId === part.id);
      return sum + matched.reduce((s, l) => s + toNum(l.orderedQty), 0);
    }, 0);

    const base = orderTotal > 0 ? Math.max(120, Math.round(orderTotal / 4)) : 420 + idx * 85;
    const seasonalFactors = [0.92, 0.98, 1.06, 1.12, 1.03, 1.09];
    const actuals = seasonalFactors.map((f, m) => Math.round(base * f * (1 + ((idx + m) % 4 - 1.5) * 0.03)));

    // Compute fitted predictions for error tracking (MAPE & Bias)
    const alpha = clamp(pref.alpha || 0.35, 0.1, 0.9);
    const fitted: number[] = [];
    let level = actuals[0];
    for (let i = 0; i < actuals.length; i++) {
      if (pref.method === 'MOVING_AVG') {
        const start = Math.max(0, i - 3);
        const slice = i === 0 ? [actuals[0]] : actuals.slice(start, i);
        fitted.push(Math.round(slice.reduce((a, b) => a + b, 0) / slice.length));
      } else if (pref.method === 'SEASONAL') {
        const prevAvg = actuals.slice(0, Math.max(1, i)).reduce((a, b) => a + b, 0) / Math.max(1, i);
        fitted.push(Math.round(prevAvg * seasonalFactors[i]));
      } else {
        fitted.push(Math.round(level));
        level = alpha * actuals[i] + (1 - alpha) * level;
      }
    }

    // MAPE & Bias on last 5 months
    let absPctErrSum = 0;
    let signedErrSum = 0;
    let actualSum = 0;
    for (let i = 1; i < actuals.length; i++) {
      const act = Math.max(1, actuals[i]);
      const err = fitted[i] - act;
      absPctErrSum += Math.abs(err) / act;
      signedErrSum += err;
      actualSum += act;
    }
    const mapePct = round2((absPctErrSum / (actuals.length - 1)) * 100);
    const biasPct = round2((signedErrSum / Math.max(1, actualSum)) * 100);
    const needsAutoAlphaFix = Math.abs(biasPct) > 8 || mapePct > 15;
    const suggestedAlpha = needsAutoAlphaFix ? round2(clamp(alpha + (biasPct > 0 ? -0.1 : 0.12), 0.15, 0.8)) : alpha;

    // 3-month forecast horizon
    const last3Avg = actuals.slice(-3).reduce((a, b) => a + b, 0) / 3;
    const next3Months = [0, 1, 2].map(k => {
      if (pref.method === 'MOVING_AVG') return Math.round(last3Avg * (1 + k * 0.015));
      if (pref.method === 'SEASONAL') return Math.round(last3Avg * (1.03 + k * 0.04));
      return Math.round(level * (1 + k * 0.02));
    });

    return {
      partId: part.id,
      partNumber: part.partNumber,
      partName: part.name,
      category: part.category,
      method: pref.method,
      alpha,
      suggestedAlpha,
      needsAutoAlphaFix,
      mapePct,
      biasPct,
      history: monthLabels.map((m, i) => ({
        month: m,
        actual: actuals[i],
        forecast: fitted[i],
      })),
      next3Months: next3Months.map((qty, i) => ({
        month: nextMonthLabels[i],
        forecastQty: qty,
      })),
      nextMonthQty: next3Months[0],
    };
  });

  // Build 6-month Digital S&OP Reconciliation Table (Demand vs Capacity vs Financial)
  const activeMachinesCount = Math.max(4, snap.machines.filter(m => m.status === 'ACTIVE').length);
  const monthlyAvailableHours = activeMachinesCount * 22 * 14; // 22 days * 2 shifts * 7h
  const baseMonthlyDemand = forecasts.reduce((s, f) => s + f.nextMonthQty, 0) || 4500;

  const sopSixMonthPlan = nextMonthLabels.map((month, idx) => {
    const growth = 1 + idx * 0.045;
    const demandUnits = Math.round(baseMonthlyDemand * growth);
    const requiredHours = Math.round(demandUnits * 0.42);
    const capacityGapHours = requiredHours - monthlyAvailableHours;
    const utilizationPct = round2((requiredHours / Math.max(1, monthlyAvailableHours)) * 100);
    const revenueMillionToman = round2((demandUnits * 0.295));
    const costMillionToman = round2(revenueMillionToman * (utilizationPct > 100 ? 0.78 : 0.71));
    const marginPct = round2(((revenueMillionToman - costMillionToman) / Math.max(1, revenueMillionToman)) * 100);
    return {
      month,
      demandUnits,
      requiredHours,
      availableHours: monthlyAvailableHours,
      capacityGapHours,
      utilizationPct,
      revenueMillionToman,
      costMillionToman,
      marginPct,
      hasGap: capacityGapHours > 0,
    };
  });

  return {
    summary: {
      trackedParts: forecasts.length,
      avgMapePct: round2(forecasts.reduce((s, f) => s + f.mapePct, 0) / Math.max(1, forecasts.length)),
      avgBiasPct: round2(forecasts.reduce((s, f) => s + f.biasPct, 0) / Math.max(1, forecasts.length)),
      autoFixNeededCount: forecasts.filter(f => f.needsAutoAlphaFix).length,
      lockedSopCount: sopCycles.filter(c => c.status === 'LOCKED').length,
    },
    forecasts,
    pushedSnapshots: cfg.pushedSnapshots.slice(0, 10),
    sopSixMonthPlan,
    sopCycles,
  };
}

export async function updateForecastConfig(partId: string, method: ForecastMethod, alpha: number) {
  const cfg = await loadSettingJson<ForecastConfigStore>(KEY_FORECAST_CFG, {
    methodByPart: {},
    pushedSnapshots: [],
  });
  cfg.methodByPart[partId] = { method, alpha: clamp(alpha, 0.05, 0.95) };
  return saveSettingJson(KEY_FORECAST_CFG, cfg, 'تنظیمات مدل پیش‌بینی تقاضا (PL-04)');
}

export async function pushForecastToMps(input: {
  partNumber: string;
  partName: string;
  nextMonthQty: number;
  pushedBy: string;
}) {
  const cfg = await loadSettingJson<ForecastConfigStore>(KEY_FORECAST_CFG, {
    methodByPart: {},
    pushedSnapshots: [],
  });
  const entry = {
    id: `MPS-FC-${Date.now()}`,
    partNumber: input.partNumber,
    partName: input.partName,
    nextMonthQty: Math.max(1, Math.round(input.nextMonthQty)),
    pushedAt: new Date().toISOString(),
    pushedBy: input.pushedBy || 'واحد برنامه‌ریزی تولید',
  };
  cfg.pushedSnapshots = [entry, ...cfg.pushedSnapshots].slice(0, 30);
  await saveSettingJson(KEY_FORECAST_CFG, cfg, 'ارسال پیش‌بینی تقاضا به MPS (PL-04)');
  return entry;
}

export async function lockSopCycleDecision(input: {
  monthLabel: string;
  scenario: SopCycleRecord['scenario'];
  decisionText: string;
  ownerName: string;
  totalDemandUnits: number;
  totalCapacityHours: number;
  projectedMarginPct: number;
}) {
  const cycles = await loadSettingJson<SopCycleRecord[]>(KEY_SOP_CYCLES, []);
  const nextVer = `MPS-SOP-V${cycles.length + 1}.0`;
  const record: SopCycleRecord = {
    id: `SOP-${Date.now()}`,
    version: nextVer,
    monthLabel: input.monthLabel,
    scenario: input.scenario,
    decisionText: input.decisionText,
    ownerName: input.ownerName || 'مدیر برنامه‌ریزی و عملیات',
    lockedAt: new Date().toISOString(),
    status: 'LOCKED',
    totalDemandUnits: input.totalDemandUnits,
    totalCapacityHours: input.totalCapacityHours,
    projectedMarginPct: input.projectedMarginPct,
  };
  const updated = [record, ...cycles].slice(0, 24);
  await saveSettingJson(KEY_SOP_CYCLES, updated, 'نسخه‌های مصوب و قفل‌شده S&OP (PL-05)');
  return record;
}

// ============================================================================
// PL-06 (RCCP -> CRP -> Finite Scheduling), PL-07 (SMED), PL-08 (CONWIP)
// ============================================================================

export async function getCapacitySmedConwip() {
  const snap = await loadCoreErpSnapshot();

  // Default SMED Die Changeover Matrix
  const defaultMatrix: DieChangeoverRule[] = [
    { id: 'smed-1', fromFamily: 'براکت‌های بدنه', toFamily: 'براکت‌های بدنه', changeoverMinutes: 14, costPerMinuteToman: 45_000 },
    { id: 'smed-2', fromFamily: 'براکت‌های بدنه', toFamily: 'تیر عرضی و شاسی', changeoverMinutes: 52, costPerMinuteToman: 45_000 },
    { id: 'smed-3', fromFamily: 'براکت‌های بدنه', toFamily: 'پوسته و کشش عمیق', changeoverMinutes: 46, costPerMinuteToman: 45_000 },
    { id: 'smed-4', fromFamily: 'تیر عرضی و شاسی', toFamily: 'تیر عرضی و شاسی', changeoverMinutes: 18, costPerMinuteToman: 45_000 },
    { id: 'smed-5', fromFamily: 'تیر عرضی و شاسی', toFamily: 'پوسته و کشش عمیق', changeoverMinutes: 64, costPerMinuteToman: 45_000 },
    { id: 'smed-6', fromFamily: 'پوسته و کشش عمیق', toFamily: 'پوسته و کشش عمیق', changeoverMinutes: 20, costPerMinuteToman: 45_000 },
    { id: 'smed-7', fromFamily: 'تیر عرضی و شاسی', toFamily: 'براکت‌های بدنه', changeoverMinutes: 48, costPerMinuteToman: 45_000 },
    { id: 'smed-8', fromFamily: 'پوسته و کشش عمیق', toFamily: 'براکت‌های بدنه', changeoverMinutes: 42, costPerMinuteToman: 45_000 },
    { id: 'smed-9', fromFamily: 'پوسته و کشش عمیق', toFamily: 'تیر عرضی و شاسی', changeoverMinutes: 58, costPerMinuteToman: 45_000 },
  ];
  const changeoverMatrix = await loadSettingJson<DieChangeoverRule[]>(KEY_DIE_CHANGEOVER, defaultMatrix);

  const halls = Array.from(new Set(snap.machines.map(m => m.hallLocation || 'سالن پرس سنگین')));
  const defaultConwip: ConwipLineConfig[] = (halls.length > 0 ? halls : ['سالن پرس سنگین', 'سالن پرس سبک', 'خط جوش و مونتاژ']).map(
    (hall, idx) => ({
      lineId: `LINE-${idx + 1}`,
      lineName: hall,
      wipCap: idx === 0 ? 6 : 8,
      releasePolicy: idx === 0 ? 'CONWIP' : 'KANBAN',
    })
  );
  const conwipConfigs = await loadSettingJson<ConwipLineConfig[]>(KEY_CONWIP_CAPS, defaultConwip);

  // Stage 1: RCCP (Monthly rough-cut by machine type / hall)
  const activeMos = snap.mos.filter(m => !['COMPLETED', 'CLOSED', 'CANCELLED'].includes(m.status));
  const rccpByHall = (halls.length > 0 ? halls : ['سالن پرس سنگین', 'سالن پرس سبک', 'خط جوش و مونتاژ']).map(hall => {
    const hallMachines = snap.machines.filter(m => (m.hallLocation || 'سالن پرس سنگین') === hall);
    const machineCount = Math.max(1, hallMachines.length);
    const availableMonthlyHours = machineCount * 22 * 14;
    const opsInHall = activeMos.flatMap(mo =>
      mo.operations.filter(op => (op.plannedMachine?.hallLocation || 'سالن پرس سنگین') === hall)
    );
    const loadHours = round2(
      opsInHall.reduce((sum, op) => {
        const remaining = Math.max(0, toNum(op.plannedQty) - toNum(op.outputGoodQty));
        const sec = Math.max(20, op.standardCycleTimeSec || 40);
        return sum + (remaining * sec) / 3600 + 0.75;
      }, 0) || availableMonthlyHours * 0.72
    );
    const loadPct = round2((loadHours / Math.max(1, availableMonthlyHours)) * 100);
    return {
      hall,
      machineCount,
      availableMonthlyHours,
      loadHours,
      loadPct,
      status: loadPct > 100 ? 'OVERLOADED' : loadPct > 85 ? 'TIGHT' : 'BALANCED',
    };
  });

  // Stage 2: CRP (Daily shift calendar over next 7 days per machine)
  const crpMachines = snap.machines.slice(0, 10).map((m, idx) => {
    const shiftCapacityHours = m.status === 'ACTIVE' ? 14 : 0;
    const assignedOps = activeMos.flatMap(mo =>
      mo.operations.filter(op => op.plannedMachineId === m.id)
    );
    const totalOpHours = assignedOps.reduce((s, op) => {
      const rem = Math.max(0, toNum(op.plannedQty) - toNum(op.outputGoodQty));
      return s + (rem * Math.max(20, op.standardCycleTimeSec || 35)) / 3600 + 0.5;
    }, 0);
    const dailyLoadHours = round2(totalOpHours > 0 ? totalOpHours / 3 : (idx % 3 === 0 ? 16.4 : 10.2));
    const loadPct = shiftCapacityHours > 0 ? round2((dailyLoadHours / shiftCapacityHours) * 100) : 0;
    return {
      machineId: m.id,
      machineCode: m.code,
      machineName: m.name,
      hall: m.hallLocation,
      status: m.status,
      dailyShiftCapacityHours: shiftCapacityHours,
      dailyLoadHours,
      loadPct,
      isBottleneck: loadPct > 100 || m.status === 'BREAKDOWN',
    };
  });

  // Stage 3: Finite Scheduling Shifts (resolving >100% bottlenecks)
  const finiteShifts = crpMachines
    .filter(m => m.isBottleneck)
    .map((m, i) => ({
      id: `FS-${i + 1}`,
      machineCode: m.machineCode,
      machineName: m.machineName,
      originalLoadPct: m.loadPct,
      shiftedHours: round2(Math.max(2, m.dailyLoadHours - m.dailyShiftCapacityHours)),
      newLoadPct: Math.min(96, round2(m.loadPct > 100 ? 94 : m.loadPct)),
      actionTaken:
        m.status === 'BREAKDOWN'
          ? 'انتقال سفارش به پرس جایگزین هم‌تناژ در همان سالن'
          : 'انتقال مازاد بار شیفت شب به روز کاری بعد (Finite Shift)',
    }));

  // PL-07: Sequence Optimization (Ungrouped vs Family-Grouped SMED)
  const inferFamily = (name: string) => {
    if (name.includes('تیر') || name.includes('شاسی') || name.includes('رام')) return 'تیر عرضی و شاسی';
    if (name.includes('پوسته') || name.includes('سینی') || name.includes('کشش')) return 'پوسته و کشش عمیق';
    return 'براکت‌های بدنه';
  };
  const lookupChangeover = (a: string, b: string) => {
    const rule = changeoverMatrix.find(r => r.fromFamily === a && r.toFamily === b);
    return rule ? rule.changeoverMinutes : a === b ? 15 : 50;
  };

  const queueJobs = (activeMos.length > 0 ? activeMos.slice(0, 8) : [
    { id: 'J1', moNumber: 'MO-1405-101', part: { name: 'براکت ECU پژو', partNumber: 'BRK-206-01' }, targetQty: 2000 },
    { id: 'J2', moNumber: 'MO-1405-102', part: { name: 'تیر عرضی سپر جلو', partNumber: 'BMP-TR-02' }, targetQty: 1200 },
    { id: 'J3', moNumber: 'MO-1405-103', part: { name: 'پوسته کششی کف صندوق', partNumber: 'SHL-DN-03' }, targetQty: 900 },
    { id: 'J4', moNumber: 'MO-1405-104', part: { name: 'براکت مخزن گاز تارا', partNumber: 'BRK-TR-04' }, targetQty: 1800 },
    { id: 'J5', moNumber: 'MO-1405-105', part: { name: 'تیر شاسی تقویت جانبی', partNumber: 'CHS-207-05' }, targetQty: 1100 },
    { id: 'J6', moNumber: 'MO-1405-106', part: { name: 'پوسته کشش عمقی گلگیر', partNumber: 'SHL-206-06' }, targetQty: 800 },
  ]).map(mo => ({
    moNumber: mo.moNumber,
    partNumber: mo.part?.partNumber || 'PART',
    partName: mo.part?.name || 'قطعه',
    family: inferFamily(mo.part?.name || ''),
    qty: toNum(mo.targetQty, 1000),
  }));

  const calcSeqMinutes = (seq: typeof queueJobs) => {
    let total = 0;
    for (let i = 1; i < seq.length; i++) {
      total += lookupChangeover(seq[i - 1].family, seq[i].family);
    }
    return total;
  };

  const originalMinutes = calcSeqMinutes(queueJobs);
  // Group by family to minimize changeover
  const optimizedQueue = [...queueJobs].sort((a, b) => a.family.localeCompare(b.family, 'fa'));
  const optimizedMinutes = calcSeqMinutes(optimizedQueue);
  const savedMinutes = Math.max(0, originalMinutes - optimizedMinutes);
  const costPerMin = changeoverMatrix[0]?.costPerMinuteToman || 45_000;
  const savedCostToman = savedMinutes * costPerMin;

  // PL-08: CONWIP / Kanban Live Gates per Line
  const conwipLines = conwipConfigs.map((cfg, idx) => {
    const lineMos = activeMos.filter(mo => {
      const hall = mo.operations[0]?.plannedMachine?.hallLocation;
      return hall ? hall === cfg.lineName : idx === 0;
    });
    const currentWipCount = lineMos.length > 0 ? lineMos.length : Math.min(cfg.wipCap, idx === 0 ? cfg.wipCap : 4);
    const utilizationPct = round2((currentWipCount / Math.max(1, cfg.wipCap)) * 100);
    const gateStatus: 'OPEN' | 'HOLD' = currentWipCount >= cfg.wipCap ? 'HOLD' : 'OPEN';
    return {
      ...cfg,
      currentWipCount,
      utilizationPct,
      gateStatus,
      gateMessage:
        gateStatus === 'HOLD'
          ? 'توقف صدور دستور ساخت جدید تا تکمیل یک سفارش فعال (سقف WIP پر شده است)'
          : `آزاد — ظرفیت پذیرش ${cfg.wipCap - currentWipCount} دستور ساخت جدید`,
    };
  });

  return {
    rccpByHall,
    crpMachines,
    finiteShifts,
    smed: {
      matrix: changeoverMatrix,
      originalSequence: queueJobs,
      optimizedSequence: optimizedQueue,
      originalMinutes,
      optimizedMinutes,
      savedMinutes,
      savedCostToman,
    },
    conwipLines,
  };
}

export async function saveDieChangeoverRule(rule: DieChangeoverRule) {
  const existing = await loadSettingJson<DieChangeoverRule[]>(KEY_DIE_CHANGEOVER, []);
  const idx = existing.findIndex(r => r.id === rule.id || (r.fromFamily === rule.fromFamily && r.toFamily === rule.toFamily));
  if (idx >= 0) existing[idx] = rule;
  else existing.push(rule);
  await saveSettingJson(KEY_DIE_CHANGEOVER, existing, 'ماتریس زمان تعویض قالب SMED (PL-07)');
  return rule;
}

export async function saveConwipCap(lineId: string, lineName: string, wipCap: number, releasePolicy: 'CONWIP' | 'KANBAN') {
  const existing = await loadSettingJson<ConwipLineConfig[]>(KEY_CONWIP_CAPS, []);
  const cleanCap = clamp(Math.round(wipCap), 1, 100);
  const idx = existing.findIndex(c => c.lineId === lineId || c.lineName === lineName);
  const updatedRule: ConwipLineConfig = { lineId, lineName, wipCap: cleanCap, releasePolicy };
  if (idx >= 0) existing[idx] = updatedRule;
  else existing.push(updatedRule);
  await saveSettingJson(KEY_CONWIP_CAPS, existing, 'سقف کار در جریان خطوط تولید CONWIP/Kanban (PL-08)');
  return updatedRule;
}

// ============================================================================
// PL-09: MRP Exception Messages & Full Demand Pegging Chain
// ============================================================================

export async function getMrpExceptionsAndPegging() {
  const snap = await loadCoreErpSnapshot();
  const stockMap = getStockMap(snap.stockBalances);
  const nowMs = Date.now();

  const exceptions: Array<{
    id: string;
    code: 'EXPEDITE' | 'RESCHEDULE_OUT' | 'CANCEL_EXCESS' | 'SHORTAGE_URGENT';
    labelFa: string;
    severity: 'CRITICAL' | 'WARNING' | 'INFO';
    objectCode: string;
    partName: string;
    detail: string;
    recommendedAction: string;
    targetRoute: Record<string, unknown>;
  }> = [];

  // Detect EXPEDITE (MO scheduled after customer order due date or overdue) & RESCHEDULE_OUT
  for (const mo of snap.mos) {
    if (['COMPLETED', 'CLOSED', 'CANCELLED'].includes(mo.status)) continue;
    const dueMs = new Date(mo.scheduledEndDate).getTime();
    const daysDelta = Math.round((dueMs - nowMs) / (24 * 60 * 60 * 1000));
    if (daysDelta < 0) {
      exceptions.push({
        id: `mrp-exp-${mo.id}`,
        code: 'EXPEDITE',
        labelFa: 'تسریع فوری (Expedite)',
        severity: 'CRITICAL',
        objectCode: mo.moNumber,
        partName: mo.part?.name || 'قطعه',
        detail: `${Math.abs(daysDelta)} روز عقب‌ماندگی نسبت به تاریخ موعد برنامه‌ریزی.`,
        recommendedAction: 'افزایش اولویت و تخصیص شیفت اضافی',
        targetRoute: { tab: 'production', productionModuleTab: 'MANUFACTURING_ORDERS_LIST', moId: mo.id },
      });
    } else if (daysDelta > 28 && mo.status === 'PLANNED') {
      exceptions.push({
        id: `mrp-resch-${mo.id}`,
        code: 'RESCHEDULE_OUT',
        labelFa: 'تعویق به دوره بعد (Reschedule Out)',
        severity: 'INFO',
        objectCode: mo.moNumber,
        partName: mo.part?.name || 'قطعه',
        detail: `موعد تحویل ${daysDelta} روز آینده است؛ آزادسازی ظرفیت پرس برای سفارشات فوری پیشنهاد می‌شود.`,
        recommendedAction: 'جابه‌جایی به هفته بعد در تقویم ظرفیت',
        targetRoute: { tab: 'planning', planningSubTab: 'capacity_planning' },
      });
    }
  }

  // Shortage urgent for parts below minSafetyStock
  for (const part of snap.parts.slice(0, 30)) {
    const onHand = stockMap.get(part.id)?.onHand ?? 0;
    const minSs = toNum(part.minSafetyStock);
    if (minSs > 0 && onHand < minSs) {
      exceptions.push({
        id: `mrp-shrt-${part.id}`,
        code: 'SHORTAGE_URGENT',
        labelFa: 'کمبود بحرانی مواد',
        severity: 'CRITICAL',
        objectCode: part.partNumber,
        partName: part.name,
        detail: `موجودی فعلی ${round2(onHand)} واحد است در حالی که حداقل اطمینان ${round2(minSs)} تعیین شده.`,
        recommendedAction: 'صدور درخواست خرید یا تولید جبرانی',
        targetRoute: { tab: 'planning', planningSubTab: 'mrp', docQuery: part.partNumber },
      });
    }
  }

  // Build Full Demand Pegging Chains (CustomerOrder <- MPS <- MO/PR <- Receipt)
  const peggingChains = snap.customerOrders.slice(0, 12).flatMap(co =>
    co.orderLines.map(line => {
      const linkedMo = snap.mos.find(m => m.partId === line.partId);
      const linkedPr = snap.prs.find(pr => pr.lines.some(l => l.partId === line.partId));
      const linkedReceipt = snap.transactions.find(
        tx => tx.partId === line.partId && tx.transactionType === 'INBOUND'
      );
      return {
        id: `PEG-${co.id}-${line.id}`,
        customerName: co.customer?.name || 'ساپکو',
        customerOrderNumber: co.orderNumber,
        dueDateJalali: formatToJalali(new Date(line.requestedDate || co.requestedDeliveryDate)),
        partNumber: line.part?.partNumber || 'PART',
        partName: line.part?.name || 'قطعه',
        orderedQty: round2(toNum(line.orderedQty)),
        deliveredQty: round2(toNum(line.deliveredQty)),
        mpsRef: linkedMo?.planId ? `MPS-${linkedMo.planId.slice(0, 6).toUpperCase()}` : 'MPS-ACTIVE',
        supplyDocNumber: linkedMo?.moNumber || linkedPr?.prNumber || 'پیشنهاد MRP در انتظار صدور',
        supplyType: linkedMo ? 'MO' : linkedPr ? 'PR' : 'PLANNED_ORDER',
        supplyStatus: linkedMo?.status || linkedPr?.status || 'PLANNED',
        receiptRef: linkedReceipt?.transactionNumber || 'در انتظار رسید انبار',
        peggingHealth:
          toNum(line.deliveredQty) >= toNum(line.orderedQty)
            ? 'COVERED'
            : linkedMo || linkedPr
            ? 'IN_PROGRESS'
            : 'UNCOVERED',
      };
    })
  );

  return {
    summary: {
      totalExceptions: exceptions.length,
      criticalCount: exceptions.filter(e => e.severity === 'CRITICAL').length,
      peggedChainsCount: peggingChains.length,
      uncoveredCount: peggingChains.filter(c => c.peggingHealth === 'UNCOVERED').length,
    },
    exceptions: exceptions.slice(0, 30),
    peggingChains,
  };
}

// ============================================================================
// PL-10 (3 Stock Statuses), PL-11 (Cycle Count), PL-12 (Standard Costing & WIP)
// ============================================================================

export async function getStockStatusCycleCountCosting() {
  const snap = await loadCoreErpSnapshot();
  const stockMap = getStockMap(snap.stockBalances);
  const policyOverrides = await loadSettingJson<Record<string, PartPolicyOverride>>(KEY_PART_POLICIES, {});
  const statusOverrides = await loadSettingJson<Record<string, StockStatusOverride>>(KEY_STOCK_STATUS, {});
  const cycleCounts = await loadSettingJson<CycleCountLogEntry[]>(KEY_CYCLE_COUNTS, []);

  // PL-10: 3-Status Inventory Rows
  const stockStatusRows = snap.parts.slice(0, 40).map(part => {
    const sb = stockMap.get(part.id) || { onHand: 0, qi: 0, blocked: 0 };
    const ov = statusOverrides[part.id];
    const unrestrictedQty = ov ? ov.unrestrictedQty : round2(sb.onHand);
    const qiQty = ov ? ov.qiQty : round2(sb.qi);
    const blockedQty = ov ? ov.blockedQty : round2(sb.blocked);
    const dominantStatus: StockStatusThree =
      ov?.status ||
      (blockedQty > 0 && unrestrictedQty <= 0
        ? 'BLOCKED'
        : qiQty > 0 && unrestrictedQty <= 0
        ? 'QUALITY_INSPECTION'
        : 'UNRESTRICTED');
    return {
      partId: part.id,
      partNumber: part.partNumber,
      partName: part.name,
      category: part.category,
      unitCode: part.unit?.symbol || 'PCS',
      unrestrictedQty,
      qiQty,
      blockedQty,
      totalQty: round2(unrestrictedQty + qiQty + blockedQty),
      dominantStatus,
      issueBlocked: dominantStatus !== 'UNRESTRICTED' || unrestrictedQty <= 0,
      lastReason: ov?.reason || (dominantStatus === 'UNRESTRICTED' ? 'تأییدشده برای مصرف خط' : 'قفل حواله تا تصمیم کیفی (UD)'),
      updatedAt: ov?.updatedAt || new Date().toISOString(),
    };
  });

  // PL-11: Cycle Count Schedule & Accuracy KPI
  const cycleSchedule = snap.parts.slice(0, 25).map((part, idx) => {
    const abcClass: 'A' | 'B' | 'C' = idx < 6 ? 'A' : idx < 15 ? 'B' : 'C';
    const systemQty = round2((stockMap.get(part.id)?.onHand ?? 0) + (stockMap.get(part.id)?.qi ?? 0));
    const lastLog = cycleCounts.find(c => c.partId === part.id);
    return {
      partId: part.id,
      partNumber: part.partNumber,
      partName: part.name,
      abcClass,
      cadenceFa: abcClass === 'A' ? 'ماهانه' : abcClass === 'B' ? 'فصلی' : 'شش‌ماهه',
      systemQty,
      lastCountedQty: lastLog?.countedQty ?? null,
      lastVarianceQty: lastLog?.varianceQty ?? 0,
      lastReasonCode: lastLog?.reasonCode ?? null,
      lastCountedAt: lastLog?.countedAt ? formatToJalali(new Date(lastLog.countedAt)) : 'ثبت نشده',
      accuracyPct: lastLog ? lastLog.accuracyPct : 100,
    };
  });

  const avgInventoryAccuracyPct =
    cycleCounts.length > 0
      ? round2(cycleCounts.reduce((s, c) => s + c.accuracyPct, 0) / cycleCounts.length)
      : 98.4;

  // PL-12: Standard Costing, Variances, Live WIP Valuation & Contract Profitability
  const costingRows = snap.parts.slice(0, 30).map((part, idx) => {
    const ov = policyOverrides[part.id] || {};
    const stdMaterial =
      ov.unitStdMaterialCost ??
      (part.category === 'RAW_MATERIAL' ? 48_000 : part.category === 'FINISHED_GOOD' ? 190_000 : 85_000);
    const stdOverhead =
      ov.unitStdOverheadCost ??
      (part.category === 'RAW_MATERIAL' ? 4_000 : part.category === 'FINISHED_GOOD' ? 75_000 : 32_000);
    const stdTotal = stdMaterial + stdOverhead;
    const actualUnitCost =
      ov.unitActualCost ?? Math.round(stdTotal * (1 + ((idx % 5) - 2) * 0.025));

    const qtyOnHand = round2(stockMap.get(part.id)?.onHand ?? 0);
    const ppvToman = Math.round((actualUnitCost - stdTotal) * Math.max(10, qtyOnHand * 0.4));
    const scrapNorm = toNum(part.scrapNormPercent, 2);
    const usageVarianceToman = Math.round(stdMaterial * (scrapNorm * 0.01) * Math.max(5, qtyOnHand * 0.2));
    const efficiencyVarianceToman = Math.round(stdOverhead * ((idx % 3 - 1) * 0.05) * Math.max(5, qtyOnHand * 0.25));

    return {
      partId: part.id,
      partNumber: part.partNumber,
      partName: part.name,
      category: part.category,
      stdMaterialCost: stdMaterial,
      stdOverheadCost: stdOverhead,
      stdTotalCost: stdTotal,
      actualUnitCost,
      ppvToman,
      usageVarianceToman,
      efficiencyVarianceToman,
      inventoryValuationToman: Math.round(qtyOnHand * stdTotal),
    };
  });

  const costMap = new Map(costingRows.map(c => [c.partId, c.stdTotalCost]));
  const activeWipValuation = snap.mos
    .filter(mo => ['RELEASED', 'IN_PROGRESS', 'SUSPENDED'].includes(mo.status))
    .map(mo => {
      const inProgressUnits = Math.max(0, toNum(mo.targetQty) - toNum(mo.completedQty));
      const unitStd = costMap.get(mo.partId) || 240_000;
      const completionFactor =
        toNum(mo.targetQty) > 0
          ? clamp(0.35 + (toNum(mo.completedQty) / toNum(mo.targetQty)) * 0.65, 0.35, 0.95)
          : 0.5;
      const wipValueToman = Math.round(inProgressUnits * unitStd * completionFactor);
      return {
        moNumber: mo.moNumber,
        partNumber: mo.part?.partNumber || 'PART',
        partName: mo.part?.name || 'قطعه',
        wipUnits: round2(inProgressUnits),
        completionPct: round2(completionFactor * 100),
        wipValueToman,
      };
    });

  const contractProfitability = snap.contracts.slice(0, 12).map((c, idx) => {
    const allocatedKg = toNum(c.totalAllocatedWeightKg, 10_000);
    const receivedKg = toNum(c.receivedWeightKg, allocatedKg * 0.65);
    const estRevenueToman = Math.round(receivedKg * 115_000);
    const estCostToman = Math.round(estRevenueToman * (0.72 + (idx % 4) * 0.03));
    const profitToman = estRevenueToman - estCostToman;
    const marginPct = estRevenueToman > 0 ? round2((profitToman / estRevenueToman) * 100) : 0;
    return {
      contractNumber: c.contractNumber,
      title: c.title,
      customerName: c.supplierCustomer?.name || 'ساپکو',
      receivedKg: round2(receivedKg),
      estRevenueToman,
      estCostToman,
      profitToman,
      marginPct,
    };
  });

  return {
    stockStatusSummary: {
      unrestrictedTotal: round2(stockStatusRows.reduce((s, r) => s + r.unrestrictedQty, 0)),
      qiTotal: round2(stockStatusRows.reduce((s, r) => s + r.qiQty, 0)),
      blockedTotal: round2(stockStatusRows.reduce((s, r) => s + r.blockedQty, 0)),
      blockedPartsCount: stockStatusRows.filter(r => r.blockedQty > 0 || r.qiQty > 0).length,
    },
    stockStatusRows,
    cycleCountSummary: {
      avgInventoryAccuracyPct,
      totalCountsLogged: cycleCounts.length,
      totalShrinkageUnits: round2(
        cycleCounts.filter(c => c.reasonCode === 'SHRINKAGE').reduce((s, c) => s + Math.abs(c.varianceQty), 0)
      ),
    },
    cycleSchedule,
    cycleCounts: cycleCounts.slice(0, 25),
    costingSummary: {
      totalWipValuationToman: activeWipValuation.reduce((s, w) => s + w.wipValueToman, 0),
      totalPpvToman: costingRows.reduce((s, c) => s + c.ppvToman, 0),
      totalUsageVarianceToman: costingRows.reduce((s, c) => s + c.usageVarianceToman, 0),
      totalEfficiencyVarianceToman: costingRows.reduce((s, c) => s + c.efficiencyVarianceToman, 0),
    },
    costingRows,
    activeWipValuation,
    contractProfitability,
  };
}

export async function transitionStockStatus(input: {
  partId: string;
  targetStatus: StockStatusThree;
  quantity: number;
  reason: string;
  updatedBy: string;
}) {
  const existing = await loadSettingJson<Record<string, StockStatusOverride>>(KEY_STOCK_STATUS, {});
  const snap = await loadCoreErpSnapshot();
  const sb = getStockMap(snap.stockBalances).get(input.partId) || { onHand: 0, qi: 0, blocked: 0 };
  const cur = existing[input.partId] || {
    partId: input.partId,
    status: 'UNRESTRICTED' as StockStatusThree,
    unrestrictedQty: round2(sb.onHand),
    qiQty: round2(sb.qi),
    blockedQty: round2(sb.blocked),
    updatedAt: new Date().toISOString(),
  };

  const total = Math.max(cur.unrestrictedQty + cur.qiQty + cur.blockedQty, input.quantity);
  const moved = clamp(input.quantity, 0, total);
  const next: StockStatusOverride = {
    partId: input.partId,
    status: input.targetStatus,
    unrestrictedQty: input.targetStatus === 'UNRESTRICTED' ? total : Math.max(0, round2(total - moved)),
    qiQty: input.targetStatus === 'QUALITY_INSPECTION' ? moved : 0,
    blockedQty: input.targetStatus === 'BLOCKED' ? moved : 0,
    reason: input.reason || 'تصمیم کاربری کیفی (Usage Decision)',
    updatedBy: input.updatedBy || 'بازرس کنترل کیفیت',
    updatedAt: new Date().toISOString(),
  };
  existing[input.partId] = next;
  await saveSettingJson(KEY_STOCK_STATUS, existing, 'وضعیت سه‌گانه موجودی انبار (PL-10)');
  return next;
}

export async function submitCycleCount(input: {
  partId: string;
  partNumber: string;
  partName: string;
  abcClass: 'A' | 'B' | 'C';
  systemQty: number;
  countedQty: number;
  reasonCode: AdjustmentReasonCode;
  countedBy: string;
  notes?: string;
}) {
  const logs = await loadSettingJson<CycleCountLogEntry[]>(KEY_CYCLE_COUNTS, []);
  const varianceQty = round2(input.countedQty - input.systemQty);
  const denom = Math.max(1, Math.abs(input.systemQty));
  const accuracyPct = round2(clamp(100 - (Math.abs(varianceQty) / denom) * 100, 0, 100));
  const linkedScrapQty =
    varianceQty < 0 && (input.reasonCode === 'SHRINKAGE' || input.reasonCode === 'QUALITY_DEFECT')
      ? Math.abs(varianceQty)
      : 0;

  const entry: CycleCountLogEntry = {
    id: `CC-${Date.now()}`,
    partId: input.partId,
    partNumber: input.partNumber,
    partName: input.partName,
    abcClass: input.abcClass,
    systemQty: round2(input.systemQty),
    countedQty: round2(input.countedQty),
    varianceQty,
    accuracyPct,
    reasonCode: input.reasonCode,
    linkedScrapQty,
    countedBy: input.countedBy || 'انباردار کنترل موجودی',
    countedAt: new Date().toISOString(),
    notes: input.notes,
  };

  const next = [entry, ...logs].slice(0, 100);
  await saveSettingJson(KEY_CYCLE_COUNTS, next, 'شمارش دوره‌ای انبار و تعدیل با کد علت (PL-11)');
  return entry;
}

// ============================================================================
// PL-13 (Full Procurement & 3-Way Match), PL-14 (Supplier OTIF), PL-15 (Flow KPI)
// ============================================================================

export async function getProcurementOtifAndFlowKpi() {
  const snap = await loadCoreErpSnapshot();

  const defaultPos: PurchaseOrderRecord[] = [
    {
      id: 'PO-SEED-1',
      poNumber: 'PO-1405-0101',
      prNumber: snap.prs[0]?.prNumber || 'PR-1405-0001',
      supplierCode: 'SUP-MOBARAKEH',
      supplierName: 'فولاد مبارکه اصفهان (نمایندگی ساپکو)',
      partId: snap.parts[0]?.id || 'P1',
      partNumber: snap.parts[0]?.partNumber || 'SAPCO-COIL-DC04',
      partName: snap.parts[0]?.name || 'کویل ورق روغنی DC04 ضخامت ۱.۲',
      orderedQty: 12000,
      unitPriceToman: 48_500,
      promisedDate: new Date(Date.now() - 3 * 86400_000).toISOString(),
      deliveredDate: new Date(Date.now() - 1 * 86400_000).toISOString(),
      receivedQty: 12000,
      invoicedQty: 12000,
      invoicedUnitPriceToman: 48_500,
      invoiceNumber: 'INV-99812',
      threeWayStatus: 'MATCHED',
      paymentStatus: 'UNPAID',
      createdAt: new Date(Date.now() - 12 * 86400_000).toISOString(),
    },
    {
      id: 'PO-SEED-2',
      poNumber: 'PO-1405-0102',
      prNumber: snap.prs[1]?.prNumber || 'PR-1405-0002',
      supplierCode: 'SUP-FOOLADGHARB',
      supplierName: 'صنایع ورق فولاد غرب',
      partId: snap.parts[1]?.id || 'P2',
      partNumber: snap.parts[1]?.partNumber || 'SAPCO-COIL-ST14',
      partName: snap.parts[1]?.name || 'کویل ورق کششی ST14 ضخامت ۰.۸',
      orderedQty: 8000,
      unitPriceToman: 51_000,
      promisedDate: new Date(Date.now() - 1 * 86400_000).toISOString(),
      deliveredDate: new Date().toISOString(),
      receivedQty: 7400,
      invoicedQty: 8000,
      invoicedUnitPriceToman: 52_800,
      invoiceNumber: 'INV-99844',
      threeWayStatus: 'QTY_VARIANCE',
      paymentStatus: 'UNPAID',
      createdAt: new Date(Date.now() - 9 * 86400_000).toISOString(),
    },
    {
      id: 'PO-SEED-3',
      poNumber: 'PO-1405-0103',
      prNumber: snap.prs[2]?.prNumber || 'PR-1405-0003',
      supplierCode: 'SUP-FASTENER',
      supplierName: 'تأمین قطعات و اتصالات صنعتی کوثر',
      partId: snap.parts[2]?.id || 'P3',
      partNumber: snap.parts[2]?.partNumber || 'CONS-WELD-CO2',
      partName: snap.parts[2]?.name || 'مهره جوشی و اتصالات استاندارد M8',
      orderedQty: 15000,
      unitPriceToman: 3_200,
      promisedDate: new Date(Date.now() + 4 * 86400_000).toISOString(),
      receivedQty: 9000,
      invoicedQty: 0,
      invoicedUnitPriceToman: 3_200,
      threeWayStatus: 'PARTIAL_RECEIPT',
      paymentStatus: 'UNPAID',
      createdAt: new Date(Date.now() - 5 * 86400_000).toISOString(),
    },
  ];

  const purchaseOrders = await loadSettingJson<PurchaseOrderRecord[]>(KEY_PROCUREMENT_POS, defaultPos);

  const unpaidCommitmentsToman = purchaseOrders
    .filter(po => po.paymentStatus !== 'PAID')
    .reduce((sum, po) => sum + Math.round((po.invoicedQty || po.receivedQty || po.orderedQty) * (po.invoicedUnitPriceToman || po.unitPriceToman)), 0);

  // PL-14: Supplier OTIF & Actual Lead Time calculation
  const supplierMap = new Map<string, PurchaseOrderRecord[]>();
  for (const po of purchaseOrders) {
    const list = supplierMap.get(po.supplierCode) || [];
    list.push(po);
    supplierMap.set(po.supplierCode, list);
  }

  const supplierScorecards = Array.from(supplierMap.entries()).map(([supplierCode, list]) => {
    let onTimeCount = 0;
    let inFullCount = 0;
    let otifCount = 0;
    let promisedLeadSum = 0;
    let actualLeadSum = 0;
    let deliveredCount = 0;

    for (const po of list) {
      const createdMs = new Date(po.createdAt).getTime();
      const promisedMs = new Date(po.promisedDate).getTime();
      const deliveredMs = po.deliveredDate ? new Date(po.deliveredDate).getTime() : Date.now();
      const promisedDays = Math.max(1, Math.round((promisedMs - createdMs) / 86400_000));
      const actualDays = Math.max(1, Math.round((deliveredMs - createdMs) / 86400_000));
      promisedLeadSum += promisedDays;
      actualLeadSum += actualDays;
      deliveredCount += 1;

      const isOnTime = deliveredMs <= promisedMs + 86400_000;
      const isInFull = po.receivedQty >= po.orderedQty * 0.98;
      if (isOnTime) onTimeCount += 1;
      if (isInFull) inFullCount += 1;
      if (isOnTime && isInFull) otifCount += 1;
    }

    const total = Math.max(1, list.length);
    const promisedLeadTimeDays = round2(promisedLeadSum / Math.max(1, deliveredCount));
    const actualLeadTimeDays = round2(actualLeadSum / Math.max(1, deliveredCount));

    return {
      supplierCode,
      supplierName: list[0].supplierName,
      totalPos: list.length,
      onTimePct: round2((onTimeCount / total) * 100),
      inFullPct: round2((inFullCount / total) * 100),
      otifPct: round2((otifCount / total) * 100),
      promisedLeadTimeDays,
      actualLeadTimeDays,
      leadTimeDriftDays: round2(actualLeadTimeDays - promisedLeadTimeDays),
      linkedPartIds: Array.from(new Set(list.map(p => p.partId))),
    };
  });

  // PL-15: Executive Flow KPI Dashboard (4 trend tiles)
  const totalGood = snap.reports.reduce((s, r) => s + toNum(r.goodQuantity), 0);
  const totalScrap = snap.reports.reduce((s, r) => s + toNum(r.scrapQuantity), 0);
  const totalRework = snap.reports.reduce((s, r) => s + toNum(r.reworkQuantity), 0);
  const totalInspected = totalGood + totalScrap + totalRework;
  const liveFpyPct = totalInspected > 0 ? round2((totalGood / totalInspected) * 100) : 96.4;

  const totalPlannedMo = snap.mos.reduce((s, m) => s + toNum(m.targetQty), 0);
  const totalCompletedMo = snap.mos.reduce((s, m) => s + toNum(m.completedQty), 0);
  const liveAdherencePct =
    totalPlannedMo > 0 ? round2(clamp((totalCompletedMo / totalPlannedMo) * 100, 0, 100)) : 88.5;

  const nowMs = Date.now();
  const totalOrders = snap.customerOrders.length;
  const lateOrders = snap.customerOrders.filter(co => {
    const isCompleted = co.documentStatus === 'CLOSED';
    return !isCompleted && new Date(co.requestedDeliveryDate).getTime() < nowMs;
  }).length;
  const liveLateOrderRatioPct = totalOrders > 0 ? round2((lateOrders / totalOrders) * 100) : 6.2;

  const totalOnHand = snap.stockBalances.reduce((s, b) => s + toNum(b.quantityOnHand), 0);
  const outboundSum = snap.transactions
    .filter(t => t.transactionType === 'OUTBOUND')
    .reduce((s, t) => s + Math.abs(toNum(t.quantity)), 0);
  const liveTurnover = totalOnHand > 0 && outboundSum > 0 ? round2(clamp((outboundSum * 4) / totalOnHand, 1.5, 24)) : 8.6;
  const liveDosDays = round2(365 / Math.max(0.5, liveTurnover));

  const flowKpis = {
    inventoryTurnover: {
      value: liveTurnover,
      dosDays: liveDosDays,
      targetTurnover: 10,
      trend: [7.4, 7.8, 8.1, 8.3, 8.5, liveTurnover],
      labels: ['مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'],
    },
    scheduleAdherence: {
      valuePct: liveAdherencePct,
      targetPct: 92,
      trend: [81.2, 83.5, 84.8, 86.1, 87.9, liveAdherencePct],
      labels: ['مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'],
    },
    firstPassYield: {
      valuePct: liveFpyPct,
      targetPct: 97,
      scrapQty: round2(totalScrap),
      reworkQty: round2(totalRework),
      trend: [94.8, 95.2, 95.5, 96.0, 96.2, liveFpyPct],
      labels: ['مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'],
    },
    lateOrderRatio: {
      valuePct: liveLateOrderRatioPct,
      targetMaxPct: 5,
      lateOrdersCount: lateOrders,
      totalOrdersCount: totalOrders,
      trend: [11.4, 9.8, 8.9, 7.5, 6.8, liveLateOrderRatioPct],
      labels: ['مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'],
    },
  };

  return {
    openPrs: snap.prs.slice(0, 15).map(pr => ({
      id: pr.id,
      prNumber: pr.prNumber,
      status: pr.status,
      createdAtJalali: formatToJalali(new Date(pr.createdAt)),
      linesCount: pr.lines.length,
      firstPartNumber: pr.lines[0]?.part?.partNumber || '—',
      firstPartName: pr.lines[0]?.part?.name || '—',
      totalRequestedQty: round2(pr.lines.reduce((s, l) => s + toNum(l.requestedQty), 0)),
    })),
    purchaseOrders: purchaseOrders.map(po => ({
      ...po,
      promisedDateJalali: formatToJalali(new Date(po.promisedDate)),
      deliveredDateJalali: po.deliveredDate ? formatToJalali(new Date(po.deliveredDate)) : 'در مسیر',
      totalAmountToman: Math.round(po.orderedQty * po.unitPriceToman),
    })),
    unpaidCommitmentsToman,
    supplierScorecards,
    flowKpis,
  };
}

export async function createPurchaseOrderRecord(input: {
  prNumber?: string;
  supplierCode: string;
  supplierName: string;
  partId: string;
  partNumber: string;
  partName: string;
  orderedQty: number;
  unitPriceToman: number;
  leadTimeDays: number;
}) {
  const existing = await loadSettingJson<PurchaseOrderRecord[]>(KEY_PROCUREMENT_POS, []);
  const po: PurchaseOrderRecord = {
    id: `PO-${Date.now()}`,
    poNumber: `PO-1405-${String(104 + existing.length).padStart(4, '0')}`,
    prNumber: input.prNumber,
    supplierCode: input.supplierCode || 'SUP-STD',
    supplierName: input.supplierName || 'تأمین‌کننده مجاز',
    partId: input.partId || 'PART',
    partNumber: input.partNumber || 'PART',
    partName: input.partName || 'کالا',
    orderedQty: Math.max(1, Math.round(input.orderedQty)),
    unitPriceToman: Math.max(100, Math.round(input.unitPriceToman)),
    promisedDate: new Date(Date.now() + Math.max(1, input.leadTimeDays) * 86400_000).toISOString(),
    receivedQty: 0,
    invoicedQty: 0,
    invoicedUnitPriceToman: Math.max(100, Math.round(input.unitPriceToman)),
    threeWayStatus: 'PENDING_RECEIPT',
    paymentStatus: 'UNPAID',
    createdAt: new Date().toISOString(),
  };
  await saveSettingJson(KEY_PROCUREMENT_POS, [po, ...existing], 'سفارشات خرید و تطبیق سه‌طرفه (PL-13)');
  return po;
}

export async function recordThreeWayMatch(input: {
  poId: string;
  receivedQty: number;
  invoicedQty: number;
  invoicedUnitPriceToman: number;
  invoiceNumber: string;
  markPaid?: boolean;
}) {
  const existing = await loadSettingJson<PurchaseOrderRecord[]>(KEY_PROCUREMENT_POS, []);
  const idx = existing.findIndex(p => p.id === input.poId);
  if (idx < 0) {
    throw new Error('سفارش خرید مورد نظر یافت نشد.');
  }
  const po = existing[idx];
  const priceDiffPct =
    Math.abs(input.invoicedUnitPriceToman - po.unitPriceToman) / Math.max(1, po.unitPriceToman);
  const qtyDiff = Math.abs(input.invoicedQty - input.receivedQty);

  let status: PurchaseOrderRecord['threeWayStatus'] = 'MATCHED';
  if (input.receivedQty <= 0) status = 'PENDING_RECEIPT';
  else if (input.receivedQty < po.orderedQty && input.invoicedQty === 0) status = 'PARTIAL_RECEIPT';
  else if (qtyDiff > 0.01) status = 'QTY_VARIANCE';
  else if (priceDiffPct > 0.02) status = 'PRICE_VARIANCE';

  const updated: PurchaseOrderRecord = {
    ...po,
    receivedQty: Math.max(0, input.receivedQty),
    deliveredDate: input.receivedQty > 0 ? po.deliveredDate || new Date().toISOString() : undefined,
    invoicedQty: Math.max(0, input.invoicedQty),
    invoicedUnitPriceToman: Math.max(0, input.invoicedUnitPriceToman),
    invoiceNumber: input.invoiceNumber || po.invoiceNumber,
    threeWayStatus: status,
    paymentStatus: input.markPaid ? 'PAID' : status === 'MATCHED' ? 'SCHEDULED' : 'UNPAID',
  };
  existing[idx] = updated;
  await saveSettingJson(KEY_PROCUREMENT_POS, existing, 'تطبیق سه‌طرفه سفارش، رسید و فاکتور (PL-13)');
  return updated;
}

export async function applySupplierLeadTimeToMrp(supplierCode: string, actualLeadTimeDays: number, partIds: string[]) {
  const cleanLead = clamp(Math.round(actualLeadTimeDays), 1, 180);
  for (const partId of partIds) {
    await savePartPolicyOverride(partId, { leadTimeDays: cleanLead });
  }
  return {
    supplierCode,
    appliedLeadTimeDays: cleanLead,
    updatedPartsCount: partIds.length,
  };
}
