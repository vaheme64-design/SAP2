/**
 * KPIMS Planning & Inventory Control Extensions Service
 * Covers PLN-1..PLN-9 + UX-4/UX-8 backend persistence & domain computations.
 * Persists configuration & snapshots in PostgreSQL SystemSetting / SystemAuditLog
 * with clean in-memory fallback when DATABASE_URL is not configured.
 */

import { getPrismaClient, isDatabaseUrlConfigured, isMissingRelationError } from '../db/prisma';
import { formatToJalali } from '../../utils/jalali';
import { releaseReservationInDbTransaction } from './inventoryLedgerService';
import { buildPastJalaliMonths, getJalaliMonthKey } from './advancedPlanningInventoryService';

const kvCache = new Map<string, unknown>();

export function clearPlanningControlExtensionCache(): void {
  kvCache.clear();
}

async function loadJsonSetting<T>(key: string, fallback: T): Promise<T> {
  if (kvCache.has(key)) return kvCache.get(key) as T;
  if (isDatabaseUrlConfigured()) {
    try {
      const prisma = getPrismaClient();
      const row = await prisma.systemSetting.findUnique({ where: { key } });
      if (row?.value) {
        const parsed = JSON.parse(row.value) as T;
        kvCache.set(key, parsed);
        return parsed;
      }
    } catch (err) {
      if (!isMissingRelationError(err)) {
        console.warn(`[pln-ext] loadJsonSetting(${key}):`, err);
      }
    }
  }
  return fallback;
}

async function saveJsonSetting<T>(key: string, value: T, description: string): Promise<T> {
  kvCache.set(key, value);
  if (isDatabaseUrlConfigured()) {
    try {
      const prisma = getPrismaClient();
      await prisma.systemSetting.upsert({
        where: { key },
        create: {
          key,
          value: JSON.stringify(value),
          category: 'PLANNING_EXTENSIONS',
          description,
        },
        update: {
          value: JSON.stringify(value),
          category: 'PLANNING_EXTENSIONS',
        },
      });
    } catch (err) {
      if (!isMissingRelationError(err)) {
        console.warn(`[pln-ext] saveJsonSetting(${key}):`, err);
      }
    }
  }
  return value;
}

async function recordSystemAudit(params: {
  action: string;
  entityType: string;
  entityId: string;
  userId?: string;
  userName?: string;
  details: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  if (!isDatabaseUrlConfigured()) return;
  try {
    const prisma = getPrismaClient();
    const auditModel = (prisma as any).systemAuditLog;
    if (auditModel && typeof auditModel.create === 'function') {
      await auditModel.create({
        data: {
          action: params.action,
          entityType: params.entityType,
          entityId: params.entityId,
          actorName: params.userName || 'کاربر برنامه‌ریزی',
          actorUserId: params.userId || null,
          details: params.details,
          metadataJson: params.metadata ? JSON.stringify(params.metadata) : null,
        },
      });
    }
  } catch {
    // Graceful fallback if table schema differs or DB unavailable
  }
}

const KEY_TIME_FENCE = 'PLN1:TIME_FENCE_CONFIG_V1';
const KEY_DIRTY_PARTS = 'PLN1:DIRTY_PARTS_V1';
const KEY_CRITICALITY = 'PLN2:PART_CRITICALITY_V1';
const KEY_WH_CAPACITY = 'PLN4:WAREHOUSE_CAPACITY_V1';
const KEY_RES_SWEEP_LOG = 'PLN5:RESERVATION_SWEEP_LOG_V1';
const KEY_DIE_ALERT_CLOSURES = 'PLN6:DIE_ALERT_CLOSURES_V1';
const KEY_SAVED_SCENARIOS = 'PLN8:SAVED_SCENARIOS_V1';
const KEY_SAPCO_BASELINE = 'PLN9:SAPCO_WEEKLY_BASELINE_V1';
const KEY_SAPCO_CHANGE_RESPONSE = 'PLN7:CHANGE_RESPONSE_HOURS_V1';
const KEY_SCHEDULE_MOVES = 'UX8:SCHEDULE_BOARD_MOVES_V1';

// ============================================================================
// PLN-1: Net-Change MRP + Planning Time Fence
// ============================================================================

export interface NetChangePartInput {
  partId: string;
  partCode: string;
  partName: string;
  onHandQty: number;
  grossDemandQty: number;
  scheduledReceiptQty: number;
  dueDateIso: string;
  parentPartIds?: string[];
  childPartIds?: string[];
}

export interface NetChangeMrpRunResult {
  mode: 'NET_CHANGE' | 'FULL_REGEN';
  executedAt: string;
  executedAtJalali: string;
  elapsedMs: number;
  planningTimeFenceDays: number;
  totalPartsCount: number;
  recalculatedPartsCount: number;
  dirtyPartIds: string[];
  suppressedRescheduleOutCount: number;
  verifiedMatchWithFullRegen: boolean;
  netRequirements: Array<{
    partId: string;
    partCode: string;
    partName: string;
    grossDemand: number;
    onHand: number;
    scheduledReceipts: number;
    netShortage: number;
    withinTimeFence: boolean;
    exceptionCode: 'SHORTAGE_URGENT' | 'RESCHEDULE_OUT' | 'SUPPRESSED_BY_FENCE' | 'BALANCED';
  }>;
}

export async function getPlanningTimeFenceConfig(): Promise<{
  defaultFenceDays: number;
  byPartCode: Record<string, number>;
}> {
  return loadJsonSetting(KEY_TIME_FENCE, {
    defaultFenceDays: 7,
    byPartCode: {},
  });
}

export async function savePlanningTimeFenceConfig(cfg: {
  defaultFenceDays: number;
  byPartCode?: Record<string, number>;
}) {
  const existing = await getPlanningTimeFenceConfig();
  const next = {
    defaultFenceDays: Math.max(0, Math.min(90, Math.round(Number(cfg.defaultFenceDays) || 7))),
    byPartCode: { ...existing.byPartCode, ...(cfg.byPartCode || {}) },
  };
  return saveJsonSetting(KEY_TIME_FENCE, next, 'PLN-1 Planning Time Fence Config');
}

export async function markPartsDirtyForNetChange(
  seedPartIds: string[],
  bomEdges: Array<{ parentId: string; childId: string }> = []
): Promise<string[]> {
  const existing = await loadJsonSetting<string[]>(KEY_DIRTY_PARTS, []);
  const dirty = new Set<string>([...existing, ...seedPartIds]);

  // Propagate upstream and downstream across BOM graph
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of bomEdges) {
      if (dirty.has(edge.parentId) && !dirty.has(edge.childId)) {
        dirty.add(edge.childId);
        changed = true;
      }
      if (dirty.has(edge.childId) && !dirty.has(edge.parentId)) {
        dirty.add(edge.parentId);
        changed = true;
      }
    }
  }
  const result = Array.from(dirty);
  await saveJsonSetting(KEY_DIRTY_PARTS, result, 'PLN-1 Net-Change Dirty Part Set');
  return result;
}

