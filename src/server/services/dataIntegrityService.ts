import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';

export type IntegritySeverity = 'CRITICAL' | 'WARNING' | 'INFO';

export type IntegrityEntityType =
  | 'MANUFACTURING_ORDER'
  | 'PRODUCTION_REPORT'
  | 'PRODUCTION_OPERATION'
  | 'MACHINE_ASSIGNMENT'
  | 'BOM'
  | 'BOM_ITEM'
  | 'PART_ROUTE'
  | 'PHYSICAL_COIL'
  | 'STOCK_BALANCE'
  | 'PRODUCTION_PLAN'
  | 'PURCHASE_REQUISITION';

export type SelectivePurgeModuleKey =
  | 'WIP_AND_MOS'
  | 'PRODUCTION_REPORTS'
  | 'INVENTORY_AND_COILS'
  | 'PLANS_AND_MRP'
  | 'PURCHASE_REQUISITIONS'
  | 'QUALITY_RECORDS'
  | 'BOMS_AND_ROUTINGS'
  | 'MASTER_DATA_ALL';

export interface IntegrityIssueItem {
  id: string;
  code: string;
  label: string;
  reason: string;
  entityType: IntegrityEntityType;
  meta?: Record<string, string | number | boolean | null>;
}

export interface IntegrityCategoryReport {
  categoryKey: string;
  title: string;
  description: string;
  severity: IntegritySeverity;
  module: string;
  count: number;
  purgeable: boolean;
  autoRepairable?: boolean;
  items: IntegrityIssueItem[];
}

export interface ModuleTableCounts {
  parts: number;
  boms: number;
  bomItems: number;
  routings: number;
  routeOperations: number;
  machines: number;
  dies: number;
  manufacturingOrders: number;
  productionOperations: number;
  productionReports: number;
  machineAssignments: number;
  physicalCoils: number;
  inventoryDocuments: number;
  inventoryTransactions: number;
  stockBalances: number;
  contracts: number;
  customerOrders: number;
  productionPlans: number;
  purchaseRequisitions: number;
  qualityRecords: number;
}

export interface DataIntegrityAuditReport {
  scannedAt: string;
  databaseConnected: boolean;
  healthScore: number;
  totalIssues: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  totalDatabaseRecords: number;
  moduleCounts: ModuleTableCounts;
  categories: IntegrityCategoryReport[];
}

export interface SelectivePurgeRequest {
  mode: 'PURGE_INVALID_RECORDS' | 'REPAIR_PLANNED_STATUS' | 'PURGE_MODULES';
  records?: Array<{ entityType: IntegrityEntityType; id: string }>;
  targetModules?: SelectivePurgeModuleKey[];
}

export interface SelectivePurgeResult {
  mode: SelectivePurgeRequest['mode'];
  deletedCounts: Record<string, number>;
  totalDeleted: number;
  repairedCount: number;
  affectedModules: SelectivePurgeModuleKey[];
  repairedDetails?: Array<{ moNumber: string; fromStatus: string; toStatus: string }>;
}

const EMPTY_COUNTS: ModuleTableCounts = {
  parts: 0,
  boms: 0,
  bomItems: 0,
  routings: 0,
  routeOperations: 0,
  machines: 0,
  dies: 0,
  manufacturingOrders: 0,
  productionOperations: 0,
  productionReports: 0,
  machineAssignments: 0,
  physicalCoils: 0,
  inventoryDocuments: 0,
  inventoryTransactions: 0,
  stockBalances: 0,
  contracts: 0,
  customerOrders: 0,
  productionPlans: 0,
  purchaseRequisitions: 0,
  qualityRecords: 0,
};

function toNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function getTodayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function toIsoDateOnly(d: Date | string | null | undefined): string {
  if (!d) return '';
  if (d instanceof Date) {
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }
  const parsed = new Date(d);
  return Number.isNaN(parsed.getTime()) ? String(d).slice(0, 10) : parsed.toISOString().slice(0, 10);
}

/**
 * Computes the expected authoritative MO status based on real dates,
 * initial input material, and stage execution progress.
 */
function computeExpectedMoStatus(params: {
  rawStatus: string;
  targetQty: number;
  initialInputQty: number;
  completedQty: number;
  scheduledStartDate: Date | null;
  hasAnyOpActivity: boolean;
  allOpsCompleted: boolean;
  todayIso: string;
}): 'PLANNED' | 'RELEASED' | 'IN_PROGRESS' | 'COMPLETED' | 'SUSPENDED' | 'CANCELLED' | 'CLOSED' {
  const raw = String(params.rawStatus || 'PLANNED').toUpperCase();
  if (raw === 'CANCELLED') return 'CANCELLED';
  if (raw === 'CLOSED') return 'CLOSED';
  if (raw === 'SUSPENDED') return 'SUSPENDED';

  const startIso = toIsoDateOnly(params.scheduledStartDate);
  const isFutureStart = Boolean(startIso && startIso > params.todayIso);

  if (
    raw === 'COMPLETED' ||
    (params.targetQty > 0 && params.completedQty >= params.targetQty) ||
    (params.allOpsCompleted && params.completedQty > 0)
  ) {
    return 'COMPLETED';
  }

  if (params.hasAnyOpActivity || params.completedQty > 0) {
    return 'IN_PROGRESS';
  }

  if (isFutureStart && params.initialInputQty <= 0) {
    return 'PLANNED';
  }

  if (params.initialInputQty > 0) {
    return 'RELEASED';
  }

  if (raw === 'PLANNED' && !isFutureStart) {
    // Past or today start date with no material yet — remains PLANNED until released/loaded,
    // so do not flag as drift unless material was already loaded or execution started.
    return 'PLANNED';
  }

  return raw === 'IN_PROGRESS' ? 'RELEASED' : (raw as 'PLANNED' | 'RELEASED');
}

async function safeCount(fn: () => Promise<number>): Promise<number> {
  try {
    return await fn();
  } catch {
    return 0;
  }
}

