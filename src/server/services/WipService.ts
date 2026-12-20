import { getPrismaClient } from '../db/prisma';

export interface OpBufferCalculationResult {
  success: boolean;
  workOrder: {
    id: string;
    orderNumber: string;
    plannedQuantity: number;
    status: string;
    itemCode: string;
    itemName: string;
  };
  currentOperation: {
    id: string;
    opNumber: number;
    opCode: string;
    opName: string;
    workCenterCode: string;
    workCenterName: string;
    setupTimeMin: number;
    cycleTimeSec: number;
  };
  previousOperation: {
    id: string;
    opNumber: number;
    opCode: string;
    opName: string;
    workCenterCode: string;
  } | null;
  previousOpApprovedGoodQuantity: number;
  currentOpConsumedQuantity: number;
  currentOpGoodQuantity: number;
  currentOpScrapQuantity: number;
  wipBufferAvailable: number;
  isFirstOperation: boolean;
  isPrecedenceLocked: boolean;
  lockReason: string | null;
  errorMessage?: string;
}

export interface WorkOrderMaterialFlowResponse {
  success: boolean;
  workOrder: {
    id: string;
    orderNumber: string;
    plannedQuantity: number;
    completedQuantity: number;
    scrapQuantity: number;
    status: string;
    itemCode: string;
    itemName: string;
    carModel: string;
  };
  operationsFlow: OpBufferCalculationResult[];
}

let testPrismaOverride: any = null;
export function __setWipServicePrismaForTests(prismaMock: any | null): void {
  testPrismaOverride = prismaMock;
}