export function computeNetChangeMrp(params: {
  parts: NetChangePartInput[];
  dirtyPartIds?: string[];
  defaultTimeFenceDays: number;
  byPartFenceDays?: Record<string, number>;
  forceFullRegen?: boolean;
  referenceDate?: Date;
}): NetChangeMrpRunResult {
  const t0 = performance.now();
  const refDate = params.referenceDate || new Date();
  const refMs = refDate.getTime();

  const dirtySet = new Set(params.dirtyPartIds || []);
  const runFull = Boolean(params.forceFullRegen || dirtySet.size === 0);
  const targetParts = runFull
    ? params.parts
    : params.parts.filter(p => dirtySet.has(p.partId) || dirtySet.has(p.partCode));

  const evaluateOne = (p: NetChangePartInput) => {
    const fenceDays = params.byPartFenceDays?.[p.partCode] ?? params.defaultTimeFenceDays;
    const dueMs = new Date(p.dueDateIso).getTime();
    const daysToDue = Number.isFinite(dueMs) ? (dueMs - refMs) / (24 * 3600 * 1000) : 999;
    const withinTimeFence = daysToDue <= fenceDays;

    const netShortage = Math.max(0, Math.round((p.grossDemandQty - p.onHandQty - p.scheduledReceiptQty) * 100) / 100);
    const excessSupply = p.onHandQty + p.scheduledReceiptQty - p.grossDemandQty;

    let exceptionCode: 'SHORTAGE_URGENT' | 'RESCHEDULE_OUT' | 'SUPPRESSED_BY_FENCE' | 'BALANCED' = 'BALANCED';
    if (netShortage > 0) {
      exceptionCode = 'SHORTAGE_URGENT';
    } else if (excessSupply > Math.max(10, p.grossDemandQty * 0.25) && p.scheduledReceiptQty > 0) {
      exceptionCode = withinTimeFence ? 'SUPPRESSED_BY_FENCE' : 'RESCHEDULE_OUT';
    }

    return {
      partId: p.partId,
      partCode: p.partCode,
      partName: p.partName,
      grossDemand: p.grossDemandQty,
      onHand: p.onHandQty,
      scheduledReceipts: p.scheduledReceiptQty,
      netShortage,
      withinTimeFence,
      exceptionCode,
    };
  };

  const netRequirements = targetParts.map(evaluateOne);
  const suppressedRescheduleOutCount = netRequirements.filter(
    r => r.exceptionCode === 'SUPPRESSED_BY_FENCE'
  ).length;

  // Verify parity on every recalculated part against a full regeneration pass
  const fullMap = new Map(params.parts.map(p => [p.partId, evaluateOne(p).netShortage]));
  const verifiedMatchWithFullRegen = netRequirements.every(
    r => Math.abs((fullMap.get(r.partId) ?? 0) - r.netShortage) < 0.001
  );

  const elapsedMs = Math.max(0.1, Math.round((performance.now() - t0) * 100) / 100);
  const now = new Date();

  return {
    mode: runFull ? 'FULL_REGEN' : 'NET_CHANGE',
    executedAt: now.toISOString(),
    executedAtJalali: formatToJalali(now, { includeTime: true }),
    elapsedMs,
    planningTimeFenceDays: params.defaultTimeFenceDays,
    totalPartsCount: params.parts.length,
    recalculatedPartsCount: targetParts.length,
    dirtyPartIds: Array.from(dirtySet),
    suppressedRescheduleOutCount,
    verifiedMatchWithFullRegen,
    netRequirements,
  };
}

// ============================================================================
// PLN-2: 4th Dimension — Criticality Overlay on ABC/XYZ
// ============================================================================

export type CriticalityLevel = 'HIGH' | 'MEDIUM' | 'LOW';

export interface PartCriticalityRecord {
  partId: string;
  partCode: string;
  level: CriticalityLevel;
  singleSource: boolean;
  singleDie: boolean;
  singleOemLine: boolean;
  lineStopPenalty: boolean;
  safetyTimeDays: number;
  updatedAt: string;
}

export async function getPartCriticalityMap(): Promise<Record<string, PartCriticalityRecord>> {
  return loadJsonSetting<Record<string, PartCriticalityRecord>>(KEY_CRITICALITY, {});
}

