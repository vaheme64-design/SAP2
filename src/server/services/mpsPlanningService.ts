import { randomUUID } from 'node:crypto';
import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import { createManufacturingOrderDb } from './productionWipService';
import { invalidateAllApiReadCache } from './apiReadCache';
import { PlanVsActualItem, ReportFilterParams } from '../../types/managementReports';

export type MpsHorizon = 'DAILY' | 'WEEKLY' | 'MONTHLY';

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

const round2 = (v: number): number => Math.round(v * 100) / 100;

function toDateOnlyIso(val: Date | string | null | undefined, fallback = new Date()): string {
  if (!val) return fallback.toISOString().slice(0, 10);
  const d = val instanceof Date ? val : new Date(val);
  if (Number.isNaN(d.getTime())) return fallback.toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
}

function daysBetweenDateKeys(olderIso: string, newerIso: string): number {
  const t1 = new Date(`${olderIso}T00:00:00Z`).getTime();
  const t2 = new Date(`${newerIso}T00:00:00Z`).getTime();
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 0;
  return Math.floor((t2 - t1) / 86400_000);
}

export function inferPlanHorizon(plan: {
  planNumber?: string | null;
  title?: string | null;
  notes?: string | null;
  startDate: Date | string;
  endDate: Date | string;
}): MpsHorizon {
  const tag = `${plan.planNumber || ''} ${plan.title || ''} ${plan.notes || ''}`.toUpperCase();
  if (tag.includes('[DAILY]') || tag.includes('PLN-D-') || tag.includes('روزانه')) return 'DAILY';
  if (tag.includes('[WEEKLY]') || tag.includes('PLN-W-') || tag.includes('هفتگی')) return 'WEEKLY';
  if (tag.includes('[MONTHLY]') || tag.includes('PLN-M-') || tag.includes('ماهانه')) return 'MONTHLY';

  const spanDays = Math.max(
    0,
    daysBetweenDateKeys(toDateOnlyIso(plan.startDate), toDateOnlyIso(plan.endDate)),
  );
  if (spanDays <= 1) return 'DAILY';
  if (spanDays <= 8) return 'WEEKLY';
  return 'MONTHLY';
}

/**
 * Persists real calendar execution date (startDate / endDate) on a ProductionOperation
 * in PostgreSQL, keeping Tab 1 (OP Schedule), Tab 2 (Shift Sheet), Shop Floor Console,
 * MO Management, and Daily Schedule 100% synchronized.
 */
export async function updateOperationScheduleDb(
  operationId: string,
  payload: {
    startDate?: string;
    endDate?: string;
    shiftName?: string;
    notes?: string;
  },
) {
  if (!isDatabaseUrlConfigured()) {
    throw new Error('اتصال پایگاه داده PostgreSQL پیکربندی نشده است.');
  }
  const prisma = getPrismaClient();
  const op = await prisma.productionOperation.findUnique({
    where: { id: operationId },
    include: {
      manufacturingOrder: { select: { id: true, moNumber: true, scheduledStartDate: true, scheduledEndDate: true } },
      assignments: { where: { status: { not: 'CANCELLED' } }, orderBy: { createdAt: 'desc' } },
    },
  });
  if (!op) {
    throw new Error(`عملیات با شناسه «${operationId}» در پایگاه داده یافت نشد.`);
  }

  const parsedStart = payload.startDate ? new Date(`${payload.startDate.slice(0, 10)}T08:00:00.000Z`) : undefined;
  if (parsedStart && Number.isNaN(parsedStart.getTime())) {
    throw new Error('فرمت تاریخ شروع عملیات نامعتبر است.');
  }
  const parsedEnd = payload.endDate ? new Date(`${payload.endDate.slice(0, 10)}T16:00:00.000Z`) : undefined;
  if (parsedEnd && Number.isNaN(parsedEnd.getTime())) {
    throw new Error('فرمت تاریخ پایان عملیات نامعتبر است.');
  }

  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const updatedOp = await tx.productionOperation.update({
      where: { id: operationId },
      data: {
        ...(parsedStart ? { startDate: parsedStart } : {}),
        ...(parsedEnd ? { endDate: parsedEnd } : {}),
        lastActivityAt: now,
        version: { increment: 1 },
      },
    });

    // Also keep any active MachineAssignment aligned with the new scheduled date & shift
    if (parsedStart && op.assignments.length > 0) {
      let targetShiftId: string | undefined;
      if (payload.shiftName) {
        const shifts = await tx.shift.findMany({ where: { active: true } });
        const matchedShift = shifts.find((s) =>
          s.name.includes(payload.shiftName!) ||
          (payload.shiftName!.includes('صبح') && s.name.includes('صبح')) ||
          (payload.shiftName!.includes('عصر') && s.name.includes('عصر')) ||
          (payload.shiftName!.includes('شب') && s.name.includes('شب')),
        );
        targetShiftId = matchedShift?.id;
      }
      await tx.machineAssignment.update({
        where: { id: op.assignments[0].id },
        data: {
          assignedDate: parsedStart,
          ...(targetShiftId ? { shiftId: targetShiftId } : {}),
        },
      });
    }

    // Extend MO scheduledEndDate if operation was rolled forward beyond current MO due date
    if (parsedStart && op.manufacturingOrder?.scheduledEndDate) {
      if (parsedStart.getTime() > new Date(op.manufacturingOrder.scheduledEndDate).getTime()) {
        await tx.manufacturingOrder.update({
          where: { id: op.manufacturingOrder.id },
          data: { scheduledEndDate: parsedEnd || parsedStart },
        });
      }
    }

    return updatedOp;
  });

  invalidateAllApiReadCache();
  return {
    id: updated.id,
    moId: op.manufacturingOrderId,
    moNumber: op.manufacturingOrder?.moNumber,
    startDate: updated.startDate ? toDateOnlyIso(updated.startDate) : null,
    endDate: updated.endDate ? toDateOnlyIso(updated.endDate) : null,
    version: updated.version,
  };
}

