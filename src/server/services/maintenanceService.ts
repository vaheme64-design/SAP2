import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';

export interface MaintenanceSpareUsageItem {
  partId?: string;
  partCode?: string;
  partName?: string;
  quantity: number;
  unitCost?: number;
}

export interface MaintenanceRequestDto {
  id: string;
  requestCode: string;
  title: string;
  machineId?: string;
  machineCode: string;
  machineName: string;
  dieMoldId?: string;
  dieMoldName?: string;
  type: 'CORRECTIVE' | 'PREVENTIVE' | 'PREDICTIVE';
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  stage: 'NEW' | 'IN_PROGRESS' | 'WAITING_SPARES' | 'REPAIRED' | 'CLOSED' | 'CANCELLED';
  failureCategory: string;
  description: string;
  reportedBy: string;
  assignedTechnician: string;
  team: string;
  requestedDate: string;
  startedDate?: string;
  completedDate?: string;
  downtimeMinutes: number;
  sparePartsUsed: MaintenanceSpareUsageItem[];
  rootCauseNotes: string;
  preventiveActionNotes: string;
  costEstimate: number;
}

export interface PreventiveMaintenancePlanDto {
  id: string;
  planCode: string;
  machineId?: string;
  machineCode: string;
  machineName: string;
  title: string;
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'STROKE_BASED';
  strokeInterval?: number;
  currentStrokeCounter?: number;
  estimatedDurationMinutes: number;
  assignedTeam: string;
  lastPerformedDate?: string;
  nextDueDate: string;
  status: 'SCHEDULED' | 'DUE' | 'IN_PROGRESS' | 'COMPLETED' | 'OVERDUE';
  checklistItems: any[];
}

export interface MaintenanceSparePartDto {
  id: string;
  code: string;
  name: string;
  category: string;
  currentStock: number;
  minStockAlert: number;
  unit: string;
  compatibleMachines: string[];
  storageLocation: string;
  unitPrice: number;
}

export interface TpmMetricsDto {
  mtbfHours: number;
  mttrHours: number;
  availabilityRatePercent: number;
  overallOeePercent: number | null;
  totalDowntimeHours: number;
  breakdownCount: number;
  preventiveComplianceRate: number;
  pmpRatio: number;
  topFailureCauses: Array<{
    cause: string;
    downtimeMinutes: number;
    count: number;
    percentage: number;
  }>;
}

// Optional test-only Prisma override
let testPrismaOverride: any = null;
export function __setMaintenancePrismaForTests(prismaMock: any | null): void {
  testPrismaOverride = prismaMock;
}

function getDbClient(): any | null {
  if (testPrismaOverride) return testPrismaOverride;
  if (!isDatabaseUrlConfigured()) return null;
  return getPrismaClient();
}

// Memory fallback ONLY when DATABASE_URL is absent
const memoryFallback = {
  requests: [] as MaintenanceRequestDto[],
  pmPlans: [] as PreventiveMaintenancePlanDto[],
  spareParts: [] as MaintenanceSparePartDto[],
};

export function hydrateMaintenanceSnapshot(snapshot: {
  maintenanceRequests?: MaintenanceRequestDto[];
  pmPlans?: PreventiveMaintenancePlanDto[];
  spareParts?: MaintenanceSparePartDto[];
}): void {
  if (Array.isArray(snapshot.maintenanceRequests)) {
    memoryFallback.requests = [...snapshot.maintenanceRequests];
  }
  if (Array.isArray(snapshot.pmPlans)) {
    memoryFallback.pmPlans = [...snapshot.pmPlans];
  }
  if (Array.isArray(snapshot.spareParts)) {
    memoryFallback.spareParts = [...snapshot.spareParts];
  }
}

export function exportMaintenanceSnapshot(): {
  maintenanceRequests: MaintenanceRequestDto[];
  pmPlans: PreventiveMaintenancePlanDto[];
  spareParts: MaintenanceSparePartDto[];
} {
  return {
    maintenanceRequests: [...memoryFallback.requests],
    pmPlans: [...memoryFallback.pmPlans],
    spareParts: [...memoryFallback.spareParts],
  };
}

export function clearMaintenanceRequestsFallback(): void {
  memoryFallback.requests = [];
}

function mapStageToDbStatus(stage?: string): string {
  const s = String(stage || 'NEW').toUpperCase();
  if (s === 'NEW') return 'OPEN';
  if (s === 'WAITING_SPARES') return 'WAITING_SPARE';
  if (s === 'REPAIRED') return 'COMPLETED';
  if (s === 'CLOSED') return 'VERIFIED';
  return s;
}