export async function runDataIntegrityAudit(): Promise<DataIntegrityAuditReport> {
  const scannedAt = new Date().toISOString();

  if (!isDatabaseUrlConfigured()) {
    return {
      scannedAt,
      databaseConnected: false,
      healthScore: 100,
      totalIssues: 0,
      criticalCount: 0,
      warningCount: 0,
      infoCount: 0,
      totalDatabaseRecords: 0,
      moduleCounts: { ...EMPTY_COUNTS },
      categories: [],
    };
  }

  const prisma = getPrismaClient();
  const todayIso = getTodayIsoUtc();

  // Fetch scalar datasets defensively so orphaned FKs are DETECTED instead of throwing Prisma relation errors
  const [
    parts,
    machines,
    boms,
    bomItems,
    routes,
    routeOps,
    mos,
    prodOps,
    reports,
    assignments,
    coils,
    stockBalances,
    plans,
    planLines,
    prs,
    prLines,
    counts,
  ] = await Promise.all([
    prisma.part.findMany({
      select: { id: true, partNumber: true, name: true, category: true, active: true },
    }).catch(() => []),
    prisma.machine.findMany({
      select: { id: true, code: true, name: true, active: true },
    }).catch(() => []),
    prisma.bom.findMany({
      select: { id: true, assemblyPartId: true, version: true, isActive: true },
    }).catch(() => []),
    prisma.bomItem.findMany({
      select: { id: true, bomId: true, componentPartId: true, quantityPerAssembly: true, unit: true },
    }).catch(() => []),
    prisma.partRoute.findMany({
      select: { id: true, partId: true, version: true, status: true },
    }).catch(() => []),
    prisma.routeOperation.findMany({
      select: { id: true, routeId: true, stepNumber: true, stepName: true, machineId: true, standardCycleTimeSec: true },
    }).catch(() => []),
    prisma.manufacturingOrder.findMany({
      select: {
        id: true,
        moNumber: true,
        partId: true,
        routeId: true,
        targetQty: true,
        initialInputQty: true,
        completedQty: true,
        scrapQty: true,
        status: true,
        scheduledStartDate: true,
        scheduledEndDate: true,
      },
    }).catch(() => []),
    prisma.productionOperation.findMany({
      select: {
        id: true,
        manufacturingOrderId: true,
        stepNumber: true,
        stepCode: true,
        stepName: true,
        plannedMachineId: true,
        inputQty: true,
        waitingInputQty: true,
        inProgressQty: true,
        outputGoodQty: true,
        outputScrapQty: true,
        outputReworkQty: true,
        outputRejectedQty: true,
        readyForTransferQty: true,
        transferredQty: true,
        status: true,
      },
    }).catch(() => []),
    prisma.productionReport.findMany({
      select: {
        id: true,
        reportNumber: true,
        manufacturingOrderId: true,
        productionOperationId: true,
        machineId: true,
        goodQuantity: true,
        scrapQuantity: true,
        reportDate: true,
      },
    }).catch(() => []),
    prisma.machineAssignment.findMany({
      select: {
        id: true,
        machineId: true,
        productionOperationId: true,
        assignedDate: true,
        status: true,
      },
    }).catch(() => []),
    prisma.physicalCoil.findMany({
      select: {
        id: true,
        coilId: true,
        coilPackNumber: true,
        partId: true,
        originalWeightKg: true,
        remainingWeightKg: true,
        physicalStatus: true,
      },
    }).catch(() => []),
    prisma.stockBalance.findMany({
      select: {
        id: true,
        partId: true,
        warehouseId: true,
        quantityOnHand: true,
        weightKgOnHand: true,
      },
    }).catch(() => []),
    prisma.productionPlan.findMany({
      select: { id: true, planNumber: true, title: true, status: true },
    }).catch(() => []),
    prisma.productionPlanLine.findMany({
      select: { id: true, planId: true, partId: true },
    }).catch(() => []),
    prisma.purchaseRequisition.findMany({
      select: { id: true, prNumber: true, status: true },
    }).catch(() => []),
    prisma.purchaseRequisitionLine.findMany({
      select: { id: true, requisitionId: true, partId: true },
    }).catch(() => []),
    Promise.all([
      safeCount(() => prisma.die.count()),
      safeCount(() => prisma.inventoryDocument.count()),
      safeCount(() => prisma.inventoryTransaction.count()),
      safeCount(() => prisma.materialContract.count()),
      safeCount(() => prisma.customerOrder.count()),
      safeCount(() => prisma.qualityInspection.count()),
      safeCount(() => prisma.qualityNonconformance.count()),
      safeCount(() => prisma.qualityReworkOrder.count()),
    ]),
  ]);

  const [
    diesCount,
    invDocsCount,
    invTxCount,
    contractsCount,
    customerOrdersCount,
    qiCount,
    ncrCount,
    reworkCount,
  ] = counts;

  const partMap = new Map(parts.map(p => [p.id, p]));
  const machineMap = new Map(machines.map(m => [m.id, m]));
  const routeMap = new Map(routes.map(r => [r.id, r]));
  const moMap = new Map(mos.map(m => [m.id, m]));
  const prodOpMap = new Map(prodOps.map(op => [op.id, op]));

  // Group child rows by parent ID
  const bomItemsByBomId = new Map<string, typeof bomItems>();
  for (const item of bomItems) {
    const arr = bomItemsByBomId.get(item.bomId) || [];
    arr.push(item);
    bomItemsByBomId.set(item.bomId, arr);
  }

  const activeBomPartIds = new Set<string>();
  for (const b of boms) {
    const items = bomItemsByBomId.get(b.id) || [];
    if (b.isActive && items.length > 0) {
      activeBomPartIds.add(b.assemblyPartId);
    }
  }

  const routeOpsByRouteId = new Map<string, typeof routeOps>();
  for (const ro of routeOps) {
    const arr = routeOpsByRouteId.get(ro.routeId) || [];
    arr.push(ro);
    routeOpsByRouteId.set(ro.routeId, arr);
  }

  const prodOpsByMoId = new Map<string, typeof prodOps>();
  for (const op of prodOps) {
    const arr = prodOpsByMoId.get(op.manufacturingOrderId) || [];
    arr.push(op);
    prodOpsByMoId.set(op.manufacturingOrderId, arr);
  }

  const planLinesByPlanId = new Map<string, number>();
  for (const pl of planLines) {
    planLinesByPlanId.set(pl.planId, (planLinesByPlanId.get(pl.planId) || 0) + 1);
  }

  const prLinesByPrId = new Map<string, number>();
  for (const line of prLines) {
    prLinesByPrId.set(line.requisitionId, (prLinesByPrId.get(line.requisitionId) || 0) + 1);
  }

  // ── Category 1: WIP / MOs with NO active BOM ─────────────────────────────
  const moNoBomItems: IntegrityIssueItem[] = [];
  // ── Category 2: WIP / MOs with invalid production cycle or dates ─────────
  const moInvalidCycleItems: IntegrityIssueItem[] = [];
  // ── Category 3: WIP / MOs with drifted PLANNED / RELEASED status ─────────
  const moStatusDriftItems: IntegrityIssueItem[] = [];

  for (const mo of mos) {
    if (mo.status === 'CANCELLED') continue;
    const part = partMap.get(mo.partId);
    const partLabel = part ? `${part.name} (${part.partNumber})` : `قطعه نامعتبر (${mo.partId})`;
    const moOps = prodOpsByMoId.get(mo.id) || [];
    const targetQty = toNum(mo.targetQty, 0);
    const initialInputQty = toNum(mo.initialInputQty, 0);
    const completedQty = toNum(mo.completedQty, 0);

    // 1) Missing BOM
    if (!activeBomPartIds.has(mo.partId)) {
      moNoBomItems.push({
        id: mo.id,
        code: mo.moNumber,
        label: partLabel,
        reason: 'قطعه این دستور ساخت فاقد درخت محصول (BOM) فعال و دارای جزء است؛ در WIP و پیش‌بینی مصرف نادیده گرفته می‌شود.',
        entityType: 'MANUFACTURING_ORDER',
        meta: { status: mo.status, targetQty },
      });
    }

    // 2) Invalid cycle / missing part / missing route / zero ops / inverted dates
    const cycleReasons: string[] = [];
    if (!part) cycleReasons.push('ارجاع قطعه در کاتالوگ یافت نشد');
    if (!routeMap.has(mo.routeId)) cycleReasons.push('مسیر فرآیند (Routing) مرتبط حذف شده است');
    if (moOps.length === 0) cycleReasons.push('فاقد مراحل عملیاتی (۰ عملیات در دستور کار)');
    if (targetQty <= 0) cycleReasons.push('تیراژ هدف نامعتبر (کوچکتر یا مساوی صفر)');
    const startIso = toIsoDateOnly(mo.scheduledStartDate);
    const endIso = toIsoDateOnly(mo.scheduledEndDate);
    if (startIso && endIso && startIso > endIso) {
      cycleReasons.push(`تاریخ شروع (${startIso}) بعد از تاریخ پایان (${endIso}) ثبت شده است`);
    }
    if (cycleReasons.length > 0) {
      moInvalidCycleItems.push({
        id: mo.id,
        code: mo.moNumber,
        label: partLabel,
        reason: cycleReasons.join(' • '),
        entityType: 'MANUFACTURING_ORDER',
        meta: { status: mo.status, opsCount: moOps.length, targetQty },
      });
    }

    // 3) Status drift check (e.g. flagged PLANNED despite real activity/input, or RELEASED despite future date & zero input)
    const hasAnyOpActivity = moOps.some(
      op =>
        toNum(op.outputGoodQty) > 0 ||
        toNum(op.outputScrapQty) > 0 ||
        toNum(op.inProgressQty) > 0 ||
        toNum(op.transferredQty) > 0 ||
        toNum(op.readyForTransferQty) > 0 ||
        op.status === 'IN_PROGRESS' ||
        op.status === 'COMPLETED'
    );
    const allOpsCompleted = moOps.length > 0 && moOps.every(op => op.status === 'COMPLETED');
    const expectedStatus = computeExpectedMoStatus({
      rawStatus: mo.status,
      targetQty,
      initialInputQty,
      completedQty,
      scheduledStartDate: mo.scheduledStartDate,
      hasAnyOpActivity,
      allOpsCompleted,
      todayIso,
    });
    if (expectedStatus !== mo.status) {
      moStatusDriftItems.push({
        id: mo.id,
        code: mo.moNumber,
        label: partLabel,
        reason: `وضعیت ثبت‌شده در دیتابیس «${mo.status}» با تاریخ برنامه و عملکرد واقعی همخوانی ندارد (وضعیت صحیح: «${expectedStatus}»).`,
        entityType: 'MANUFACTURING_ORDER',
        meta: { currentStatus: mo.status, expectedStatus, startIso, initialInputQty, completedQty },
      });
    }
  }

  // ── Category 4: Orphaned or invalid Production Reports ───────────────────
  const orphanReportItems: IntegrityIssueItem[] = [];
  for (const r of reports) {
    const reasons: string[] = [];
    if (!machineMap.has(r.machineId)) reasons.push(`ماشین «${r.machineId}» در پایگاه داده وجود ندارد`);
    if (!moMap.has(r.manufacturingOrderId)) reasons.push('دستور ساخت مرتبط یافت نشد');
    if (!prodOpMap.has(r.productionOperationId)) reasons.push('عملیات تولید مرتبط یافت نشد');
    if (toNum(r.goodQuantity) < 0 || toNum(r.scrapQuantity) < 0) reasons.push('مقدار تولید یا ضایعات منفی ثبت شده است');
    if (reasons.length > 0) {
      orphanReportItems.push({
        id: r.id,
        code: r.reportNumber,
        label: `گزارش شیفت ${toIsoDateOnly(r.reportDate)}`,
        reason: reasons.join(' • '),
        entityType: 'PRODUCTION_REPORT',
      });
    }
  }

  // ── Category 5: Orphaned Machine References in Operations & Assignments ──
  const orphanAssignItems: IntegrityIssueItem[] = [];
  for (const a of assignments) {
    const reasons: string[] = [];
    if (!machineMap.has(a.machineId)) reasons.push(`دستگاه «${a.machineId}» حذف شده است`);
    if (!prodOpMap.has(a.productionOperationId)) reasons.push('عملیات تخصیص‌یافته حذف شده است');
    if (reasons.length > 0) {
      orphanAssignItems.push({
        id: a.id,
        code: `ASN-${a.id.slice(0, 8)}`,
        label: `تخصیص تاریخ ${toIsoDateOnly(a.assignedDate)}`,
        reason: reasons.join(' • '),
        entityType: 'MACHINE_ASSIGNMENT',
      });
    }
  }
  for (const op of prodOps) {
    if (op.plannedMachineId && !machineMap.has(op.plannedMachineId)) {
      const parentMo = moMap.get(op.manufacturingOrderId);
      orphanAssignItems.push({
        id: op.id,
        code: `${parentMo?.moNumber || 'MO'} / OP${op.stepNumber}`,
        label: op.stepName || op.stepCode || `مرحله ${op.stepNumber}`,
        reason: `ماشین برنامه‌ریزی‌شده «${op.plannedMachineId}» دیگر در لیست ماشین‌آلات وجود ندارد.`,
        entityType: 'PRODUCTION_OPERATION',
      });
    }
  }

  // ── Category 6: Invalid / Empty BOMs or BOM Items ────────────────────────
  const invalidBomItems: IntegrityIssueItem[] = [];
  for (const b of boms) {
    const part = partMap.get(b.assemblyPartId);
    const lines = bomItemsByBomId.get(b.id) || [];
    if (!part) {
      invalidBomItems.push({
        id: b.id,
        code: `BOM-${b.version}`,
        label: `شناسه قطعه نامعتبر (${b.assemblyPartId})`,
        reason: 'قطعه مادر این BOM از کاتالوگ حذف شده است.',
        entityType: 'BOM',
      });
    } else if (lines.length === 0) {
      invalidBomItems.push({
        id: b.id,
        code: `${part.partNumber} (${b.version})`,
        label: part.name,
        reason: 'سربرگ درخت محصول خالی است و هیچ جزء یا ماده اولیه‌ای در آن ثبت نشده است.',
        entityType: 'BOM',
      });
    }
  }
  for (const item of bomItems) {
    const compPart = partMap.get(item.componentPartId);
    const qty = toNum(item.quantityPerAssembly, 0);
    if (!compPart || qty <= 0) {
      invalidBomItems.push({
        id: item.id,
        code: compPart ? compPart.partNumber : `ITEM-${item.id.slice(0, 8)}`,
        label: compPart ? compPart.name : 'قلم نامعتبر در BOM',
        reason: !compPart
          ? 'قطعه/متریال فرزند این سطر BOM در کاتالوگ وجود ندارد.'
          : `ضریب مصرف (${qty}) باید بزرگتر از صفر باشد.`,
        entityType: 'BOM_ITEM',
      });
    }
  }

  // ── Category 7: Empty / Orphaned Routings ────────────────────────────────
  const invalidRoutingItems: IntegrityIssueItem[] = [];
  for (const r of routes) {
    const part = partMap.get(r.partId);
    const ops = routeOpsByRouteId.get(r.id) || [];
    const missingMachineOps = ops.filter(o => o.machineId && !machineMap.has(o.machineId));
    if (!part || ops.length === 0 || missingMachineOps.length > 0) {
      const reasons: string[] = [];
      if (!part) reasons.push('قطعه مرتبط با این مسیر تولید یافت نشد');
      if (ops.length === 0) reasons.push('مسیر تولید فاقد هرگونه مرحله عملیاتی است');
      if (missingMachineOps.length > 0) reasons.push(`${missingMachineOps.length} مرحله به دستگاه حذف‌شده ارجاع دارد`);
      invalidRoutingItems.push({
        id: r.id,
        code: part ? `${part.partNumber} (${r.version})` : `RT-${r.id.slice(0, 8)}`,
        label: part ? part.name : 'مسیر بدون قطعه',
        reason: reasons.join(' • '),
        entityType: 'PART_ROUTE',
      });
    }
  }

  // ── Category 8: Invalid Coils & Negative Stock Balances ──────────────────
  const invalidInventoryItems: IntegrityIssueItem[] = [];
  for (const coil of coils) {
    const rem = toNum(coil.remainingWeightKg, 0);
    const missingPart = Boolean(coil.partId && !partMap.has(coil.partId));
    if (rem < -0.001 || missingPart) {
      invalidInventoryItems.push({
        id: coil.id,
        code: coil.coilPackNumber || coil.coilId,
        label: `کلاف ${coil.coilId}`,
        reason:
          rem < -0.001
            ? `مانده وزنی کلاف منفی است (${rem.toFixed(2)} کیلوگرم).`
            : 'کلاف به قطعه ناموجود در کاتالوگ متصل است.',
        entityType: 'PHYSICAL_COIL',
      });
    }
  }
  for (const sb of stockBalances) {
    const qty = toNum(sb.quantityOnHand, 0);
    const kg = toNum(sb.weightKgOnHand, 0);
    const part = partMap.get(sb.partId);
    if (qty < -0.001 || kg < -0.001 || !part) {
      invalidInventoryItems.push({
        id: sb.id,
        code: part ? part.partNumber : `SB-${sb.id.slice(0, 8)}`,
        label: part ? part.name : 'موجودی بدون قطعه',
        reason: !part
          ? 'رکورد موجودی انبار به قطعه ناموجود اشاره دارد.'
          : `موجودی انبار منفی شده است (تعداد: ${qty}، وزن: ${kg} کیلوگرم).`,
        entityType: 'STOCK_BALANCE',
      });
    }
  }

  // ── Category 9: Empty Plans & Empty Purchase Requisitions ────────────────
  const emptyPlansOrPrs: IntegrityIssueItem[] = [];
  for (const plan of plans) {
    if ((planLinesByPlanId.get(plan.id) || 0) === 0 && plan.status !== 'CANCELLED') {
      emptyPlansOrPrs.push({
        id: plan.id,
        code: plan.planNumber,
        label: plan.title,
        reason: 'سربرگ برنامه تولید فاقد ردیف (۰ قطعه برنامه‌ریزی‌شده) است.',
        entityType: 'PRODUCTION_PLAN',
      });
    }
  }
  for (const pr of prs) {
    if ((prLinesByPrId.get(pr.id) || 0) === 0 && pr.status !== 'CANCELLED') {
      emptyPlansOrPrs.push({
        id: pr.id,
        code: pr.prNumber,
        label: `درخواست خرید ${pr.prNumber}`,
        reason: 'سربرگ درخواست خرید فاقد قلم کالایی است.',
        entityType: 'PURCHASE_REQUISITION',
      });
    }
  }

  const categories: IntegrityCategoryReport[] = [
    {
      categoryKey: 'WIP_MO_NO_BOM',
      title: 'دستورات ساخت (WIP/MO) فاقد درخت محصول (BOM)',
      description: 'دستورات ساختی که قطعه آن‌ها درخت محصول فعال و معتبر ندارد. این رکوردها به‌طور خودکار در محاسبات WIP و MRP نادیده گرفته می‌شوند.',
      severity: 'CRITICAL',
      module: 'موجودی پای خط (WIP) و دستورات ساخت',
      count: moNoBomItems.length,
      purgeable: true,
      items: moNoBomItems,
    },
    {
      categoryKey: 'WIP_MO_INVALID_CYCLE',
      title: 'دستورات ساخت دارای چرخه تولید یا تاریخ نامعتبر',
      description: 'دستورات ساخت بدون عملیات، بدون مسیر تولید معتبر، با تیراژ صفر/منفی یا تاریخ شروع و پایان معکوس.',
      severity: 'CRITICAL',
      module: 'موجودی پای خط (WIP) و دستورات ساخت',
      count: moInvalidCycleItems.length,
      purgeable: true,
      items: moInvalidCycleItems,
    },
    {
      categoryKey: 'WIP_MO_WRONG_PLANNED_STATUS',
      title: 'ناهمخوانی وضعیت برنامه‌ریزی (PLANNED / RELEASED Drift)',
      description: 'دستورات ساختی که برچسب وضعیت آن‌ها در پایگاه داده با تاریخ برنامه، ورودی مواد یا کارکرد واقعی همخوانی ندارد.',
      severity: 'WARNING',
      module: 'موجودی پای خط (WIP) و دستورات ساخت',
      count: moStatusDriftItems.length,
      purgeable: false,
      autoRepairable: true,
      items: moStatusDriftItems,
    },
    {
      categoryKey: 'ORPHAN_PRODUCTION_REPORTS',
      title: 'گزارش‌های تولید یتیم یا نامعتبر (Orphaned Reports)',
      description: 'گزارش‌های شیفت که به ماشین، دستور کار یا عملیات حذف‌شده ارجاع دارند و می‌توانند موجب خطای OEE یا کنسول کارگاه شوند.',
      severity: 'CRITICAL',
      module: 'کنترل کارگاه (Shop Floor) و OEE',
      count: orphanReportItems.length,
      purgeable: true,
      items: orphanReportItems,
    },
    {
      categoryKey: 'ORPHAN_OPERATIONS_OR_ASSIGNMENTS',
      title: 'ارجاعات یتیم ماشین‌آلات در عملیات و تخصیص‌ها',
      description: 'تخصیص‌های شیفت یا مراحل عملیاتی که به یک دستگاه حذف‌شده اشاره می‌کنند.',
      severity: 'WARNING',
      module: 'ظرفیت ماشین‌آلات و عملیات',
      count: orphanAssignItems.length,
      purgeable: true,
      items: orphanAssignItems,
    },
    {
      categoryKey: 'INVALID_BOMS',
      title: 'درخت‌های محصول (BOM) خالی یا دارای اقلام نامعتبر',
      description: 'سربرگ‌های BOM بدون زیرمجموعه یا سطرهایی با ضریب مصرف صفر/قطعه حذف‌شده.',
      severity: 'WARNING',
      module: 'مهندسی محصول (BOM)',
      count: invalidBomItems.length,
      purgeable: true,
      items: invalidBomItems,
    },
    {
      categoryKey: 'INVALID_ROUTINGS',
      title: 'مسیرهای فرآیند (Routing) خالی یا ارجاع ناقص',
      description: 'مسیرهای مهندسی بدون مرحله عملیاتی یا متصل به دستگاه ناموجود.',
      severity: 'WARNING',
      module: 'مسیرهای مهندسی (Routing)',
      count: invalidRoutingItems.length,
      purgeable: true,
      items: invalidRoutingItems,
    },
    {
      categoryKey: 'INVALID_COILS_OR_STOCK',
      title: 'موجودی‌های منفی یا کلاف‌های با ارجاع ناقص',
      description: 'کلاف‌های فیزیکی با مانده وزنی منفی یا مانده انبار با مقدار نامعتبر.',
      severity: 'WARNING',
      module: 'انبار و کلاف‌های ورق',
      count: invalidInventoryItems.length,
      purgeable: true,
      items: invalidInventoryItems,
    },
    {
      categoryKey: 'INVALID_PLANS_OR_PRS',
      title: 'برنامه‌های تولید (MPS) یا درخواست‌های خرید (PR) خالی',
      description: 'سربرگ‌های برنامه تولید یا درخواست خرید که بدون هیچ ردیفی در سیستم باقی مانده‌اند.',
      severity: 'INFO',
      module: 'برنامه‌ریزی MPS و تدارکات PR',
      count: emptyPlansOrPrs.length,
      purgeable: true,
      items: emptyPlansOrPrs,
    },
  ];

  const criticalCount = categories
    .filter(c => c.severity === 'CRITICAL')
    .reduce((acc, c) => acc + c.count, 0);
  const warningCount = categories
    .filter(c => c.severity === 'WARNING')
    .reduce((acc, c) => acc + c.count, 0);
  const infoCount = categories
    .filter(c => c.severity === 'INFO')
    .reduce((acc, c) => acc + c.count, 0);
  const totalIssues = criticalCount + warningCount + infoCount;

  const penalty = Math.min(100, criticalCount * 14 + warningCount * 5 + infoCount * 2);
  const healthScore = Math.max(0, 100 - penalty);

  const moduleCounts: ModuleTableCounts = {
    parts: parts.length,
    boms: boms.length,
    bomItems: bomItems.length,
    routings: routes.length,
    routeOperations: routeOps.length,
    machines: machines.length,
    dies: diesCount,
    manufacturingOrders: mos.length,
    productionOperations: prodOps.length,
    productionReports: reports.length,
    machineAssignments: assignments.length,
    physicalCoils: coils.length,
    inventoryDocuments: invDocsCount,
    inventoryTransactions: invTxCount,
    stockBalances: stockBalances.length,
    contracts: contractsCount,
    customerOrders: customerOrdersCount,
    productionPlans: plans.length,
    purchaseRequisitions: prs.length,
    qualityRecords: qiCount + ncrCount + reworkCount,
  };

  const totalDatabaseRecords = Object.values(moduleCounts).reduce((sum, n) => sum + n, 0);

  return {
    scannedAt,
    databaseConnected: true,
    healthScore,
    totalIssues,
    criticalCount,
    warningCount,
    infoCount,
    totalDatabaseRecords,
    moduleCounts,
    categories,
  };
}