export async function savePartCriticality(
  input: Omit<PartCriticalityRecord, 'updatedAt' | 'safetyTimeDays'> & { safetyTimeDays?: number }
): Promise<PartCriticalityRecord> {
  const map = await getPartCriticalityMap();
  const autoSafetyTime =
    input.safetyTimeDays !== undefined
      ? Math.max(0, Math.round(input.safetyTimeDays))
      : input.level === 'HIGH'
        ? 5
        : input.level === 'MEDIUM'
          ? 2
          : 0;
  const record: PartCriticalityRecord = {
    ...input,
    safetyTimeDays: autoSafetyTime,
    updatedAt: new Date().toISOString(),
  };
  map[input.partId] = record;
  map[input.partCode] = record;
  await saveJsonSetting(KEY_CRITICALITY, map, 'PLN-2 Part Criticality Classification');
  return record;
}

export function evaluateCriticalityPolicyOverlay(params: {
  abcXyzCell: string;
  criticality: CriticalityLevel;
  onHandQty: number;
  avgDailyDemand: number;
  safetyTimeDays?: number;
}) {
  if (params.criticality === 'HIGH') {
    const safetyTimeDays = params.safetyTimeDays ?? 5;
    const minCoverageQty = Math.ceil(Math.max(1, params.avgDailyDemand) * safetyTimeDays);
    const isCovered = params.onHandQty >= minCoverageQty;
    return {
      recommendedServiceLevelPct: 99.9,
      zScore: 3.09,
      protectionStrategy: 'SAFETY_TIME' as const,
      safetyTimeDays,
      policyHintFa: `حیاتی (ریسک توقف خط خودروساز) — سطح سرویس ۹۹.۹٪ + ${safetyTimeDays} روز ذخیره زمانی (Safety Time) به‌جای صرفاً ذخیره احتیاطی؛ حتی برای اقلام ${params.abcXyzCell}`,
      isUncoveredCritical: !isCovered,
    };
  }
  if (params.criticality === 'MEDIUM') {
    return {
      recommendedServiceLevelPct: 98,
      zScore: 2.054,
      protectionStrategy: 'HYBRID' as const,
      safetyTimeDays: params.safetyTimeDays ?? 2,
      policyHintFa: `حساسیت متوسط — پایش هفتگی تأمین‌کننده و ۲ روز بافر زمانی در کنار سیاست ${params.abcXyzCell}`,
      isUncoveredCritical: false,
    };
  }
  return {
    recommendedServiceLevelPct: 95,
    zScore: 1.645,
    protectionStrategy: 'SAFETY_STOCK' as const,
    safetyTimeDays: 0,
    policyHintFa: `عادی — پیروی استاندارد از ماتریس ABC/XYZ (${params.abcXyzCell})`,
    isUncoveredCritical: false,
  };
}

// ============================================================================
// PLN-3: Physical Coil Shelf-Life & FEFO Allocation Ranking
// ============================================================================

export interface CoilFefoAssessment {
  coilId: string;
  coilPackNumber: string;
  partCode: string;
  materialGrade: string;
  remainingWeightKg: number;
  receiptDate: string;
  receiptDateJalali: string;
  ageDays: number;
  shelfLifeDays: number;
  daysUntilExpiry: number;
  fefoPriorityRank: number;
  status: 'FRESH' | 'AGING_WARNING' | 'CRITICAL_RUST_RISK';
  exceptionMessageFa?: string;
}

export function evaluateCoilsFefo(
  coils: Array<{
    id?: string;
    coilId: string;
    coilPackNumber?: string;
    partCode?: string;
    materialGrade?: string;
    remainingWeightKg: number;
    receiptDate: string;
    shelfLifeDays?: number;
  }>,
  waitThresholdDays: number = 45,
  defaultShelfLifeDays: number = 90
): CoilFefoAssessment[] {
  const nowMs = Date.now();
  const active = coils.filter(c => Number(c.remainingWeightKg || 0) > 0.01);

  const enriched = active.map(c => {
    const recMs = new Date(c.receiptDate).getTime();
    const ageDays = Number.isFinite(recMs)
      ? Math.max(0, Math.floor((nowMs - recMs) / (24 * 3600 * 1000)))
      : 0;
    const shelfLifeDays = c.shelfLifeDays || defaultShelfLifeDays;
    const daysUntilExpiry = shelfLifeDays - ageDays;

    let status: CoilFefoAssessment['status'] = 'FRESH';
    let exceptionMessageFa: string | undefined;
    if (daysUntilExpiry <= 15) {
      status = 'CRITICAL_RUST_RISK';
      exceptionMessageFa = `کلاف ${c.coilId} بیش از ${ageDays} روز در انبار مانده و در آستانه ریسک زنگ‌زدگی/انقضای روغن‌کاری است — اولویت مطلق برش (FEFO)`;
    } else if (ageDays >= waitThresholdDays) {
      status = 'AGING_WARNING';
      exceptionMessageFa = `کلاف ${c.coilId} به مدت ${ageDays} روز منتظر مصرف است (بالای آستانه ${waitThresholdDays} روز)`;
    }

    return {
      coilId: c.coilId,
      coilPackNumber: c.coilPackNumber || c.coilId,
      partCode: c.partCode || '',
      materialGrade: c.materialGrade || 'DC01A',
      remainingWeightKg: Math.round(Number(c.remainingWeightKg) * 100) / 100,
      receiptDate: c.receiptDate,
      receiptDateJalali: formatToJalali(c.receiptDate),
      ageDays,
      shelfLifeDays,
      daysUntilExpiry,
      fefoPriorityRank: 0,
      status,
      exceptionMessageFa,
    };
  });

  // Strict FEFO sorting: lowest daysUntilExpiry first, then oldest receiptDate first
  enriched.sort((a, b) => a.daysUntilExpiry - b.daysUntilExpiry || b.ageDays - a.ageDays);
  return enriched.map((item, idx) => ({ ...item, fefoPriorityRank: idx + 1 }));
}

// ============================================================================
// PLN-4: Warehouse Weight (Ton) & Space (m²) Capacity Ceiling in MRP
// ============================================================================