function mapDbStatusToStage(status?: string): MaintenanceRequestDto['stage'] {
  const s = String(status || 'OPEN').toUpperCase();
  if (s === 'OPEN' || s === 'ASSIGNED') return 'NEW';
  if (s === 'WAITING_SPARE') return 'WAITING_SPARES';
  if (s === 'COMPLETED') return 'REPAIRED';
  if (s === 'VERIFIED') return 'CLOSED';
  if (s === 'CANCELLED') return 'CANCELLED';
  return 'IN_PROGRESS';
}

function mapDbRequestToDto(row: any): MaintenanceRequestDto {
  const rawUsed = row.sparePartsUsedJson;
  let sparePartsUsed: MaintenanceSpareUsageItem[] = [];
  let meta: Record<string, any> = {};
  if (Array.isArray(rawUsed)) {
    sparePartsUsed = rawUsed;
  } else if (rawUsed && typeof rawUsed === 'object') {
    sparePartsUsed = Array.isArray(rawUsed.items) ? rawUsed.items : [];
    meta = rawUsed.meta || {};
  }

  return {
    id: row.id,
    requestCode: row.requestNumber,
    title: row.title,
    machineId: row.machineId || meta.machineId || undefined,
    machineCode: row.assetCode,
    machineName: row.assetName,
    dieMoldId: row.dieId || meta.dieMoldId || undefined,
    dieMoldName: meta.dieMoldName || undefined,
    type: (meta.type || 'CORRECTIVE') as MaintenanceRequestDto['type'],
    priority: (row.priority || 'MEDIUM') as MaintenanceRequestDto['priority'],
    stage: (meta.stage || mapDbStatusToStage(row.status)) as MaintenanceRequestDto['stage'],
    failureCategory: row.failureCategory || 'MECHANICAL',
    description: meta.description || '',
    reportedBy: row.reportedBy || 'سرپرست شیفت',
    assignedTechnician: row.assignedTechnician || '',
    team: meta.team || 'تیم مکانیک و هیدرولیک',
    requestedDate: meta.requestedDate || (row.reportedAt ? new Date(row.reportedAt).toISOString().slice(0, 10) : ''),
    startedDate: meta.startedDate || undefined,
    completedDate: meta.completedDate || (row.completedAt ? new Date(row.completedAt).toISOString().slice(0, 10) : undefined),
    downtimeMinutes: Number(row.downtimeMinutes || 0),
    sparePartsUsed,
    rootCauseNotes: row.rootCause || '',
    preventiveActionNotes: row.actionTaken || '',
    costEstimate: Number(row.costToman || 0) * 10,
  };
}

function mapDbPmPlanToDto(row: any): PreventiveMaintenancePlanDto {
  const rawChecklist = row.checklistItemsJson;
  let checklistItems: any[] = [];
  let meta: Record<string, any> = {};
  if (Array.isArray(rawChecklist)) {
    checklistItems = rawChecklist;
  } else if (rawChecklist && typeof rawChecklist === 'object') {
    checklistItems = Array.isArray(rawChecklist.items) ? rawChecklist.items : [];
    meta = rawChecklist.meta || {};
  }

  return {
    id: row.id,
    planCode: row.planCode,
    machineId: row.machineId || meta.machineId || undefined,
    machineCode: row.assetCode,
    machineName: row.assetName,
    title: row.taskTitle,
    frequency: (row.frequencyType || 'MONTHLY') as PreventiveMaintenancePlanDto['frequency'],
    strokeInterval: row.frequencyType === 'STROKE_BASED' ? Number(row.intervalValue || 50000) : meta.strokeInterval,
    currentStrokeCounter: Number(meta.currentStrokeCounter || 0),
    estimatedDurationMinutes: Number(meta.estimatedDurationMinutes || 60),
    assignedTeam: row.responsibleTeam || 'تیم مکانیک',
    lastPerformedDate:
      meta.lastPerformedDate || (row.lastPerformedAt ? new Date(row.lastPerformedAt).toISOString().slice(0, 10) : undefined),
    nextDueDate:
      row.nextDueJalali || (row.nextDueAt ? new Date(row.nextDueAt).toISOString().slice(0, 10) : ''),
    status: (meta.status || (row.status === 'ON_TRACK' ? 'SCHEDULED' : row.status === 'DUE_SOON' ? 'DUE' : row.status)) as PreventiveMaintenancePlanDto['status'],
    checklistItems,
  };
}

