import fs from 'fs';
import path from 'path';
import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';

export type FaiStatus = 'APPROVED' | 'CONDITIONAL' | 'REJECTED';

export interface FirstArticleInspectionRecord {
  id: string;
  moId: string;
  moNumber: string;
  operationId: string;
  stepNumber: number;
  stepName: string;
  partId: string;
  partCode: string;
  partName: string;
  machineId?: string | null;
  machineName?: string | null;
  dieId?: string | null;
  dieCode?: string | null;
  shiftId: string;
  shiftName: string;
  inspectorName: string;
  status: FaiStatus;
  checklist: {
    dimensionsOk: boolean;
    surfaceOk: boolean;
    punchingOk: boolean;
    thicknessOk: boolean;
  };
  notes?: string;
  inspectedAt: string;
}

export interface ShopFloorDowntimeEvent {
  id: string;
  moId?: string | null;
  moNumber?: string | null;
  operationId?: string | null;
  stepName?: string | null;
  machineId?: string | null;
  machineCode?: string | null;
  machineName: string;
  dieId?: string | null;
  dieCode?: string | null;
  shiftId: string;
  shiftName: string;
  operatorName: string;
  reasonCode: string;
  reasonLabelFa: string;
  isPlanned: boolean;
  durationMinutes: number;
  startedAt: string;
  endedAt: string;
  notes?: string;
  createdAt: string;
}

export interface DiePmServiceRecord {
  id: string;
  dieId: string;
  dieCode: string;
  serviceType: 'SHARPENING' | 'PREVENTIVE_PM' | 'REPAIR' | 'CALIBRATION';
  serviceTypeFa: string;
  strokesAtService: number;
  performedBy: string;
  notes?: string;
  performedAt: string;
}

export interface DiePmMetaEntry {
  dieId: string;
  dieCode?: string;
  pmIntervalStrokes: number;
  lastPmStrokes: number;
  lastPmDate?: string | null;
  lastPmBy?: string | null;
  history: DiePmServiceRecord[];
}

interface PersistedShopFloorKioskState {
  version: number;
  updatedAt: string;
  firstArticleInspections: FirstArticleInspectionRecord[];
  downtimeEvents: ShopFloorDowntimeEvent[];
  diePmMeta: Record<string, DiePmMetaEntry>;
}

export const DOWNTIME_REASONS: Array<{ code: string; labelFa: string; isPlanned: boolean }> = [
  { code: 'DIE_CHANGE_SMED', labelFa: 'تنظیم و تعویض قالب (SMED)', isPlanned: true },
  { code: 'DIE_FAILURE', labelFa: 'نقص قالب / سنبه و ماتریس', isPlanned: false },
  { code: 'PRESS_MECHANICAL', labelFa: 'خرابی مکانیکی / هیدرولیک پرس', isPlanned: false },
  { code: 'COIL_CHANGE', labelFa: 'تعویض رول ورق / سرکلاف', isPlanned: true },
  { code: 'MATERIAL_SHORTAGE', labelFa: 'نبود ورق یا قطعه نیمه‌ساخته', isPlanned: false },
  { code: 'QC_WAIT', labelFa: 'انتظار تایید کنترل کیفیت (QC)', isPlanned: false },
  { code: 'ELECTRICAL_UTILITY', labelFa: 'قطع برق / باد / تاسیسات', isPlanned: false },
  { code: 'OPERATOR_OTHER', labelFa: 'سایر توقفات خط', isPlanned: false },
];

export const DIE_SERVICE_LABELS: Record<DiePmServiceRecord['serviceType'], string> = {
  SHARPENING: 'تیزکاری سنبه و ماتریس',
  PREVENTIVE_PM: 'سرویس دوره‌ای و روانکاری (PM)',
  REPAIR: 'تعمیر اضطراری و تعویض قطعه قالب',
  CALIBRATION: 'کالیبراسیون و تنظیم ارتفاع بسته',
};

const STATE_FILE_PATH = path.resolve(process.cwd(), 'data', 'shopfloor-kiosk-state.json');

let cachedState: PersistedShopFloorKioskState | null = null;

function createEmptyState(): PersistedShopFloorKioskState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    firstArticleInspections: [],
    downtimeEvents: [],
    diePmMeta: {},
  };
}