export class WipService {
  /**
   * calculateOpBuffer
   * Primary path: Official ManufacturingOrder + ProductionOperation + RouteOperation + Machine + ProductionReport.
   * Fallback path (read-only compatibility): Deprecated WorkOrder + RoutingOperation + ProductionLog.
   * Never returns fabricated demo data on database error.
   */
  public static async calculateOpBuffer(
    workOrderId: string,
    currentOpId: string,
    throwOnLock = false,
  ): Promise<OpBufferCalculationResult> {
    const prisma: any = testPrismaOverride || getPrismaClient();

    // 1. Primary official path: ManufacturingOrder + ProductionOperation
    const officialMo = prisma.manufacturingOrder?.findFirst
      ? await prisma.manufacturingOrder.findFirst({
          where: {
            OR: [{ id: workOrderId }, { moNumber: workOrderId }],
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
        })
      : null;

    if (officialMo) {
      const allOps = officialMo.operations || [];
      if (allOps.length === 0) {
        throw new Error(`هیچ عملیات اجرایی برای دستور ساخت «${officialMo.moNumber}» ثبت نشده است.`);
      }

      const currentOp = allOps.find(
        (op: any) =>
          op.id === currentOpId ||
          String(op.stepCode || op.operation?.code || '').toUpperCase() === currentOpId.toUpperCase() ||
          String(op.stepNumber) === currentOpId,
      );
      if (!currentOp) {
        throw new Error(`مرحله عملیات با مشخصه «${currentOpId}» در مسیر تولید دستور ساخت یافت نشد.`);
      }

      const currentIdx = allOps.findIndex((op: any) => op.id === currentOp.id);
      const isFirstOperation = currentIdx === 0;
      const previousOp = currentIdx > 0 ? allOps[currentIdx - 1] : null;

      const currentReports = prisma.productionReport?.findMany
        ? await prisma.productionReport.findMany({
            where: {
              manufacturingOrderId: officialMo.id,
              productionOperationId: currentOp.id,
              documentStatus: { not: 'CANCELLED' },
            },
          })
        : [];

      const reportedGood = currentReports.reduce((sum: number, r: any) => sum + (Number(r.goodQuantity) || 0), 0);
      const reportedScrap = currentReports.reduce((sum: number, r: any) => sum + (Number(r.scrapQuantity) || 0), 0);
      const currentOpGoodQuantity = Math.max(reportedGood, Number(currentOp.outputGoodQty) || 0);
      const currentOpScrapQuantity = Math.max(reportedScrap, Number(currentOp.outputScrapQty) || 0);
      const currentOpConsumedQuantity = currentOpGoodQuantity + currentOpScrapQuantity;

      let previousOpApprovedGoodQuantity = 0;
      if (isFirstOperation) {
        previousOpApprovedGoodQuantity = Number(officialMo.targetQty) || 0;
      } else if (previousOp) {
        const prevReports = prisma.productionReport?.findMany
          ? await prisma.productionReport.findMany({
              where: {
                manufacturingOrderId: officialMo.id,
                productionOperationId: previousOp.id,
                documentStatus: 'CONFIRMED',
              },
            })
          : [];
        const prevReportedGood = prevReports.reduce((sum: number, r: any) => sum + (Number(r.goodQuantity) || 0), 0);
        previousOpApprovedGoodQuantity = Math.max(prevReportedGood, Number(previousOp.outputGoodQty) || 0);
      }

      const wipBufferAvailable = Math.max(0, previousOpApprovedGoodQuantity - currentOpConsumedQuantity);

      let isPrecedenceLocked = false;
      let lockReason: string | null = null;
      let errorMessage: string | undefined;

      if (!isFirstOperation) {
        const prevCode = previousOp?.stepCode || previousOp?.operation?.code || `OP${previousOp?.stepNumber || ''}`;
        if (previousOpApprovedGoodQuantity === 0) {
          isPrecedenceLocked = true;
          errorMessage = 'قفل تقدم: بافر ورودی کافی نیست';
          lockReason = `قفل تقدم: بافر ورودی کافی نیست (خروجی تاییدشده مرحله ${prevCode} برابر صفر است).`;
          if (throwOnLock) throw new Error(errorMessage);
        } else if (wipBufferAvailable === 0) {
          isPrecedenceLocked = true;
          errorMessage = 'قفل تقدم: بافر ورودی کافی نیست';
          lockReason = `قفل تقدم: بافر ورودی کافی نیست (تمام ${previousOpApprovedGoodQuantity} قطعه انتقالی از ${prevCode} مصرف شده است).`;
          if (throwOnLock) throw new Error(errorMessage);
        }
      }

      const machine = currentOp.plannedMachine || currentOp.routeOperation?.machine;
      const prevMachine = previousOp?.plannedMachine || previousOp?.routeOperation?.machine;

      return {
        success: !isPrecedenceLocked,
        workOrder: {
          id: officialMo.id,
          orderNumber: officialMo.moNumber,
          plannedQuantity: Number(officialMo.targetQty) || 0,
          status: String(officialMo.status),
          itemCode: officialMo.part?.partNumber || '',
          itemName: officialMo.part?.name || '',
        },
        currentOperation: {
          id: currentOp.id,
          opNumber: Number(currentOp.stepNumber),
          opCode: currentOp.stepCode || currentOp.operation?.code || `OP${currentOp.stepNumber}`,
          opName: currentOp.stepName || currentOp.operation?.name || 'عملیات تولید',
          workCenterCode: machine?.code || '',
          workCenterName: machine?.name || '',
          setupTimeMin: Number(currentOp.routeOperation?.setupTimeMin ?? currentOp.operation?.defaultSetupTimeMin ?? 0),
          cycleTimeSec: Number(currentOp.standardCycleTimeSec || currentOp.routeOperation?.standardCycleTimeSec || 0),
        },
        previousOperation: previousOp
          ? {
              id: previousOp.id,
              opNumber: Number(previousOp.stepNumber),
              opCode: previousOp.stepCode || previousOp.operation?.code || `OP${previousOp.stepNumber}`,
              opName: previousOp.stepName || previousOp.operation?.name || 'عملیات قبل',
              workCenterCode: prevMachine?.code || '',
            }
          : null,
        previousOpApprovedGoodQuantity,
        currentOpConsumedQuantity,
        currentOpGoodQuantity,
        currentOpScrapQuantity,
        wipBufferAvailable,
        isFirstOperation,
        isPrecedenceLocked,
        lockReason,
        errorMessage,
      };
    }

    // 2. Read-only compatibility fallback for deprecated WorkOrder + RoutingOperation + ProductionLog
    const workOrder = prisma.workOrder?.findFirst
      ? await prisma.workOrder.findFirst({
          where: {
            OR: [{ id: workOrderId }, { orderNumber: workOrderId }],
            isDeleted: false,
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
        })
      : null;

    if (!workOrder) {
      throw new Error(`دستور کار با شناسه یا شماره «${workOrderId}» یافت نشد.`);
    }

    const allOps = workOrder.item.routingOperations;
    if (!allOps || allOps.length === 0) {
      throw new Error(`هیچ روتینگ و توالی عملیاتی برای قطعه «${workOrder.item.name}» تعریف نشده است.`);
    }

    const currentOp = allOps.find(
      (op: any) =>
        op.id === currentOpId ||
        op.opCode.toUpperCase() === currentOpId.toUpperCase() ||
        String(op.opNumber) === currentOpId,
    );

    if (!currentOp) {
      throw new Error(`مرحله عملیات با مشخصه «${currentOpId}» در مسیر تولید این دستور کار پیدا نشد.`);
    }

    const currentIdx = allOps.findIndex((op: any) => op.id === currentOp.id);
    const isFirstOperation = currentIdx === 0 && !currentOp.requiresOpId;

    let previousOp: any = null;
    if (currentOp.requiresOpId) {
      previousOp = allOps.find((op: any) => op.id === currentOp.requiresOpId) || null;
    } else if (currentIdx > 0) {
      previousOp = allOps[currentIdx - 1];
    }

    const currentOpLogs = await prisma.productionLog.findMany({
      where: {
        workOrderId: workOrder.id,
        operationId: currentOp.id,
        isDeleted: false,
      },
    });

    const currentOpGoodQuantity = currentOpLogs.reduce((sum: number, l: any) => sum + (Number(l.goodQuantity) || 0), 0);
    const currentOpScrapQuantity = currentOpLogs.reduce((sum: number, l: any) => sum + (Number(l.scrapQuantity) || 0), 0);
    const currentOpConsumedQuantity = currentOpGoodQuantity + currentOpScrapQuantity;

    let previousOpApprovedGoodQuantity = 0;
    if (isFirstOperation) {
      previousOpApprovedGoodQuantity = Number(workOrder.plannedQuantity) || 0;
    } else if (previousOp) {
      const prevOpLogs = await prisma.productionLog.findMany({
        where: {
          workOrderId: workOrder.id,
          operationId: previousOp.id,
          isApproved: true,
          isDeleted: false,
        },
      });
      previousOpApprovedGoodQuantity = prevOpLogs.reduce((sum: number, l: any) => sum + (Number(l.goodQuantity) || 0), 0);
    }

    const wipBufferAvailable = Math.max(0, previousOpApprovedGoodQuantity - currentOpConsumedQuantity);

    let isPrecedenceLocked = false;
    let lockReason: string | null = null;
    let errorMessage: string | undefined;

    if (!isFirstOperation) {
      if (previousOpApprovedGoodQuantity === 0) {
        isPrecedenceLocked = true;
        errorMessage = 'قفل تقدم: بافر ورودی کافی نیست';
        lockReason = `قفل تقدم: بافر ورودی کافی نیست (خروجی تاییدشده مرحله ${previousOp?.opCode || 'قبل'} برابر صفر است).`;
        if (throwOnLock) throw new Error(errorMessage);
      } else if (wipBufferAvailable === 0) {
        isPrecedenceLocked = true;
        errorMessage = 'قفل تقدم: بافر ورودی کافی نیست';
        lockReason = `قفل تقدم: بافر ورودی کافی نیست (تمام ${previousOpApprovedGoodQuantity} قطعه انتقالی از ${previousOp?.opCode} مصرف شده است).`;
        if (throwOnLock) throw new Error(errorMessage);
      }
    }

    return {
      success: !isPrecedenceLocked,
      workOrder: {
        id: workOrder.id,
        orderNumber: workOrder.orderNumber,
        plannedQuantity: Number(workOrder.plannedQuantity) || 0,
        status: workOrder.status,
        itemCode: workOrder.item.code,
        itemName: workOrder.item.name,
      },
      currentOperation: {
        id: currentOp.id,
        opNumber: currentOp.opNumber,
        opCode: currentOp.opCode,
        opName: currentOp.opName,
        workCenterCode: currentOp.workCenter?.code || '',
        workCenterName: currentOp.workCenter?.name || '',
        setupTimeMin: currentOp.setupTimeMin,
        cycleTimeSec: currentOp.cycleTimeSec,
      },
      previousOperation: previousOp
        ? {
            id: previousOp.id,
            opNumber: previousOp.opNumber,
            opCode: previousOp.opCode,
            opName: previousOp.opName,
            workCenterCode: previousOp.workCenter?.code || '',
          }
        : null,
      previousOpApprovedGoodQuantity,
      currentOpConsumedQuantity,
      currentOpGoodQuantity,
      currentOpScrapQuantity,
      wipBufferAvailable,
      isFirstOperation,
      isPrecedenceLocked,
      lockReason,
      errorMessage,
    };
  }

  /**
   * getWorkOrderMaterialFlow
   * Computes the full operation chain & WIP buffers from official ManufacturingOrder first,
   * falling back to deprecated WorkOrder only if no ManufacturingOrder exists.
   */
  public static async getWorkOrderMaterialFlow(
    workOrderId: string,
  ): Promise<WorkOrderMaterialFlowResponse> {
    const prisma: any = testPrismaOverride || getPrismaClient();

    const officialMo = prisma.manufacturingOrder?.findFirst
      ? await prisma.manufacturingOrder.findFirst({
          where: {
            OR: [{ id: workOrderId }, { moNumber: workOrderId }],
          },
          include: {
            part: true,
            operations: {
              orderBy: [{ stepNumber: 'asc' }, { sequence: 'asc' }],
            },
          },
        })
      : null;

    if (officialMo) {
      const operationsFlow: OpBufferCalculationResult[] = [];
      for (const op of officialMo.operations || []) {
        const opResult = await WipService.calculateOpBuffer(officialMo.id, op.id, false);
        operationsFlow.push(opResult);
      }

      return {
        success: true,
        workOrder: {
          id: officialMo.id,
          orderNumber: officialMo.moNumber,
          plannedQuantity: Number(officialMo.targetQty) || 0,
          completedQuantity: Number(officialMo.completedQty) || 0,
          scrapQuantity: Number(officialMo.scrapQty) || 0,
          status: String(officialMo.status),
          itemCode: officialMo.part?.partNumber || '',
          itemName: officialMo.part?.name || '',
          carModel: officialMo.part?.carModel || 'عمومی',
        },
        operationsFlow,
      };
    }

    const workOrder = prisma.workOrder?.findFirst
      ? await prisma.workOrder.findFirst({
          where: {
            OR: [{ id: workOrderId }, { orderNumber: workOrderId }],
            isDeleted: false,
          },
          include: {
            item: {
              include: {
                routingOperations: {
                  where: { isDeleted: false },
                  orderBy: { opNumber: 'asc' },
                },
              },
            },
          },
        })
      : null;

    if (!workOrder) {
      throw new Error(`دستور کار «${workOrderId}» در دیتابیس یافت نشد.`);
    }

    const operationsFlow: OpBufferCalculationResult[] = [];
    for (const op of workOrder.item.routingOperations) {
      const opResult = await WipService.calculateOpBuffer(workOrder.id, op.id, false);
      operationsFlow.push(opResult);
    }

    return {
      success: true,
      workOrder: {
        id: workOrder.id,
        orderNumber: workOrder.orderNumber,
        plannedQuantity: Number(workOrder.plannedQuantity) || 0,
        completedQuantity: Number(workOrder.completedQuantity) || 0,
        scrapQuantity: Number(workOrder.scrapQuantity) || 0,
        status: workOrder.status,
        itemCode: workOrder.item.code,
        itemName: workOrder.item.name,
        carModel: workOrder.item.carModel || 'عمومی',
      },
      operationsFlow,
    };
  }
}
