import { getPrismaClient } from '../db/prisma';

export interface ScheduledSlot {
  workOrderId: string;
  orderNumber: string;
  itemCode: string;
  itemName: string;
  plannedQuantity: number;
  opId: string;
  opNumber: number;
  opCode: string;
  opName: string;
  workCenterId: string;
  workCenterCode: string;
  workCenterName: string;
  hallLocation: string;
  setupTimeMin: number;
  cycleTimeSec: number;
  runTimeMin: number;
  totalDurationMin: number;
  startTime: Date;
  endTime: Date;
}

export interface MachineOverlapAlert {
  id: string;
  workCenterId: string;
  workCenterCode: string;
  workCenterName: string;
  hallLocation: string;
  orderA: {
    orderNumber: string;
    itemName: string;
    opCode: string;
    startTime: string;
    endTime: string;
    setupTimeMin: number;
  };
  orderB: {
    orderNumber: string;
    itemName: string;
    opCode: string;
    startTime: string;
    endTime: string;
    setupTimeMin: number;
  };
  overlapMinutes: number;
  overlapHours: number;
  severity: 'CRITICAL' | 'WARNING';
  message: string;
  recommendation: string;
}

export interface DetectOverlapsResponse {
  success: boolean;
  targetDate: string;
  totalWorkOrdersChecked: number;
  totalOperationsScheduled: number;
  overlapsCount: number;
  overlaps: MachineOverlapAlert[];
  scheduledSlots: ScheduledSlot[];
}

let testPrismaOverride: any = null;
export function __setCapacityPlanningPrismaForTests(prismaMock: any | null): void {
  testPrismaOverride = prismaMock;
}

function buildOverlapsFromSlots(scheduledSlots: ScheduledSlot[]): MachineOverlapAlert[] {
  const slotsByWorkCenter = new Map<string, ScheduledSlot[]>();
  for (const slot of scheduledSlots) {
    if (!slot.workCenterId) continue;
    const list = slotsByWorkCenter.get(slot.workCenterId) || [];
    list.push(slot);
    slotsByWorkCenter.set(slot.workCenterId, list);
  }

  const overlaps: MachineOverlapAlert[] = [];
  const fmtTime = (d: Date) =>
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

  for (const [wcId, slots] of slotsByWorkCenter.entries()) {
    if (slots.length < 2) continue;
    slots.sort((a, b) => a.startTime.getTime() - b.startTime.getTime());

    for (let i = 0; i < slots.length; i++) {
      for (let j = i + 1; j < slots.length; j++) {
        const slotA = slots[i];
        const slotB = slots[j];
        if (slotA.workOrderId === slotB.workOrderId && slotA.opId === slotB.opId) continue;

        const overlapStart = Math.max(slotA.startTime.getTime(), slotB.startTime.getTime());
        const overlapEnd = Math.min(slotA.endTime.getTime(), slotB.endTime.getTime());
        if (overlapStart < overlapEnd) {
          const overlapMinutes = Math.round((overlapEnd - overlapStart) / (60 * 1000));
          if (overlapMinutes <= 0) continue;

          const overlapHours = Math.round((overlapMinutes / 60) * 10) / 10;
          const durationText =
            overlapMinutes >= 60
              ? `${overlapHours} ساعت (${overlapMinutes} دقیقه)`
              : `${overlapMinutes} دقیقه`;

          overlaps.push({
            id: `OVL-${wcId.slice(0, 6)}-${slotA.orderNumber}-${slotB.orderNumber}-${slotA.opCode}-${slotB.opCode}`,
            workCenterId: wcId,
            workCenterCode: slotA.workCenterCode,
            workCenterName: slotA.workCenterName,
            hallLocation: slotA.hallLocation,
            orderA: {
              orderNumber: slotA.orderNumber,
              itemName: slotA.itemName,
              opCode: slotA.opCode,
              startTime: fmtTime(slotA.startTime),
              endTime: fmtTime(slotA.endTime),
              setupTimeMin: slotA.setupTimeMin,
            },
            orderB: {
              orderNumber: slotB.orderNumber,
              itemName: slotB.itemName,
              opCode: slotB.opCode,
              startTime: fmtTime(slotB.startTime),
              endTime: fmtTime(slotB.endTime),
              setupTimeMin: slotB.setupTimeMin,
            },
            overlapMinutes,
            overlapHours,
            severity: overlapMinutes >= 60 ? 'CRITICAL' : 'WARNING',
            message: `تداخل ${durationText} روی «${slotA.workCenterName}» (${slotA.workCenterCode}) بین دستور کار ${slotA.orderNumber} (${slotA.opCode}) و دستور کار ${slotB.orderNumber} (${slotB.opCode})`,
            recommendation: `پیشنهاد: انتقال ${slotB.orderNumber} (${slotB.opCode}) به شیفت بعد یا دستگاه جایگزین در ${slotA.hallLocation}`,
          });
        }
      }
    }
  }

  return overlaps;
}