function loadKioskState(): PersistedShopFloorKioskState {
  if (cachedState) return cachedState;
  try {
    if (fs.existsSync(STATE_FILE_PATH)) {
      const raw = fs.readFileSync(STATE_FILE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        cachedState = {
          version: Number(parsed.version || 1),
          updatedAt: String(parsed.updatedAt || new Date().toISOString()),
          firstArticleInspections: Array.isArray(parsed.firstArticleInspections)
            ? parsed.firstArticleInspections
            : [],
          downtimeEvents: Array.isArray(parsed.downtimeEvents) ? parsed.downtimeEvents : [],
          diePmMeta:
            parsed.diePmMeta && typeof parsed.diePmMeta === 'object' ? parsed.diePmMeta : {},
        };
        return cachedState;
      }
    }
  } catch {
    // Fall back to fresh state if file is unreadable
  }
  cachedState = createEmptyState();
  return cachedState;
}

function saveKioskState(state: PersistedShopFloorKioskState): void {
  state.updatedAt = new Date().toISOString();
  cachedState = state;
  try {
    const dir = path.dirname(STATE_FILE_PATH);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${STATE_FILE_PATH}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, STATE_FILE_PATH);
  } catch {
    // Non-fatal in read-only environments; state remains live in memory
  }
}

export function listFirstArticleInspections(filter?: {
  moId?: string;
  operationId?: string;
}): FirstArticleInspectionRecord[] {
  const state = loadKioskState();
  return state.firstArticleInspections
    .filter(rec => {
      if (filter?.moId && rec.moId !== filter.moId) return false;
      if (filter?.operationId && rec.operationId !== filter.operationId) return false;
      return true;
    })
    .sort((a, b) => new Date(b.inspectedAt).getTime() - new Date(a.inspectedAt).getTime());
}

export function createFirstArticleInspection(
  input: Omit<FirstArticleInspectionRecord, 'id' | 'inspectedAt'> & { inspectedAt?: string },
): FirstArticleInspectionRecord {
  const state = loadKioskState();
  const record: FirstArticleInspectionRecord = {
    ...input,
    id: `FAI-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    inspectedAt: input.inspectedAt || new Date().toISOString(),
  };
  state.firstArticleInspections.unshift(record);
  if (state.firstArticleInspections.length > 500) {
    state.firstArticleInspections.length = 500;
  }
  saveKioskState(state);
  return record;
}

export function listDowntimeEvents(filter?: {
  shiftId?: string;
  machineId?: string;
  dateFrom?: string;
  dateTo?: string;
}): ShopFloorDowntimeEvent[] {
  const state = loadKioskState();
  const fromMs = filter?.dateFrom ? new Date(`${filter.dateFrom.slice(0, 10)}T00:00:00.000Z`).getTime() : null;
  const toMs = filter?.dateTo ? new Date(`${filter.dateTo.slice(0, 10)}T23:59:59.999Z`).getTime() : null;

  return state.downtimeEvents
    .filter(ev => {
      if (filter?.shiftId && filter.shiftId !== 'ALL' && ev.shiftId !== filter.shiftId && ev.shiftName !== filter.shiftId) {
        return false;
      }
      if (filter?.machineId && ev.machineId !== filter.machineId) return false;
      const ts = new Date(ev.startedAt || ev.createdAt).getTime();
      if (fromMs && Number.isFinite(ts) && ts < fromMs) return false;
      if (toMs && Number.isFinite(ts) && ts > toMs) return false;
      return true;
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function createDowntimeEvent(
  input: Omit<ShopFloorDowntimeEvent, 'id' | 'createdAt' | 'reasonLabelFa' | 'isPlanned'> & {
    reasonLabelFa?: string;
    isPlanned?: boolean;
  },
): ShopFloorDowntimeEvent {
  const state = loadKioskState();
  const matchedReason = DOWNTIME_REASONS.find(r => r.code === input.reasonCode);
  const record: ShopFloorDowntimeEvent = {
    ...input,
    id: `DT-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    reasonLabelFa: input.reasonLabelFa || matchedReason?.labelFa || input.reasonCode || 'توقف خط',
    isPlanned: input.isPlanned ?? matchedReason?.isPlanned ?? false,
    durationMinutes: Math.max(1, Math.round(Number(input.durationMinutes) || 1)),
    createdAt: new Date().toISOString(),
  };
  state.downtimeEvents.unshift(record);
  if (state.downtimeEvents.length > 1000) {
    state.downtimeEvents.length = 1000;
  }
  saveKioskState(state);
  return record;
}