function mapDbSpareToDto(row: any): MaintenanceSparePartDto {
  const compatible = Array.isArray(row.compatibleAssetsJson) ? row.compatibleAssetsJson : [];
  return {
    id: row.id,
    code: row.sku,
    name: row.name,
    category: row.category || 'MECHANICAL',
    currentStock: Number(row.currentStock || 0),
    minStockAlert: Number(row.minStock || 0),
    unit: row.unit || 'عدد',
    compatibleMachines: compatible.map(String),
    storageLocation: row.location || 'انبار فنی نت',
    unitPrice: Number(row.unitPriceToman || 0) * 10,
  };
}

/* ---------------- MAINTENANCE REQUESTS ---------------- */

export async function listMaintenanceRequests(): Promise<MaintenanceRequestDto[]> {
  const prisma = getDbClient();
  if (prisma?.maintenanceRequest) {
    const rows = await prisma.maintenanceRequest.findMany({
      orderBy: { reportedAt: 'desc' },
    });
    return rows.map(mapDbRequestToDto);
  }
  return [...memoryFallback.requests];
}

async function deductSparePartsInTx(
  tx: any,
  items: MaintenanceSpareUsageItem[],
  refCode: string,
): Promise<number> {
  let totalCostRial = 0;
  for (const item of items) {
    const qty = Number(item.quantity || 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const lookupId = item.partId || item.partCode || '';
    if (!lookupId || !tx?.maintenanceSparePart) continue;

    const spare = await tx.maintenanceSparePart.findFirst({
      where: { OR: [{ id: lookupId }, { sku: lookupId }] },
    });
    if (!spare) continue;

    const available = Number(spare.currentStock || 0);
    if (available < qty) {
      throw new Error(
        `موجودی قطعه یدکی «${spare.name}» (${available} ${spare.unit}) برای مصرف ${qty} ${spare.unit} کافی نیست.`,
      );
    }

    const nextStock = Number((available - qty).toFixed(4));
    await tx.maintenanceSparePart.update({
      where: { id: spare.id },
      data: { currentStock: nextStock },
    });

    const unitCostRial = Number(item.unitCost || Number(spare.unitPriceToman || 0) * 10);
    totalCostRial += qty * unitCostRial;

    if (tx.auditLog?.create) {
      await tx.auditLog.create({
        data: {
          action: 'MAINTENANCE_SPARE_CONSUME',
          entityName: 'MaintenanceSparePart',
          entityId: spare.id,
          oldValue: { currentStock: available },
          newValue: { currentStock: nextStock, consumedQty: qty, refCode },
        },
      });
    }
  }
  return totalCostRial;
}

export async function createMaintenanceRequest(payload: any): Promise<MaintenanceRequestDto> {
  const requestCode = payload.requestCode || `MR-${Date.now().toString().slice(-6)}`;
  const sparePartsUsed: MaintenanceSpareUsageItem[] = Array.isArray(payload.sparePartsUsed)
    ? payload.sparePartsUsed
    : [];

  const prisma = getDbClient();
  if (prisma?.maintenanceRequest) {
    const runTx = async (tx: any) => {
      const machineMatch =
        payload.machineId || payload.machineCode
          ? await tx.machine?.findFirst?.({
              where: {
                OR: [
                  ...(payload.machineId ? [{ id: payload.machineId }] : []),
                  ...(payload.machineCode ? [{ code: payload.machineCode }] : []),
                ],
              },
              select: { id: true, code: true, name: true },
            })
          : null;
      const dieMatch = payload.dieMoldId
        ? await tx.die?.findFirst?.({
            where: { OR: [{ id: payload.dieMoldId }, { code: payload.dieMoldId }] },
            select: { id: true },
          })
        : null;

      const spareCostRial = await deductSparePartsInTx(tx, sparePartsUsed, requestCode);
      const totalCostRial = Math.max(Number(payload.costEstimate) || 0, spareCostRial);

      const created = await tx.maintenanceRequest.create({
        data: {
          requestNumber: requestCode,
          title: String(payload.title || 'درخواست تعمیرات تجهیز').trim(),
          assetType: dieMatch ? 'DIE' : 'MACHINE',
          machineId: machineMatch?.id || null,
          dieId: dieMatch?.id || null,
          assetCode: payload.machineCode || machineMatch?.code || 'MACHINE',
          assetName: payload.machineName || machineMatch?.name || 'تجهیز خط تولید',
          priority: String(payload.priority || 'HIGH').toUpperCase(),
          status: mapStageToDbStatus(payload.stage || 'NEW'),
          reportedBy: String(payload.reportedBy || 'سرپرست شیفت').trim(),
          assignedTechnician: payload.assignedTechnician ? String(payload.assignedTechnician).trim() : null,
          downtimeMinutes: Math.max(0, Math.round(Number(payload.downtimeMinutes) || 0)),
          failureCategory: String(payload.failureCategory || 'MECHANICAL').toUpperCase(),
          rootCause: payload.rootCauseNotes ? String(payload.rootCauseNotes).trim() : null,
          actionTaken: payload.preventiveActionNotes ? String(payload.preventiveActionNotes).trim() : null,
          sparePartsUsedJson: {
            items: sparePartsUsed,
            meta: {
              machineId: payload.machineId,
              dieMoldId: payload.dieMoldId,
              dieMoldName: payload.dieMoldName,
              type: payload.type || 'CORRECTIVE',
              stage: payload.stage || 'NEW',
              description: payload.description || '',
              team: payload.team || 'تیم مکانیک و هیدرولیک',
              requestedDate: payload.requestedDate || new Date().toISOString().slice(0, 10),
              startedDate: payload.startedDate,
              completedDate: payload.completedDate,
            },
          },
          costToman: totalCostRial / 10,
        },
      });

      return mapDbRequestToDto(created);
    };

    return typeof prisma.$transaction === 'function' ? prisma.$transaction(runTx) : runTx(prisma);
  }

  // Memory fallback mode (still enforces real spare-part stock deduction)
  for (const item of sparePartsUsed) {
    const qty = Number(item.quantity || 0);
    if (qty <= 0) continue;
    const sp = memoryFallback.spareParts.find(
      s => s.id === item.partId || s.code === item.partCode,
    );
    if (sp) {
      if (sp.currentStock < qty) {
        throw new Error(`موجودی قطعه یدکی «${sp.name}» کافی نیست.`);
      }
      sp.currentStock = Number((sp.currentStock - qty).toFixed(4));
    }
  }

  const newRequest: MaintenanceRequestDto = {
    id: `MR-${Date.now()}`,
    requestCode,
    title: payload.title || 'درخواست تعمیرات تجهیز',
    machineId: payload.machineId || '',
    machineCode: payload.machineCode || 'MACHINE',
    machineName: payload.machineName || 'تجهیز خط تولید',
    dieMoldId: payload.dieMoldId,
    dieMoldName: payload.dieMoldName,
    type: payload.type || 'CORRECTIVE',
    priority: payload.priority || 'HIGH',
    stage: payload.stage || 'NEW',
    failureCategory: payload.failureCategory || 'MECHANICAL',
    description: payload.description || '',
    reportedBy: payload.reportedBy || 'سرپرست شیفت',
    assignedTechnician: payload.assignedTechnician || '',
    team: payload.team || 'تیم مکانیک و هیدرولیک',
    requestedDate: payload.requestedDate || new Date().toISOString().slice(0, 10),
    startedDate: payload.startedDate,
    completedDate: payload.completedDate,
    downtimeMinutes: Number(payload.downtimeMinutes) || 0,
    sparePartsUsed,
    rootCauseNotes: payload.rootCauseNotes || '',
    preventiveActionNotes: payload.preventiveActionNotes || '',
    costEstimate: Number(payload.costEstimate) || 0,
  };
  memoryFallback.requests = [newRequest, ...memoryFallback.requests];
  return newRequest;
}

export async function updateMaintenanceRequest(id: string, payload: any): Promise<MaintenanceRequestDto | null> {
  const prisma = getDbClient();
  if (prisma?.maintenanceRequest) {
    const runTx = async (tx: any) => {
      const existing = await tx.maintenanceRequest.findFirst({
        where: { OR: [{ id }, { requestNumber: id }] },
      });
      if (!existing) return null;

      const currentDto = mapDbRequestToDto(existing);
      const nextSpareList: MaintenanceSpareUsageItem[] = Array.isArray(payload.sparePartsUsed)
        ? payload.sparePartsUsed
        : currentDto.sparePartsUsed;

      // Deduct only newly added spare-part usage quantities
      const prevQtyByKey = new Map<string, number>();
      for (const s of currentDto.sparePartsUsed) {
        const key = s.partId || s.partCode || '';
        if (key) prevQtyByKey.set(key, (prevQtyByKey.get(key) || 0) + Number(s.quantity || 0));
      }
      const deltaItems: MaintenanceSpareUsageItem[] = [];
      for (const s of nextSpareList) {
        const key = s.partId || s.partCode || '';
        const prev = key ? prevQtyByKey.get(key) || 0 : 0;
        const diff = Number(s.quantity || 0) - prev;
        if (diff > 0) {
          deltaItems.push({ ...s, quantity: diff });
          if (key) prevQtyByKey.set(key, Number(s.quantity || 0));
        }
      }
      if (deltaItems.length > 0) {
        await deductSparePartsInTx(tx, deltaItems, existing.requestNumber);
      }

      const nextStage = payload.stage || currentDto.stage;
      const updated = await tx.maintenanceRequest.update({
        where: { id: existing.id },
        data: {
          title: payload.title ?? existing.title,
          priority: payload.priority ?? existing.priority,
          status: mapStageToDbStatus(nextStage),
          assignedTechnician: payload.assignedTechnician ?? existing.assignedTechnician,
          downtimeMinutes:
            payload.downtimeMinutes != null
              ? Math.max(0, Math.round(Number(payload.downtimeMinutes) || 0))
              : existing.downtimeMinutes,
          failureCategory: payload.failureCategory ?? existing.failureCategory,
          rootCause: payload.rootCauseNotes ?? existing.rootCause,
          actionTaken: payload.preventiveActionNotes ?? existing.actionTaken,
          completedAt:
            nextStage === 'REPAIRED' || nextStage === 'CLOSED'
              ? existing.completedAt || new Date()
              : existing.completedAt,
          costToman:
            payload.costEstimate != null ? Number(payload.costEstimate) / 10 : existing.costToman,
          sparePartsUsedJson: {
            items: nextSpareList,
            meta: {
              machineId: payload.machineId ?? currentDto.machineId,
              dieMoldId: payload.dieMoldId ?? currentDto.dieMoldId,
              dieMoldName: payload.dieMoldName ?? currentDto.dieMoldName,
              type: payload.type ?? currentDto.type,
              stage: nextStage,
              description: payload.description ?? currentDto.description,
              team: payload.team ?? currentDto.team,
              requestedDate: payload.requestedDate ?? currentDto.requestedDate,
              startedDate: payload.startedDate ?? currentDto.startedDate,
              completedDate: payload.completedDate ?? currentDto.completedDate,
            },
          },
        },
      });
      return mapDbRequestToDto(updated);
    };

    return typeof prisma.$transaction === 'function' ? prisma.$transaction(runTx) : runTx(prisma);
  }

  let updated: MaintenanceRequestDto | null = null;
  memoryFallback.requests = memoryFallback.requests.map(item => {
    if (item.id === id || item.requestCode === id) {
      const nextItem: MaintenanceRequestDto = { ...item, ...payload };
      updated = nextItem;
      return nextItem;
    }
    return item;
  });
  return updated;
}

export async function cancelMaintenanceRequest(
  id: string,
  reason: string,
  actorName: string,
): Promise<MaintenanceRequestDto | null> {
  const prisma = getDbClient();
  if (prisma?.maintenanceRequest) {
    const existing = await prisma.maintenanceRequest.findFirst({
      where: { OR: [{ id }, { requestNumber: id }] },
    });
    if (!existing) return null;
    const currentDto = mapDbRequestToDto(existing);
    const updated = await prisma.maintenanceRequest.update({
      where: { id: existing.id },
      data: {
        status: 'CANCELLED',
        rootCause: `${existing.rootCause ? `${existing.rootCause} | ` : ''}[ابطال‌شده]: ${reason}`,
        sparePartsUsedJson: {
          items: currentDto.sparePartsUsed,
          meta: {
            ...currentDto,
            stage: 'CANCELLED',
          },
        },
      },
    });
    if (prisma.auditLog?.create) {
      await prisma.auditLog.create({
        data: {
          action: 'CANCEL_MAINTENANCE_REQUEST',
          entityName: 'MaintenanceRequest',
          entityId: existing.requestNumber,
          newValue: { reason, actorName },
        },
      });
    }
    return mapDbRequestToDto(updated);
  }

  const target = memoryFallback.requests.find(i => i.id === id || i.requestCode === id);
  if (!target) return null;
  target.stage = 'CANCELLED';
  target.rootCauseNotes = `${target.rootCauseNotes ? `${target.rootCauseNotes} | ` : ''}[ابطال‌شده]: ${reason}`;
  return target;
}

/* ---------------- PREVENTIVE MAINTENANCE PLANS ---------------- */

export async function listPmPlans(): Promise<PreventiveMaintenancePlanDto[]> {
  const prisma = getDbClient();
  if (prisma?.preventiveMaintenancePlan) {
    const rows = await prisma.preventiveMaintenancePlan.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(mapDbPmPlanToDto);
  }
  return [...memoryFallback.pmPlans];
}

export async function createPmPlan(payload: any): Promise<PreventiveMaintenancePlanDto> {
  const planCode = payload.planCode || `PM-${Date.now().toString().slice(-6)}`;
  const checklistItems = Array.isArray(payload.checklistItems) ? payload.checklistItems : [];

  const prisma = getDbClient();
  if (prisma?.preventiveMaintenancePlan) {
    const machineMatch =
      payload.machineId || payload.machineCode
        ? await prisma.machine?.findFirst?.({
            where: {
              OR: [
                ...(payload.machineId ? [{ id: payload.machineId }] : []),
                ...(payload.machineCode ? [{ code: payload.machineCode }] : []),
              ],
            },
            select: { id: true, code: true, name: true },
          })
        : null;

    const created = await prisma.preventiveMaintenancePlan.create({
      data: {
        planCode,
        machineId: machineMatch?.id || null,
        assetCode: payload.machineCode || machineMatch?.code || 'MACHINE',
        assetName: payload.machineName || machineMatch?.name || 'تجهیز خط',
        assetType: 'MACHINE',
        taskTitle: String(payload.title || 'سرویس پیشگیرانه تجهیز').trim(),
        frequencyType: String(payload.frequency || 'MONTHLY').toUpperCase(),
        intervalValue: Number(payload.strokeInterval || 30),
        nextDueJalali: payload.nextDueDate || new Date().toISOString().slice(0, 10),
        responsibleTeam: String(payload.assignedTeam || 'تیم مکانیک').trim(),
        checklistItemsJson: {
          items: checklistItems,
          meta: {
            machineId: payload.machineId,
            strokeInterval: payload.strokeInterval,
            currentStrokeCounter: Number(payload.currentStrokeCounter) || 0,
            estimatedDurationMinutes: Number(payload.estimatedDurationMinutes) || 60,
            lastPerformedDate: payload.lastPerformedDate,
            status: payload.status || 'SCHEDULED',
          },
        },
        status: 'ON_TRACK',
      },
    });
    return mapDbPmPlanToDto(created);
  }

  const newPlan: PreventiveMaintenancePlanDto = {
    id: `PM-${Date.now()}`,
    planCode,
    machineId: payload.machineId,
    machineCode: payload.machineCode || 'MACHINE',
    machineName: payload.machineName || 'تجهیز خط',
    title: payload.title || 'سرویس پیشگیرانه',
    frequency: payload.frequency || 'MONTHLY',
    strokeInterval: payload.strokeInterval,
    currentStrokeCounter: Number(payload.currentStrokeCounter) || 0,
    estimatedDurationMinutes: Number(payload.estimatedDurationMinutes) || 60,
    assignedTeam: payload.assignedTeam || 'تیم مکانیک',
    lastPerformedDate: payload.lastPerformedDate,
    nextDueDate: payload.nextDueDate || new Date().toISOString().slice(0, 10),
    status: payload.status || 'SCHEDULED',
    checklistItems,
  };
  memoryFallback.pmPlans = [newPlan, ...memoryFallback.pmPlans];
  return newPlan;
}

export async function completePmPlan(
  id: string,
  input: { executionDate?: string; notes?: string; technician?: string },
): Promise<PreventiveMaintenancePlanDto | null> {
  const execDate = input.executionDate || new Date().toISOString().slice(0, 10);
  const nextDue = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);

  const prisma = getDbClient();
  if (prisma?.preventiveMaintenancePlan) {
    const existing = await prisma.preventiveMaintenancePlan.findFirst({
      where: { OR: [{ id }, { planCode: id }] },
    });
    if (!existing) return null;
    const dto = mapDbPmPlanToDto(existing);
    const doneItems = dto.checklistItems.map((c: any) => ({ ...c, isDone: true }));
    const updated = await prisma.preventiveMaintenancePlan.update({
      where: { id: existing.id },
      data: {
        lastPerformedAt: new Date(),
        nextDueAt: new Date(Date.now() + 30 * 86_400_000),
        nextDueJalali: nextDue,
        status: 'ON_TRACK',
        checklistItemsJson: {
          items: doneItems,
          meta: {
            machineId: dto.machineId,
            strokeInterval: dto.strokeInterval,
            currentStrokeCounter: 0,
            estimatedDurationMinutes: dto.estimatedDurationMinutes,
            lastPerformedDate: execDate,
            status: 'COMPLETED',
            completedBy: input.technician || undefined,
            notes: input.notes || undefined,
          },
        },
      },
    });
    return mapDbPmPlanToDto(updated);
  }

  let updatedPlan: PreventiveMaintenancePlanDto | null = null;
  memoryFallback.pmPlans = memoryFallback.pmPlans.map(plan => {
    if (plan.id === id || plan.planCode === id) {
      updatedPlan = {
        ...plan,
        status: 'COMPLETED',
        lastPerformedDate: execDate,
        nextDueDate: nextDue,
        checklistItems: plan.checklistItems.map((c: any) => ({ ...c, isDone: true })),
      };
      return updatedPlan;
    }
    return plan;
  });
  return updatedPlan;
}

