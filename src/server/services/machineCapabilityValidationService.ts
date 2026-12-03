import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import { resolveProcessType } from './engineeringMasterDataService';
import { Machine, Routing, ProcessType } from '../../types/inventory';

export type DiagnosticStatus = 'COMPATIBLE' | 'SYNC_NEEDED' | 'CAPABILITY_ERROR';

export interface AssignedOperationDiagnostic {
  sourceType: 'ROUTING' | 'MANUFACTURING_ORDER';
  sourceId: string;
  sourceRef: string; // e.g. RTG-... or MO-2026-...
  partCode: string;
  partName: string;
  stepNumber: number;
  stepCode: string;
  stepName: string;
  operationId: string;
  dbOperationProcessType: string;
  inferredProcessType: string;
  requiredTonnage: number;
  thicknessMm: number | null;
  moStatus?: string;
  opStatus?: string;
  status: DiagnosticStatus;
  reasons: string[];
  autoFixable: boolean;
  fixAction?: 'SYNC_CAPABILITY' | 'RELINK_OPERATION_AND_SYNC';
}

export interface MachineCapabilityDiagnosticRow {
  machineId: string;
  machineCode: string;
  machineName: string;
  machineType: string;
  hallLocation: string;
  status: string;
  active: boolean;
  tonnageCapacity: number;
  uiCapabilities: string[];
  dbCapabilityProcessTypes: string[];
  dbCapabilityOperationCodes: string[];
  missingDbSyncCapabilities: string[];
  assignedOperations: AssignedOperationDiagnostic[];
  compatibleOpsCount: number;
  syncNeededOpsCount: number;
  errorOpsCount: number;
  overallStatus: DiagnosticStatus;
}

export interface MachineCapabilityDiagnosticsReport {
  source: 'postgresql' | 'memory';
  generatedAt: string;
  summary: {
    totalMachines: number;
    totalAssignedOperations: number;
    compatibleOperations: number;
    syncNeededOperations: number;
    errorOperations: number;
    machinesWithDiscrepancies: number;
    autoFixableCount: number;
  };
  machines: MachineCapabilityDiagnosticRow[];
}

export interface SchedulingStepValidationResult {
  stepNumber: number;
  stepCode: string;
  stepName: string;
  operationId: string;
  processType: string;
  inferredProcessType: string;
  plannedMachineId: string | null;
  plannedMachineCode: string | null;
  plannedMachineName: string | null;
  machineStatus: string | null;
  machineTonnage: number | null;
  requiredTonnage: number;
  severity: 'OK' | 'WARNING' | 'ERROR';
  autoFixable: boolean;
  reasons: string[];
  suggestedMachines: Array<{
    id: string;
    code: string;
    name: string;
    tonnageCapacity: number;
    hallLocation: string;
  }>;
}

export interface MoSchedulingCompatibilityReport {
  source: 'postgresql' | 'memory';
  valid: boolean;
  hasBlockingErrors: boolean;
  hasWarnings: boolean;
  partId: string | null;
  partCode: string;
  partName: string;
  routeId: string | null;
  moId: string | null;
  moNumber: string | null;
  summary: {
    totalSteps: number;
    okSteps: number;
    warningSteps: number;
    errorSteps: number;
    autoFixableSteps: number;
  };
  steps: SchedulingStepValidationResult[];
}