/**
 * Creates a persisted MPS ProductionPlan (MONTHLY / WEEKLY / DAILY) with lines in PostgreSQL,
 * and optionally issues linked Manufacturing Orders immediately.
 */
export async function createMpsPlanDb(params: {
  title: string;
  horizon: MpsHorizon;
  startDate: string;
  endDate: string;
  notes?: string;
  autoApprove?: boolean;
  autoIssueMo?: boolean;
  createdBy?: string;
  lines: Array<{
    partId: string;
    plannedQty: number;
    plannedStartDate?: string;
    plannedEndDate?: string;
    priority?: number;
    customerOrderId?: string;
    customerOrderLineId?: string;
  }>;
}) {
  if (!isDatabaseUrlConfigured()) {
    throw new Error('اتصال پایگاه داده PostgreSQL پیکربندی نشده است.');
  }
  if (!Array.isArray(params.lines) || params.lines.length === 0) {
    throw new Error('حداقل یک ردیف قطعه برای ثبت برنامه تولید (MPS) الزامی است.');
  }
  const startDt = new Date(`${params.startDate.slice(0, 10)}T00:00:00.000Z`);
  const endDt = new Date(`${params.endDate.slice(0, 10)}T23:59:59.000Z`);
  if (Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime())) {
    throw new Error('تاریخ شروع یا پایان برنامه تولید نامعتبر است.');
  }
  if (endDt.getTime() < startDt.getTime()) {
    throw new Error('تاریخ پایان برنامه نمی‌تواند پیش از تاریخ شروع باشد.');
  }

  const prisma = getPrismaClient();
  const prefix = params.horizon === 'DAILY' ? 'PLN-D' : params.horizon === 'WEEKLY' ? 'PLN-W' : 'PLN-M';
  const now = new Date();
  const planNumber = `${prefix}-${now.getFullYear()}-${String(Date.now()).slice(-5)}-${randomUUID().slice(0, 3).toUpperCase()}`;
  const horizonTag = `[${params.horizon}]`;
  const finalNotes = [horizonTag, params.notes?.trim()].filter(Boolean).join(' ');

  // Validate all parts exist
  const partIds = [...new Set(params.lines.map((l) => l.partId))];
  const dbParts = await prisma.part.findMany({
    where: { OR: [{ id: { in: partIds } }, { partNumber: { in: partIds } }] },
    select: { id: true, partNumber: true, name: true },
  });
  const partLookup = new Map<string, { id: string; partNumber: string; name: string }>();
  for (const p of dbParts) {
    partLookup.set(p.id, p);
    partLookup.set(p.partNumber, p);
  }

  const lineCreates = params.lines.map((line) => {
    const resolved = partLookup.get(line.partId);
    if (!resolved) {
      throw new Error(`قطعه با شناسه «${line.partId}» در پایگاه داده یافت نشد.`);
    }
    const qty = num(line.plannedQty);
    if (qty <= 0) {
      throw new Error(`تیراژ برنامه‌ریزی برای قطعه «${resolved.name}» باید بزرگ‌تر از صفر باشد.`);
    }
    const lineStart = line.plannedStartDate
      ? new Date(`${line.plannedStartDate.slice(0, 10)}T00:00:00.000Z`)
      : startDt;
    const lineEnd = line.plannedEndDate
      ? new Date(`${line.plannedEndDate.slice(0, 10)}T23:59:59.000Z`)
      : endDt;

    return {
      partId: resolved.id,
      customerOrderId: line.customerOrderId || null,
      customerOrderLineId: line.customerOrderLineId || null,
      plannedQty: qty,
      producedQty: 0,
      plannedStartDate: lineStart,
      plannedEndDate: lineEnd,
      priority: Number(line.priority || 1),
      status: params.autoIssueMo ? ('RELEASED' as const) : ('PLANNED' as const),
    };
  });

  const createdPlan = await prisma.productionPlan.create({
    data: {
      planNumber,
      title: params.title.trim() || `برنامه تولید ${params.horizon === 'DAILY' ? 'روزانه' : params.horizon === 'WEEKLY' ? 'هفتگی' : 'ماهانه'}`,
      startDate: startDt,
      endDate: endDt,
      status: params.autoApprove || params.autoIssueMo ? 'APPROVED' : 'DRAFT',
      approvedAt: params.autoApprove || params.autoIssueMo ? now : null,
      notes: finalNotes,
      planLines: { create: lineCreates },
    },
    include: {
      planLines: { include: { part: { select: { id: true, partNumber: true, name: true } } } },
    },
  });

  const issuedMos: any[] = [];
  const moWarnings: string[] = [];

  if (params.autoIssueMo) {
    for (const line of createdPlan.planLines) {
      try {
        const mo = await createManufacturingOrderDb({
          partId: line.partId,
          planId: createdPlan.id,
          planLineId: line.id,
          targetQuantity: num(line.plannedQty),
          startDate: toDateOnlyIso(line.plannedStartDate),
          dueDate: toDateOnlyIso(line.plannedEndDate),
          notes: `صادرشده از برنامه ${createdPlan.planNumber} (${createdPlan.title})`,
          createdBy: params.createdBy || 'برنامه‌ریزی تولید (MPS)',
          allowCompatibilityWarnings: true,
        });
        issuedMos.push(mo);
      } catch (err) {
        moWarnings.push(
          `صدور خودکار MO برای «${line.part.name}» انجام نشد: ${err instanceof Error ? err.message : 'خطا'}`,
        );
      }
    }
  }

  invalidateAllApiReadCache();
  return {
    plan: createdPlan,
    issuedMos,
    moWarnings,
  };
}