export class CapacityPlanningService {
  /**
   * detectMachineOverlaps
   * Primary path: Official ManufacturingOrder + ProductionOperation + Machine + RouteOperation.
   * Fallback path (read-only compatibility): Deprecated WorkOrder + RoutingOperation + WorkCenter.
   * Never auto-seeds dummy orders or returns fabricated ECU demo conflicts.
   */
  public static async detectMachineOverlaps(date: Date): Promise<DetectOverlapsResponse> {
    const prisma: any = testPrismaOverride || getPrismaClient();

    const startOfDay = new Date(date);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);
    const baseShiftStart = new Date(startOfDay);
    baseShiftStart.setHours(7, 0, 0, 0);

    // 1. Primary official path: ManufacturingOrder + ProductionOperation + Machine
    let officialMos: any[] = prisma.manufacturingOrder?.findMany
      ? await prisma.manufacturingOrder.findMany({
          where: {
            status: { notIn: ['CANCELLED', 'COMPLETED'] },
            scheduledStartDate: { lte: endOfDay },
            scheduledEndDate: { gte: startOfDay },
          },
          include: {
            part: true,
            operations: {
              include: {
                operation: true,
                plannedMachine: true,
                routeOperation: { include: { machine: true } },
              },
              orderBy: [{ stepNumber: 'asc' }, { sequence: 'asc' }],
            },
          },
          orderBy: { scheduledStartDate: 'asc' },
        })
      : [];

    if (officialMos.length === 0 && prisma.manufacturingOrder?.findMany) {
      officialMos = await prisma.manufacturingOrder.findMany({
        where: { status: { notIn: ['CANCELLED', 'COMPLETED'] } },
        include: {
          part: true,
          operations: {
            include: {
              operation: true,
              plannedMachine: true,
              routeOperation: { include: { machine: true } },
            },
            orderBy: [{ stepNumber: 'asc' }, { sequence: 'asc' }],
          },
        },
        orderBy: { scheduledStartDate: 'asc' },
      });
    }

    if (officialMos.length > 0) {
      const scheduledSlots: ScheduledSlot[] = [];

      for (let mIdx = 0; mIdx < officialMos.length; mIdx++) {
        const mo = officialMos[mIdx];
        const qty = Number(mo.targetQty) || 1;
        const ops = mo.operations || [];

        const refStart = mo.scheduledStartDate ? new Date(mo.scheduledStartDate) : baseShiftStart;
        const localHour = refStart.getHours();
        const utcHour = refStart.getUTCHours();
        const startHour = localHour >= 6 && localHour <= 20 ? localHour : utcHour;
        const startMin = localHour >= 6 && localHour <= 20 ? refStart.getMinutes() : refStart.getUTCMinutes();

        let cursorTime = new Date(baseShiftStart);
        if (startHour >= 6 && startHour <= 20) {
          cursorTime.setHours(startHour, startMin, 0, 0);
        } else {
          cursorTime = new Date(baseShiftStart.getTime() + mIdx * 30 * 60 * 1000);
        }

        for (const op of ops) {
          const machine = op.plannedMachine || op.routeOperation?.machine;
          if (!machine) continue;

          const setupMin = Number(op.routeOperation?.setupTimeMin ?? op.operation?.defaultSetupTimeMin ?? 20);
          const cycleSec = Number(op.standardCycleTimeSec || op.routeOperation?.standardCycleTimeSec || op.operation?.defaultCycleTimeSec || 20);
          const dailyBatchQty = Math.min(qty, 600);
          const runMin = Math.ceil((dailyBatchQty * cycleSec) / 60);
          const totalMin = Math.max(15, setupMin + runMin);

          const opStart = op.startDate ? new Date(op.startDate) : new Date(cursorTime);
          const opEnd =
            op.endDate && new Date(op.endDate).getTime() > opStart.getTime()
              ? new Date(op.endDate)
              : new Date(opStart.getTime() + totalMin * 60 * 1000);

          scheduledSlots.push({
            workOrderId: mo.id,
            orderNumber: mo.moNumber,
            itemCode: mo.part?.partNumber || '',
            itemName: mo.part?.name || '',
            plannedQuantity: qty,
            opId: op.id,
            opNumber: Number(op.stepNumber),
            opCode: op.stepCode || op.operation?.code || `OP${op.stepNumber}`,
            opName: op.stepName || op.operation?.name || 'عملیات تولید',
            workCenterId: machine.id,
            workCenterCode: machine.code,
            workCenterName: machine.name,
            hallLocation: machine.hallLocation || 'سالن پرس',
            setupTimeMin: setupMin,
            cycleTimeSec: cycleSec,
            runTimeMin: runMin,
            totalDurationMin: Math.round((opEnd.getTime() - opStart.getTime()) / 60000),
            startTime: opStart,
            endTime: opEnd,
          });

          cursorTime = new Date(opStart.getTime() + Math.min(totalMin, 90) * 60 * 1000);
        }
      }

      const overlaps = buildOverlapsFromSlots(scheduledSlots);
      return {
        success: true,
        targetDate: startOfDay.toISOString().split('T')[0],
        totalWorkOrdersChecked: officialMos.length,
        totalOperationsScheduled: scheduledSlots.length,
        overlapsCount: overlaps.length,
        overlaps,
        scheduledSlots,
      };
    }