function num(v: unknown): number {
  if (v == null) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function getNaturalProcessTypesForMachineType(machineType: string): Set<string> {
  const mt = String(machineType || '').toUpperCase();
  const natural = new Set<string>();
  if (mt === 'SHEARING_MACHINE') {
    natural.add('SHEARING');
    natural.add('BLANKING');
  } else if (mt === 'PRESS_BRAKE') {
    natural.add('BENDING');
    natural.add('PUNCH_FORM');
    natural.add('BLANKING');
    natural.add('DRAWING');
    natural.add('TRIMMING');
  } else if (mt === 'SPOT_WELDER' || mt === 'WELDING_ROBOT') {
    natural.add('SPOT_WELD');
    natural.add('ASSEMBLY');
  } else if (mt === 'CO2_WELDING_CELL') {
    natural.add('CO2_WELD');
    natural.add('ASSEMBLY');
  } else if (mt === 'PAINT_LINE') {
    natural.add('PAINT');
  } else if (mt === 'ASSEMBLY_BENCH') {
    natural.add('ASSEMBLY');
    natural.add('PACKAGING');
  } else if (mt === 'INSPECTION_BENCH') {
    natural.add('INSPECTION');
    natural.add('PACKAGING');
    natural.add('ASSEMBLY');
  } else if (mt === 'MECHANICAL_PRESS' || mt === 'HYDRAULIC_PRESS') {
    natural.add('BLANKING');
    natural.add('DRAWING');
    natural.add('PUNCH_FORM');
    natural.add('TRIMMING');
    natural.add('BENDING');
    natural.add('SHEARING');
  }
  return natural;
}

export function evaluateMachineAgainstOperation(args: {
  machine: {
    id: string;
    code: string;
    name: string;
    machineType: string;
    status: string;
    active: boolean;
    tonnageCapacity: number;
  };
  uiCapabilities: Set<string>;
  dbCapabilities: Array<{
    operationId: string;
    operationCode?: string;
    processType?: string;
    maxTonnage?: number | null;
    minThicknessMm?: number | null;
    maxThicknessMm?: number | null;
  }>;
  operation: {
    operationId: string;
    stepCode: string;
    stepName: string;
    dbProcessType: string;
    requiredTonnage: number;
    thicknessMm: number | null;
  };
}): {
  status: DiagnosticStatus;
  reasons: string[];
  autoFixable: boolean;
  fixAction?: 'SYNC_CAPABILITY' | 'RELINK_OPERATION_AND_SYNC';
  inferredProcessType: string;
} {
  const { machine, uiCapabilities, dbCapabilities, operation } = args;
  const reasons: string[] = [];
  let hasHardError = false;
  let hasSyncIssue = false;

  const dbPt = String(operation.dbProcessType || '').trim().toUpperCase();
  const inferredPt = String(
    resolveProcessType({
      name: operation.stepName,
      code: operation.stepCode,
      processType: dbPt as ProcessType,
    }) || dbPt,
  ).toUpperCase();

  const stepNameOnlyPt = operation.stepName
    ? String(resolveProcessType({ name: operation.stepName }) || '').toUpperCase()
    : '';
  const hasProcessDrift = Boolean(stepNameOnlyPt && dbPt && stepNameOnlyPt !== dbPt);
  const effectivePt = hasProcessDrift ? stepNameOnlyPt : inferredPt || dbPt;

  if (!machine.active || String(machine.status).toUpperCase() !== 'ACTIVE') {
    hasHardError = true;
    reasons.push(`وضعیت ماشین ${machine.code} غیرفعال یا در تعمیرات (${machine.status}) است.`);
  }

  if (operation.requiredTonnage > 0 && machine.tonnageCapacity > 0 && machine.tonnageCapacity < operation.requiredTonnage) {
    hasHardError = true;
    reasons.push(
      `تناژ اسمی ماشین (${machine.tonnageCapacity} تن) کمتر از تناژ مورد نیاز عملیات (${operation.requiredTonnage} تن) است.`,
    );
  }

  const matchedDbCapByOp = dbCapabilities.find(c => c.operationId === operation.operationId);
  const matchedDbCapByPt = dbCapabilities.find(
    c => String(c.processType || '').trim().toUpperCase() === effectivePt,
  );
  const effectiveCap = matchedDbCapByOp || matchedDbCapByPt;

  if (effectiveCap) {
    if (
      operation.requiredTonnage > 0 &&
      effectiveCap.maxTonnage != null &&
      num(effectiveCap.maxTonnage) > 0 &&
      num(effectiveCap.maxTonnage) < operation.requiredTonnage
    ) {
      hasHardError = true;
      reasons.push(
        `حداکثر تناژ مجاز در قابلیت ماشین (${num(effectiveCap.maxTonnage)} تن) کمتر از تناژ مورد نیاز (${operation.requiredTonnage} تن) است.`,
      );
    }
    if (
      operation.thicknessMm != null &&
      ((effectiveCap.minThicknessMm != null && operation.thicknessMm < num(effectiveCap.minThicknessMm)) ||
        (effectiveCap.maxThicknessMm != null && operation.thicknessMm > num(effectiveCap.maxThicknessMm)))
    ) {
      hasHardError = true;
      reasons.push(
        `ضخامت ورق (${operation.thicknessMm}mm) خارج از بازه مجاز ماشین (${effectiveCap.minThicknessMm ?? '—'} تا ${effectiveCap.maxThicknessMm ?? '—'}mm) است.`,
      );
    }
  }

  const hasUiCap = uiCapabilities.has(effectivePt) || (dbPt ? uiCapabilities.has(dbPt) : false);
  const naturalPts = getNaturalProcessTypesForMachineType(machine.machineType);
  const naturallyCompatible = naturalPts.has(effectivePt);

  if (hasProcessDrift) {
    hasSyncIssue = true;
    reasons.push(
      `تعارض نوع فرآیند: نام مرحله «${operation.stepName}» مربوط به ${stepNameOnlyPt} است اما در دیتابیس به عملیات ${dbPt} متصل شده است.`,
    );
  }

  if (!matchedDbCapByOp && !matchedDbCapByPt) {
    if (hasUiCap || naturallyCompatible) {
      hasSyncIssue = true;
      reasons.push(
        hasUiCap
          ? `قابلیت ${effectivePt} در فرم ماشین تیک خورده اما در جدول machine_capabilities دیتابیس ثبت نشده است.`
          : `ماشین ${machine.code} از نظر نوع تجهیز (${machine.machineType}) برای ${effectivePt} مجاز است اما ردیف قابلیت آن در پایگاه داده همگام‌سازی نشده است.`,
      );
    } else {
      hasHardError = true;
      reasons.push(
        `ماشین ${machine.code} قابلیت فنی انجام فرآیند ${effectivePt} (${operation.stepCode}) را در لیست قابلیت‌های خود ندارد.`,
      );
    }
  } else if (!matchedDbCapByOp && matchedDbCapByPt && hasProcessDrift) {
    hasSyncIssue = true;
  }

  if (hasHardError) {
    const canFixBySyncingCapability =
      machine.active &&
      String(machine.status).toUpperCase() === 'ACTIVE' &&
      !(operation.requiredTonnage > 0 && machine.tonnageCapacity > 0 && machine.tonnageCapacity < operation.requiredTonnage) &&
      !matchedDbCapByOp &&
      !matchedDbCapByPt;

    return {
      status: 'CAPABILITY_ERROR',
      reasons,
      autoFixable: canFixBySyncingCapability,
      fixAction: canFixBySyncingCapability
        ? hasProcessDrift
          ? 'RELINK_OPERATION_AND_SYNC'
          : 'SYNC_CAPABILITY'
        : undefined,
      inferredProcessType: effectivePt,
    };
  }

  if (hasSyncIssue) {
    return {
      status: 'SYNC_NEEDED',
      reasons,
      autoFixable: true,
      fixAction: hasProcessDrift ? 'RELINK_OPERATION_AND_SYNC' : 'SYNC_CAPABILITY',
      inferredProcessType: effectivePt,
    };
  }

  return {
    status: 'COMPATIBLE',
    reasons: [],
    autoFixable: false,
    inferredProcessType: effectivePt,
  };
}

export async function getMachineCapabilityDiagnostics(
  memoryMachines: Machine[],
  memoryRoutings: Routing[] = [],
): Promise<MachineCapabilityDiagnosticsReport> {
  const uiMachineByCode = new Map<string, Machine>();
  const uiMachineById = new Map<string, Machine>();
  for (const m of memoryMachines) {
    if (m.code) uiMachineByCode.set(m.code.trim().toUpperCase(), m);
    if (m.id) uiMachineById.set(m.id, m);
  }

  if (!isDatabaseUrlConfigured()) {
    const rows: MachineCapabilityDiagnosticRow[] = memoryMachines.map(m => {
      const uiCaps = Array.from(
        new Set([...(m.capabilities || []), m.processType].filter(Boolean).map(c => String(c).toUpperCase())),
      );
      const uiCapsSet = new Set(uiCaps);
      const assigned: AssignedOperationDiagnostic[] = [];

      for (const rtg of memoryRoutings) {
        for (const op of rtg.operations || []) {
          const matchesMachine =
            op.machineId === m.id ||
            String(op.machineId || '').toUpperCase() === String(m.code || '').toUpperCase() ||
            String(op.machineName || '').includes(m.code);
          if (!matchesMachine) continue;

          const stepKey = (op as any).id || `${rtg.id}-${op.stepNumber}`;
          const evalRes = evaluateMachineAgainstOperation({
            machine: {
              id: m.id,
              code: m.code,
              name: m.name,
              machineType: m.processType,
              status: m.status,
              active: m.status !== 'IDLE',
              tonnageCapacity: num(m.tonnage),
            },
            uiCapabilities: uiCapsSet,
            dbCapabilities: uiCaps.map(pt => ({ operationId: pt, processType: pt })),
            operation: {
              operationId: stepKey,
              stepCode: op.stepCode,
              stepName: op.stepName,
              dbProcessType: op.processType,
              requiredTonnage: num(op.requiredTonnage),
              thicknessMm: null,
            },
          });

          assigned.push({
            sourceType: 'ROUTING',
            sourceId: stepKey,
            sourceRef: `RTG-${rtg.partCode}`,
            partCode: rtg.partCode,
            partName: rtg.partName,
            stepNumber: op.stepNumber,
            stepCode: op.stepCode,
            stepName: op.stepName,
            operationId: stepKey,
            dbOperationProcessType: op.processType,
            inferredProcessType: evalRes.inferredProcessType,
            requiredTonnage: num(op.requiredTonnage),
            thicknessMm: null,
            status: evalRes.status,
            reasons: evalRes.reasons,
            autoFixable: evalRes.autoFixable,
            fixAction: evalRes.fixAction,
          });
        }
      }

      const compatibleOpsCount = assigned.filter(a => a.status === 'COMPATIBLE').length;
      const syncNeededOpsCount = assigned.filter(a => a.status === 'SYNC_NEEDED').length;
      const errorOpsCount = assigned.filter(a => a.status === 'CAPABILITY_ERROR').length;

      return {
        machineId: m.id,
        machineCode: m.code,
        machineName: m.name,
        machineType: m.processType,
        hallLocation: m.location || 'سالن تولید',
        status: m.status,
        active: m.status === 'ACTIVE',
        tonnageCapacity: num(m.tonnage),
        uiCapabilities: uiCaps,
        dbCapabilityProcessTypes: uiCaps,
        dbCapabilityOperationCodes: [],
        missingDbSyncCapabilities: [],
        assignedOperations: assigned,
        compatibleOpsCount,
        syncNeededOpsCount,
        errorOpsCount,
        overallStatus: errorOpsCount > 0 ? 'CAPABILITY_ERROR' : syncNeededOpsCount > 0 ? 'SYNC_NEEDED' : 'COMPATIBLE',
      };
    });

    const totalAssignedOperations = rows.reduce((s, r) => s + r.assignedOperations.length, 0);
    const compatibleOperations = rows.reduce((s, r) => s + r.compatibleOpsCount, 0);
    const syncNeededOperations = rows.reduce((s, r) => s + r.syncNeededOpsCount, 0);
    const errorOperations = rows.reduce((s, r) => s + r.errorOpsCount, 0);
    const autoFixableCount = rows.reduce(
      (s, r) => s + r.assignedOperations.filter(a => a.autoFixable).length + (r.missingDbSyncCapabilities.length > 0 ? 1 : 0),
      0,
    );

    return {
      source: 'memory',
      generatedAt: new Date().toISOString(),
      summary: {
        totalMachines: rows.length,
        totalAssignedOperations,
        compatibleOperations,
        syncNeededOperations,
        errorOperations,
        machinesWithDiscrepancies: rows.filter(r => r.overallStatus !== 'COMPATIBLE').length,
        autoFixableCount,
      },
      machines: rows,
    };
  }

  const prisma = getPrismaClient();
  const [dbMachines, routeOps, prodOps] = await Promise.all([
    prisma.machine.findMany({
      include: {
        capabilities: { include: { operation: true } },
      },
      orderBy: { code: 'asc' },
    }),
    prisma.routeOperation.findMany({
      where: {
        machineId: { not: null },
        route: { status: 'ACTIVE' },
      },
      include: {
        operation: true,
        die: true,
        route: {
          include: {
            part: { select: { id: true, partNumber: true, name: true, thicknessMm: true } },
          },
        },
      },
      orderBy: [{ stepNumber: 'asc' }],
    }),
    prisma.productionOperation.findMany({
      where: {
        plannedMachineId: { not: null },
        status: { notIn: ['COMPLETED', 'SKIPPED'] },
        manufacturingOrder: {
          status: { in: ['PLANNED', 'RELEASED', 'IN_PROGRESS', 'SUSPENDED'] },
        },
      },
      include: {
        operation: true,
        plannedDie: true,
        routeOperation: { include: { operation: true, die: true } },
        manufacturingOrder: {
          include: {
            part: { select: { id: true, partNumber: true, name: true, thicknessMm: true } },
          },
        },
      },
      orderBy: [{ stepNumber: 'asc' }],
    }),
  ]);

  const routeOpsByMachine = new Map<string, any[]>();
  for (const ro of routeOps) {
    if (!ro.machineId) continue;
    const arr = routeOpsByMachine.get(ro.machineId) || [];
    arr.push(ro);
    routeOpsByMachine.set(ro.machineId, arr);
  }

  const prodOpsByMachine = new Map<string, any[]>();
  for (const po of prodOps) {
    if (!po.plannedMachineId) continue;
    const arr = prodOpsByMachine.get(po.plannedMachineId) || [];
    arr.push(po);
    prodOpsByMachine.set(po.plannedMachineId, arr);
  }

  const rows: MachineCapabilityDiagnosticRow[] = dbMachines.map((m: any) => {
    const uiMatch = uiMachineById.get(m.id) || uiMachineByCode.get(String(m.code || '').trim().toUpperCase());
    const dbCaps = (m.capabilities || []).map((c: any) => ({
      operationId: c.operationId,
      operationCode: c.operation?.code || '',
      processType: String(c.operation?.processType || '').trim().toUpperCase(),
      maxTonnage: c.maxTonnage != null ? num(c.maxTonnage) : null,
      minThicknessMm: c.minThicknessMm != null ? num(c.minThicknessMm) : null,
      maxThicknessMm: c.maxThicknessMm != null ? num(c.maxThicknessMm) : null,
    }));

    const dbCapProcessTypes = Array.from(new Set(dbCaps.map((c: any) => c.processType).filter(Boolean))) as string[];
    const dbCapOpCodes = Array.from(new Set(dbCaps.map((c: any) => c.operationCode).filter(Boolean))) as string[];
    const uiCaps = Array.from(
      new Set(
        [...(uiMatch?.capabilities || []), uiMatch?.processType]
          .filter(Boolean)
          .map(c => String(c).trim().toUpperCase()),
      ),
    );
    const uiCapSet = new Set(uiCaps.length > 0 ? uiCaps : dbCapProcessTypes);
    const dbCapSet = new Set(dbCapProcessTypes);
    const missingDbSyncCapabilities = uiCaps.filter(c => !dbCapSet.has(c));

    const machineInfo = {
      id: m.id,
      code: m.code,
      name: m.name,
      machineType: String(m.machineType || ''),
      status: String(m.status || 'ACTIVE'),
      active: Boolean(m.active),
      tonnageCapacity: num(m.tonnageCapacity),
    };

    const assignedOperations: AssignedOperationDiagnostic[] = [];

    for (const ro of routeOpsByMachine.get(m.id) || []) {
      const reqTonnage = Math.max(num(ro.requiredTonnage), num(ro.die?.tonnageRequired));
      const thicknessMm = ro.route?.part?.thicknessMm != null ? num(ro.route.part.thicknessMm) : null;
      const evalRes = evaluateMachineAgainstOperation({
        machine: machineInfo,
        uiCapabilities: uiCapSet,
        dbCapabilities: dbCaps,
        operation: {
          operationId: ro.operationId,
          stepCode: ro.stepCode || ro.operation?.code || `OP-${ro.stepNumber}`,
          stepName: ro.stepName || ro.operation?.name || '',
          dbProcessType: ro.operation?.processType || '',
          requiredTonnage: reqTonnage,
          thicknessMm,
        },
      });
      assignedOperations.push({
        sourceType: 'ROUTING',
        sourceId: ro.id,
        sourceRef: ro.route?.routeCode || `مسیر v${ro.route?.version || 1}`,
        partCode: ro.route?.part?.partNumber || '—',
        partName: ro.route?.part?.name || '—',
        stepNumber: ro.stepNumber,
        stepCode: ro.stepCode || ro.operation?.code || `OP-${ro.stepNumber}`,
        stepName: ro.stepName || ro.operation?.name || 'عملیات',
        operationId: ro.operationId,
        dbOperationProcessType: ro.operation?.processType || '',
        inferredProcessType: evalRes.inferredProcessType,
        requiredTonnage: reqTonnage,
        thicknessMm,
        status: evalRes.status,
        reasons: evalRes.reasons,
        autoFixable: evalRes.autoFixable,
        fixAction: evalRes.fixAction,
      });
    }

    for (const po of prodOpsByMachine.get(m.id) || []) {
      const reqTonnage = Math.max(
        num(po.routeOperation?.requiredTonnage),
        num(po.plannedDie?.tonnageRequired),
        num(po.routeOperation?.die?.tonnageRequired),
      );
      const thicknessMm = po.manufacturingOrder?.part?.thicknessMm != null ? num(po.manufacturingOrder.part.thicknessMm) : null;
      const evalRes = evaluateMachineAgainstOperation({
        machine: machineInfo,
        uiCapabilities: uiCapSet,
        dbCapabilities: dbCaps,
        operation: {
          operationId: po.operationId,
          stepCode: po.stepCode || po.operation?.code || `OP-${po.stepNumber}`,
          stepName: po.stepName || po.routeOperation?.stepName || po.operation?.name || '',
          dbProcessType: po.operation?.processType || po.routeOperation?.operation?.processType || '',
          requiredTonnage: reqTonnage,
          thicknessMm,
        },
      });
      assignedOperations.push({
        sourceType: 'MANUFACTURING_ORDER',
        sourceId: po.id,
        sourceRef: po.manufacturingOrder?.moNumber || po.manufacturingOrderId,
        partCode: po.manufacturingOrder?.part?.partNumber || '—',
        partName: po.manufacturingOrder?.part?.name || '—',
        stepNumber: po.stepNumber,
        stepCode: po.stepCode || po.operation?.code || `OP-${po.stepNumber}`,
        stepName: po.stepName || po.routeOperation?.stepName || po.operation?.name || 'عملیات',
        operationId: po.operationId,
        dbOperationProcessType: po.operation?.processType || '',
        inferredProcessType: evalRes.inferredProcessType,
        requiredTonnage: reqTonnage,
        thicknessMm,
        moStatus: po.manufacturingOrder?.status,
        opStatus: po.status,
        status: evalRes.status,
        reasons: evalRes.reasons,
        autoFixable: evalRes.autoFixable,
        fixAction: evalRes.fixAction,
      });
    }

    const compatibleOpsCount = assignedOperations.filter(a => a.status === 'COMPATIBLE').length;
    const syncNeededOpsCount = assignedOperations.filter(a => a.status === 'SYNC_NEEDED').length;
    const errorOpsCount = assignedOperations.filter(a => a.status === 'CAPABILITY_ERROR').length;

    const overallStatus: DiagnosticStatus =
      errorOpsCount > 0
        ? 'CAPABILITY_ERROR'
        : syncNeededOpsCount > 0 || missingDbSyncCapabilities.length > 0
          ? 'SYNC_NEEDED'
          : 'COMPATIBLE';

    return {
      machineId: m.id,
      machineCode: m.code,
      machineName: m.name,
      machineType: String(m.machineType || ''),
      hallLocation: m.hallLocation || uiMatch?.location || 'سالن تولید',
      status: String(m.status || 'ACTIVE'),
      active: Boolean(m.active),
      tonnageCapacity: num(m.tonnageCapacity),
      uiCapabilities: uiCaps.length > 0 ? uiCaps : dbCapProcessTypes,
      dbCapabilityProcessTypes: dbCapProcessTypes,
      dbCapabilityOperationCodes: dbCapOpCodes,
      missingDbSyncCapabilities,
      assignedOperations,
      compatibleOpsCount,
      syncNeededOpsCount,
      errorOpsCount,
      overallStatus,
    };
  });

  // Sort machines with errors first, then sync needed, then compatible
  const statusWeight: Record<DiagnosticStatus, number> = {
    CAPABILITY_ERROR: 0,
    SYNC_NEEDED: 1,
    COMPATIBLE: 2,
  };
  rows.sort((a, b) => statusWeight[a.overallStatus] - statusWeight[b.overallStatus] || a.machineCode.localeCompare(b.machineCode));

  const totalAssignedOperations = rows.reduce((s, r) => s + r.assignedOperations.length, 0);
  const compatibleOperations = rows.reduce((s, r) => s + r.compatibleOpsCount, 0);
  const syncNeededOperations = rows.reduce((s, r) => s + r.syncNeededOpsCount, 0);
  const errorOperations = rows.reduce((s, r) => s + r.errorOpsCount, 0);
  const autoFixableCount = rows.reduce(
    (s, r) =>
      s +
      r.assignedOperations.filter(a => a.autoFixable).length +
      (r.missingDbSyncCapabilities.length > 0 ? 1 : 0),
    0,
  );

  return {
    source: 'postgresql',
    generatedAt: new Date().toISOString(),
    summary: {
      totalMachines: rows.length,
      totalAssignedOperations,
      compatibleOperations,
      syncNeededOperations,
      errorOperations,
      machinesWithDiscrepancies: rows.filter(r => r.overallStatus !== 'COMPATIBLE').length,
      autoFixableCount,
    },
    machines: rows,
  };
}

export async function resolveMachineCapabilityDiscrepancy(
  params: {
    machineId?: string;
    operationId?: string;
    sourceType?: 'ROUTING' | 'MANUFACTURING_ORDER';
    sourceId?: string;
    syncAll?: boolean;
  },
  memoryMachines: Machine[],
): Promise<{
  fixedCapabilities: number;
  relinkedOperations: number;
  updatedUiMachines: string[];
  message: string;
}> {
  if (!isDatabaseUrlConfigured()) {
    return {
      fixedCapabilities: 0,
      relinkedOperations: 0,
      updatedUiMachines: [],
      message: 'پایگاه داده PostgreSQL فعال نیست؛ قابلیت‌ها در حافظه محلی بررسی شدند.',
    };
  }

  const prisma = getPrismaClient();
  const report = await getMachineCapabilityDiagnostics(memoryMachines);
  const allOps = await prisma.operation.findMany();

  let fixedCapabilities = 0;
  let relinkedOperations = 0;
  const updatedUiMachines = new Set<string>();

  const targetMachines = params.syncAll
    ? report.machines
    : report.machines.filter(m => !params.machineId || m.machineId === params.machineId || m.machineCode === params.machineId);

  for (const mRow of targetMachines) {
    // 1. Sync missing UI capabilities into machine_capabilities
    if (mRow.missingDbSyncCapabilities.length > 0 && (!params.sourceId || params.syncAll)) {
      const missingSet = new Set(mRow.missingDbSyncCapabilities);
      const matchingOps = allOps.filter(o => missingSet.has(String(o.processType || '').trim().toUpperCase()));
      for (const op of matchingOps) {
        await prisma.machineCapability.upsert({
          where: { machineId_operationId: { machineId: mRow.machineId, operationId: op.id } },
          update: {},
          create: {
            machineId: mRow.machineId,
            operationId: op.id,
            maxTonnage: mRow.tonnageCapacity > 0 ? mRow.tonnageCapacity : null,
            efficiencyFactor: 1,
            isPreferred: false,
          },
        });
        fixedCapabilities += 1;
      }
    }

    // 2. Fix auto-fixable assigned operation discrepancies
    const targetOps = mRow.assignedOperations.filter(a => {
      if (!a.autoFixable) return false;
      if (params.sourceId && a.sourceId !== params.sourceId) return false;
      if (params.operationId && a.operationId !== params.operationId) return false;
      return true;
    });

    for (const opDiag of targetOps) {
      let finalOpId = opDiag.operationId;

      if (opDiag.fixAction === 'RELINK_OPERATION_AND_SYNC') {
        const targetOp =
          allOps.find(
            o =>
              String(o.processType || '').toUpperCase() === opDiag.inferredProcessType &&
              o.name === opDiag.stepName,
          ) || allOps.find(o => String(o.processType || '').toUpperCase() === opDiag.inferredProcessType);

        if (targetOp && targetOp.id !== opDiag.operationId) {
          if (opDiag.sourceType === 'ROUTING') {
            await prisma.routeOperation.update({
              where: { id: opDiag.sourceId },
              data: { operationId: targetOp.id },
            });
            relinkedOperations += 1;
          } else {
            await prisma.productionOperation.update({
              where: { id: opDiag.sourceId },
              data: { operationId: targetOp.id },
            });
            relinkedOperations += 1;
          }
          finalOpId = targetOp.id;
        }
      }

      // Upsert capability for the specific operation + all operations of that inferred processType
      const ptOps = allOps.filter(
        o =>
          o.id === finalOpId ||
          String(o.processType || '').trim().toUpperCase() === opDiag.inferredProcessType,
      );
      for (const op of ptOps) {
        await prisma.machineCapability.upsert({
          where: { machineId_operationId: { machineId: mRow.machineId, operationId: op.id } },
          update: {},
          create: {
            machineId: mRow.machineId,
            operationId: op.id,
            maxTonnage: mRow.tonnageCapacity > 0 ? mRow.tonnageCapacity : null,
            efficiencyFactor: 1,
            isPreferred: true,
          },
        });
        fixedCapabilities += 1;
      }

      // Keep UI machinesStore in sync with the newly resolved processType
      const uiIdx = memoryMachines.findIndex(
        um => um.id === mRow.machineId || String(um.code || '').toUpperCase() === mRow.machineCode.toUpperCase(),
      );
      if (uiIdx >= 0 && opDiag.inferredProcessType) {
        const curCaps = new Set<string>(
          [...(memoryMachines[uiIdx].capabilities || []), memoryMachines[uiIdx].processType].filter(Boolean) as string[],
        );
        if (!curCaps.has(opDiag.inferredProcessType)) {
          curCaps.add(opDiag.inferredProcessType);
          memoryMachines[uiIdx] = {
            ...memoryMachines[uiIdx],
            capabilities: Array.from(curCaps) as ProcessType[],
          };
          updatedUiMachines.add(mRow.machineCode);
        }
      }
    }
  }

  return {
    fixedCapabilities,
    relinkedOperations,
    updatedUiMachines: Array.from(updatedUiMachines),
    message:
      fixedCapabilities > 0 || relinkedOperations > 0
        ? `همگام‌سازی انجام شد: ${fixedCapabilities} رکورد قابلیت ماشین و ${relinkedOperations} ارجاع عملیات اصلاح گردید.`
        : 'مغایرت قابل رفع خودکاری یافت نشد؛ همه موارد قابل همگام‌سازی منطبق هستند.',
  };
}

/**
 * Shared validation layer between Production Planning and Shop Floor Execution.
 * Runs before/during MO scheduling, MO creation, and plan release to verify
 * that every operation step has a compatible, active machine with sufficient tonnage & capabilities.
 */
export async function validateMoSchedulingCompatibility(params: {
  partId?: string;
  partCode?: string;
  routingId?: string;
  moId?: string;
  stepOverrides?: Array<{ stepNumber: number; machineId?: string | null }>;
  memoryMachines?: Machine[];
  memoryRoutings?: Routing[];
}): Promise<MoSchedulingCompatibilityReport> {
  const memoryMachines = params.memoryMachines || [];
  const memoryRoutings = params.memoryRoutings || [];
  const overrideMap = new Map<number, string | null>(
    (params.stepOverrides || []).map(s => [Number(s.stepNumber), s.machineId ?? null]),
  );

  if (!isDatabaseUrlConfigured()) {
    const rtg = memoryRoutings.find(
      r =>
        (params.routingId && r.id === params.routingId) ||
        (params.partId && r.partId === params.partId) ||
        (params.partCode && r.partCode === params.partCode),
    );
    const steps: SchedulingStepValidationResult[] = (rtg?.operations || []).map(op => {
      const chosenMachineKey = overrideMap.has(op.stepNumber) ? overrideMap.get(op.stepNumber) : op.machineId;
      const machine = memoryMachines.find(
        m => m.id === chosenMachineKey || m.code === chosenMachineKey,
      );
      const effectivePt = String(
        resolveProcessType({ name: op.stepName, code: op.stepCode, processType: op.processType }) || op.processType,
      ).toUpperCase();
      const reqTon = num(op.requiredTonnage);
      const suggestedMachines = memoryMachines
        .filter(m => {
          if (m.status !== 'ACTIVE') return false;
          const mTon = num(m.tonnage);
          if (reqTon > 0 && mTon > 0 && mTon < reqTon) return false;
          const caps = (m.capabilities && m.capabilities.length > 0 ? m.capabilities : [m.processType]).map(c =>
            String(c || '').toUpperCase()
          );
          return caps.includes(effectivePt);
        })
        .sort((a, b) => num(a.tonnage) - num(b.tonnage) || a.code.localeCompare(b.code))
        .map(m => ({
          id: m.id,
          code: m.code,
          name: m.name,
          tonnageCapacity: num(m.tonnage),
          hallLocation: m.location || 'سالن تولید',
        }));

      const stepKey = (op as any).id || `${rtg?.id || 'RTG'}-${op.stepNumber}`;
      if (!machine) {
        return {
          stepNumber: op.stepNumber,
          stepCode: op.stepCode,
          stepName: op.stepName,
          operationId: stepKey,
          processType: op.processType,
          inferredProcessType: effectivePt,
          plannedMachineId: null,
          plannedMachineCode: null,
          plannedMachineName: null,
          machineStatus: null,
          machineTonnage: null,
          requiredTonnage: num(op.requiredTonnage),
          severity: 'WARNING',
          autoFixable: false,
          reasons: ['برای این مرحله ماشین برنامه‌ریزی‌شده تعیین نشده است.'],
          suggestedMachines,
        };
      }

      const uiCaps = new Set(
        [...(machine.capabilities || []), machine.processType].filter(Boolean).map(c => String(c).toUpperCase()),
      );
      const evalRes = evaluateMachineAgainstOperation({
        machine: {
          id: machine.id,
          code: machine.code,
          name: machine.name,
          machineType: machine.processType,
          status: machine.status,
          active: machine.status === 'ACTIVE',
          tonnageCapacity: num(machine.tonnage),
        },
        uiCapabilities: uiCaps,
        dbCapabilities: Array.from(uiCaps).map(pt => ({ operationId: pt, processType: pt })),
        operation: {
          operationId: stepKey,
          stepCode: op.stepCode,
          stepName: op.stepName,
          dbProcessType: op.processType,
          requiredTonnage: num(op.requiredTonnage),
          thicknessMm: null,
        },
      });

      return {
        stepNumber: op.stepNumber,
        stepCode: op.stepCode,
        stepName: op.stepName,
        operationId: stepKey,
        processType: op.processType,
        inferredProcessType: evalRes.inferredProcessType,
        plannedMachineId: machine.id,
        plannedMachineCode: machine.code,
        plannedMachineName: machine.name,
        machineStatus: machine.status,
        machineTonnage: num(machine.tonnage),
        requiredTonnage: num(op.requiredTonnage),
        severity: evalRes.status === 'CAPABILITY_ERROR' ? 'ERROR' : evalRes.status === 'SYNC_NEEDED' ? 'WARNING' : 'OK',
        autoFixable: evalRes.autoFixable,
        reasons: evalRes.reasons,
        suggestedMachines,
      };
    });

    const okSteps = steps.filter(s => s.severity === 'OK').length;
    const warningSteps = steps.filter(s => s.severity === 'WARNING').length;
    const errorSteps = steps.filter(s => s.severity === 'ERROR').length;
    return {
      source: 'memory',
      valid: errorSteps === 0,
      hasBlockingErrors: errorSteps > 0,
      hasWarnings: warningSteps > 0,
      partId: rtg?.partId || params.partId || null,
      partCode: rtg?.partCode || params.partCode || '',
      partName: rtg?.partName || '',
      routeId: rtg?.id || null,
      moId: params.moId || null,
      moNumber: null,
      summary: {
        totalSteps: steps.length,
        okSteps,
        warningSteps,
        errorSteps,
        autoFixableSteps: steps.filter(s => s.autoFixable).length,
      },
      steps,
    };
  }

  const prisma = getPrismaClient();
  const [allDbMachines, targetMo] = await Promise.all([
    prisma.machine.findMany({
      include: { capabilities: { include: { operation: true } } },
      orderBy: { code: 'asc' },
    }),
    params.moId
      ? prisma.manufacturingOrder.findFirst({
          where: { OR: [{ id: params.moId }, { moNumber: params.moId }] },
          include: {
            part: true,
            operations: {
              include: {
                operation: true,
                plannedMachine: true,
                plannedDie: true,
                routeOperation: { include: { operation: true, die: true } },
              },
              orderBy: { stepNumber: 'asc' },
            },
          },
        })
      : Promise.resolve(null),
  ]);

  let part: any = targetMo?.part || null;
  let route: any = null;
  let stepSources: Array<{
    stepNumber: number;
    stepCode: string;
    stepName: string;
    operationId: string;
    dbProcessType: string;
    plannedMachineId: string | null;
    requiredTonnage: number;
  }> = [];

  if (targetMo) {
    stepSources = (targetMo.operations || []).map((op: any) => ({
      stepNumber: op.stepNumber,
      stepCode: op.stepCode || op.operation?.code || `OP-${op.stepNumber}`,
      stepName: op.stepName || op.routeOperation?.stepName || op.operation?.name || '',
      operationId: op.operationId,
      dbProcessType: op.operation?.processType || op.routeOperation?.operation?.processType || '',
      plannedMachineId: overrideMap.has(op.stepNumber)
        ? overrideMap.get(op.stepNumber) || null
        : op.plannedMachineId || null,
      requiredTonnage: Math.max(
        num(op.routeOperation?.requiredTonnage),
        num(op.plannedDie?.tonnageRequired),
        num(op.routeOperation?.die?.tonnageRequired),
      ),
    }));
  } else {
    if (params.partId || params.partCode) {
      part = await prisma.part.findFirst({
        where: {
          OR: [
            ...(params.partId ? [{ id: params.partId }] : []),
            ...(params.partCode ? [{ partNumber: params.partCode }] : []),
          ],
        },
      });
    }
    if (part || params.routingId) {
      route = await prisma.partRoute.findFirst({
        where: params.routingId
          ? { id: params.routingId }
          : { partId: part.id, status: 'ACTIVE' },
        include: {
          part: true,
          operations: {
            include: { operation: true, machine: true, die: true },
            orderBy: { stepNumber: 'asc' },
          },
        },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      });
      if (!part && route?.part) part = route.part;
      stepSources = (route?.operations || []).map((ro: any) => ({
        stepNumber: ro.stepNumber,
        stepCode: ro.stepCode || ro.operation?.code || `OP-${ro.stepNumber}`,
        stepName: ro.stepName || ro.operation?.name || '',
        operationId: ro.operationId,
        dbProcessType: ro.operation?.processType || '',
        plannedMachineId: overrideMap.has(ro.stepNumber)
          ? overrideMap.get(ro.stepNumber) || null
          : ro.machineId || null,
        requiredTonnage: Math.max(num(ro.requiredTonnage), num(ro.die?.tonnageRequired)),
      }));
    }
  }

  const uiMachineByCode = new Map(memoryMachines.map(m => [String(m.code || '').toUpperCase(), m]));
  const uiMachineById = new Map(memoryMachines.map(m => [m.id, m]));
  const dbMachineById = new Map(allDbMachines.map((m: any) => [m.id, m]));
  const dbMachineByCode = new Map(allDbMachines.map((m: any) => [String(m.code || '').toUpperCase(), m]));

  const thicknessMm = part?.thicknessMm != null ? num(part.thicknessMm) : null;

  const steps: SchedulingStepValidationResult[] = stepSources.map(step => {
    const inferredPt = String(
      resolveProcessType({
        name: step.stepName,
        code: step.stepCode,
        processType: step.dbProcessType as ProcessType,
      }) || step.dbProcessType,
    ).toUpperCase();

    const suggestedMachines = allDbMachines
      .filter((m: any) => {
        if (!m.active || m.status !== 'ACTIVE') return false;
        if (step.requiredTonnage > 0 && num(m.tonnageCapacity) > 0 && num(m.tonnageCapacity) < step.requiredTonnage) {
          return false;
        }
        const caps = m.capabilities || [];
        const uiMatch = uiMachineById.get(m.id) || uiMachineByCode.get(String(m.code || '').toUpperCase());
        const uiCaps = uiMatch
          ? new Set([...(uiMatch.capabilities || []), uiMatch.processType].filter(Boolean).map(c => String(c).toUpperCase()))
          : null;
        const hasCap =
          caps.some((c: any) => c.operationId === step.operationId) ||
          caps.some((c: any) => String(c.operation?.processType || '').toUpperCase() === inferredPt) ||
          getNaturalProcessTypesForMachineType(m.machineType).has(inferredPt) ||
          Boolean(uiCaps && uiCaps.has(inferredPt));
        return hasCap;
      })
      .sort((a: any, b: any) => num(a.tonnageCapacity) - num(b.tonnageCapacity) || String(a.code || '').localeCompare(String(b.code || '')))
      .map((m: any) => ({
        id: m.id,
        code: m.code,
        name: m.name,
        tonnageCapacity: num(m.tonnageCapacity),
        hallLocation: m.hallLocation || 'سالن تولید',
      }));

    if (!step.plannedMachineId) {
      return {
        stepNumber: step.stepNumber,
        stepCode: step.stepCode,
        stepName: step.stepName,
        operationId: step.operationId,
        processType: step.dbProcessType,
        inferredProcessType: inferredPt,
        plannedMachineId: null,
        plannedMachineCode: null,
        plannedMachineName: null,
        machineStatus: null,
        machineTonnage: null,
        requiredTonnage: step.requiredTonnage,
        severity: 'WARNING',
        autoFixable: false,
        reasons: ['برای این مرحله ماشین برنامه‌ریزی‌شده در مسیر تولید تعیین نشده است (در زمان اجرا انتخاب خواهد شد).'],
        suggestedMachines,
      };
    }

    const dbMachine =
      dbMachineById.get(step.plannedMachineId) ||
      dbMachineByCode.get(String(step.plannedMachineId).toUpperCase());

    if (!dbMachine) {
      return {
        stepNumber: step.stepNumber,
        stepCode: step.stepCode,
        stepName: step.stepName,
        operationId: step.operationId,
        processType: step.dbProcessType,
        inferredProcessType: inferredPt,
        plannedMachineId: step.plannedMachineId,
        plannedMachineCode: step.plannedMachineId,
        plannedMachineName: 'ماشین یافت نشد',
        machineStatus: 'MISSING',
        machineTonnage: null,
        requiredTonnage: step.requiredTonnage,
        severity: 'ERROR',
        autoFixable: false,
        reasons: [`ماشین برنامه‌ریزی‌شده با شناسه «${step.plannedMachineId}» در پایگاه داده یافت نشد.`],
        suggestedMachines,
      };
    }

    const uiMatch = uiMachineById.get(dbMachine.id) || uiMachineByCode.get(String(dbMachine.code || '').toUpperCase());
    const dbCaps = (dbMachine.capabilities || []).map((c: any) => ({
      operationId: c.operationId,
      operationCode: c.operation?.code || '',
      processType: String(c.operation?.processType || '').trim().toUpperCase(),
      maxTonnage: c.maxTonnage != null ? num(c.maxTonnage) : null,
      minThicknessMm: c.minThicknessMm != null ? num(c.minThicknessMm) : null,
      maxThicknessMm: c.maxThicknessMm != null ? num(c.maxThicknessMm) : null,
    }));
    const uiCaps = new Set<string>(
      [...(uiMatch?.capabilities || []), uiMatch?.processType, ...dbCaps.map((c: any) => c.processType)]
        .filter(Boolean)
        .map(c => String(c).toUpperCase()),
    );

    const evalRes = evaluateMachineAgainstOperation({
      machine: {
        id: dbMachine.id,
        code: dbMachine.code,
        name: dbMachine.name,
        machineType: String(dbMachine.machineType || ''),
        status: String(dbMachine.status || 'ACTIVE'),
        active: Boolean(dbMachine.active),
        tonnageCapacity: num(dbMachine.tonnageCapacity),
      },
      uiCapabilities: uiCaps,
      dbCapabilities: dbCaps,
      operation: {
        operationId: step.operationId,
        stepCode: step.stepCode,
        stepName: step.stepName,
        dbProcessType: step.dbProcessType,
        requiredTonnage: step.requiredTonnage,
        thicknessMm,
      },
    });

    return {
      stepNumber: step.stepNumber,
      stepCode: step.stepCode,
      stepName: step.stepName,
      operationId: step.operationId,
      processType: step.dbProcessType,
      inferredProcessType: evalRes.inferredProcessType,
      plannedMachineId: dbMachine.id,
      plannedMachineCode: dbMachine.code,
      plannedMachineName: dbMachine.name,
      machineStatus: String(dbMachine.status || 'ACTIVE'),
      machineTonnage: num(dbMachine.tonnageCapacity),
      requiredTonnage: step.requiredTonnage,
      severity: evalRes.status === 'CAPABILITY_ERROR' ? 'ERROR' : evalRes.status === 'SYNC_NEEDED' ? 'WARNING' : 'OK',
      autoFixable: evalRes.autoFixable,
      reasons: evalRes.reasons,
      suggestedMachines,
    };
  });

  const okSteps = steps.filter(s => s.severity === 'OK').length;
  const warningSteps = steps.filter(s => s.severity === 'WARNING').length;
  const errorSteps = steps.filter(s => s.severity === 'ERROR').length;

  return {
    source: 'postgresql',
    valid: errorSteps === 0,
    hasBlockingErrors: errorSteps > 0,
    hasWarnings: warningSteps > 0,
    partId: part?.id || params.partId || null,
    partCode: part?.partNumber || params.partCode || '',
    partName: part?.name || '',
    routeId: route?.id || targetMo?.routeId || null,
    moId: targetMo?.id || null,
    moNumber: targetMo?.moNumber || null,
    summary: {
      totalSteps: steps.length,
      okSteps,
      warningSteps,
      errorSteps,
      autoFixableSteps: steps.filter(s => s.autoFixable).length,
    },
    steps,
  };
}

/**
 * Transactional pre-flight guard called inside createManufacturingOrderDb during MO scheduling.
 * - Ensures hard physical incompatibilities (broken/inactive planned machine, insufficient tonnage,
 *   or explicitly incompatible machine capability when machine_capabilities is seeded) are caught
 *   before Shop Floor Execution receives an unexecutable MO.
 * - Auto-syncs harmless missing capability links for naturally compatible planned machines so valid
 *   MOs aren't needlessly blocked, while rejecting genuine incompatibilities cleanly.
 */
export async function validateRouteMachineCompatibilityInTx(
  tx: any,
  args: {
    part: any;
    routeOperations: any[];
    allowCompatibilityWarnings?: boolean;
  },
): Promise<{
  warnings: string[];
  blockingErrors: string[];
}> {
  const warnings: string[] = [];
  const blockingErrors: string[] = [];

  if (typeof tx?.machineCapability?.findMany !== 'function') {
    return { warnings, blockingErrors };
  }

  const allCaps = await tx.machineCapability.findMany({
    include: { operation: true },
  });
  const capabilitiesSeeded = Array.isArray(allCaps) && allCaps.length > 0;
  const capsByMachineId = new Map<string, any[]>();
  for (const c of allCaps || []) {
    const arr = capsByMachineId.get(c.machineId) || [];
    arr.push({
      operationId: c.operationId,
      operationCode: c.operation?.code || '',
      processType: String(c.operation?.processType || '').trim().toUpperCase(),
      maxTonnage: c.maxTonnage != null ? num(c.maxTonnage) : null,
      minThicknessMm: c.minThicknessMm != null ? num(c.minThicknessMm) : null,
      maxThicknessMm: c.maxThicknessMm != null ? num(c.maxThicknessMm) : null,
    });
    capsByMachineId.set(c.machineId, arr);
  }

  const thicknessMm = args.part?.thicknessMm != null ? num(args.part.thicknessMm) : null;

  for (const rOp of args.routeOperations || []) {
    if (!rOp.machineId) {
      warnings.push(`مرحله ${rOp.stepCode || rOp.stepNumber}: ماشین برنامه‌ریزی‌شده تعیین نشده است.`);
      continue;
    }

    const machine =
      rOp.machine ||
      (typeof tx?.machine?.findUnique === 'function'
        ? await tx.machine.findUnique({ where: { id: rOp.machineId } })
        : null);

    if (!machine) {
      blockingErrors.push(`مرحله ${rOp.stepCode || rOp.stepNumber}: ماشین برنامه‌ریزی‌شده (${rOp.machineId}) در پایگاه داده وجود ندارد.`);
      continue;
    }

    const reqTonnage = Math.max(num(rOp.requiredTonnage), num(rOp.die?.tonnageRequired));
    const dbCaps = capsByMachineId.get(machine.id) || [];

    const evalRes = evaluateMachineAgainstOperation({
      machine: {
        id: machine.id,
        code: machine.code,
        name: machine.name,
        machineType: String(machine.machineType || ''),
        status: String(machine.status || 'ACTIVE'),
        active: Boolean(machine.active),
        tonnageCapacity: num(machine.tonnageCapacity),
      },
      uiCapabilities: new Set<string>(dbCaps.map(c => c.processType).filter(Boolean)),
      dbCapabilities: dbCaps,
      operation: {
        operationId: rOp.operationId,
        stepCode: rOp.stepCode || rOp.operation?.code || `OP-${rOp.stepNumber}`,
        stepName: rOp.stepName || rOp.operation?.name || '',
        dbProcessType: rOp.operation?.processType || '',
        requiredTonnage: reqTonnage,
        thicknessMm,
      },
    });

    if (evalRes.status === 'CAPABILITY_ERROR') {
      // Only block on missing capability if capabilities master is actually populated
      const isOnlyUnseededCap =
        !capabilitiesSeeded &&
        machine.active &&
        String(machine.status).toUpperCase() === 'ACTIVE' &&
        !(reqTonnage > 0 && num(machine.tonnageCapacity) > 0 && num(machine.tonnageCapacity) < reqTonnage);

      if (!isOnlyUnseededCap) {
        blockingErrors.push(`مرحله ${rOp.stepCode || rOp.stepNumber} (${machine.code}): ${evalRes.reasons.join(' ')}`);
      }
    } else if (evalRes.status === 'SYNC_NEEDED') {
      warnings.push(`مرحله ${rOp.stepCode || rOp.stepNumber} (${machine.code}): ${evalRes.reasons.join(' ')}`);
    }
  }

  return { warnings, blockingErrors };
}