/**
 * Issues a real PostgreSQL Manufacturing Order linked to a specific MPS ProductionPlanLine
 * so Monthly / Weekly / Daily MPS plans and Shop Floor Execution stay 100% synced.
 */
export async function issueMoFromMpsLineDb(
  planLineId: string,
  payload?: {
    quantity?: number;
    startDate?: string;
    dueDate?: string;
    createdBy?: string;
    notes?: string;
  },
) {
  if (!isDatabaseUrlConfigured()) {
    throw new Error('اتصال پایگاه داده PostgreSQL پیکربندی نشده است.');
  }
  const prisma = getPrismaClient();
  const line = await prisma.productionPlanLine.findUnique({
    where: { id: planLineId },
    include: {
      plan: true,
      part: { select: { id: true, partNumber: true, name: true } },
      manufacturingOrders: {
        where: { status: { not: 'CANCELLED' } },
        select: { id: true, targetQty: true },
      },
    },
  });
  if (!line) {
    throw new Error('ردیف برنامه تولید (MPS Line) یافت نشد.');
  }

  const alreadyIssuedQty = line.manufacturingOrders.reduce((s, m) => s + num(m.targetQty), 0);
  const defaultRemaining = Math.max(1, num(line.plannedQty) - alreadyIssuedQty);
  const qty = payload?.quantity && Number(payload.quantity) > 0 ? Number(payload.quantity) : defaultRemaining;

  const mo = await createManufacturingOrderDb({
    partId: line.partId,
    planId: line.planId,
    planLineId: line.id,
    targetQuantity: qty,
    startDate: payload?.startDate || toDateOnlyIso(line.plannedStartDate),
    dueDate: payload?.dueDate || toDateOnlyIso(line.plannedEndDate),
    notes: payload?.notes || `صادرشده از برنامه ${line.plan.planNumber} — ${line.plan.title}`,
    createdBy: payload?.createdBy || 'برنامه‌ریزی تولید (MPS)',
    allowCompatibilityWarnings: true,
  });

  await prisma.productionPlanLine.update({
    where: { id: line.id },
    data: { status: 'RELEASED' },
  });
  if (line.plan.status === 'DRAFT') {
    await prisma.productionPlan.update({
      where: { id: line.planId },
      data: { status: 'APPROVED', approvedAt: new Date() },
    });
  }

  invalidateAllApiReadCache();
  return mo;
}

/**
 * Unified MPS (Monthly / Weekly / Daily) + MRP material check + Daily Execution & Carryover Queue
 * combining BOTH MPS-linked orders AND Standalone MOs from PostgreSQL.
 */