async function deleteManufacturingOrdersCascade(prisma: any, moIds: string[]): Promise<number> {
  if (moIds.length === 0) return 0;

  const opRows = await prisma.productionOperation.findMany({
    where: { manufacturingOrderId: { in: moIds } },
    select: { id: true },
  });
  const opIds = opRows.map((o: { id: string }) => o.id);

  // Clean FK links in safe dependency order
  await prisma.wipOperationLink.deleteMany({ where: { productionOperationId: { in: opIds } } }).catch(() => {});
  await prisma.wipManufacturingOrderLink.deleteMany({ where: { manufacturingOrderId: { in: moIds } } }).catch(() => {});
  await prisma.productionActivityLog.deleteMany({ where: { manufacturingOrderId: { in: moIds } } }).catch(() => {});
  await prisma.productionScrap.deleteMany({ where: { productionOperationId: { in: opIds } } }).catch(() => {});
  await prisma.machineAssignment.deleteMany({ where: { productionOperationId: { in: opIds } } }).catch(() => {});
  await prisma.inventoryTransaction.updateMany({
    where: { manufacturingOrderId: { in: moIds } },
    data: { manufacturingOrderId: null, productionOperationId: null, productionReportId: null },
  }).catch(() => {});
  await prisma.inventoryDocumentLine.updateMany({
    where: { productionOperationId: { in: opIds } },
    data: { productionOperationId: null },
  }).catch(() => {});
  await prisma.coilIssueReturnRecord.updateMany({
    where: { manufacturingOrderId: { in: moIds } },
    data: { manufacturingOrderId: null, productionOperationId: null },
  }).catch(() => {});
  await prisma.inventoryReservation.deleteMany({ where: { reservedForMOId: { in: moIds } } }).catch(() => {});
  await prisma.productionReport.deleteMany({ where: { manufacturingOrderId: { in: moIds } } }).catch(() => {});
  await prisma.productionTransfer.deleteMany({ where: { manufacturingOrderId: { in: moIds } } }).catch(() => {});
  await prisma.productionOperation.deleteMany({ where: { manufacturingOrderId: { in: moIds } } }).catch(() => {});
  // Unlink child MOs pointing to these MOs
  await prisma.manufacturingOrder.updateMany({
    where: { parentMoId: { in: moIds } },
    data: { parentMoId: null },
  }).catch(() => {});
  const res = await prisma.manufacturingOrder.deleteMany({ where: { id: { in: moIds } } });
  return res.count;
}