    // 2. Read-only compatibility fallback for deprecated WorkOrder + RoutingOperation + WorkCenter
    let workOrders: any[] = prisma.workOrder?.findMany
      ? await prisma.workOrder.findMany({
          where: {
            isDeleted: false,
            status: { notIn: ['CANCELLED', 'COMPLETED'] },
            startDate: { lte: endOfDay },
            endDate: { gte: startOfDay },
          },
          include: {
            item: {
              include: {
                routingOperations: {
                  where: { isDeleted: false },
                  include: { workCenter: true },
                  orderBy: { opNumber: 'asc' },
                },
              },
            },
          },
          orderBy: { startDate: 'asc' },
        })
      : [];

    if (workOrders.length < 2 && prisma.workOrder?.findMany) {
      workOrders = await prisma.workOrder.findMany({
        where: { isDeleted: false, status: { notIn: ['CANCELLED'] } },
        include: {
          item: {
            include: {
              routingOperations: {
                where: { isDeleted: false },
                include: { workCenter: true },
                orderBy: { opNumber: 'asc' },
              },
            },
          },
        },
        orderBy: { startDate: 'asc' },
      });
    }

    const scheduledSlots: ScheduledSlot[] = [];
    for (let wIdx = 0; wIdx < workOrders.length; wIdx++) {
      const wo = workOrders[wIdx];
      const qty = Number(wo.plannedQuantity) || 1;
      const ops = wo.item?.routingOperations || [];
      const localHour = wo.startDate.getHours();
      const utcHour = wo.startDate.getUTCHours();
      const woStartHour = localHour >= 6 && localHour <= 20 ? localHour : utcHour;
      const woStartMin = localHour >= 6 && localHour <= 20 ? wo.startDate.getMinutes() : wo.startDate.getUTCMinutes();

      let cursorTime = new Date(baseShiftStart);
      if (woStartHour >= 6 && woStartHour <= 20) {
        cursorTime.setHours(woStartHour, woStartMin, 0, 0);
      } else {
        cursorTime = new Date(baseShiftStart.getTime() + wIdx * 30 * 60 * 1000);
      }

      const intradayWindowMin = Math.round((wo.endDate.getTime() - wo.startDate.getTime()) / (60 * 1000));

      for (const op of ops) {
        const setupMin = op.setupTimeMin != null ? Number(op.setupTimeMin) : 30;
        const cycleSec = op.cycleTimeSec != null ? Number(op.cycleTimeSec) : 20;
        const dailyBatchQty = Math.min(qty, 600);
        const runMin = Math.ceil((dailyBatchQty * cycleSec) / 60);
        const totalMin =
          ops.length === 1 && intradayWindowMin > 0 && intradayWindowMin <= 720
            ? intradayWindowMin
            : setupMin + runMin;

        const opStart = new Date(cursorTime);
        const opEnd = new Date(opStart.getTime() + totalMin * 60 * 1000);

        scheduledSlots.push({
          workOrderId: wo.id,
          orderNumber: wo.orderNumber,
          itemCode: wo.item.code,
          itemName: wo.item.name,
          plannedQuantity: qty,
          opId: op.id,
          opNumber: op.opNumber,
          opCode: op.opCode,
          opName: op.opName,
          workCenterId: op.workCenterId,
          workCenterCode: op.workCenter.code,
          workCenterName: op.workCenter.name,
          hallLocation: op.workCenter.hallLocation || 'سالن پرس',
          setupTimeMin: setupMin,
          cycleTimeSec: cycleSec,
          runTimeMin: runMin,
          totalDurationMin: totalMin,
          startTime: opStart,
          endTime: opEnd,
        });

        cursorTime = new Date(opStart.getTime() + Math.min(totalMin, 90) * 60 * 1000);
      }
    }

    const overlaps = buildOverlapsFromSlots(scheduledSlots);
    return {
      success: true,
      targetDate: startOfDay.toISOString().split('T')[0],
      totalWorkOrdersChecked: workOrders.length,
      totalOperationsScheduled: scheduledSlots.length,
      overlapsCount: overlaps.length,
      overlaps,
      scheduledSlots,
    };
  }
}
