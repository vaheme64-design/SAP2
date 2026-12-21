import { ProcessType, UnitOfMeasure } from './inventory';

export type ManufacturingOrderStatus =
  | 'PLANNED'
  | 'RELEASED'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED';

export type OperationExecutionStatus =
  | 'PENDING'
  | 'READY'
  | 'IN_PROGRESS'
  | 'COMPLETED';

export type WipTransferStatus =
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'AUTO_TRANSFERRED';

export interface ManufacturingOperation {
  id: string;
  moId: string;
  moNumber: string;
  stepNumber: number;          // 10, 20, 30...
  stepCode: string;            // OP10_SHEAR, OP20_BLANK...
  stepName: string;            // برش و نواربری، بلنکینگ...
  processType: ProcessType;
  sequence: number;            // 1, 2, 3...
  machineId?: string;
  machineCode?: string;
  machineName?: string;
  shiftId?: string;
  shiftName?: string;
  dieMoldId?: string;
  dieMoldName?: string;
  warehouseLocation: string;   // e.g. LOC-WIP-BLANK, LOC-WIP-DRAWN
  status: OperationExecutionStatus;

  // Exact Quantities for strict mass/part conservation:
  waitingInputQty: number;     // موجودی در انتظار پردازش (ورودی دریافت شده از مرحله قبل یا انبار مواد)
  inProgressQty: number;       // موجودی پای کار / در حال اجرای دستگاه
  goodOutputQty: number;       // مجموع قطعات سالم تولید شده
  scrapQty: number;            // ضایعات قطعی و غیرقابل بازیافت
  reworkQty: number;           // قطعات نیازمند دوباره‌کاری (Rework)
  rejectedQty: number;         // قطعات نامنطبق در قرنطینه کیفی
  readyForTransferQty: number; // خروجی سالم نگه‌داشته‌شده برای جابه‌جایی دستی/استثنایی
  transferredQty: number;      // مقدار منتقل‌شده خودکار یا با جابه‌جایی دستی به مرحله بعد
  plannedQty?: number;         // مقدار برنامه این مرحله (سقف مجاز تولید)
  moTargetQuantity?: number;   // تیراژ هدف دستور ساخت مادر

  standardCycleTimeSec: number;
  scrapNormPercent: number;
  startDate?: string | null;
  endDate?: string | null;
  assignedDate?: string | null;
  carryoverDays?: number;
  isCarryover?: boolean;
  version?: number;
  // Stage Input/Output Part Transformation (تغییر هویت قطعه بین عملیات‌ها؛ null = MO.partId)
  inputPartId?: string | null;
  inputPartCode?: string | null;
  inputPartName?: string | null;
  outputPartId?: string | null;
  outputPartCode?: string | null;
  outputPartName?: string | null;
  transformationRatio?: number | null;
  lastActivityAt: string;
  createdAt: string;
}