/* ---------------- SPARE PARTS INVENTORY (WITH REAL CONSUMPTION) ---------------- */

export async function listMaintenanceSpareParts(): Promise<MaintenanceSparePartDto[]> {
  const prisma = getDbClient();
  if (prisma?.maintenanceSparePart) {
    const rows = await prisma.maintenanceSparePart.findMany({
      orderBy: { sku: 'asc' },
    });
    return rows.map(mapDbSpareToDto);
  }
  return [...memoryFallback.spareParts];
}

export async function createMaintenanceSparePart(payload: any): Promise<MaintenanceSparePartDto> {
  const code = String(payload.code || `SP-${Date.now().toString().slice(-5)}`).trim();

  const prisma = getDbClient();
  if (prisma?.maintenanceSparePart) {
    const created = await prisma.maintenanceSparePart.create({
      data: {
        sku: code,
        name: String(payload.name || 'قطعه یدکی نت').trim(),
        category: String(payload.category || 'MECHANICAL').toUpperCase(),
        currentStock: Math.max(0, Number(payload.currentStock) || 0),
        minStock: Math.max(0, Number(payload.minStockAlert) || 2),
        unit: String(payload.unit || 'عدد').trim(),
        unitPriceToman: Math.max(0, Number(payload.unitPrice) || 0) / 10,
        location: String(payload.storageLocation || 'انبار فنی نت').trim(),
        compatibleAssetsJson: Array.isArray(payload.compatibleMachines) ? payload.compatibleMachines : [],
      },
    });
    return mapDbSpareToDto(created);
  }

  const newSpare: MaintenanceSparePartDto = {
    id: `SP-${Date.now()}`,
    code,
    name: String(payload.name || 'قطعه یدکی نت').trim(),
    category: String(payload.category || 'MECHANICAL').toUpperCase(),
    currentStock: Math.max(0, Number(payload.currentStock) || 0),
    minStockAlert: Math.max(0, Number(payload.minStockAlert) || 2),
    unit: String(payload.unit || 'عدد').trim(),
    compatibleMachines: Array.isArray(payload.compatibleMachines) ? payload.compatibleMachines : [],
    storageLocation: String(payload.storageLocation || 'انبار فنی نت').trim(),
    unitPrice: Math.max(0, Number(payload.unitPrice) || 0),
  };
  memoryFallback.spareParts = [newSpare, ...memoryFallback.spareParts];
  return newSpare;
}