export async function executeSelectivePurge(req: SelectivePurgeRequest): Promise<SelectivePurgeResult> {
  if (!isDatabaseUrlConfigured()) {
    return {
      mode: req.mode,
      deletedCounts: {},
      totalDeleted: 0,
      repairedCount: 0,
      affectedModules: req.targetModules || [],
    };
  }

  const prisma = getPrismaClient();
  const deletedCounts: Record<string, number> = {};
  const affectedModules = new Set<SelectivePurgeModuleKey>();
  let repairedCount = 0;
  const repairedDetails: Array<{ moNumber: string; fromStatus: string; toStatus: string }> = [];

  if (req.mode === 'REPAIR_PLANNED_STATUS') {
    const todayIso = getTodayIsoUtc();
    const mos = await prisma.manufacturingOrder.findMany({
      where: { status: { not: 'CANCELLED' } },
      include: { operations: true },
    });

    for (const mo of mos) {
      const hasAnyOpActivity = mo.operations.some(
        op =>
          toNum(op.outputGoodQty) > 0 ||
          toNum(op.outputScrapQty) > 0 ||
          toNum(op.inProgressQty) > 0 ||
          toNum(op.transferredQty) > 0 ||
          toNum(op.readyForTransferQty) > 0 ||
          op.status === 'IN_PROGRESS' ||
          op.status === 'COMPLETED'
      );
      const allOpsCompleted = mo.operations.length > 0 && mo.operations.every(op => op.status === 'COMPLETED');
      const expected = computeExpectedMoStatus({
        rawStatus: mo.status,
        targetQty: toNum(mo.targetQty, 0),
        initialInputQty: toNum(mo.initialInputQty, 0),
        completedQty: toNum(mo.completedQty, 0),
        scheduledStartDate: mo.scheduledStartDate,
        hasAnyOpActivity,
        allOpsCompleted,
        todayIso,
      });
      if (expected !== mo.status) {
        await prisma.manufacturingOrder.update({
          where: { id: mo.id },
          data: { status: expected },
        });
        repairedCount += 1;
        repairedDetails.push({ moNumber: mo.moNumber, fromStatus: mo.status, toStatus: expected });
        affectedModules.add('WIP_AND_MOS');
      }
    }

    return {
      mode: req.mode,
      deletedCounts,
      totalDeleted: 0,
      repairedCount,
      affectedModules: Array.from(affectedModules),
      repairedDetails,
    };
  }

  if (req.mode === 'PURGE_INVALID_RECORDS') {
    const grouped = new Map<IntegrityEntityType, string[]>();
    for (const r of req.records || []) {
      if (!r?.id || !r?.entityType) continue;
      const arr = grouped.get(r.entityType) || [];
      if (!arr.includes(r.id)) arr.push(r.id);
      grouped.set(r.entityType, arr);
    }

    const moIds = grouped.get('MANUFACTURING_ORDER') || [];
    if (moIds.length > 0) {
      deletedCounts.manufacturingOrders = await deleteManufacturingOrdersCascade(prisma, moIds);
      affectedModules.add('WIP_AND_MOS');
    }

    const reportIds = grouped.get('PRODUCTION_REPORT') || [];
    if (reportIds.length > 0) {
      await prisma.inventoryTransaction.updateMany({
        where: { productionReportId: { in: reportIds } },
        data: { productionReportId: null },
      }).catch(() => {});
      await prisma.productionScrap.deleteMany({ where: { productionReportId: { in: reportIds } } }).catch(() => {});
      const res = await prisma.productionReport.deleteMany({ where: { id: { in: reportIds } } });
      deletedCounts.productionReports = res.count;
      affectedModules.add('PRODUCTION_REPORTS');
    }

    const assignIds = grouped.get('MACHINE_ASSIGNMENT') || [];
    if (assignIds.length > 0) {
      const res = await prisma.machineAssignment.deleteMany({ where: { id: { in: assignIds } } });
      deletedCounts.machineAssignments = res.count;
      affectedModules.add('WIP_AND_MOS');
    }

    const opIds = grouped.get('PRODUCTION_OPERATION') || [];
    if (opIds.length > 0) {
      // Null out dangling machine link instead of destroying valid MO stages
      const res = await prisma.productionOperation.updateMany({
        where: { id: { in: opIds } },
        data: { plannedMachineId: null },
      });
      repairedCount += res.count;
      affectedModules.add('WIP_AND_MOS');
    }

    const bomItemIds = grouped.get('BOM_ITEM') || [];
    if (bomItemIds.length > 0) {
      const res = await prisma.bomItem.deleteMany({ where: { id: { in: bomItemIds } } });
      deletedCounts.bomItems = res.count;
      affectedModules.add('BOMS_AND_ROUTINGS');
    }

    const bomIds = grouped.get('BOM') || [];
    if (bomIds.length > 0) {
      await prisma.bomItem.deleteMany({ where: { bomId: { in: bomIds } } }).catch(() => {});
      const res = await prisma.bom.deleteMany({ where: { id: { in: bomIds } } });
      deletedCounts.boms = res.count;
      affectedModules.add('BOMS_AND_ROUTINGS');
    }

    const routeIds = grouped.get('PART_ROUTE') || [];
    if (routeIds.length > 0) {
      // Only delete routes not referenced by any surviving MO; otherwise strip dangling machineId
      const linkedMos = await prisma.manufacturingOrder.findMany({
        where: { routeId: { in: routeIds } },
        select: { routeId: true },
      });
      const busyRouteIds = new Set(linkedMos.map(m => m.routeId));
      const deletableRoutes = routeIds.filter(id => !busyRouteIds.has(id));
      if (deletableRoutes.length > 0) {
        await prisma.routeOperation.deleteMany({ where: { routeId: { in: deletableRoutes } } }).catch(() => {});
        const res = await prisma.partRoute.deleteMany({ where: { id: { in: deletableRoutes } } });
        deletedCounts.routings = res.count;
      }
      const remainingRoutes = routeIds.filter(id => busyRouteIds.has(id));
      if (remainingRoutes.length > 0) {
        const validMachines = await prisma.machine.findMany({ select: { id: true } });
        const validMachineIds = validMachines.map(m => m.id);
        const rep = await prisma.routeOperation.updateMany({
          where: { routeId: { in: remainingRoutes }, machineId: { notIn: validMachineIds } },
          data: { machineId: null },
        });
        repairedCount += rep.count;
      }
      affectedModules.add('BOMS_AND_ROUTINGS');
    }

    const stockIds = grouped.get('STOCK_BALANCE') || [];
    if (stockIds.length > 0) {
      const res = await prisma.stockBalance.deleteMany({ where: { id: { in: stockIds } } });
      deletedCounts.stockBalances = res.count;
      affectedModules.add('INVENTORY_AND_COILS');
    }

    const coilIds = grouped.get('PHYSICAL_COIL') || [];
    if (coilIds.length > 0) {
      await prisma.contractCoilAllocation.deleteMany({ where: { coilId: { in: coilIds } } }).catch(() => {});
      await prisma.coilIssueReturnRecord.deleteMany({ where: { coilId: { in: coilIds } } }).catch(() => {});
      await prisma.stockBalance.deleteMany({ where: { physicalCoilId: { in: coilIds } } }).catch(() => {});
      const res = await prisma.physicalCoil.deleteMany({ where: { id: { in: coilIds } } });
      deletedCounts.physicalCoils = res.count;
      affectedModules.add('INVENTORY_AND_COILS');
    }

    const planIds = grouped.get('PRODUCTION_PLAN') || [];
    if (planIds.length > 0) {
      await prisma.manufacturingOrder.updateMany({ where: { planId: { in: planIds } }, data: { planId: null, planLineId: null } }).catch(() => {});
      await prisma.productionPlanLine.deleteMany({ where: { planId: { in: planIds } } }).catch(() => {});
      const res = await prisma.productionPlan.deleteMany({ where: { id: { in: planIds } } });
      deletedCounts.productionPlans = res.count;
      affectedModules.add('PLANS_AND_MRP');
    }

    const prIds = grouped.get('PURCHASE_REQUISITION') || [];
    if (prIds.length > 0) {
      await prisma.purchaseRequisitionLine.deleteMany({ where: { requisitionId: { in: prIds } } }).catch(() => {});
      const res = await prisma.purchaseRequisition.deleteMany({ where: { id: { in: prIds } } });
      deletedCounts.purchaseRequisitions = res.count;
      affectedModules.add('PURCHASE_REQUISITIONS');
    }

    const totalDeleted = Object.values(deletedCounts).reduce((a, b) => a + b, 0);
    return {
      mode: req.mode,
      deletedCounts,
      totalDeleted,
      repairedCount,
      affectedModules: Array.from(affectedModules),
    };
  }

  // ── Mode 3: PURGE_MODULES (Selective Module Purge in strict FK-safe order) ─
  const modules = new Set<SelectivePurgeModuleKey>(req.targetModules || []);
  const purgeAllMaster = modules.has('MASTER_DATA_ALL');

  // If wiping Master Data or BOMs/Routings, dependent operational tables must also be cleared safely
  if (purgeAllMaster) {
    modules.add('WIP_AND_MOS');
    modules.add('PRODUCTION_REPORTS');
    modules.add('INVENTORY_AND_COILS');
    modules.add('PLANS_AND_MRP');
    modules.add('PURCHASE_REQUISITIONS');
    modules.add('QUALITY_RECORDS');
    modules.add('BOMS_AND_ROUTINGS');
  }
  if (modules.has('BOMS_AND_ROUTINGS')) {
    // MOs reference PartRoute, so clean MOs if Routings are wiped
    modules.add('WIP_AND_MOS');
  }

  const runDel = async (key: string, fn: () => Promise<{ count: number }>) => {
    try {
      const r = await fn();
      if (r.count > 0) deletedCounts[key] = (deletedCounts[key] || 0) + r.count;
    } catch {
      // keep purge resilient if optional table is empty or unmigrated
    }
  };

  if (modules.has('QUALITY_RECORDS')) {
    await runDel('qualityReworkOrders', () => prisma.qualityReworkOrder.deleteMany({}));
    await runDel('qualityNonconformances', () => prisma.qualityNonconformance.deleteMany({}));
    await runDel('qualityInspections', () => prisma.qualityInspection.deleteMany({}));
    affectedModules.add('QUALITY_RECORDS');
  }

  if (modules.has('PRODUCTION_REPORTS') && !modules.has('WIP_AND_MOS')) {
    await prisma.inventoryTransaction.updateMany({ data: { productionReportId: null } }).catch(() => {});
    await runDel('productionScraps', () => prisma.productionScrap.deleteMany({}));
    await runDel('productionReports', () => prisma.productionReport.deleteMany({}));
    affectedModules.add('PRODUCTION_REPORTS');
  }

  if (modules.has('WIP_AND_MOS')) {
    await runDel('wipStateSnapshots', () => prisma.wipStateSnapshot.deleteMany({}));
    await runDel('wipOperationLinks', () => prisma.wipOperationLink.deleteMany({}));
    await runDel('wipManufacturingOrderLinks', () => prisma.wipManufacturingOrderLink.deleteMany({}));
    await runDel('productionActivityLogs', () => prisma.productionActivityLog.deleteMany({}));
    await runDel('productionScraps', () => prisma.productionScrap.deleteMany({}));
    await runDel('machineAssignments', () => prisma.machineAssignment.deleteMany({}));
    await prisma.inventoryTransaction.updateMany({
      data: { manufacturingOrderId: null, productionOperationId: null, productionReportId: null },
    }).catch(() => {});
    await prisma.inventoryDocumentLine.updateMany({
      data: { productionOperationId: null },
    }).catch(() => {});
    await prisma.coilIssueReturnRecord.updateMany({
      data: { manufacturingOrderId: null, productionOperationId: null },
    }).catch(() => {});
    await runDel('moReservations', () => prisma.inventoryReservation.deleteMany({ where: { reservedForMOId: { not: null } } }));
    await runDel('productionReports', () => prisma.productionReport.deleteMany({}));
    await runDel('productionTransfers', () => prisma.productionTransfer.deleteMany({}));
    await runDel('productionOperations', () => prisma.productionOperation.deleteMany({}));
    await prisma.manufacturingOrder.updateMany({ data: { parentMoId: null } }).catch(() => {});
    await runDel('manufacturingOrders', () => prisma.manufacturingOrder.deleteMany({}));
    affectedModules.add('WIP_AND_MOS');
    affectedModules.add('PRODUCTION_REPORTS');
  }

  if (modules.has('PURCHASE_REQUISITIONS')) {
    await runDel('purchaseRequisitionReceiptLinks', () => (prisma as any).purchaseRequisitionReceiptLink?.deleteMany?.({}) || Promise.resolve({ count: 0 }));
    await runDel('purchaseRequisitionLines', () => prisma.purchaseRequisitionLine.deleteMany({}));
    await runDel('purchaseRequisitions', () => prisma.purchaseRequisition.deleteMany({}));
    affectedModules.add('PURCHASE_REQUISITIONS');
  }

  if (modules.has('PLANS_AND_MRP')) {
    await prisma.manufacturingOrder.updateMany({ data: { planId: null, planLineId: null } }).catch(() => {});
    await runDel('productionPlanLines', () => prisma.productionPlanLine.deleteMany({}));
    await runDel('productionPlans', () => prisma.productionPlan.deleteMany({}));
    await runDel('productionPlanProposalLines', () => prisma.productionPlanProposalLine.deleteMany({}));
    await runDel('productionPlanProposals', () => prisma.productionPlanProposal.deleteMany({}));
    await runDel('customerOrderLines', () => prisma.customerOrderLine.deleteMany({}));
    await runDel('customerOrders', () => prisma.customerOrder.deleteMany({}));
    affectedModules.add('PLANS_AND_MRP');
  }

  if (modules.has('INVENTORY_AND_COILS')) {
    await runDel('inventorySnapshots', () => prisma.inventoryAppStateSnapshot.deleteMany({}));
    await runDel('inventoryTransactions', () => prisma.inventoryTransaction.deleteMany({}));
    await runDel('inventoryDocumentLines', () => prisma.inventoryDocumentLine.deleteMany({}));
    await runDel('inventoryDocuments', () => prisma.inventoryDocument.deleteMany({}));
    await runDel('inventoryReservations', () => prisma.inventoryReservation.deleteMany({}));
    await runDel('coilIssueReturnRecords', () => prisma.coilIssueReturnRecord.deleteMany({}));
    await runDel('contractCoilAllocations', () => prisma.contractCoilAllocation.deleteMany({}));
    await runDel('stockBalances', () => prisma.stockBalance.deleteMany({}));
    await prisma.physicalCoil.updateMany({ data: { parentCoilId: null } }).catch(() => {});
    await runDel('physicalCoils', () => prisma.physicalCoil.deleteMany({}));
    await runDel('contractCommercialLines', () => prisma.contractCommercialLine.deleteMany({}));
    await runDel('materialContractTransactions', () => prisma.materialContractTransaction.deleteMany({}));
    await runDel('materialContracts', () => prisma.materialContract.deleteMany({}));
    await runDel('materialLots', () => prisma.materialLot.deleteMany({}));
    affectedModules.add('INVENTORY_AND_COILS');
  }

  if (modules.has('BOMS_AND_ROUTINGS')) {
    await prisma.bomItem.updateMany({ data: { parentBomItemId: null } }).catch(() => {});
    await runDel('bomItems', () => prisma.bomItem.deleteMany({}));
    await runDel('boms', () => prisma.bom.deleteMany({}));
    await runDel('routeOperations', () => prisma.routeOperation.deleteMany({}));
    await runDel('partRoutes', () => prisma.partRoute.deleteMany({}));
    affectedModules.add('BOMS_AND_ROUTINGS');
  }

  if (purgeAllMaster) {
    await runDel('machineDieCompatibilities', () => prisma.machineDieCompatibility.deleteMany({}));
    await runDel('machineCapabilities', () => prisma.machineCapability.deleteMany({}));
    await runDel('dies', () => prisma.die.deleteMany({}));
    await runDel('machines', () => prisma.machine.deleteMany({}));
    await runDel('itemAttributeValues', () => prisma.itemAttributeValue.deleteMany({}));
    await runDel('itemTrackingProfiles', () => prisma.itemTrackingProfile.deleteMany({}));
    await runDel('parts', () => prisma.part.deleteMany({}));
    await runDel('customers', () => prisma.customer.deleteMany({}));
    affectedModules.add('MASTER_DATA_ALL');
  }

  const totalDeleted = Object.values(deletedCounts).reduce((a, b) => a + b, 0);
  return {
    mode: req.mode,
    deletedCounts,
    totalDeleted,
    repairedCount,
    affectedModules: Array.from(affectedModules),
  };
}