export interface ManufacturingOrder {
  id: string;
  moNumber: string;            // e.g. MO-2026-001
  partId: string;
  partCode: string;
  partName: string;
  targetQuantity: number;      // تعداد برنامه‌ریزی شده برای ساخت (PCS)
  initialInputQuantity: number;// کل ماده اولیه / شیت وارد شده به مرحله اول
  completedQuantity: number;   // تعداد سالم خروجی از آخرین مرحله ساخت
  totalScrapQuantity: number;  // مجموع کل ضایعات تمام مراحل
  totalReworkQuantity: number; // مجموع قطعات دوباره‌کاری
  totalRejectedQuantity: number;// مجموع قطعات نامنطبق
  totalIssuedMaterialKg?: number;
  totalConsumedMaterialKg?: number;
  totalOutstandingMaterialKg?: number;
  issuedMaterialCode?: string;
  issuedMaterialName?: string;
  coilIssueRecords?: any[];
  routingId: string;
  routingVersion: string;      // e.g. V2.1 (route versioning)
  parentMoId?: string;
  parentMoNumber?: string;
  bomId?: string;
  planId?: string | null;
  planNumber?: string | null;
  planTitle?: string | null;
  planLineId?: string | null;
  planSource?: 'MPS_PLAN' | 'STANDALONE_MO';
  status: ManufacturingOrderStatus;
  startDate: string;
  dueDate: string;
  actualStartDate?: string | null;
  actualEndDate?: string | null;
  closedAt?: string;
  hasBom?: boolean;
  hasValidCycle?: boolean;
  cycleValidationIssues?: string[];
  isFutureScheduled?: boolean;
  isOverdue?: boolean;
  operations: ManufacturingOperation[];
  notes?: string;
  version?: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface WipTransfer {
  id: string;
  transferNumber: string;      // e.g. TRF-2026-001
  moId: string;
  moNumber: string;
  partId: string;
  partCode: string;
  partName: string;
  fromOperationId: string;
  fromStepNumber: number;
  fromStepName: string;
  fromLocation: string;
  toOperationId: string;       // ID of next operation or 'STORE-FINISHED'
  toStepNumber: number;
  toStepName: string;
  toLocation: string;
  quantity: number;            // تعداد منتقله
  status: WipTransferStatus;
  version?: number;
  dispatchedBy: string;
  dispatchedAt: string;
  receivedBy?: string;
  receivedAt?: string;
  rejectionReason?: string;
  notes?: string;
}

export interface ProductionActivityLog {
  id: string;
  moId: string;
  moNumber: string;
  partId?: string;
  partCode?: string;
  partName?: string;
  operationId: string;
  stepNumber: number;
  stepName: string;
  activityType:
    | 'INPUT_LOAD'
    | 'PRODUCTION_RUN'
    | 'SCRAP_REGISTER'
    | 'REWORK_REGISTER'
    | 'TRANSFER_DISPATCH'
    | 'TRANSFER_RECEIVE'
    | 'AUTO_TRANSFER';
  quantity: number;
  goodQty?: number;
  scrapQty?: number;
  reworkQty?: number;
  rejectedQty?: number;
  operatorName: string;
  machineId?: string;
  scrapReason?: string;
  timestamp: string;
  notes?: string;
}

export interface WipDashboardMetrics {
  totalMoCount: number;
  activeMoCount: number;
  totalWaitingQty: number;
  totalInProgressQty: number;
  totalReadyForTransferQty: number;
  totalInTransitQty: number;
  totalCompletedQty: number;
  totalScrapQty: number;
  totalReworkQty: number;
  totalRejectedQty: number;
  overallConservationIntegrity: boolean;
  bottleneckOperations: {
    operationName: string;
    stepCode: string;
    waitingQty: number;
    inProgressQty: number;
    readyQty: number;
    agingHoursAvg: number;
  }[];
  pendingTransfersCount: number;
  ignoredInvalidMoCount?: number;
}

export interface MoReconciliationReport {
  moId: string;
  moNumber: string;
  partCode: string;
  partName: string;
  initialInputQuantity: number;
  totalCurrentWip: number;     // sum of waitingInput + inProgress + readyForTransfer
  totalInTransit: number;      // pending approved transfers
  totalCompleted: number;      // finished output
  totalScrap: number;          // cumulative scrap
  totalRework: number;         // rework
  totalRejected: number;       // rejected
  accountedTotal: number;      // Wip + InTransit + Completed + Scrap + Rejected
  discrepancy: number;         // accountedTotal - initialInputQuantity (MUST BE ZERO)
  isConserved: boolean;        // true if discrepancy === 0
  operationsBreakdown: {
    stepNumber: number;
    stepCode: string;
    stepName: string;
    waitingInput: number;
    inProgress: number;
    readyForTransfer: number;
    transferredOut: number;
    scrap: number;
    rework: number;
    rejected: number;
  }[];
  auditTimestamp: string;
}