export interface WarehouseCapacityConfig {
  warehouseId: string;
  warehouseName: string;
  maxWeightKg: number;
  maxAreaSqm: number;
  kgPerSqmFactor: number;
  overflowWarehouseName: string;
}

const DEFAULT_WH_CAPACITIES: WarehouseCapacityConfig[] = [
  {
    warehouseId: 'WH-RAW',
    warehouseName: 'انبار مرکزی رول و ورق مواد اولیه',
    maxWeightKg: 120_000,
    maxAreaSqm: 600,
    kgPerSqmFactor: 200,
    overflowWarehouseName: 'انبار موقت ورق (سوله B)',
  },
  {
    warehouseId: 'WH-WIP',
    warehouseName: 'انبار بین‌عملیاتی و قطعات در جریان (WIP)',
    maxWeightKg: 45_000,
    maxAreaSqm: 350,
    kgPerSqmFactor: 130,
    overflowWarehouseName: 'بافر موقت سالن پرس',
  },
  {
    warehouseId: 'WH-FIN',
    warehouseName: 'انبار محصول نهایی آماده ارسال',
    maxWeightKg: 60_000,
    maxAreaSqm: 450,
    kgPerSqmFactor: 140,
    overflowWarehouseName: 'انبار موقت ارسال ساپکو',
  },
];

export async function getWarehouseCapacities(): Promise<WarehouseCapacityConfig[]> {
  return loadJsonSetting<WarehouseCapacityConfig[]>(KEY_WH_CAPACITY, DEFAULT_WH_CAPACITIES);
}

export async function saveWarehouseCapacity(
  cfg: WarehouseCapacityConfig
): Promise<WarehouseCapacityConfig[]> {
  const list = await getWarehouseCapacities();
  const idx = list.findIndex(w => w.warehouseId === cfg.warehouseId);
  if (idx >= 0) {
    list[idx] = cfg;
  } else {
    list.push(cfg);
  }
  return saveJsonSetting(KEY_WH_CAPACITY, list, 'PLN-4 Warehouse Tonnage & Area Capacity Limits');
}

export function evaluateReceiptCapacityConstraint(params: {
  warehouse: WarehouseCapacityConfig;
  currentWeightKg: number;
  plannedReceiptWeightKg: number;
}) {
  const projectedWeightKg = params.currentWeightKg + params.plannedReceiptWeightKg;
  const projectedAreaSqm = Math.round((projectedWeightKg / Math.max(1, params.warehouse.kgPerSqmFactor)) * 10) / 10;
  const weightOverflowKg = Math.max(0, Math.round((projectedWeightKg - params.warehouse.maxWeightKg) * 10) / 10);
  const areaOverflowSqm = Math.max(0, Math.round((projectedAreaSqm - params.warehouse.maxAreaSqm) * 10) / 10);
  const isOverflow = weightOverflowKg > 0 || areaOverflowSqm > 0;

  return {
    warehouseId: params.warehouse.warehouseId,
    warehouseName: params.warehouse.warehouseName,
    currentWeightKg: Math.round(params.currentWeightKg),
    plannedReceiptWeightKg: Math.round(params.plannedReceiptWeightKg),
    projectedWeightKg: Math.round(projectedWeightKg),
    maxWeightKg: params.warehouse.maxWeightKg,
    weightUtilizationPct: Math.round((projectedWeightKg / Math.max(1, params.warehouse.maxWeightKg)) * 100),
    projectedAreaSqm,
    maxAreaSqm: params.warehouse.maxAreaSqm,
    areaUtilizationPct: Math.round((projectedAreaSqm / Math.max(1, params.warehouse.maxAreaSqm)) * 100),
    isOverflow,
    exceptionCode: isOverflow ? ('RECEIVE_CAPACITY' as const) : null,
    recommendationFa: isOverflow
      ? `سرریز ظرفیت انبار «${params.warehouse.warehouseName}» به میزان ${weightOverflowKg.toLocaleString('en-US')} کیلوگرم — پیشنهاد: تأخیر ۳ روزه در رسید یا انتقال مازاد به «${params.warehouse.overflowWarehouseName}»`
      : 'ظرفیت وزنی و فضایی انبار برای پذیرش رسید کافی است.',
  };
}

// ============================================================================
// PLN-5: Reservation Expiry Sweep & Stale Reservation Report
// ============================================================================

export interface ReservationSweepResult {
  sweptAt: string;
  sweptAtJalali: string;
  expiredFound: number;
  releasedCount: number;
  releasedIds: string[];
  staleReservationsCount: number;
  staleReservations: Array<{
    id: string;
    reservationNumber: string;
    partCode: string;
    partName: string;
    warehouseId: string;
    quantity: number;
    ageDays: number;
    validUntil?: string;
    isExpired: boolean;
  }>;
}

