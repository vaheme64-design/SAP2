import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import { assertGaugeUsableForMeasurement } from './gaugeCalibrationService';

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
  gaugeId?: string | null;
  gaugeCode?: string | null;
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

// Optional test-only Prisma client override
let testPrismaOverride: any = null;
export function __setShopFloorPrismaForTests(prismaMock: any | null): void {
  testPrismaOverride = prismaMock;
}

function getDbClient(): any | null {
  if (testPrismaOverride) return testPrismaOverride;
  if (!isDatabaseUrlConfigured()) return null;
  return getPrismaClient();
}

// Memory fallback ONLY when DATABASE_URL is absent (no JSON disk files!)
const memoryFallback = {
  firstArticleInspections: [] as FirstArticleInspectionRecord[],
  downtimeEvents: [] as ShopFloorDowntimeEvent[],
  diePmMeta: {} as Record<string, DiePmMetaEntry>,
};

function mapDbFaiToRecord(row: any): FirstArticleInspectionRecord {
  const payload =
    row.measurementsJson && typeof row.measurementsJson === 'object' && !Array.isArray(row.measurementsJson)
      ? row.measurementsJson
      : {};
  const checklist = payload.checklist && typeof payload.checklist === 'object'
    ? {
        dimensionsOk: Boolean(payload.checklist.dimensionsOk),
        surfaceOk: Boolean(payload.checklist.surfaceOk),
        punchingOk: Boolean(payload.checklist.punchingOk),
        thicknessOk: Boolean(payload.checklist.thicknessOk),
      }
    : { dimensionsOk: true, surfaceOk: true, punchingOk: true, thicknessOk: true };

  const rawStatus = String(row.status || 'APPROVED').toUpperCase();
  const status: FaiStatus =
    rawStatus === 'PASSED' || rawStatus === 'APPROVED'
      ? 'APPROVED'
      : rawStatus === 'CONDITIONAL'
        ? 'CONDITIONAL'
        : 'REJECTED';

  return {
    id: row.id,
    moId: row.manufacturingOrderId || payload.moId || '',
    moNumber: row.moNumber,
    operationId: row.productionOperationId || payload.operationId || '',
    stepNumber: Number(row.stepNumber || 10),
    stepName: row.stepName || '',
    partId: row.partId || payload.partId || '',
    partCode: row.partNumber || '',
    partName: row.partName || '',
    machineId: row.machineId || payload.machineId || null,
    machineName: row.machineName || null,
    dieId: row.dieId || payload.dieId || null,
    dieCode: row.dieCode || null,
    shiftId: row.shiftCode || 'SHIFT-1',
    shiftName: payload.shiftName || row.shiftCode || 'شیفت صبح',
    inspectorName: row.inspectorName || 'بازرس QC',
    status,
    checklist,
    notes: row.notes || undefined,
    inspectedAt: row.inspectedAt ? new Date(row.inspectedAt).toISOString() : new Date().toISOString(),
  };
}

function mapDbDowntimeToEvent(row: any): ShopFloorDowntimeEvent {
  const matchedReason = DOWNTIME_REASONS.find(r => r.code === row.reasonCode);
  let meta: any = {};
  let cleanNotes = row.notes || undefined;
  if (typeof row.notes === 'string' && row.notes.startsWith('__META__:')) {
    try {
      const idx = row.notes.indexOf('\n');
      const jsonPart = idx >= 0 ? row.notes.slice(9, idx) : row.notes.slice(9);
      meta = JSON.parse(jsonPart);
      cleanNotes = idx >= 0 ? row.notes.slice(idx + 1) || undefined : undefined;
    } catch {
      // keep raw notes
    }
  }
  return {
    id: row.id,
    moId: row.manufacturingOrderId || meta.moId || null,
    moNumber: row.moNumber || null,
    operationId: meta.operationId || null,
    stepName: meta.stepName || null,
    machineId: row.machineId || meta.machineId || null,
    machineCode: row.machineCode || null,
    machineName: row.machineName || row.machineCode || 'دستگاه خط',
    dieId: meta.dieId || null,
    dieCode: meta.dieCode || null,
    shiftId: row.shiftCode || 'SHIFT-1',
    shiftName: meta.shiftName || row.shiftCode || 'شیفت صبح',
    operatorName: row.operatorName || 'اپراتور خط',
    reasonCode: row.reasonCode,
    reasonLabelFa: row.reasonLabel || matchedReason?.labelFa || row.reasonCode,
    isPlanned: meta.isPlanned ?? matchedReason?.isPlanned ?? false,
    durationMinutes: Number(row.durationMinutes || 1),
    startedAt: row.startedAt ? new Date(row.startedAt).toISOString() : new Date().toISOString(),
    endedAt: row.endedAt ? new Date(row.endedAt).toISOString() : new Date().toISOString(),
    notes: cleanNotes,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString(),
  };
}