export interface DiePmStatusRow {
  id: string;
  code: string;
  name: string;
  partId: string;
  partCode: string;
  partName: string;
  status: string;
  location: string;
  totalStrokeTarget: number;
  currentStrokes: number;
  lastPmStrokes: number;
  pmIntervalStrokes: number;
  strokesSinceLastPm: number;
  remainingUntilPm: number;
  pmUsagePercent: number;
  lifeUsagePercent: number;
  pmAlertLevel: 'OK' | 'WARNING' | 'OVERDUE';
  lastPmDate: string | null;
  lastPmBy: string | null;
  history: DiePmServiceRecord[];
}

export async function getDiePmStatuses(diesStoreRef: any[]): Promise<{
  summary: {
    totalDies: number;
    overdueCount: number;
    warningCount: number;
    okCount: number;
    totalStrokesLogged: number;
  };
  dies: DiePmStatusRow[];
}> {
  const state = loadKioskState();
  let rawDies: Array<{
    id: string;
    code: string;
    name: string;
    partId: string;
    partCode: string;
    partName: string;
    status: string;
    location: string;
    totalStrokeTarget: number;
    currentStrokes: number;
    lastMaintenanceStrokes: number;
    strokesBetweenSharpening: number;
  }> = [];

  if (isDatabaseUrlConfigured()) {
    try {
      const prisma = getPrismaClient();
      const dbDies = await prisma.die.findMany({
        include: { part: { select: { partNumber: true, name: true } } },
        orderBy: { code: 'asc' },
      });
      rawDies = dbDies.map((d: any) => ({
        id: d.id,
        code: d.code,
        name: d.name,
        partId: d.partId || '',
        partCode: d.part?.partNumber || '',
        partName: d.part?.name || '',
        status: String(d.status || 'READY'),
        location: d.storageLocation || 'انبار قالب‌ها',
        totalStrokeTarget: Number(d.totalStrokeTarget || 200000),
        currentStrokes: Number(d.currentStrokes || 0),
        lastMaintenanceStrokes: Number(d.lastMaintenanceStrokes || 0),
        strokesBetweenSharpening: Number(d.strokesBetweenSharpening || 25000),
      }));
    } catch {
      // fall back to diesStoreRef
    }
  }

  if (rawDies.length === 0 && Array.isArray(diesStoreRef)) {
    rawDies = diesStoreRef.map((d: any) => ({
      id: d.id,
      code: d.code || d.id,
      name: d.name || d.code || 'قالب',
      partId: d.partId || '',
      partCode: d.partCode || '',
      partName: d.partName || '',
      status: String(d.status || 'READY'),
      location: d.location || 'انبار قالب‌ها',
      totalStrokeTarget: Number(d.strokeLifeTarget || d.totalStrokeTarget || 200000),
      currentStrokes: Number(d.currentStrokes || 0),
      lastMaintenanceStrokes: Number(d.lastMaintenanceStrokes || 0),
      strokesBetweenSharpening: Number(d.strokesBetweenSharpening || 25000),
    }));
  }

  const rows: DiePmStatusRow[] = rawDies.map(d => {
    const meta = state.diePmMeta[d.id] || state.diePmMeta[d.code];
    const pmInterval = Math.max(
      500,
      Number(meta?.pmIntervalStrokes || d.strokesBetweenSharpening || 25000),
    );
    const lastPmStrokes = Math.max(
      0,
      meta ? Number(meta.lastPmStrokes || 0) : Number(d.lastMaintenanceStrokes || 0),
    );
    const strokesSinceLastPm = Math.max(0, d.currentStrokes - lastPmStrokes);
    const remainingUntilPm = pmInterval - strokesSinceLastPm;
    const pmUsagePercent = Math.min(200, Math.round((strokesSinceLastPm / pmInterval) * 1000) / 10);
    const lifeUsagePercent =
      d.totalStrokeTarget > 0
        ? Math.min(100, Math.round((d.currentStrokes / d.totalStrokeTarget) * 1000) / 10)
        : 0;

    const pmAlertLevel: 'OK' | 'WARNING' | 'OVERDUE' =
      pmUsagePercent >= 100 ? 'OVERDUE' : pmUsagePercent >= 85 ? 'WARNING' : 'OK';

    return {
      id: d.id,
      code: d.code,
      name: d.name,
      partId: d.partId,
      partCode: d.partCode,
      partName: d.partName,
      status: d.status,
      location: d.location,
      totalStrokeTarget: d.totalStrokeTarget,
      currentStrokes: d.currentStrokes,
      lastPmStrokes,
      pmIntervalStrokes: pmInterval,
      strokesSinceLastPm,
      remainingUntilPm,
      pmUsagePercent,
      lifeUsagePercent,
      pmAlertLevel,
      lastPmDate: meta?.lastPmDate || null,
      lastPmBy: meta?.lastPmBy || null,
      history: meta?.history || [],
    };
  });

  const rank = (lvl: DiePmStatusRow['pmAlertLevel']) =>
    lvl === 'OVERDUE' ? 0 : lvl === 'WARNING' ? 1 : 2;
  rows.sort((a, b) => rank(a.pmAlertLevel) - rank(b.pmAlertLevel) || b.pmUsagePercent - a.pmUsagePercent);

  return {
    summary: {
      totalDies: rows.length,
      overdueCount: rows.filter(r => r.pmAlertLevel === 'OVERDUE').length,
      warningCount: rows.filter(r => r.pmAlertLevel === 'WARNING').length,
      okCount: rows.filter(r => r.pmAlertLevel === 'OK').length,
      totalStrokesLogged: rows.reduce((s, r) => s + r.currentStrokes, 0),
    },
    dies: rows,
  };
}