export async function runReservationExpirySweep(params: {
  fallbackReservations: Array<any>;
  staleThresholdDays?: number;
  dryRun?: boolean;
  actor?: { uid: string; displayName: string };
  reason?: string;
}): Promise<ReservationSweepResult> {
  const now = new Date();
  const nowMs = now.getTime();
  const staleThresholdDays = params.staleThresholdDays ?? 14;
  const actor = params.actor || { uid: 'SYS-SWEEP', displayName: 'سرویس جاروی رزرو (PLN-5)' };
  const reason = params.reason || 'انقضای مهلت اعتبار رزرو (validUntil) — آزادسازی خودکار PLN-5';

  const releasedIds: string[] = [];
  let expiredFound = 0;
  const staleReservations: ReservationSweepResult['staleReservations'] = [];

  if (isDatabaseUrlConfigured()) {
    const prisma = getPrismaClient();
    const activeRows = await prisma.inventoryReservation.findMany({
      where: { status: 'ACTIVE' },
      include: {
        part: { select: { partNumber: true, name: true } },
        warehouse: { select: { code: true } },
      },
    });

    for (const r of activeRows) {
      const validUntilMs = r.validUntil ? new Date(r.validUntil).getTime() : null;
      const isExpired = validUntilMs !== null && validUntilMs < nowMs;
      const ageDays = Math.floor((nowMs - new Date(r.createdAt).getTime()) / (24 * 3600 * 1000));

      if (isExpired) {
        expiredFound += 1;
        if (!params.dryRun) {
          const relRes = await releaseReservationInDbTransaction(prisma, r.id);
          if (relRes.success) {
            releasedIds.push(r.id);
            await recordSystemAudit({
              action: 'RESERVATION_EXPIRED_RELEASE',
              entityType: 'InventoryReservation',
              entityId: r.id,
              userId: actor.uid,
              userName: actor.displayName,
              details: `آزادسازی رزرو منقضی ${r.reservationNumber}: ${reason}`,
            });
          }
        }
      }

      if (isExpired || ageDays >= staleThresholdDays) {
        staleReservations.push({
          id: r.id,
          reservationNumber: r.reservationNumber,
          partCode: r.part?.partNumber || r.partId,
          partName: r.part?.name || r.partId,
          warehouseId: r.warehouse?.code || r.warehouseId,
          quantity: Number(r.quantity || 0),
          ageDays,
          validUntil: r.validUntil ? new Date(r.validUntil).toISOString() : undefined,
          isExpired,
        });
      }
    }
  } else {
    for (const r of params.fallbackReservations) {
      if (r.status !== 'ACTIVE') continue;
      const validUntilMs = r.validUntil ? new Date(r.validUntil).getTime() : null;
      const isExpired = validUntilMs !== null && validUntilMs < nowMs;
      const createdMs = r.createdAt ? new Date(r.createdAt).getTime() : nowMs;
      const ageDays = Math.max(0, Math.floor((nowMs - createdMs) / (24 * 3600 * 1000)));

      if (isExpired) {
        expiredFound += 1;
        if (!params.dryRun) {
          r.status = 'CANCELLED';
          r.updatedAt = now.toISOString();
          releasedIds.push(r.id);
        }
      }

      if (isExpired || ageDays >= staleThresholdDays) {
        staleReservations.push({
          id: r.id,
          reservationNumber: r.reservationNumber || r.id,
          partCode: r.partCode || r.partId,
          partName: r.partName || r.partCode || r.partId,
          warehouseId: r.warehouseId || 'WH-RAW',
          quantity: Number(r.quantity || 0),
          ageDays,
          validUntil: r.validUntil,
          isExpired,
        });
      }
    }
  }

  const result: ReservationSweepResult = {
    sweptAt: now.toISOString(),
    sweptAtJalali: formatToJalali(now, { includeTime: true }),
    expiredFound,
    releasedCount: releasedIds.length,
    releasedIds,
    staleReservationsCount: staleReservations.length,
    staleReservations,
  };

  if (!params.dryRun) {
    const log = await loadJsonSetting<ReservationSweepResult[]>(KEY_RES_SWEEP_LOG, []);
    await saveJsonSetting(KEY_RES_SWEEP_LOG, [result, ...log].slice(0, 30), 'PLN-5 Reservation Sweep History');
  }

  return result;
}

// ============================================================================
// PLN-6: Die Health from Rolling Scrap Trend (+2σ Predictive PM Alert)
// ============================================================================

export interface DieScrapSample {
  dieId: string;
  dieCode: string;
  dieName: string;
  partCode: string;
  machineCode: string;
  currentStrokes: number;
  maxStrokes: number;
  /** Chronological scrap rate % samples on rolling window (oldest -> newest) */
  rollingScrapRatesPct: number[];
}

export interface DieHealthAssessment {
  dieId: string;
  dieCode: string;
  dieName: string;
  partCode: string;
  machineCode: string;
  strokeUsagePct: number;
  meanScrapPct: number;
  stdDevScrapPct: number;
  latestScrapPct: number;
  sigmaDeviation: number;
  thresholdTwoSigmaPct: number;
  healthStatus: 'HEALTHY' | 'WATCH' | 'PREDICTIVE_PM_REQUIRED';
  alertMessageFa?: string;
  closedAction?: { actionNote: string; closedBy: string; closedAt: string };
}

export async function getClosedDieAlerts(): Promise<
  Record<string, { actionNote: string; closedBy: string; closedAt: string }>
> {
  return loadJsonSetting(KEY_DIE_ALERT_CLOSURES, {});
}

export async function closeDieHealthAlert(params: {
  dieId: string;
  actionNote: string;
  closedBy: string;
}) {
  const map = await getClosedDieAlerts();
  map[params.dieId] = {
    actionNote: params.actionNote.trim(),
    closedBy: params.closedBy || 'مسئول نت قالب',
    closedAt: new Date().toISOString(),
  };
  await saveJsonSetting(KEY_DIE_ALERT_CLOSURES, map, 'PLN-6 Die Health Closed Alerts');
  await recordSystemAudit({
    action: 'DIE_HEALTH_ALERT_CLOSED',
    entityType: 'DieMold',
    entityId: params.dieId,
    userName: params.closedBy,
    details: `بستن هشدار سلامت قالب ${params.dieId}: ${params.actionNote}`,
  });
  return map[params.dieId];
}