function mapDbDiePmLogToRecord(row: any): DiePmServiceRecord {
  const rawType = String(row.serviceType || 'SHARPENING') as DiePmServiceRecord['serviceType'];
  const serviceType: DiePmServiceRecord['serviceType'] =
    rawType in DIE_SERVICE_LABELS ? rawType : 'SHARPENING';
  return {
    id: row.id,
    dieId: row.dieId || row.dieCode,
    dieCode: row.dieCode,
    serviceType,
    serviceTypeFa: DIE_SERVICE_LABELS[serviceType] || serviceType,
    strokesAtService: Number(row.strokesAtService || 0),
    performedBy: row.performedBy || 'مسئول قالب‌سازی',
    notes: row.notes || undefined,
    performedAt: row.performedAt ? new Date(row.performedAt).toISOString() : new Date().toISOString(),
  };
}

export async function listFirstArticleInspections(filter?: {
  moId?: string;
  operationId?: string;
}): Promise<FirstArticleInspectionRecord[]> {
  const prisma = getDbClient();
  if (prisma?.firstArticleInspection) {
    const rows = await prisma.firstArticleInspection.findMany({
      orderBy: { inspectedAt: 'desc' },
      take: 500,
    });
    return rows
      .map(mapDbFaiToRecord)
      .filter((rec: FirstArticleInspectionRecord) => {
        if (filter?.moId && rec.moId !== filter.moId && rec.moNumber !== filter.moId) return false;
        if (filter?.operationId && rec.operationId !== filter.operationId) return false;
        return true;
      });
  }

  return memoryFallback.firstArticleInspections
    .filter(rec => {
      if (filter?.moId && rec.moId !== filter.moId && rec.moNumber !== filter.moId) return false;
      if (filter?.operationId && rec.operationId !== filter.operationId) return false;
      return true;
    })
    .sort((a, b) => new Date(b.inspectedAt).getTime() - new Date(a.inspectedAt).getTime());
}