/**
 * Automatically increments Die stroke counter when shop-floor production is posted.
 * Works safely in both PostgreSQL and memory-fallback modes without ever failing the production post.
 */
export async function incrementDieStrokesFromProduction(params: {
  dieId?: string | null;
  partId?: string | null;
  operationId?: string | null;
  strokesDelta: number;
  diesStoreRef: any[];
}): Promise<{
  dieId: string;
  dieCode: string;
  dieName: string;
  addedStrokes: number;
  currentStrokes: number;
  pmAlertLevel: 'OK' | 'WARNING' | 'OVERDUE';
  remainingUntilPm: number;
} | null> {
  const delta = Math.max(0, Math.round(Number(params.strokesDelta) || 0));
  if (delta <= 0) return null;

  let resolvedDieId = params.dieId ? String(params.dieId).trim() : '';

  if (isDatabaseUrlConfigured()) {
    try {
      const prisma = getPrismaClient();
      if (!resolvedDieId && params.operationId) {
        const op = await prisma.productionOperation.findUnique({
          where: { id: params.operationId },
          select: {
            plannedDieId: true,
            manufacturingOrder: { select: { partId: true } },
          },
        });
        if (op?.plannedDieId) {
          resolvedDieId = op.plannedDieId;
        } else if (op?.manufacturingOrder?.partId) {
          const fallbackDie = await prisma.die.findFirst({
            where: { partId: op.manufacturingOrder.partId, active: true },
            select: { id: true },
          });
          if (fallbackDie) resolvedDieId = fallbackDie.id;
        }
      }
      if (!resolvedDieId && params.partId) {
        const fallbackDie = await prisma.die.findFirst({
          where: { partId: params.partId, active: true },
          select: { id: true },
        });
        if (fallbackDie) resolvedDieId = fallbackDie.id;
      }

      if (resolvedDieId) {
        const updatedDie = await prisma.die.update({
          where: { id: resolvedDieId },
          data: { currentStrokes: { increment: delta } },
          select: {
            id: true,
            code: true,
            name: true,
            currentStrokes: true,
            lastMaintenanceStrokes: true,
            strokesBetweenSharpening: true,
          },
        });
        // Mirror into diesStoreRef
        const memIdx = params.diesStoreRef.findIndex(
          d => d.id === updatedDie.id || d.code === updatedDie.code,
        );
        if (memIdx >= 0) {
          params.diesStoreRef[memIdx].currentStrokes = updatedDie.currentStrokes;
        }
        const state = loadKioskState();
        const meta = state.diePmMeta[updatedDie.id] || state.diePmMeta[updatedDie.code];
        const interval = Math.max(500, Number(meta?.pmIntervalStrokes || updatedDie.strokesBetweenSharpening || 25000));
        const lastPm = meta ? Number(meta.lastPmStrokes || 0) : Number(updatedDie.lastMaintenanceStrokes || 0);
        const sincePm = Math.max(0, updatedDie.currentStrokes - lastPm);
        const pct = (sincePm / interval) * 100;
        return {
          dieId: updatedDie.id,
          dieCode: updatedDie.code,
          dieName: updatedDie.name,
          addedStrokes: delta,
          currentStrokes: updatedDie.currentStrokes,
          pmAlertLevel: pct >= 100 ? 'OVERDUE' : pct >= 85 ? 'WARNING' : 'OK',
          remainingUntilPm: interval - sincePm,
        };
      }
    } catch {
      // fall through to memory store
    }
  }

  // Memory-fallback die lookup
  const memDie =
    (resolvedDieId
      ? params.diesStoreRef.find(d => d.id === resolvedDieId || d.code === resolvedDieId)
      : null) ||
    (params.partId ? params.diesStoreRef.find(d => d.partId === params.partId) : null);

  if (!memDie) return null;
  memDie.currentStrokes = Number(memDie.currentStrokes || 0) + delta;

  const state = loadKioskState();
  const meta = state.diePmMeta[memDie.id] || state.diePmMeta[memDie.code];
  const interval = Math.max(500, Number(meta?.pmIntervalStrokes || memDie.strokesBetweenSharpening || 25000));
  const lastPm = meta ? Number(meta.lastPmStrokes || 0) : 0;
  const sincePm = Math.max(0, memDie.currentStrokes - lastPm);
  const pct = (sincePm / interval) * 100;
  return {
    dieId: memDie.id,
    dieCode: memDie.code,
    dieName: memDie.name,
    addedStrokes: delta,
    currentStrokes: memDie.currentStrokes,
    pmAlertLevel: pct >= 100 ? 'OVERDUE' : pct >= 85 ? 'WARNING' : 'OK',
    remainingUntilPm: interval - sincePm,
  };
}