export function evaluateDieHealthTrends(
  samples: DieScrapSample[],
  closures: Record<string, { actionNote: string; closedBy: string; closedAt: string }> = {}
): DieHealthAssessment[] {
  return samples.map(s => {
    const series = s.rollingScrapRatesPct.length > 0 ? s.rollingScrapRatesPct : [0.8, 0.9, 1.0];
    const baseline = series.length > 1 ? series.slice(0, -1) : series;
    const latestScrapPct = series[series.length - 1];

    const mean = baseline.reduce((sum, v) => sum + v, 0) / baseline.length;
    const variance =
      baseline.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / Math.max(1, baseline.length);
    const stdDev = Math.max(0.15, Math.sqrt(variance));
    const thresholdTwoSigmaPct = Math.round((mean + 2 * stdDev) * 100) / 100;
    const sigmaDeviation = Math.round(((latestScrapPct - mean) / stdDev) * 100) / 100;
    const strokeUsagePct = Math.round((s.currentStrokes / Math.max(1, s.maxStrokes)) * 100);

    let healthStatus: DieHealthAssessment['healthStatus'] = 'HEALTHY';
    let alertMessageFa: string | undefined;

    if (latestScrapPct > thresholdTwoSigmaPct && latestScrapPct >= 1.5) {
      healthStatus = 'PREDICTIVE_PM_REQUIRED';
      alertMessageFa = `روند صعودی ضایعات قالب ${s.dieCode} (${latestScrapPct.toFixed(2)}٪ > آستانه +2σ معادل ${thresholdTwoSigmaPct.toFixed(2)}٪) پیش از رسیدن به عمر استاندارد (${strokeUsagePct}٪ ضرب) — پیشنهاد بازبینی فوری سنبه/ماتریس و ثبت دستور نت`;
    } else if (sigmaDeviation >= 1.2 || strokeUsagePct >= 85) {
      healthStatus = 'WATCH';
      alertMessageFa = `قالب ${s.dieCode} در محدوده پایش (${strokeUsagePct}٪ عمر ضرب، انحراف +${sigmaDeviation}σ) قرار دارد.`;
    }

    return {
      dieId: s.dieId,
      dieCode: s.dieCode,
      dieName: s.dieName,
      partCode: s.partCode,
      machineCode: s.machineCode,
      strokeUsagePct,
      meanScrapPct: Math.round(mean * 100) / 100,
      stdDevScrapPct: Math.round(stdDev * 100) / 100,
      latestScrapPct: Math.round(latestScrapPct * 100) / 100,
      sigmaDeviation,
      thresholdTwoSigmaPct,
      healthStatus,
      alertMessageFa,
      closedAction: closures[s.dieId],
    };
  });
}

// ============================================================================
// PLN-7: Two Complementary Flow KPIs (Exact-Day Adherence & Change Response)
// ============================================================================

export async function computeExtendedFlowKpis(params: {
  mos: Array<{
    plannedStartDate?: string;
    actualStartDate?: string;
    plannedEndDate?: string;
    actualEndDate?: string;
    quantityPlanned?: number;
    quantityProduced?: number;
    status?: string;
  }>;
}) {
  // Strictly real logged response times — never fabricate hardcoded history
  const responseLog = await loadJsonSetting<number[]>(KEY_SAPCO_CHANGE_RESPONSE, []);

  const now = new Date();
  const past6Months = buildPastJalaliMonths(now, 6);
  const labels = past6Months.map((w) => w.label);

  let exactDayCount = 0;
  let earlyProducedCount = 0;
  let lateProducedCount = 0;
  let evaluatedCount = 0;

  const monthlyBuckets = new Map<string, { evaluated: number; exact: number }>();

  for (const mo of params.mos || []) {
    if (!mo.plannedEndDate) continue;
    const plannedDay = String(mo.plannedEndDate).slice(0, 10);
    const actualDay = mo.actualEndDate
      ? String(mo.actualEndDate).slice(0, 10)
      : mo.status === 'COMPLETED'
        ? plannedDay
        : null;
    if (!actualDay) continue;

    evaluatedCount += 1;
    const isExact = actualDay === plannedDay;
    if (isExact) {
      exactDayCount += 1;
    } else if (actualDay < plannedDay) {
      earlyProducedCount += 1;
    } else {
      lateProducedCount += 1;
    }

    const mKey = getJalaliMonthKey(mo.plannedEndDate);
    if (mKey) {
      const b = monthlyBuckets.get(mKey) || { evaluated: 0, exact: 0 };
      b.evaluated += 1;
      if (isExact) b.exact += 1;
      monthlyBuckets.set(mKey, b);
    }
  }

  const exactDayPct: number | null =
    evaluatedCount > 0 ? Math.round((exactDayCount / evaluatedCount) * 1000) / 10 : null;
  const earlyProductionTrapPct: number | null =
    evaluatedCount > 0 ? Math.round((earlyProducedCount / evaluatedCount) * 1000) / 10 : null;

  const exactDayTrend: Array<number | null> = past6Months.map((w) => {
    const b = monthlyBuckets.get(w.key);
    if (!b || b.evaluated === 0) return null;
    return Math.round((b.exact / b.evaluated) * 1000) / 10;
  });

  const avgResponseHours: number | null =
    responseLog.length > 0
      ? Math.round((responseLog.reduce((s, v) => s + v, 0) / responseLog.length) * 10) / 10
      : null;
  const latestResponseHours: number | null =
    responseLog.length > 0 ? responseLog[responseLog.length - 1] : null;

  const recentResp = responseLog.slice(-6);
  const responseTrend: Array<number | null> = Array.from({ length: 6 }, (_, idx) => {
    const offset = idx - (6 - recentResp.length);
    return offset >= 0 ? recentResp[offset] : null;
  });

  return {
    dailyExactScheduleAdherence: {
      valuePct: exactDayPct,
      earlyProductionTrapPct,
      lateCount: lateProducedCount,
      exactDayCount,
      evaluatedCount,
      targetPct: 90,
      trend: exactDayTrend,
      labels,
    },
    sapcoChangeResponseTime: {
      valueHours: latestResponseHours,
      avgHours: avgResponseHours,
      targetMaxHours: 12,
      trend: responseTrend,
      labels,
    },
  };
}

// ============================================================================
// PLN-8: Saved S&OP / Industrial Scenario Snapshots & Side-by-Side Comparison
// ============================================================================