export async function createFirstArticleInspection(
  input: Omit<FirstArticleInspectionRecord, 'id' | 'inspectedAt'> & { inspectedAt?: string },
): Promise<FirstArticleInspectionRecord> {
  const inspectedAtIso = input.inspectedAt || new Date().toISOString();
  const faiNumber = `FAI-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

  const prisma = getDbClient();
  let verifiedGauge: { id: string; assetCode: string } | null = null;
  if (input.gaugeId || input.gaugeCode) {
    const check = await assertGaugeUsableForMeasurement(input.gaugeId || input.gaugeCode, prisma);
    if (check) verifiedGauge = { id: check.id, assetCode: check.assetCode };
  }
  if (prisma?.firstArticleInspection) {
    const [moMatch, opMatch, partMatch, machineMatch, dieMatch] = await Promise.all([
      input.moId || input.moNumber
        ? prisma.manufacturingOrder?.findFirst?.({
            where: { OR: [{ id: input.moId || '' }, { moNumber: input.moNumber || '' }] },
            select: { id: true },
          })
        : null,
      input.operationId
        ? prisma.productionOperation?.findUnique?.({ where: { id: input.operationId }, select: { id: true } })
        : null,
      input.partId || input.partCode
        ? prisma.part?.findFirst?.({
            where: { OR: [{ id: input.partId || '' }, { partNumber: input.partCode || '' }] },
            select: { id: true },
          })
        : null,
      input.machineId
        ? prisma.machine?.findFirst?.({
            where: { OR: [{ id: input.machineId }, { code: input.machineId }] },
            select: { id: true, code: true },
          })
        : null,
      input.dieId || input.dieCode
        ? prisma.die?.findFirst?.({
            where: { OR: [{ id: input.dieId || '' }, { code: input.dieCode || '' }] },
            select: { id: true, code: true },
          })
        : null,
    ]);

    const created = await prisma.firstArticleInspection.create({
      data: {
        faiNumber,
        manufacturingOrderId: moMatch?.id || null,
        moNumber: input.moNumber || 'MO-UNKNOWN',
        productionOperationId: opMatch?.id || null,
        partId: partMatch?.id || null,
        partNumber: input.partCode || '',
        partName: input.partName || '',
        stepNumber: Number(input.stepNumber || 10),
        stepName: input.stepName || '',
        machineId: machineMatch?.id || null,
        machineCode: machineMatch?.code || null,
        machineName: input.machineName || null,
        dieId: dieMatch?.id || null,
        dieCode: dieMatch?.code || input.dieCode || null,
        gaugeId: verifiedGauge?.id || null,
        gaugeCode: verifiedGauge?.assetCode || input.gaugeCode || null,
        shiftCode: input.shiftId || 'SHIFT-1',
        operatorName: input.inspectorName || 'اپراتور خط',
        inspectorName: input.inspectorName || 'بازرس کنترل کیفیت (QC)',
        sampleSize: 3,
        status: input.status === 'APPROVED' ? 'PASSED' : input.status,
        measurementsJson: {
          checklist: input.checklist,
          shiftName: input.shiftName,
          moId: input.moId,
          operationId: input.operationId,
          partId: input.partId,
          machineId: input.machineId,
          dieId: input.dieId,
        },
        notes: input.notes || null,
        inspectedAt: new Date(inspectedAtIso),
      },
    });
    return mapDbFaiToRecord(created);
  }

  const record: FirstArticleInspectionRecord = {
    ...input,
    id: faiNumber,
    inspectedAt: inspectedAtIso,
  };
  memoryFallback.firstArticleInspections.unshift(record);
  if (memoryFallback.firstArticleInspections.length > 500) {
    memoryFallback.firstArticleInspections.length = 500;
  }
  return record;
}

export async function listDowntimeEvents(filter?: {
  shiftId?: string;
  machineId?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<ShopFloorDowntimeEvent[]> {
  const fromMs = filter?.dateFrom ? new Date(`${filter.dateFrom.slice(0, 10)}T00:00:00.000Z`).getTime() : null;
  const toMs = filter?.dateTo ? new Date(`${filter.dateTo.slice(0, 10)}T23:59:59.999Z`).getTime() : null;

  const prisma = getDbClient();
  let list: ShopFloorDowntimeEvent[];

  if (prisma?.machineDowntimeEvent) {
    const where: any = {};
    if (fromMs || toMs) {
      where.startedAt = {
        ...(fromMs ? { gte: new Date(fromMs) } : {}),
        ...(toMs ? { lte: new Date(toMs) } : {}),
      };
    }
    const rows = await prisma.machineDowntimeEvent.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });
    list = rows.map(mapDbDowntimeToEvent);
  } else {
    list = [...memoryFallback.downtimeEvents];
  }

  return list
    .filter(ev => {
      if (filter?.shiftId && filter.shiftId !== 'ALL' && ev.shiftId !== filter.shiftId && ev.shiftName !== filter.shiftId) {
        return false;
      }
      if (filter?.machineId && ev.machineId !== filter.machineId && ev.machineCode !== filter.machineId) {
        return false;
      }
      const ts = new Date(ev.startedAt || ev.createdAt).getTime();
      if (fromMs && Number.isFinite(ts) && ts < fromMs) return false;
      if (toMs && Number.isFinite(ts) && ts > toMs) return false;
      return true;
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export async function createDowntimeEvent(
  input: Omit<ShopFloorDowntimeEvent, 'id' | 'createdAt' | 'reasonLabelFa' | 'isPlanned'> & {
    reasonLabelFa?: string;
    isPlanned?: boolean;
  },
): Promise<ShopFloorDowntimeEvent> {
  const matchedReason = DOWNTIME_REASONS.find(r => r.code === input.reasonCode);
  const reasonLabelFa = input.reasonLabelFa || matchedReason?.labelFa || input.reasonCode || 'توقف خط';
  const isPlanned = input.isPlanned ?? matchedReason?.isPlanned ?? false;
  const durationMinutes = Math.max(1, Math.round(Number(input.durationMinutes) || 1));
  const eventNumber = `DT-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;

  const prisma = getDbClient();
  if (prisma?.machineDowntimeEvent) {
    const [machineMatch, moMatch] = await Promise.all([
      input.machineId || input.machineCode
        ? prisma.machine?.findFirst?.({
            where: {
              OR: [
                ...(input.machineId ? [{ id: input.machineId }] : []),
                ...(input.machineCode ? [{ code: input.machineCode }] : []),
              ],
            },
            select: { id: true, code: true, name: true },
          })
        : null,
      input.moId || input.moNumber
        ? prisma.manufacturingOrder?.findFirst?.({
            where: {
              OR: [
                ...(input.moId ? [{ id: input.moId }] : []),
                ...(input.moNumber ? [{ moNumber: input.moNumber }] : []),
              ],
            },
            select: { id: true },
          })
        : null,
    ]);

    const meta = {
      moId: input.moId || null,
      operationId: input.operationId || null,
      stepName: input.stepName || null,
      machineId: input.machineId || null,
      dieId: input.dieId || null,
      dieCode: input.dieCode || null,
      shiftName: input.shiftName,
      isPlanned,
    };
    const encodedNotes = `__META__:${JSON.stringify(meta)}${input.notes ? `\n${input.notes}` : ''}`;

    const created = await prisma.machineDowntimeEvent.create({
      data: {
        eventNumber,
        machineId: machineMatch?.id || null,
        machineCode: machineMatch?.code || input.machineCode || input.machineId || 'MACHINE',
        machineName: input.machineName || machineMatch?.name || 'دستگاه خط تولید',
        manufacturingOrderId: moMatch?.id || null,
        moNumber: input.moNumber || null,
        shiftCode: input.shiftId || 'SHIFT-1',
        reasonCode: input.reasonCode || 'OPERATOR_OTHER',
        reasonLabel: reasonLabelFa,
        durationMinutes,
        operatorName: input.operatorName || 'اپراتور خط',
        notes: encodedNotes,
        startedAt: input.startedAt ? new Date(input.startedAt) : new Date(),
        endedAt: input.endedAt ? new Date(input.endedAt) : new Date(),
      },
    });
    return mapDbDowntimeToEvent(created);
  }

  const record: ShopFloorDowntimeEvent = {
    ...input,
    id: eventNumber,
    reasonLabelFa,
    isPlanned,
    durationMinutes,
    createdAt: new Date().toISOString(),
  };
  memoryFallback.downtimeEvents.unshift(record);
  if (memoryFallback.downtimeEvents.length > 1000) {
    memoryFallback.downtimeEvents.length = 1000;
  }
  return record;
}