export async function consumeMaintenanceSparePart(
  spareIdOrSku: string,
  input: { quantity: number; requestCode?: string; consumedBy?: string; notes?: string },
): Promise<MaintenanceSparePartDto> {
  const qty = Number(input.quantity || 0);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('مقدار مصرف قطعه یدکی باید عددی مثبت باشد.');
  }

  const prisma = getDbClient();
  if (prisma?.maintenanceSparePart) {
    const runTx = async (tx: any) => {
      const spare = await tx.maintenanceSparePart.findFirst({
        where: { OR: [{ id: spareIdOrSku }, { sku: spareIdOrSku }] },
      });
      if (!spare) throw new Error('قطعه یدکی مورد نظر یافت نشد.');

      const available = Number(spare.currentStock || 0);
      if (available < qty) {
        throw new Error(
          `موجودی قطعه یدکی «${spare.name}» (${available} ${spare.unit}) برای مصرف ${qty} ${spare.unit} کافی نیست.`,
        );
      }

      const nextStock = Number((available - qty).toFixed(4));
      const updated = await tx.maintenanceSparePart.update({
        where: { id: spare.id },
        data: { currentStock: nextStock },
      });

      if (tx.auditLog?.create) {
        await tx.auditLog.create({
          data: {
            action: 'MAINTENANCE_SPARE_CONSUME',
            entityName: 'MaintenanceSparePart',
            entityId: spare.id,
            oldValue: { currentStock: available },
            newValue: {
              currentStock: nextStock,
              consumedQty: qty,
              requestCode: input.requestCode || null,
              consumedBy: input.consumedBy || 'تیم نت',
              notes: input.notes || null,
            },
          },
        });
      }

      return mapDbSpareToDto(updated);
    };

    return typeof prisma.$transaction === 'function' ? prisma.$transaction(runTx) : runTx(prisma);
  }

  const spare = memoryFallback.spareParts.find(
    s => s.id === spareIdOrSku || s.code === spareIdOrSku,
  );
  if (!spare) throw new Error('قطعه یدکی مورد نظر یافت نشد.');
  if (spare.currentStock < qty) {
    throw new Error(`موجودی قطعه یدکی «${spare.name}» کافی نیست.`);
  }
  spare.currentStock = Number((spare.currentStock - qty).toFixed(4));
  return spare;
}