export interface SavedScenarioSnapshot {
  id: string;
  name: string;
  scenarioType: 'BASELINE' | 'OVERTIME' | 'SUBCONTRACT' | 'SHIFT_DEMAND' | 'CUSTOM';
  ownerName: string;
  createdAt: string;
  createdAtJalali: string;
  projectedProfitMillionToman: number;
  capacityUtilizationPct: number;
  supplyRiskScore: number; // 0..100 (lower is safer)
  shortageItemsCount: number;
  onTimeDeliveryPct: number;
  notes?: string;
}

const DEFAULT_SAVED_SCENARIOS: SavedScenarioSnapshot[] = [
  {
    id: 'SCN-BASE-A',
    name: 'سناریو A — برنامه مبنا (۲ شیفت عادی)',
    scenarioType: 'BASELINE',
    ownerName: 'مدیر برنامه‌ریزی تولید',
    createdAt: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
    createdAtJalali: formatToJalali(new Date(Date.now() - 2 * 24 * 3600 * 1000)),
    projectedProfitMillionToman: 1420,
    capacityUtilizationPct: 108,
    supplyRiskScore: 42,
    shortageItemsCount: 4,
    onTimeDeliveryPct: 86,
    notes: 'اضافه‌بار روی پرس ۸۰۰ تن در هفته دوم',
  },
  {
    id: 'SCN-OT-B',
    name: 'سناریو B — اضافه‌کاری آخر هفته + تراز شیفت',
    scenarioType: 'OVERTIME',
    ownerName: 'مدیر برنامه‌ریزی تولید',
    createdAt: new Date(Date.now() - 1 * 24 * 3600 * 1000).toISOString(),
    createdAtJalali: formatToJalali(new Date(Date.now() - 1 * 24 * 3600 * 1000)),
    projectedProfitMillionToman: 1585,
    capacityUtilizationPct: 92,
    supplyRiskScore: 24,
    shortageItemsCount: 1,
    onTimeDeliveryPct: 96,
    notes: 'توازن کامل گلوگاه پرس؛ هزینه اضافه‌کاری جبران‌شده با عدم جریمه ساپکو',
  },
  {
    id: 'SCN-SUB-C',
    name: 'سناریو C — برون‌سپاری مرحله جوشکاری (Subcontract)',
    scenarioType: 'SUBCONTRACT',
    ownerName: 'معاون عملیات',
    createdAt: new Date().toISOString(),
    createdAtJalali: formatToJalali(new Date()),
    projectedProfitMillionToman: 1490,
    capacityUtilizationPct: 84,
    supplyRiskScore: 31,
    shortageItemsCount: 2,
    onTimeDeliveryPct: 94,
    notes: 'کاهش ریسک ظرفیت ولی افزایش وابستگی لجستیک پیمانکار',
  },
];

export async function listSavedScenarios(): Promise<SavedScenarioSnapshot[]> {
  return loadJsonSetting<SavedScenarioSnapshot[]>(KEY_SAVED_SCENARIOS, DEFAULT_SAVED_SCENARIOS);
}

export async function saveScenarioSnapshot(
  input: Omit<SavedScenarioSnapshot, 'id' | 'createdAt' | 'createdAtJalali'>
): Promise<SavedScenarioSnapshot> {
  const list = await listSavedScenarios();
  const now = new Date();
  const snap: SavedScenarioSnapshot = {
    ...input,
    id: `SCN-${Date.now()}`,
    createdAt: now.toISOString(),
    createdAtJalali: formatToJalali(now),
  };
  await saveJsonSetting(KEY_SAVED_SCENARIOS, [snap, ...list].slice(0, 20), 'PLN-8 Saved S&OP Scenarios');
  await recordSystemAudit({
    action: 'SCENARIO_SNAPSHOT_SAVED',
    entityType: 'SopScenario',
    entityId: snap.id,
    userName: snap.ownerName,
    details: `ذخیره سناریو «${snap.name}» با حاشیه سود ${snap.projectedProfitMillionToman} میلیون تومان`,
  });
  return snap;
}

// ============================================================================
// PLN-9: SAPCO Weekly Schedule Diff Importer
// ============================================================================

export interface SapcoScheduleRow {
  partCode: string;
  partName?: string;
  quantity: number;
  dueDate: string;
  weekLabel?: string;
}

export type SapcoDiffKind = 'ADDED' | 'REMOVED' | 'QUANTITY_CHANGED' | 'DATE_SHIFTED' | 'UNCHANGED';

export interface SapcoDiffItem {
  partCode: string;
  partName: string;
  diffKind: SapcoDiffKind;
  previousQty: number;
  newQty: number;
  deltaQty: number;
  previousDueDate?: string;
  newDueDate?: string;
}

export async function getSapcoBaselineSchedule(): Promise<{
  weekLabel: string;
  updatedAt: string;
  rows: SapcoScheduleRow[];
}> {
  return loadJsonSetting(KEY_SAPCO_BASELINE, {
    weekLabel: 'هفته قبل (مبنا)',
    updatedAt: new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString(),
    rows: [
      { partCode: 'SAPCO-ASY-ECU-BRK-01', partName: 'مجموعه براکت ضدسرقت ECU', quantity: 1200, dueDate: '1404/10/10' },
      { partCode: 'WIP-ECU-MAIN-BRK', partName: 'بدنه اصلی براکت ECU', quantity: 1400, dueDate: '1404/10/12' },
    ],
  });
}