export async function getDiePmStatuses(diesStoreRef: any[] = []): Promise<{
  summary: {
    totalDies: number;
    overdueCount: number;
    warningCount: number;
    okCount: number;
    totalStrokesLogged: number;
  };
  dies: DiePmStatusRow[];
}> {
  const prisma = getDbClient();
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

  const dbHistoryByDie = new Map<string, DiePmServiceRecord[]>();

  if (prisma?.die) {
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

    if (prisma.diePmServiceLog) {
      const dbLogs = await prisma.diePmServiceLog.findMany({
        orderBy: { performedAt: 'desc' },
        take: 500,
      });
      for (const row of dbLogs) {
        if (row.serviceType === 'CONFIG_UPDATE') continue;
        const mapped = mapDbDiePmLogToRecord(row);
        const keys = [row.dieId, row.dieCode].filter(Boolean) as string[];
        for (const k of keys) {
          const list = dbHistoryByDie.get(k) || [];
          list.push(mapped);
          dbHistoryByDie.set(k, list);
        }
      }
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
    const dbHist = dbHistoryByDie.get(d.id) || dbHistoryByDie.get(d.code);
    const memMeta = memoryFallback.diePmMeta[d.id] || memoryFallback.diePmMeta[d.code];
    const history = dbHist && dbHist.length > 0 ? dbHist : memMeta?.history || [];
    const latestService = history[0] || null;

    const pmInterval = Math.max(
      500,
      Number(d.strokesBetweenSharpening || memMeta?.pmIntervalStrokes || 25000),
    );
    const lastPmStrokes = Math.max(
      0,
      d.lastMaintenanceStrokes > 0
        ? d.lastMaintenanceStrokes
        : latestService
          ? latestService.strokesAtService
          : Number(memMeta?.lastPmStrokes || 0),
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
      lastPmDate: latestService?.performedAt || memMeta?.lastPmDate || null,
      lastPmBy: latestService?.performedBy || memMeta?.lastPmBy || null,
      history,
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

export async function incrementDieStrokesFromProduction(params: {
  dieId?: string | null;
  partId?: string | null;
  operationId?: string | null;
  strokesDelta: number;
  diesStoreRef?: any[];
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
  const prisma = getDbClient();

  if (prisma?.die) {
    if (!resolvedDieId && params.operationId && prisma.productionOperation) {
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
      const diesRef = Array.isArray(params.diesStoreRef) ? params.diesStoreRef : [];
      const memIdx = diesRef.findIndex(
        d => d.id === updatedDie.id || d.code === updatedDie.code,
      );
      if (memIdx >= 0) {
        diesRef[memIdx].currentStrokes = updatedDie.currentStrokes;
      }
      const interval = Math.max(500, Number(updatedDie.strokesBetweenSharpening || 25000));
      const lastPm = Number(updatedDie.lastMaintenanceStrokes || 0);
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
  }

  const diesRef = Array.isArray(params.diesStoreRef) ? params.diesStoreRef : [];
  const memDie =
    (resolvedDieId
      ? diesRef.find(d => d.id === resolvedDieId || d.code === resolvedDieId)
      : null) ||
    (params.partId ? diesRef.find(d => d.partId === params.partId) : null);

  if (!memDie) return null;
  memDie.currentStrokes = Number(memDie.currentStrokes || 0) + delta;

  const meta = memoryFallback.diePmMeta[memDie.id] || memoryFallback.diePmMeta[memDie.code];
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
  diesStoreRef?: any[];
}): Promise<DiePmServiceRecord> {
  const prisma = getDbClient();
  let currentStrokes = 0;
  let dieCode = params.dieId;
  let dieName = params.dieId;
  let resolvedDieId: string | null = null;
  let nextLimit = params.pmIntervalStrokes && params.pmIntervalStrokes >= 500
    ? Math.round(params.pmIntervalStrokes)
    : 25000;

  const diesRef = Array.isArray(params.diesStoreRef) ? params.diesStoreRef : [];
  const memDie = diesRef.find(d => d.id === params.dieId || d.code === params.dieId);
  if (memDie) {
    currentStrokes = Number(memDie.currentStrokes || 0);
    dieCode = memDie.code || dieCode;
    dieName = memDie.name || dieName;
    memDie.status = 'READY';
    memDie.lastMaintenanceStrokes = currentStrokes;
    if (params.pmIntervalStrokes && params.pmIntervalStrokes >= 500) {
      memDie.strokesBetweenSharpening = Math.round(params.pmIntervalStrokes);
    }
  }

  if (prisma?.diePmServiceLog) {
    const found = prisma.die
      ? await prisma.die.findFirst({
          where: { OR: [{ id: params.dieId }, { code: params.dieId }] },
        })
      : null;

    if (found) {
      resolvedDieId = found.id;
      currentStrokes = Number(found.currentStrokes || currentStrokes);
      dieCode = found.code;
      dieName = found.name;
      nextLimit =
        params.pmIntervalStrokes && params.pmIntervalStrokes >= 500
          ? Math.round(params.pmIntervalStrokes)
          : Number(found.strokesBetweenSharpening || 25000);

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

    const createdLog = await prisma.diePmServiceLog.create({
      data: {
        dieId: resolvedDieId,
        dieCode,
        dieName,
        serviceType: params.serviceType,
        strokesAtService: currentStrokes,
        nextLimitStrokes: nextLimit,
        performedBy: params.performedBy || 'مسئول قالب‌سازی',
        notes: params.notes || null,
        performedAt: new Date(),
      },
    });
    return mapDbDiePmLogToRecord(createdLog);
  }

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

  const existing = memoryFallback.diePmMeta[params.dieId] || {
    dieId: params.dieId,
    dieCode,
    pmIntervalStrokes: nextLimit,
    lastPmStrokes: 0,
    history: [],
  };
  existing.dieCode = dieCode;
  existing.lastPmStrokes = currentStrokes;
  existing.lastPmDate = serviceRecord.performedAt;
  existing.lastPmBy = serviceRecord.performedBy;
  existing.pmIntervalStrokes = nextLimit;
  existing.history = [serviceRecord, ...(existing.history || [])].slice(0, 50);
  memoryFallback.diePmMeta[params.dieId] = existing;
  return serviceRecord;
}

export async function updateDiePmConfig(params: {
  dieId: string;
  pmIntervalStrokes?: number;
  currentStrokes?: number;
  diesStoreRef: any[];
}): Promise<void> {
  const prisma = getDbClient();
  let dieCode = params.dieId;
  let dieName = params.dieId;

  if (prisma?.die) {
    const found = await prisma.die.findFirst({
      where: { OR: [{ id: params.dieId }, { code: params.dieId }] },
    });
    if (found) {
      dieCode = found.code;
      dieName = found.name;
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
      if (prisma.diePmServiceLog) {
        await prisma.diePmServiceLog.create({
          data: {
            dieId: found.id,
            dieCode,
            dieName,
            serviceType: 'CONFIG_UPDATE',
            strokesAtService:
              params.currentStrokes != null ? Math.round(params.currentStrokes) : Number(found.currentStrokes || 0),
            nextLimitStrokes:
              params.pmIntervalStrokes && params.pmIntervalStrokes >= 500
                ? Math.round(params.pmIntervalStrokes)
                : Number(found.strokesBetweenSharpening || 25000),
            performedBy: 'تنظیم سیستمی قالب',
            notes: 'به‌روزرسانی آستانه سرویس یا شمارنده ضرب قالب',
          },
        });
      }
    }
  }

  const memDie = params.diesStoreRef.find(d => d.id === params.dieId || d.code === params.dieId);
  if (memDie) {
    dieCode = memDie.code || dieCode;
    if (params.currentStrokes != null && params.currentStrokes >= 0) {
      memDie.currentStrokes = Math.round(params.currentStrokes);
    }
    if (params.pmIntervalStrokes && params.pmIntervalStrokes >= 500) {
      memDie.strokesBetweenSharpening = Math.round(params.pmIntervalStrokes);
    }
  }

  const existing = memoryFallback.diePmMeta[params.dieId] || {
    dieId: params.dieId,
    dieCode,
    pmIntervalStrokes: 25000,
    lastPmStrokes: 0,
    history: [],
  };
  if (params.pmIntervalStrokes && params.pmIntervalStrokes >= 500) {
    existing.pmIntervalStrokes = Math.round(params.pmIntervalStrokes);
  }
  memoryFallback.diePmMeta[params.dieId] = existing;
}

export async function buildShiftScorecard(params: {
  dateFrom?: string;
  dateTo?: string;
  shiftFilter?: string;
  fallbackLogs: any[];
}) {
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
  const prisma = getDbClient();

  if (prisma?.productionReport) {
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
      operatorName:
        r.operatorUser?.fullName ||
        r.notes?.match(/اپراتور:\s*([^|·\n]+)/)?.[1]?.trim() ||
        'اپراتور خط',
      partName: r.manufacturingOrder?.part?.name || '',
      goodQty: Number(r.goodQuantity || 0),
      scrapQty: Number(r.scrapQuantity || 0),
      reworkQty: Number(r.reworkQuantity || 0),
      runTimeMinutes: Number(r.runTimeMinutes || 0),
      downtimeMinutes: Number(r.downtimeMinutes || 0),
      downtimeReason: r.downtimeReason || '',
      timestamp: r.reportDate ? new Date(r.reportDate).toISOString() : new Date().toISOString(),
    }));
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

  const [allDowntime, allFai] = await Promise.all([
    listDowntimeEvents({ dateFrom: params.dateFrom, dateTo: params.dateTo }),
    listFirstArticleInspections(),
  ]);

  const filteredDowntime = allDowntime.filter(ev => matchesShift(ev.shiftName));
  const filteredFai = allFai.filter(rec => {
    if (!matchesShift(rec.shiftName)) return false;
    const ts = new Date(rec.inspectedAt).getTime();
    if (fromMs && Number.isFinite(ts) && ts < fromMs) return false;
    if (toMs && Number.isFinite(ts) && ts > toMs) return false;
    return true;
  });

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