/* ---------------- REAL COMPUTED TPM METRICS (NO HARDCODED OEE) ---------------- */

export async function computeTpmMetrics(): Promise<TpmMetricsDto> {
  const [requests, pmPlans] = await Promise.all([
    listMaintenanceRequests(),
    listPmPlans(),
  ]);

  const activeRequests = requests.filter(r => r.stage !== 'CANCELLED');
  const totalDowntimeMin = activeRequests.reduce((acc, curr) => acc + (Number(curr.downtimeMinutes) || 0), 0);
  const breakdownCount = activeRequests.filter(r => r.type === 'CORRECTIVE').length;
  const completedPmCount = pmPlans.filter(p => p.status === 'COMPLETED').length;
  const totalPmCount = pmPlans.length;

  const causesMap: Record<string, { count: number; min: number }> = {};
  for (const r of activeRequests) {
    const cat = r.failureCategory || 'MECHANICAL';
    if (!causesMap[cat]) causesMap[cat] = { count: 0, min: 0 };
    causesMap[cat].count += 1;
    causesMap[cat].min += Number(r.downtimeMinutes) || 0;
  }

  const topFailureCauses = Object.entries(causesMap)
    .map(([cause, val]) => ({
      cause,
      downtimeMinutes: val.min,
      count: val.count,
      percentage: totalDowntimeMin > 0 ? Math.round((val.min / totalDowntimeMin) * 100) : 0,
    }))
    .sort((a, b) => b.downtimeMinutes - a.downtimeMinutes);

  // Compute real planned runtime & quality yield from ProductionReport when DB is active
  let plannedHours = 480;
  let qualityYieldRatio: number | null = null;
  let performanceRatio: number | null = null;

  const prisma = getDbClient();
  if (prisma?.productionReport) {
    const reports = await prisma.productionReport.findMany({
      select: {
        goodQuantity: true,
        scrapQuantity: true,
        runTimeMinutes: true,
        downtimeMinutes: true,
      },
      take: 1000,
    });
    if (reports.length > 0) {
      const totalRunMin = reports.reduce((s: number, r: any) => s + Number(r.runTimeMinutes || 0), 0);
      const totalRepDownMin = reports.reduce((s: number, r: any) => s + Number(r.downtimeMinutes || 0), 0);
      const totalGood = reports.reduce((s: number, r: any) => s + Number(r.goodQuantity || 0), 0);
      const totalScrap = reports.reduce((s: number, r: any) => s + Number(r.scrapQuantity || 0), 0);
      if (totalRunMin + totalRepDownMin > 0) {
        plannedHours = Math.max(1, (totalRunMin + totalRepDownMin) / 60);
        performanceRatio = totalRunMin / (totalRunMin + totalRepDownMin);
      }
      if (totalGood + totalScrap > 0) {
        qualityYieldRatio = totalGood / (totalGood + totalScrap);
      }
    }
  }

  const totalDowntimeHours = Math.round((totalDowntimeMin / 60) * 10) / 10;
  const operatingHours = Math.max(0, plannedHours - totalDowntimeMin / 60);
  const availabilityRatio = plannedHours > 0 ? Math.max(0, Math.min(1, operatingHours / plannedHours)) : 1;
  const availabilityRatePercent = Math.round(availabilityRatio * 1000) / 10;

  const overallOeePercent =
    qualityYieldRatio != null && performanceRatio != null
      ? Math.round(availabilityRatio * performanceRatio * qualityYieldRatio * 1000) / 10
      : activeRequests.length > 0
        ? availabilityRatePercent
        : null;

  return {
    mtbfHours: breakdownCount > 0 ? Math.round((operatingHours / breakdownCount) * 10) / 10 : 0,
    mttrHours: breakdownCount > 0 ? Math.round(((totalDowntimeMin / 60) / breakdownCount) * 10) / 10 : 0,
    availabilityRatePercent,
    overallOeePercent,
    totalDowntimeHours,
    breakdownCount,
    preventiveComplianceRate: totalPmCount > 0 ? Math.round((completedPmCount / totalPmCount) * 100) : 0,
    pmpRatio:
      totalPmCount + breakdownCount > 0
        ? Math.round((totalPmCount / (totalPmCount + breakdownCount)) * 100)
        : 0,
    topFailureCauses,
  };
}