export async function recordDiePmService(params: {
  dieId: string;
  serviceType: DiePmServiceRecord['serviceType'];
  performedBy: string;
  notes?: string;
  pmIntervalStrokes?: number;
  diesStoreRef: any[];
}): Promise<DiePmServiceRecord> {
  const state = loadKioskState();
  let currentStrokes = 0;
  let dieCode = params.dieId;

  if (isDatabaseUrlConfigured()) {
    try {
      const prisma = getPrismaClient();
      const found = await prisma.die.findFirst({
        where: { OR: [{ id: params.dieId }, { code: params.dieId }] },
      });
      if (found) {
        currentStrokes = Number(found.currentStrokes || 0);
        dieCode = found.code;
        await prisma.die.update({
          where: { id: found.id },
          data: {
            lastMaintenanceStrokes: currentStrokes,
            ...(params.pmIntervalStrokes && params.pmIntervalStrokes >= 500
              ? { strokesBetweenSharpening: Math.round(params.pmIntervalStrokes) }
              : {}),
            status: 'READY',
          },
        });
      }
    } catch {
      // fallback below
    }
  }

  const memDie = params.diesStoreRef.find(d => d.id === params.dieId || d.code === params.dieId);
  if (memDie) {
    if (currentStrokes === 0) currentStrokes = Number(memDie.currentStrokes || 0);
    dieCode = memDie.code || dieCode;
    memDie.status = 'READY';
  }

  const existing = state.diePmMeta[params.dieId] || {
    dieId: params.dieId,
    dieCode,
    pmIntervalStrokes: 25000,
    lastPmStrokes: 0,
    history: [],
  };

  const serviceRecord: DiePmServiceRecord = {
    id: `PM-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    dieId: params.dieId,
    dieCode,
    serviceType: params.serviceType,
    serviceTypeFa: DIE_SERVICE_LABELS[params.serviceType] || params.serviceType,
    strokesAtService: currentStrokes,
    performedBy: params.performedBy || 'مسئول قالب‌سازی',
    notes: params.notes,
    performedAt: new Date().toISOString(),
  };

  existing.dieCode = dieCode;
  existing.lastPmStrokes = currentStrokes;
  existing.lastPmDate = serviceRecord.performedAt;
  existing.lastPmBy = serviceRecord.performedBy;
  if (params.pmIntervalStrokes && params.pmIntervalStrokes >= 500) {
    existing.pmIntervalStrokes = Math.round(params.pmIntervalStrokes);
  }
  existing.history = [serviceRecord, ...(existing.history || [])].slice(0, 50);

  state.diePmMeta[params.dieId] = existing;
  saveKioskState(state);
  return serviceRecord;
}

export async function updateDiePmConfig(params: {
  dieId: string;
  pmIntervalStrokes?: number;
  currentStrokes?: number;
  diesStoreRef: any[];
}): Promise<void> {
  const state = loadKioskState();
  let dieCode = params.dieId;

  if (isDatabaseUrlConfigured()) {
    try {
      const prisma = getPrismaClient();
      const found = await prisma.die.findFirst({
        where: { OR: [{ id: params.dieId }, { code: params.dieId }] },
      });
      if (found) {
        dieCode = found.code;
        await prisma.die.update({
          where: { id: found.id },
          data: {
            ...(params.pmIntervalStrokes && params.pmIntervalStrokes >= 500
              ? { strokesBetweenSharpening: Math.round(params.pmIntervalStrokes) }
              : {}),
            ...(params.currentStrokes != null && params.currentStrokes >= 0
              ? { currentStrokes: Math.round(params.currentStrokes) }
              : {}),
          },
        });
      }
    } catch {
      // fallback below
    }
  }

  const memDie = params.diesStoreRef.find(d => d.id === params.dieId || d.code === params.dieId);
  if (memDie) {
    dieCode = memDie.code || dieCode;
    if (params.currentStrokes != null && params.currentStrokes >= 0) {
      memDie.currentStrokes = Math.round(params.currentStrokes);
    }
  }

  const existing = state.diePmMeta[params.dieId] || {
    dieId: params.dieId,
    dieCode,
    pmIntervalStrokes: 25000,
    lastPmStrokes: 0,
    history: [],
  };
  if (params.pmIntervalStrokes && params.pmIntervalStrokes >= 500) {
    existing.pmIntervalStrokes = Math.round(params.pmIntervalStrokes);
  }
  state.diePmMeta[params.dieId] = existing;
  saveKioskState(state);
}

export async function buildShiftScorecard(params: {
  dateFrom?: string;
  dateTo?: string;
  shiftFilter?: string;
  fallbackLogs: any[];
}) {
  const state = loadKioskState();
  const fromMs = params.dateFrom ? new Date(`${params.dateFrom.slice(0, 10)}T00:00:00.000Z`).getTime() : null;
  const toMs = params.dateTo ? new Date(`${params.dateTo.slice(0, 10)}T23:59:59.999Z`).getTime() : null;

  interface UnifiedProdRow {
    shiftName: string;
    operatorName: string;
    partName: string;
    goodQty: number;
    scrapQty: number;
    reworkQty: number;
    runTimeMinutes: number;
    downtimeMinutes: number;
    downtimeReason: string;
    timestamp: string;
  }

  let prodRows: UnifiedProdRow[] = [];

  if (isDatabaseUrlConfigured()) {
    try {
      const prisma = getPrismaClient();
      const dbReports = await prisma.productionReport.findMany({
        include: {
          shift: { select: { name: true, code: true } },
          operatorUser: { select: { fullName: true } },
          manufacturingOrder: { include: { part: { select: { name: true } } } },
        },
        orderBy: { reportDate: 'desc' },
        take: 1000,
      });
      prodRows = dbReports.map((r: any) => ({
        shiftName: r.shift?.name || 'شیفت صبح',
        operatorName: r.operatorUser?.fullName || (r.notes?.match(/اپراتور:\s*([^|·\n]+)/)?.[1]?.trim()) || 'اپراتور خط',
        partName: r.manufacturingOrder?.part?.name || '',
        goodQty: Number(r.goodQuantity || 0),
        scrapQty: Number(r.scrapQuantity || 0),
        reworkQty: Number(r.reworkQuantity || 0),
        runTimeMinutes: Number(r.runTimeMinutes || 0),
        downtimeMinutes: Number(r.downtimeMinutes || 0),
        downtimeReason: r.downtimeReason || '',
        timestamp: r.reportDate ? new Date(r.reportDate).toISOString() : new Date().toISOString(),
      }));
    } catch {
      // fallback below
    }
  }

  if (prodRows.length === 0 && Array.isArray(params.fallbackLogs)) {
    prodRows = params.fallbackLogs
      .filter((l: any) => l.activityType === 'PRODUCTION_RUN')
      .map((l: any) => ({
        shiftName: l.shiftName || 'شیفت صبح',
        operatorName: l.operatorName || 'اپراتور خط',
        partName: l.partName || '',
        goodQty: Number(l.goodQty || l.quantity || 0),
        scrapQty: Number(l.scrapQty || 0),
        reworkQty: Number(l.reworkQty || 0),
        runTimeMinutes: Number(l.runTimeMinutes || 0),
        downtimeMinutes: Number(l.downtimeMinutes || 0),
        downtimeReason: l.downtimeReason || '',
        timestamp: l.timestamp || new Date().toISOString(),
      }));
  }

  // Filter by date & shift
  const matchesShift = (name: string) => {
    if (!params.shiftFilter || params.shiftFilter === 'ALL') return true;
    return name.includes(params.shiftFilter);
  };

  const filteredProd = prodRows.filter(r => {
    if (!matchesShift(r.shiftName)) return false;
    const ts = new Date(r.timestamp).getTime();
    if (fromMs && Number.isFinite(ts) && ts < fromMs) return false;
    if (toMs && Number.isFinite(ts) && ts > toMs) return false;
    return true;
  });

  const filteredDowntime = listDowntimeEvents({
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
  }).filter(ev => matchesShift(ev.shiftName));

  const filteredFai = state.firstArticleInspections.filter(rec => {
    if (!matchesShift(rec.shiftName)) return false;
    const ts = new Date(rec.inspectedAt).getTime();
    if (fromMs && Number.isFinite(ts) && ts < fromMs) return false;
    if (toMs && Number.isFinite(ts) && ts > toMs) return false;
    return true;
  });

  // Aggregate by Shift
  const shiftMap = new Map<
    string,
    {
      shiftName: string;
      goodQty: number;
      scrapQty: number;
      reworkQty: number;
      reportsCount: number;
      runTimeMinutes: number;
      downtimeMinutes: number;
      faiApproved: number;
      faiTotal: number;
      reasonMinutes: Map<string, number>;
    }
  >();

  const ensureShift = (name: string) => {
    const key = name || 'شیفت صبح';
    if (!shiftMap.has(key)) {
      shiftMap.set(key, {
        shiftName: key,
        goodQty: 0,
        scrapQty: 0,
        reworkQty: 0,
        reportsCount: 0,
        runTimeMinutes: 0,
        downtimeMinutes: 0,
        faiApproved: 0,
        faiTotal: 0,
        reasonMinutes: new Map(),
      });
    }
    return shiftMap.get(key)!;
  };

  // Aggregate by Operator
  const opMap = new Map<
    string,
    {
      operatorName: string;
      primaryShift: string;
      goodQty: number;
      scrapQty: number;
      reworkQty: number;
      reportsCount: number;
      downtimeMinutes: number;
      parts: Set<string>;
    }
  >();

  const ensureOperator = (name: string, shiftName: string) => {
    const key = (name || 'اپراتور خط').trim() || 'اپراتور خط';
    if (!opMap.has(key)) {
      opMap.set(key, {
        operatorName: key,
        primaryShift: shiftName || 'شیفت صبح',
        goodQty: 0,
        scrapQty: 0,
        reworkQty: 0,
        reportsCount: 0,
        downtimeMinutes: 0,
        parts: new Set(),
      });
    }
    return opMap.get(key)!;
  };

  const downtimeParetoMap = new Map<string, { labelFa: string; minutes: number; count: number }>();

  for (const r of filteredProd) {
    const sh = ensureShift(r.shiftName);
    sh.goodQty += r.goodQty;
    sh.scrapQty += r.scrapQty;
    sh.reworkQty += r.reworkQty;
    sh.reportsCount += 1;
    sh.runTimeMinutes += r.runTimeMinutes;
    sh.downtimeMinutes += r.downtimeMinutes;
    if (r.downtimeMinutes > 0) {
      const reason = r.downtimeReason || 'سایر توقفات خط';
      sh.reasonMinutes.set(reason, (sh.reasonMinutes.get(reason) || 0) + r.downtimeMinutes);
      const dp = downtimeParetoMap.get(reason) || { labelFa: reason, minutes: 0, count: 0 };
      dp.minutes += r.downtimeMinutes;
      dp.count += 1;
      downtimeParetoMap.set(reason, dp);
    }

    const op = ensureOperator(r.operatorName, r.shiftName);
    op.goodQty += r.goodQty;
    op.scrapQty += r.scrapQty;
    op.reworkQty += r.reworkQty;
    op.reportsCount += 1;
    op.downtimeMinutes += r.downtimeMinutes;
    if (r.partName) op.parts.add(r.partName);
  }

  for (const ev of filteredDowntime) {
    const sh = ensureShift(ev.shiftName);
    sh.downtimeMinutes += ev.durationMinutes;
    sh.reasonMinutes.set(
      ev.reasonLabelFa,
      (sh.reasonMinutes.get(ev.reasonLabelFa) || 0) + ev.durationMinutes,
    );
    const dp = downtimeParetoMap.get(ev.reasonLabelFa) || {
      labelFa: ev.reasonLabelFa,
      minutes: 0,
      count: 0,
    };
    dp.minutes += ev.durationMinutes;
    dp.count += 1;
    downtimeParetoMap.set(ev.reasonLabelFa, dp);

    if (ev.operatorName) {
      const op = ensureOperator(ev.operatorName, ev.shiftName);
      op.downtimeMinutes += ev.durationMinutes;
    }
  }

  for (const f of filteredFai) {
    const sh = ensureShift(f.shiftName);
    sh.faiTotal += 1;
    if (f.status === 'APPROVED' || f.status === 'CONDITIONAL') {
      sh.faiApproved += 1;
    }
  }

  const shifts = Array.from(shiftMap.values()).map(sh => {
    const totalPcs = sh.goodQty + sh.scrapQty;
    const scrapRatePercent = totalPcs > 0 ? Math.round((sh.scrapQty / totalPcs) * 1000) / 10 : 0;
    let topDowntimeReason = '—';
    let maxMin = 0;
    for (const [label, mins] of sh.reasonMinutes.entries()) {
      if (mins > maxMin) {
        maxMin = mins;
        topDowntimeReason = label;
      }
    }
    return {
      shiftName: sh.shiftName,
      goodQty: sh.goodQty,
      scrapQty: sh.scrapQty,
      reworkQty: sh.reworkQty,
      scrapRatePercent,
      reportsCount: sh.reportsCount,
      runTimeMinutes: sh.runTimeMinutes,
      downtimeMinutes: sh.downtimeMinutes,
      faiApproved: sh.faiApproved,
      faiTotal: sh.faiTotal,
      topDowntimeReason,
    };
  });

  const operators = Array.from(opMap.values())
    .map(op => {
      const totalPcs = op.goodQty + op.scrapQty;
      const scrapRatePercent = totalPcs > 0 ? Math.round((op.scrapQty / totalPcs) * 1000) / 10 : 0;
      const qualityScore = Math.max(0, 100 - scrapRatePercent * 6);
      const downtimePenalty = Math.min(35, op.downtimeMinutes * 0.25);
      const productivityScore = Math.max(0, Math.min(100, Math.round(qualityScore - downtimePenalty)));
      return {
        operatorName: op.operatorName,
        primaryShift: op.primaryShift,
        goodQty: op.goodQty,
        scrapQty: op.scrapQty,
        reworkQty: op.reworkQty,
        scrapRatePercent,
        reportsCount: op.reportsCount,
        downtimeMinutes: op.downtimeMinutes,
        productivityScore,
        recentParts: Array.from(op.parts).slice(0, 4),
      };
    })
    .sort((a, b) => b.goodQty - a.goodQty || b.productivityScore - a.productivityScore);

  const totalDowntimeMinutes = Array.from(downtimeParetoMap.values()).reduce(
    (s, r) => s + r.minutes,
    0,
  );
  const downtimePareto = Array.from(downtimeParetoMap.values())
    .map(item => ({
      reasonLabelFa: item.labelFa,
      totalMinutes: item.minutes,
      eventCount: item.count,
      sharePercent:
        totalDowntimeMinutes > 0 ? Math.round((item.minutes / totalDowntimeMinutes) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.totalMinutes - a.totalMinutes);

  const totalGoodQty = shifts.reduce((s, x) => s + x.goodQty, 0);
  const totalScrapQty = shifts.reduce((s, x) => s + x.scrapQty, 0);
  const totalPcs = totalGoodQty + totalScrapQty;

  return {
    summary: {
      totalGoodQty,
      totalScrapQty,
      overallScrapRatePercent:
        totalPcs > 0 ? Math.round((totalScrapQty / totalPcs) * 1000) / 10 : 0,
      totalDowntimeMinutes,
      totalDowntimeEvents: filteredDowntime.length,
      totalFaiCount: filteredFai.length,
      faiApprovedCount: filteredFai.filter(f => f.status === 'APPROVED' || f.status === 'CONDITIONAL').length,
      activeOperatorsCount: operators.length,
    },
    shifts,
    operators,
    downtimePareto,
    recentDowntimeEvents: filteredDowntime.slice(0, 30),
    recentFaiRecords: filteredFai.slice(0, 30),
  };
}