export async function getUnifiedMpsScheduleDb(options?: {
  horizon?: MpsHorizon | 'ALL';
  date?: string;
}) {
  if (!isDatabaseUrlConfigured()) {
    return {
      selectedDate: options?.date || toDateOnlyIso(new Date()),
      plans: [],
      dailyOperations: [],
      standaloneMos: [],
      summary: {
        totalPlans: 0,
        monthlyPlansCount: 0,
        weeklyPlansCount: 0,
        dailyPlansCount: 0,
        totalMpsPlannedQty: 0,
        totalMpsProducedQty: 0,
        totalStandaloneMoCount: 0,
        totalStandaloneTargetQty: 0,
        totalStandaloneProducedQty: 0,
        carryoverOperationsCount: 0,
        todayScheduledOperationsCount: 0,
        materialShortageLinesCount: 0,
      },
    };
  }

  const prisma = getPrismaClient();
  const selectedDate = options?.date && /^\d{4}-\d{2}-\d{2}/.test(options.date)
    ? options.date.slice(0, 10)
    : toDateOnlyIso(new Date());
  const todayIso = toDateOnlyIso(new Date());

  const [plansRaw, mosRaw, rawBalances, hallsRaw] = await Promise.all([
    prisma.productionPlan.findMany({
      where: { status: { not: 'CANCELLED' } },
      include: {
        planLines: {
          include: {
            part: {
              select: {
                id: true,
                partNumber: true,
                name: true,
                weightGrossKg: true,
                materialId: true,
                material: { select: { id: true, code: true, grade: true } },
              },
            },
            customerOrder: { select: { id: true, orderNumber: true } },
            manufacturingOrders: {
              where: { status: { not: 'CANCELLED' } },
              select: {
                id: true,
                moNumber: true,
                targetQty: true,
                completedQty: true,
                scrapQty: true,
                status: true,
                scheduledStartDate: true,
                scheduledEndDate: true,
              },
            },
          },
          orderBy: [{ priority: 'desc' }, { plannedStartDate: 'asc' }],
        },
      },
      orderBy: [{ startDate: 'desc' }, { createdAt: 'desc' }],
    }),
    prisma.manufacturingOrder.findMany({
      where: { status: { not: 'CANCELLED' } },
      include: {
        part: { select: { id: true, partNumber: true, name: true, weightGrossKg: true } },
        plan: { select: { id: true, planNumber: true, title: true, startDate: true, endDate: true, notes: true } },
        operations: {
          include: {
            operation: { select: { code: true, name: true, processType: true } },
            plannedMachine: { select: { id: true, code: true, name: true, hallLocation: true } },
            plannedDie: { select: { id: true, code: true, name: true } },
            assignments: {
              where: { status: { not: 'CANCELLED' } },
              include: {
                machine: { select: { id: true, code: true, name: true, hallLocation: true } },
                shift: { select: { id: true, code: true, name: true } },
                assignedOperator: { select: { id: true, fullName: true } },
              },
              orderBy: { assignedDate: 'asc' },
            },
          },
          orderBy: [{ sequence: 'asc' }, { stepNumber: 'asc' }],
        },
      },
      orderBy: [{ scheduledStartDate: 'asc' }, { createdAt: 'desc' }],
    }),
    prisma.stockBalance.findMany({
      where: {
        warehouse: { type: 'RAW_MATERIALS', active: true },
        qualityStatus: 'AVAILABLE',
        quantityAvailable: { gt: 0 },
      },
      include: {
        part: { select: { id: true, materialId: true, weightGrossKg: true } },
      },
    }),
    prisma.warehouse.findMany({ where: { active: true }, select: { id: true, code: true, name: true } }),
  ]);

  // Build available raw material pool by materialId (kg)
  const rawPoolByMaterialId = new Map<string, number>();
  let totalRawPoolKg = 0;
  for (const sb of rawBalances) {
    const qty = num(sb.quantityAvailable);
    totalRawPoolKg += qty;
    const matId = sb.part?.materialId;
    if (matId) {
      rawPoolByMaterialId.set(matId, (rawPoolByMaterialId.get(matId) || 0) + qty);
    }
  }

  let monthlyPlansCount = 0;
  let weeklyPlansCount = 0;
  let dailyPlansCount = 0;
  let totalMpsPlannedQty = 0;
  let totalMpsProducedQty = 0;
  let materialShortageLinesCount = 0;

  const plans = plansRaw.map((plan) => {
    const horizon = inferPlanHorizon(plan);
    if (horizon === 'MONTHLY') monthlyPlansCount += 1;
    else if (horizon === 'WEEKLY') weeklyPlansCount += 1;
    else dailyPlansCount += 1;

    const lines = plan.planLines.map((line) => {
      const plannedQty = num(line.plannedQty);
      const releasedQty = line.manufacturingOrders.reduce((s, m) => s + num(m.targetQty), 0);
      const actualProducedQty = Math.max(
        num(line.producedQty),
        line.manufacturingOrders.reduce((s, m) => s + num(m.completedQty), 0),
      );
      const actualScrapQty = line.manufacturingOrders.reduce((s, m) => s + num(m.scrapQty), 0);
      const remainingQty = Math.max(0, plannedQty - actualProducedQty);
      const unissuedQty = Math.max(0, plannedQty - releasedQty);
      const startIso = toDateOnlyIso(line.plannedStartDate);
      const endIso = toDateOnlyIso(line.plannedEndDate);
      const isCarryover = remainingQty > 0 && endIso < todayIso;
      const carryoverDays = isCarryover ? Math.max(1, daysBetweenDateKeys(endIso, todayIso)) : 0;

      // MRP live raw material check
      const grossKg = num(line.part?.weightGrossKg);
      const requiredMaterialKg = round2(remainingQty * grossKg);
      const availableMaterialKg = round2(
        line.part?.materialId
          ? rawPoolByMaterialId.get(line.part.materialId) || 0
          : totalRawPoolKg,
      );
      const materialShortageKg = round2(Math.max(0, requiredMaterialKg - availableMaterialKg));
      if (materialShortageKg > 0) materialShortageLinesCount += 1;

      totalMpsPlannedQty += plannedQty;
      totalMpsProducedQty += actualProducedQty;

      return {
        id: line.id,
        planId: plan.id,
        planNumber: plan.planNumber,
        planTitle: plan.title,
        horizon,
        partId: line.partId,
        partCode: line.part?.partNumber || '',
        partName: line.part?.name || '',
        materialGrade: line.part?.material?.grade || null,
        customerOrderNumber: line.customerOrder?.orderNumber || null,
        plannedQty,
        releasedQty,
        unissuedQty,
        actualProducedQty,
        actualScrapQty,
        remainingQty,
        achievementPercent: plannedQty > 0 ? Math.min(100, Math.round((actualProducedQty / plannedQty) * 100)) : 0,
        plannedStartDate: startIso,
        plannedEndDate: endIso,
        isCarryover,
        carryoverDays,
        priority: line.priority,
        status: line.status,
        mrp: {
          requiredMaterialKg,
          availableMaterialKg,
          materialShortageKg,
          hasShortage: materialShortageKg > 0,
        },
        linkedMos: line.manufacturingOrders.map((m) => ({
          id: m.id,
          moNumber: m.moNumber,
          targetQty: num(m.targetQty),
          completedQty: num(m.completedQty),
          status: m.status,
        })),
      };
    });

    return {
      id: plan.id,
      planNumber: plan.planNumber,
      title: plan.title,
      horizon,
      startDate: toDateOnlyIso(plan.startDate),
      endDate: toDateOnlyIso(plan.endDate),
      status: plan.status,
      notes: plan.notes || null,
      lines,
    };
  });

  // Standalone MOs (issued directly without an MPS plan — still synced!)
  const standaloneMos = mosRaw
    .filter((mo) => !mo.planId)
    .map((mo) => {
      const targetQty = num(mo.targetQty);
      const completedQty = num(mo.completedQty);
      const remainingQty = Math.max(0, targetQty - completedQty);
      const startIso = toDateOnlyIso(mo.scheduledStartDate);
      const endIso = toDateOnlyIso(mo.scheduledEndDate);
      const isCarryover = mo.status !== 'COMPLETED' && mo.status !== 'CLOSED' && remainingQty > 0 && endIso < todayIso;
      return {
        id: mo.id,
        moNumber: mo.moNumber,
        partId: mo.partId,
        partCode: mo.part?.partNumber || '',
        partName: mo.part?.name || '',
        targetQty,
        completedQty,
        scrapQty: num(mo.scrapQty),
        remainingQty,
        achievementPercent: targetQty > 0 ? Math.min(100, Math.round((completedQty / targetQty) * 100)) : 0,
        startDate: startIso,
        dueDate: endIso,
        status: mo.status,
        isCarryover,
        carryoverDays: isCarryover ? Math.max(1, daysBetweenDateKeys(endIso, todayIso)) : 0,
      };
    });

  // Unified Daily Dispatch & Carryover Queue across BOTH MPS-linked MOs AND Standalone MOs
  const dailyOperations: Array<{
    id: string;
    operationId: string;
    moId: string;
    moNumber: string;
    planId: string | null;
    planNumber: string | null;
    planHorizon: MpsHorizon | 'STANDALONE';
    planSource: 'MPS_PLAN' | 'STANDALONE_MO';
    partId: string;
    partCode: string;
    partName: string;
    stepNumber: number;
    stepCode: string;
    stepName: string;
    machineCode: string;
    machineName: string;
    hallName: string;
    dieCode: string;
    dieName: string;
    shiftName: string;
    operatorName: string;
    scheduledStartDate: string;
    scheduledEndDate: string;
    isCarryover: boolean;
    carryoverDays: number;
    scheduledForSelectedDate: boolean;
    plannedQuantity: number;
    actualProducedQuantity: number;
    remainingQuantity: number;
    scrapQuantity: number;
    status: 'COMPLETED' | 'IN_PROGRESS' | 'SCHEDULED';
  }> = [];

  let carryoverOperationsCount = 0;
  let todayScheduledOperationsCount = 0;

  for (const mo of mosRaw) {
    const planHorizon: MpsHorizon | 'STANDALONE' = mo.plan ? inferPlanHorizon(mo.plan) : 'STANDALONE';
    const planSource: 'MPS_PLAN' | 'STANDALONE_MO' = mo.planId ? 'MPS_PLAN' : 'STANDALONE_MO';

    for (const op of mo.operations) {
      const assign = op.assignments[0] || null;
      const machine = assign?.machine || op.plannedMachine;
      const opStartIso = op.startDate
        ? toDateOnlyIso(op.startDate)
        : assign?.assignedDate
        ? toDateOnlyIso(assign.assignedDate)
        : toDateOnlyIso(mo.scheduledStartDate);
      const opEndIso = op.endDate
        ? toDateOnlyIso(op.endDate)
        : toDateOnlyIso(mo.scheduledEndDate || mo.scheduledStartDate);

      const plannedQty = num(op.plannedQty || mo.targetQty);
      const goodQty = num(op.outputGoodQty);
      const remainingQty = Math.max(0, plannedQty - goodQty);
      const isCompleted = op.status === 'COMPLETED' || op.status === 'SKIPPED';

      // Carryover: uncompleted operation whose scheduled start date is BEFORE selectedDate
      const isCarryover = !isCompleted && remainingQty > 0 && opStartIso < selectedDate;
      const carryoverDays = isCarryover ? Math.max(1, daysBetweenDateKeys(opStartIso, selectedDate)) : 0;
      const scheduledForSelectedDate = opStartIso <= selectedDate && opEndIso >= selectedDate;

      if (isCarryover) carryoverOperationsCount += 1;
      if (scheduledForSelectedDate) todayScheduledOperationsCount += 1;

      // Include in Daily Queue if scheduled for selectedDate OR carried over from prior days OR still open on/before selectedDate
      if (scheduledForSelectedDate || isCarryover || (!isCompleted && opStartIso === selectedDate)) {
        dailyOperations.push({
          id: `${mo.id}-${op.id}`,
          operationId: op.id,
          moId: mo.id,
          moNumber: mo.moNumber,
          planId: mo.planId || null,
          planNumber: mo.plan?.planNumber || null,
          planHorizon,
          planSource,
          partId: mo.partId,
          partCode: mo.part?.partNumber || '',
          partName: mo.part?.name || '',
          stepNumber: op.stepNumber,
          stepCode: op.stepCode || op.operation?.code || `OP${op.stepNumber}`,
          stepName: op.stepName || op.operation?.name || `عملیات ${op.stepNumber}`,
          machineCode: machine?.code || '—',
          machineName: machine?.name || 'ایستگاه کاری کارگاه',
          hallName: machine?.hallLocation || 'سالن تولید اصلی',
          dieCode: op.plannedDie?.code || '—',
          dieName: op.plannedDie?.name || 'قالب استاندارد مرحله',
          shiftName: assign?.shift?.name || 'شیفت صبح (۰۷:۰۰ - ۱۵:۰۰)',
          operatorName: assign?.assignedOperator?.fullName || 'سرشیفت سالن',
          scheduledStartDate: opStartIso,
          scheduledEndDate: opEndIso,
          isCarryover,
          carryoverDays,
          scheduledForSelectedDate,
          plannedQuantity: plannedQty,
          actualProducedQuantity: goodQty,
          remainingQuantity: remainingQty,
          scrapQuantity: num(op.outputScrapQty),
          status: isCompleted
            ? 'COMPLETED'
            : op.status === 'IN_PROGRESS' || op.status === 'READY' || goodQty > 0
            ? 'IN_PROGRESS'
            : 'SCHEDULED',
        });
      }
    }
  }

  const filteredPlans =
    options?.horizon && options.horizon !== 'ALL'
      ? plans.filter((p) => p.horizon === options.horizon)
      : plans;

  return {
    selectedDate,
    plans: filteredPlans,
    dailyOperations,
    standaloneMos,
    hallsCount: hallsRaw.length,
    summary: {
      totalPlans: plans.length,
      monthlyPlansCount,
      weeklyPlansCount,
      dailyPlansCount,
      totalMpsPlannedQty,
      totalMpsProducedQty,
      totalStandaloneMoCount: standaloneMos.length,
      totalStandaloneTargetQty: standaloneMos.reduce((s, m) => s + m.targetQty, 0),
      totalStandaloneProducedQty: standaloneMos.reduce((s, m) => s + m.completedQty, 0),
      carryoverOperationsCount,
      todayScheduledOperationsCount,
      materialShortageLinesCount,
    },
  };
}