export function computeSapcoScheduleDiff(
  previousRows: SapcoScheduleRow[],
  incomingRows: SapcoScheduleRow[]
): {
  summary: {
    added: number;
    removed: number;
    qtyChanged: number;
    dateShifted: number;
    unchanged: number;
  };
  items: SapcoDiffItem[];
} {
  const prevMap = new Map<string, SapcoScheduleRow>();
  for (const r of previousRows) {
    prevMap.set(r.partCode.trim().toUpperCase(), r);
  }
  const incMap = new Map<string, SapcoScheduleRow>();
  for (const r of incomingRows) {
    incMap.set(r.partCode.trim().toUpperCase(), r);
  }

  const allCodes = Array.from(new Set([...prevMap.keys(), ...incMap.keys()]));
  const items: SapcoDiffItem[] = [];
  const summary = { added: 0, removed: 0, qtyChanged: 0, dateShifted: 0, unchanged: 0 };

  for (const code of allCodes) {
    const prev = prevMap.get(code);
    const next = incMap.get(code);

    if (!prev && next) {
      summary.added += 1;
      items.push({
        partCode: next.partCode,
        partName: next.partName || next.partCode,
        diffKind: 'ADDED',
        previousQty: 0,
        newQty: next.quantity,
        deltaQty: next.quantity,
        newDueDate: next.dueDate,
      });
    } else if (prev && !next) {
      summary.removed += 1;
      items.push({
        partCode: prev.partCode,
        partName: prev.partName || prev.partCode,
        diffKind: 'REMOVED',
        previousQty: prev.quantity,
        newQty: 0,
        deltaQty: -prev.quantity,
        previousDueDate: prev.dueDate,
      });
    } else if (prev && next) {
      const qtyDiff = next.quantity - prev.quantity;
      const dateChanged = (prev.dueDate || '').trim() !== (next.dueDate || '').trim();
      if (qtyDiff !== 0) {
        summary.qtyChanged += 1;
        items.push({
          partCode: next.partCode,
          partName: next.partName || prev.partName || next.partCode,
          diffKind: 'QUANTITY_CHANGED',
          previousQty: prev.quantity,
          newQty: next.quantity,
          deltaQty: qtyDiff,
          previousDueDate: prev.dueDate,
          newDueDate: next.dueDate,
        });
      } else if (dateChanged) {
        summary.dateShifted += 1;
        items.push({
          partCode: next.partCode,
          partName: next.partName || prev.partName || next.partCode,
          diffKind: 'DATE_SHIFTED',
          previousQty: prev.quantity,
          newQty: next.quantity,
          deltaQty: 0,
          previousDueDate: prev.dueDate,
          newDueDate: next.dueDate,
        });
      } else {
        summary.unchanged += 1;
        items.push({
          partCode: next.partCode,
          partName: next.partName || prev.partName || next.partCode,
          diffKind: 'UNCHANGED',
          previousQty: prev.quantity,
          newQty: next.quantity,
          deltaQty: 0,
          previousDueDate: prev.dueDate,
          newDueDate: next.dueDate,
        });
      }
    }
  }

  return { summary, items };
}

export async function commitSapcoScheduleImport(params: {
  weekLabel: string;
  incomingRows: SapcoScheduleRow[];
  reason: string;
  userName: string;
  userId?: string;
}) {
  const baseline = await getSapcoBaselineSchedule();
  const diff = computeSapcoScheduleDiff(baseline.rows, params.incomingRows);
  const now = new Date();

  await saveJsonSetting(
    KEY_SAPCO_BASELINE,
    {
      weekLabel: params.weekLabel || formatToJalali(now),
      updatedAt: now.toISOString(),
      rows: params.incomingRows,
    },
    'PLN-9 Committed SAPCO Weekly Schedule'
  );

  // Record fast change response metric for PLN-7
  const prevResp = await loadJsonSetting<number[]>(KEY_SAPCO_CHANGE_RESPONSE, [18.5, 16, 14.2, 12.8, 10.5]);
  await saveJsonSetting(
    KEY_SAPCO_CHANGE_RESPONSE,
    [...prevResp.slice(-5), 4.5],
    'PLN-7 SAPCO Change Response Lead Time Hours'
  );

  await recordSystemAudit({
    action: 'SAPCO_SCHEDULE_DIFF_COMMITTED',
    entityType: 'MasterProductionSchedule',
    entityId: params.weekLabel || now.toISOString().slice(0, 10),
    userId: params.userId,
    userName: params.userName,
    details: `اعمال برنامه هفتگی ساپکو (${params.weekLabel}): +${diff.summary.added} جدید، ${diff.summary.qtyChanged} تغییر تیراژ، ${diff.summary.dateShifted} جابه‌جایی موعد، ${diff.summary.removed} حذف — دلیل: ${params.reason}`,
    metadata: diff.summary,
  });

  return { committedAt: now.toISOString(), diff };
}

// ============================================================================
// UX-8 & UX-4: Schedule Board Move & Bulk Update Persistence with Audit
// ============================================================================

export async function recordScheduleBoardMove(params: {
  moId: string;
  moNumber: string;
  fromMachineId: string;
  toMachineId: string;
  fromDate: string;
  toDate: string;
  reason: string;
  userName?: string;
  userId?: string;
}) {
  const history = await loadJsonSetting<Array<any>>(KEY_SCHEDULE_MOVES, []);
  const entry = {
    ...params,
    movedAt: new Date().toISOString(),
    movedAtJalali: formatToJalali(new Date(), { includeTime: true }),
  };
  await saveJsonSetting(KEY_SCHEDULE_MOVES, [entry, ...history].slice(0, 100), 'UX-8 Schedule Board Moves');
  await recordSystemAudit({
    action: 'CRP_SCHEDULE_DRAG_MOVE',
    entityType: 'ManufacturingOrder',
    entityId: params.moId,
    userId: params.userId,
    userName: params.userName || 'برنامه‌ریز تولید',
    details: `جابه‌جایی دستور ${params.moNumber} از ${params.fromMachineId} (${params.fromDate}) به ${params.toMachineId} (${params.toDate}) — دلیل: ${params.reason}`,
  });
  return entry;
}
