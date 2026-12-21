export type ApprovalDocumentType =
  | 'INVENTORY_REVERSAL'
  | 'COUNT_ADJUSTMENT'
  | 'PURCHASE_REQUISITION'
  | 'PO_APPROVAL'
  | 'MO_SCRAP_OVER_NORM';

export type ApprovalRequestStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'EXECUTED'
  | 'CANCELLED';

export type ApprovalStepDecision = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface ApprovalStepRoleConfig {
  stepNumber: number;
  roleLabel: string;
}

export interface ApprovalRuleDto {
  id: string;
  code: string;
  documentType: ApprovalDocumentType;
  name: string;
  description: string | null;
  isActive: boolean;
  priority: number;
  minAmountToman: number | null;
  minScrapPercent: number | null;
  minAbsVarianceQty: number | null;
  alwaysRequire: boolean;
  requiredSteps: number;
  stepRoles: ApprovalStepRoleConfig[];
  updatedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalStepLogDto {
  id: string;
  requestId: string;
  stepNumber: number;
  approverRoleLabel: string;
  approverName: string | null;
  approverRef: string | null;
  decision: ApprovalStepDecision;
  reason: string | null;
  decidedAt: string | null;
}

export interface ApprovalRequestDto {
  id: string;
  requestNumber: string;
  ruleId: string | null;
  ruleName: string | null;
  ruleCode: string | null;
  documentType: ApprovalDocumentType;
  targetEntityName: string;
  targetEntityId: string;
  targetDocumentNumber: string | null;
  status: ApprovalRequestStatus;
  currentStep: number;
  totalSteps: number;
  thresholdMetricLabel: string | null;
  thresholdMetricValue: number | null;
  ruleThresholdValue: number | null;
  summaryTitle: string;
  summaryDescription: string | null;
  payloadJson: Record<string, unknown>;
  requesterName: string;
  requesterRef: string | null;
  requestedAt: string;
  decidedAt: string | null;
  executedAt: string | null;
  executionResultJson: Record<string, unknown> | null;
  executionError: string | null;
  version: number;
  steps: ApprovalStepLogDto[];
}

export interface ApprovalOverviewDto {
  pendingCount: number;
  executedCount: number;
  rejectedCount: number;
  cancelledCount: number;
  activeRulesCount: number;
  totalRulesCount: number;
  pendingByDocType: Record<ApprovalDocumentType, number>;
}

export const APPROVAL_DOCUMENT_TYPE_LABELS: Record<ApprovalDocumentType, string> = {
  INVENTORY_REVERSAL: 'ابطال سند قطعی انبار',
  COUNT_ADJUSTMENT: 'تعدیل مغایرت انبارگردانی',
  PURCHASE_REQUISITION: 'تایید درخواست خرید (PR)',
  PO_APPROVAL: 'صدور سفارش خرید (PO)',
  MO_SCRAP_OVER_NORM: 'ثبت ضایعات بیش از نرم مجاز MO',
};

export const APPROVAL_STATUS_LABELS: Record<ApprovalRequestStatus, string> = {
  PENDING: 'منتظر تایید',
  APPROVED: 'تایید شده (در انتظار اجرا)',
  REJECTED: 'رد شده',
  EXECUTED: 'تایید و اجرا شده',
  CANCELLED: 'لغو شده',
};

export const APPROVAL_STEP_DECISION_LABELS: Record<ApprovalStepDecision, string> = {
  PENDING: 'در انتظار تصمیم',
  APPROVED: 'تایید شده',
  REJECTED: 'رد شده',
};