/**
 * Unified, transparent Plan vs Actual Report combining BOTH:
 * 1) MPS Production Plans (Monthly / Weekly / Daily) and their linked MOs
 * 2) Standalone Manufacturing Orders (planId = null) issued directly without an MPS plan
 * Actual production is reconciled directly from PostgreSQL MOs and ProductionReports.
 */
export async function getUnifiedPlanVsActualReportDb(
  filters: ReportFilterParams & { planSource?: string; horizon?: string },
) {
  const prisma = getPrismaClient();
  const todayIso = toDateOnlyIso(new Date());

  const planStatusMap: Record<string, string> = {
    DRAFT_SUGGESTION: 'DRAFT',
    APPROVED: 'APPROVED',
    COMPLETED: 'COMPLETED',
    REJECTED: 'CANCELLED',
  };
  const dbPlanStatus = filters.status && filters.status !== 'ALL' ? planStatusMap[filters.status] : undefined;

  const [plans, standaloneMos] = await Promise.all([
    prisma.productionPlan.findMany({
      where: {
        ...(dbPlanStatus ? { status: dbPlanStatus as any } : { status: { not: 'CANCELLED' } }),
        ...(filters.startDate || filters.endDate
          ? {
              AND: [
                ...(filters.startDate ? [{ endDate: { gte: new Date(`${filters.startDate.slice(0, 10)}T00:00:00.000Z`) } }] : []),
                ...(filters.endDate ? [{ startDate: { lte: new Date(`${filters.endDate.slice(0, 10)}T23:59:59.999Z`) } }] : []),
              ],
            }
          : {}),
      },
      include: {
        planLines: {
          where: filters.partId
            ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] }
            : undefined,
          include: {
            part: { select: { id: true, partNumber: true, name: true } },
            manufacturingOrders: {
              where: { status: { not: 'CANCELLED' } },
              select: {
                id: true,
                moNumber: true,
                completedQty: true,
                scrapQty: true,
                status: true,
              },
            },
          },
          orderBy: [{ priority: 'desc' }, { plannedEndDate: 'asc' }],
        },
      },
      orderBy: [{ startDate: 'desc' }, { planNumber: 'asc' }],
    }),
    prisma.manufacturingOrder.findMany({
      where: {
        planId: null,
        status: { not: 'CANCELLED' },
        ...(filters.partId
          ? { OR: [{ partId: filters.partId }, { part: { is: { partNumber: filters.partId } } }] }
          : {}),
        ...(filters.startDate || filters.endDate
          ? {
              AND: [
                ...(filters.startDate ? [{ scheduledEndDate: { gte: new Date(`${filters.startDate.slice(0, 10)}T00:00:00.000Z`) } }] : []),
                ...(filters.endDate ? [{ scheduledStartDate: { lte: new Date(`${filters.endDate.slice(0, 10)}T23:59:59.999Z`) } }] : []),
              ],
            }
          : {}),
      },
      include: {
        part: { select: { id: true, partNumber: true, name: true } },
        operations: {
          select: { stepNumber: true, outputGoodQty: true, outputScrapQty: true },
          orderBy: { stepNumber: 'asc' },
        },
      },
      orderBy: [{ scheduledStartDate: 'desc' }, { createdAt: 'desc' }],
    }),
  ]);

  const rows: PlanVsActualItem[] = [];

  // 1) MPS Plan Lines (Monthly / Weekly / Daily)
  for (const plan of plans) {
    const horizon = inferPlanHorizon(plan);
    const horizonFa = horizon === 'DAILY' ? 'روزانه' : horizon === 'WEEKLY' ? 'هفتگی' : 'ماهانه';
    for (const line of plan.planLines) {
      const actualProducedQuantity = Math.max(
        num(line.producedQty),
        line.manufacturingOrders.reduce((sum, mo) => sum + num(mo.completedQty), 0),
      );
      const actualScrapQuantity = line.manufacturingOrders.reduce((sum, mo) => sum + num(mo.scrapQty), 0);
      const plannedQuantity = num(line.plannedQty);
      const remainingQuantity = Math.max(0, plannedQuantity - actualProducedQuantity);
      const dueIso = toDateOnlyIso(line.plannedEndDate);
      const isOverdueCarryover = remainingQuantity > 0 && dueIso < todayIso;

      rows.push({
        planId: plan.id,
        planNumber: plan.planNumber,
        planVersion: `MPS ${horizonFa}`,
        planTitle: plan.title,
        planSource: 'MPS_PLAN',
        planHorizon: horizon,
        partId: line.part.id,
        partCode: line.part.partNumber,
        partName: line.part.name,
        plannedQuantity,
        actualProducedQuantity,
        actualScrapQuantity,
        remainingQuantity,
        carryoverQuantity: isOverdueCarryover ? remainingQuantity : 0,
        isOverdueCarryover,
        achievementRatePercent:
          plannedQuantity > 0 ? Math.round((actualProducedQuantity / plannedQuantity) * 1000) / 10 : 0,
        varianceQuantity: actualProducedQuantity - plannedQuantity,
        status:
          plan.status === 'COMPLETED' || (plannedQuantity > 0 && actualProducedQuantity >= plannedQuantity)
            ? 'COMPLETED'
            : line.manufacturingOrders.length > 0
            ? 'CONVERTED_TO_MO'
            : plan.status === 'DRAFT'
            ? 'DRAFT_SUGGESTION'
            : 'APPROVED',
        plannedStartDate: toDateOnlyIso(line.plannedStartDate),
        targetDueDate: line.plannedEndDate.toISOString(),
        isEstimate: line.manufacturingOrders.length === 0,
        linkedMoNumbers: line.manufacturingOrders.map((mo) => mo.moNumber),
      });
    }
  }

  // 2) Standalone Manufacturing Orders (Direct MO without MPS Plan)
  for (const mo of standaloneMos) {
    const plannedQuantity = num(mo.targetQty);
    const actualProducedQuantity = num(mo.completedQty);
    const actualScrapQuantity = num(mo.scrapQty);
    const remainingQuantity = Math.max(0, plannedQuantity - actualProducedQuantity);
    const dueIso = toDateOnlyIso(mo.scheduledEndDate);
    const isCompleted = mo.status === 'COMPLETED' || mo.status === 'CLOSED';
    const isOverdueCarryover = !isCompleted && remainingQuantity > 0 && dueIso < todayIso;

    const statusMapped: PlanVsActualItem['status'] = isCompleted
      ? 'COMPLETED'
      : mo.status === 'PLANNED'
      ? 'APPROVED'
      : 'CONVERTED_TO_MO';

    if (filters.status && filters.status !== 'ALL' && statusMapped !== filters.status) {
      continue;
    }

    rows.push({
      planId: mo.id,
      planNumber: mo.moNumber,
      planVersion: 'MO مستقل',
      planTitle: mo.notes || 'دستور ساخت مستقل کارگاه',
      planSource: 'STANDALONE_MO',
      planHorizon: 'STANDALONE',
      partId: mo.part.id,
      partCode: mo.part.partNumber,
      partName: mo.part.name,
      plannedQuantity,
      actualProducedQuantity,
      actualScrapQuantity,
      remainingQuantity,
      carryoverQuantity: isOverdueCarryover ? remainingQuantity : 0,
      isOverdueCarryover,
      achievementRatePercent:
        plannedQuantity > 0 ? Math.round((actualProducedQuantity / plannedQuantity) * 1000) / 10 : 0,
      varianceQuantity: actualProducedQuantity - plannedQuantity,
      status: statusMapped,
      plannedStartDate: toDateOnlyIso(mo.scheduledStartDate),
      targetDueDate: mo.scheduledEndDate.toISOString(),
      isEstimate: false,
      linkedMoNumbers: [mo.moNumber],
    });
  }

  const filteredRows = rows.filter((r) => {
    if (filters.planSource && filters.planSource !== 'ALL' && r.planSource !== filters.planSource) {
      return false;
    }
    if (filters.horizon && filters.horizon !== 'ALL' && r.planHorizon !== filters.horizon) {
      return false;
    }
    return true;
  });

  const mpsRowsCount = filteredRows.filter((r) => r.planSource === 'MPS_PLAN').length;
  const standaloneRowsCount = filteredRows.filter((r) => r.planSource === 'STANDALONE_MO').length;
  const carryoverRowsCount = filteredRows.filter((r) => r.isOverdueCarryover).length;

  return {
    source: 'POSTGRESQL_UNIFIED_MPS_AND_STANDALONE_MOS',
    meta: {
      reportTitle: 'تطبیق برنامه تولید (MPS ماهانه/هفتگی/روزانه + دستورات کار مستقل) با عملکرد واقعی کارگاه',
      generatedAt: new Date().toISOString(),
      totalRecordsCount: filteredRows.length,
      appliedFilters: filters,
      mpsRowsCount,
      standaloneRowsCount,
      carryoverRowsCount,
      calculationBasisFa:
        'مبنای محاسبه: ردیف‌های برنامه جامع تولید (MPS ماهانه، هفتگی و روزانه) به‌علاوه دستورات ساخت مستقل (MO بدون برنامه مادر) در برابر آمار تولید سالم و ضایعات واقعی ثبت‌شده در کنسول کارگاه و عملیات مراحل (Production Reports / MO Completed Qty). مانده کارهایی که از موعد برنامه‌ای عبور کرده‌اند به صورت «مانده انتقالی» مشخص می‌شوند.',
    },
    data: filteredRows,
  };
}
