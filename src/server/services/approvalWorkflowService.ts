import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getPrismaClient } from '../db/prisma';
import type {
  ApprovalDocumentType,
  ApprovalOverviewDto,
  ApprovalRequestDto,
  ApprovalRequestStatus,
  ApprovalRuleDto,
  ApprovalStepDecision,
  ApprovalStepRoleConfig,
} from '../../types/approvalWorkflow';

export class ApprovalWorkflowError extends Error {
  statusCode: number;
  code: string;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'ApprovalWorkflowError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

let testPrismaOverride: any = null;

export function __setApprovalPrismaForTests(client: any): void {
  testPrismaOverride = client;
}

function getDb(): any {
  return testPrismaOverride || getPrismaClient();
}

const VALID_DOC_TYPES: ReadonlySet<string> = new Set([
  'INVENTORY_REVERSAL',
  'COUNT_ADJUSTMENT',
  'PURCHASE_REQUISITION',
  'PO_APPROVAL',
  'MO_SCRAP_OVER_NORM',
]);

const VALID_REQUEST_STATUSES: ReadonlySet<string> = new Set([
  'PENDING',
  'APPROVED',
  'REJECTED',
  'EXECUTED',
  'CANCELLED',
]);

const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const toIso = (v: unknown): string => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? new Date().toISOString() : v.toISOString();
  if (typeof v === 'string' && v.trim()) return v;
  return new Date().toISOString();
};

const toIsoOrNull = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  return toIso(v);
};

function normalizeStepRoles(
  requiredSteps: number,
  rawRoles: unknown,
): ApprovalStepRoleConfig[] {
  const safeCount = Math.min(Math.max(Math.round(Number(requiredSteps) || 1), 1), 5);
  const parsedList: ApprovalStepRoleConfig[] = [];
  if (Array.isArray(rawRoles)) {
    for (const item of rawRoles) {
      if (item && typeof item === 'object') {
        const rec = item as Record<string, unknown>;
        const label = String(rec.roleLabel || '').trim();
        const stepNum = Math.round(Number(rec.stepNumber || parsedList.length + 1));
        if (label) {
          parsedList.push({ stepNumber: stepNum, roleLabel: label });
        }
      } else if (typeof item === 'string' && item.trim()) {
        parsedList.push({ stepNumber: parsedList.length + 1, roleLabel: item.trim() });
      }
    }
  }
  const defaults = ['سرپرست واحد', 'مدیر تولید / تدارکات', 'مدیر کارخانه', 'مدیر مالی', 'مدیرعامل'];
  const result: ApprovalStepRoleConfig[] = [];
  for (let i = 1; i <= safeCount; i += 1) {
    const found = parsedList.find(r => r.stepNumber === i);
    result.push({
      stepNumber: i,
      roleLabel: found?.roleLabel || defaults[i - 1] || `تاییدکننده مرحله ${i}`,
    });
  }
  return result;
}

export const ApprovalStepRoleSchema = z.object({
  stepNumber: z.number().int().min(1).max(5),
  roleLabel: z.string().trim().min(2, 'عنوان نقش تاییدکننده حداقل ۲ کاراکتر است.').max(120),
});

export const UpsertApprovalRuleSchema = z.object({
  id: z.string().trim().optional(),
  code: z
    .string()
    .trim()
    .min(2, 'کد قانون تایید الزامی است.')
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/, 'کد قانون فقط می‌تواند شامل حروف انگلیسی، اعداد، خط تیره و زیرخط باشد.'),
  documentType: z.enum([
    'INVENTORY_REVERSAL',
    'COUNT_ADJUSTMENT',
    'PURCHASE_REQUISITION',
    'PO_APPROVAL',
    'MO_SCRAP_OVER_NORM',
  ]),
  name: z.string().trim().min(3, 'نام قانون حداقل ۳ کاراکتر است.').max(160),
  description: z.string().trim().max(400).optional().nullable(),
  isActive: z.boolean().optional().default(true),
  priority: z.number().int().min(1).max(1000).optional().default(100),
  minAmountToman: z.number().min(0).optional().nullable(),
  minScrapPercent: z.number().min(0).max(100).optional().nullable(),
  minAbsVarianceQty: z.number().min(0).optional().nullable(),
  alwaysRequire: z.boolean().optional().default(false),
  requiredSteps: z.number().int().min(1).max(5).optional().default(1),
  stepRoles: z.array(ApprovalStepRoleSchema).optional().default([]),
  updatedByName: z.string().trim().max(120).optional(),
});

export const DecideApprovalStepSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reason: z.string().trim().max(600).optional().default(''),
  actorName: z.string().trim().min(1, 'نام اقدام‌کننده برای ثبت تاریخچه الزامی است.').max(120),
  actorRef: z.string().trim().max(120).optional(),
  actorRoleLabel: z.string().trim().max(120).optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

function mapRule(row: any): ApprovalRuleDto {
  const requiredSteps = Math.min(Math.max(Number(row.requiredSteps || 1), 1), 5);
  return {
    id: String(row.id),
    code: String(row.code),
    documentType: row.documentType as ApprovalDocumentType,
    name: String(row.name),
    description: row.description ? String(row.description) : null,
    isActive: Boolean(row.isActive),
    priority: Number(row.priority ?? 100),
    minAmountToman: numOrNull(row.minAmountToman),
    minScrapPercent: numOrNull(row.minScrapPercent),
    minAbsVarianceQty: numOrNull(row.minAbsVarianceQty),
    alwaysRequire: Boolean(row.alwaysRequire),
    requiredSteps,
    stepRoles: normalizeStepRoles(requiredSteps, row.stepRolesJson),
    updatedByName: row.updatedByName ? String(row.updatedByName) : null,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function mapRequest(row: any): ApprovalRequestDto {
  const steps = Array.isArray(row.steps)
    ? [...row.steps]
        .sort((a: any, b: any) => Number(a.stepNumber) - Number(b.stepNumber))
        .map((s: any) => ({
          id: String(s.id),
          requestId: String(s.requestId),
          stepNumber: Number(s.stepNumber),
          approverRoleLabel: String(s.approverRoleLabel),
          approverName: s.approverName ? String(s.approverName) : null,
          approverRef: s.approverRef ? String(s.approverRef) : null,
          decision: s.decision as ApprovalStepDecision,
          reason: s.reason ? String(s.reason) : null,
          decidedAt: toIsoOrNull(s.decidedAt),
        }))
    : [];

  return {
    id: String(row.id),
    requestNumber: String(row.requestNumber),
    ruleId: row.ruleId ? String(row.ruleId) : null,
    ruleName: row.rule?.name ? String(row.rule.name) : null,
    ruleCode: row.rule?.code ? String(row.rule.code) : null,
    documentType: row.documentType as ApprovalDocumentType,
    targetEntityName: String(row.targetEntityName),
    targetEntityId: String(row.targetEntityId),
    targetDocumentNumber: row.targetDocumentNumber ? String(row.targetDocumentNumber) : null,
    status: row.status as ApprovalRequestStatus,
    currentStep: Number(row.currentStep ?? 1),
    totalSteps: Number(row.totalSteps ?? 1),
    thresholdMetricLabel: row.thresholdMetricLabel ? String(row.thresholdMetricLabel) : null,
    thresholdMetricValue: numOrNull(row.thresholdMetricValue),
    ruleThresholdValue: numOrNull(row.ruleThresholdValue),
    summaryTitle: String(row.summaryTitle),
    summaryDescription: row.summaryDescription ? String(row.summaryDescription) : null,
    payloadJson:
      row.payloadJson && typeof row.payloadJson === 'object' && !Array.isArray(row.payloadJson)
        ? (row.payloadJson as Record<string, unknown>)
        : {},
    requesterName: String(row.requesterName),
    requesterRef: row.requesterRef ? String(row.requesterRef) : null,
    requestedAt: toIso(row.requestedAt),
    decidedAt: toIsoOrNull(row.decidedAt),
    executedAt: toIsoOrNull(row.executedAt),
    executionResultJson:
      row.executionResultJson && typeof row.executionResultJson === 'object' && !Array.isArray(row.executionResultJson)
        ? (row.executionResultJson as Record<string, unknown>)
        : null,
    executionError: row.executionError ? String(row.executionError) : null,
    version: Number(row.version ?? 1),
    steps,
  };
}

export type ApprovalExecutorFn = (args: {
  request: ApprovalRequestDto;
  actorName: string;
  actorRef?: string;
  reason?: string;
}) => Promise<Record<string, unknown>>;

const executorRegistry = new Map<ApprovalDocumentType, ApprovalExecutorFn>();

export function registerApprovalExecutor(
  documentType: ApprovalDocumentType,
  executor: ApprovalExecutorFn,
): void {
  executorRegistry.set(documentType, executor);
}

export function clearApprovalExecutorsForTests(): void {
  executorRegistry.clear();
}

async function allocateApprovalNumberInTx(tx: any, now: Date): Promise<string> {
  const year = now.getFullYear();
  const code = `APR-${year}`;
  if (typeof tx.documentSequence?.upsert === 'function') {
    const seq = await tx.documentSequence.upsert({
      where: { code },
      update: { currentValue: { increment: 1 } },
      create: {
        code,
        prefix: 'APR',
        year,
        currentValue: 1,
        step: 1,
        padding: 4,
      },
    });
    const padLen = Number(seq?.padding ?? 4);
    const val = Number(seq?.currentValue ?? 1);
    return `APR-${year}-${String(val).padStart(padLen, '0')}`;
  }
  return `APR-${year}-${Date.now().toString().slice(-5)}-${randomUUID().slice(0, 4).toUpperCase()}`;
}

export interface ApprovalEvaluationInput {
  documentType: ApprovalDocumentType;
  amountToman?: number | null;
  scrapPercent?: number | null;
  absVarianceQty?: number | null;
}

export interface ApprovalEvaluationMatch {
  rule: ApprovalRuleDto;
  thresholdMetricLabel: string;
  thresholdMetricValue: number;
  ruleThresholdValue: number;
}

/**
 * Evaluates active ApprovalRule rows ordered by priority ASC.
 * Returns the first matching rule if a threshold is crossed (or alwaysRequire=true),
 * otherwise returns null so standard operations proceed without delay.
 */
export async function evaluateApprovalRuleInTx(
  tx: any,
  input: ApprovalEvaluationInput,
): Promise<ApprovalEvaluationMatch | null> {
  if (typeof tx?.approvalRule?.findMany !== 'function') {
    return null;
  }
  const rules: any[] = await tx.approvalRule.findMany({
    where: {
      documentType: input.documentType,
      isActive: true,
    },
    orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
  });

  if (!Array.isArray(rules) || rules.length === 0) {
    return null;
  }

  for (const raw of rules) {
    const rule = mapRule(raw);
    if (rule.alwaysRequire) {
      return {
        rule,
        thresholdMetricLabel: 'الزام تایید همه موارد',
        thresholdMetricValue: 1,
        ruleThresholdValue: 1,
      };
    }

    if (
      rule.minAmountToman !== null &&
      input.amountToman !== undefined &&
      input.amountToman !== null &&
      Number(input.amountToman) >= rule.minAmountToman
    ) {
      return {
        rule,
        thresholdMetricLabel: 'مبلغ سند (تومان)',
        thresholdMetricValue: Number(input.amountToman),
        ruleThresholdValue: rule.minAmountToman,
      };
    }

    if (
      rule.minScrapPercent !== null &&
      input.scrapPercent !== undefined &&
      input.scrapPercent !== null &&
      Number(input.scrapPercent) >= rule.minScrapPercent
    ) {
      return {
        rule,
        thresholdMetricLabel: 'درصد ضایعات (%)',
        thresholdMetricValue: Number(input.scrapPercent),
        ruleThresholdValue: rule.minScrapPercent,
      };
    }

    if (
      rule.minAbsVarianceQty !== null &&
      input.absVarianceQty !== undefined &&
      input.absVarianceQty !== null &&
      Math.abs(Number(input.absVarianceQty)) >= rule.minAbsVarianceQty
    ) {
      return {
        rule,
        thresholdMetricLabel: 'قدر مطلق مغایرت تعداد',
        thresholdMetricValue: Math.abs(Number(input.absVarianceQty)),
        ruleThresholdValue: rule.minAbsVarianceQty,
      };
    }
  }

  return null;
}

export async function checkApprovalRequired(
  input: ApprovalEvaluationInput,
): Promise<ApprovalEvaluationMatch | null> {
  const prisma = getDb();
  return evaluateApprovalRuleInTx(prisma, input);
}

export interface CreateApprovalRequestInput {
  ruleMatch: ApprovalEvaluationMatch;
  documentType: ApprovalDocumentType;
  targetEntityName: string;
  targetEntityId: string;
  targetDocumentNumber?: string | null;
  summaryTitle: string;
  summaryDescription?: string | null;
  payloadJson: Record<string, unknown>;
  requesterName: string;
  requesterRef?: string | null;
}

export async function createApprovalRequestInTx(
  tx: any,
  input: CreateApprovalRequestInput,
): Promise<ApprovalRequestDto> {
  const now = new Date();
  const requestNumber = await allocateApprovalNumberInTx(tx, now);
  const stepRoles = normalizeStepRoles(
    input.ruleMatch.rule.requiredSteps,
    input.ruleMatch.rule.stepRoles,
  );

  const created = await tx.approvalRequest.create({
    data: {
      requestNumber,
      ruleId: input.ruleMatch.rule.id,
      documentType: input.documentType,
      targetEntityName: input.targetEntityName,
      targetEntityId: input.targetEntityId,
      targetDocumentNumber: input.targetDocumentNumber || null,
      status: 'PENDING',
      currentStep: 1,
      totalSteps: stepRoles.length,
      thresholdMetricLabel: input.ruleMatch.thresholdMetricLabel,
      thresholdMetricValue: input.ruleMatch.thresholdMetricValue,
      ruleThresholdValue: input.ruleMatch.ruleThresholdValue,
      summaryTitle: input.summaryTitle,
      summaryDescription: input.summaryDescription || null,
      payloadJson: input.payloadJson,
      requesterName: input.requesterName || 'کاربر سیستم',
      requesterRef: input.requesterRef || null,
      requestedAt: now,
      version: 1,
      steps: {
        create: stepRoles.map(sr => ({
          stepNumber: sr.stepNumber,
          approverRoleLabel: sr.roleLabel,
          decision: 'PENDING',
        })),
      },
    },
    include: {
      rule: true,
      steps: { orderBy: { stepNumber: 'asc' } },
    },
  });

  if (typeof tx.auditLog?.create === 'function') {
    await tx.auditLog.create({
      data: {
        action: 'APPROVAL_REQUEST_CREATED',
        entityName: 'ApprovalRequest',
        entityId: created.id,
        newValues: {
          requestNumber,
          documentType: input.documentType,
          targetEntityName: input.targetEntityName,
          targetEntityId: input.targetEntityId,
          targetDocumentNumber: input.targetDocumentNumber || null,
          requesterName: input.requesterName,
          ruleCode: input.ruleMatch.rule.code,
          totalSteps: stepRoles.length,
        },
      },
    });
  }

  return mapRequest(created);
}

export async function createApprovalRequest(
  input: CreateApprovalRequestInput,
): Promise<ApprovalRequestDto> {
  const prisma = getDb();
  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction((tx: any) => createApprovalRequestInTx(tx, input), {
      isolationLevel: 'Serializable',
      maxWait: 10000,
      timeout: 20000,
    });
  }
  return createApprovalRequestInTx(prisma, input);
}

export async function listApprovalRules(filter?: {
  documentType?: string;
  onlyActive?: boolean;
}): Promise<ApprovalRuleDto[]> {
  const prisma = getDb();
  if (typeof prisma?.approvalRule?.findMany !== 'function') {
    return [];
  }
  const where: Record<string, unknown> = {};
  if (filter?.documentType && VALID_DOC_TYPES.has(filter.documentType)) {
    where.documentType = filter.documentType;
  }
  if (filter?.onlyActive) {
    where.isActive = true;
  }
  const rows = await prisma.approvalRule.findMany({
    where,
    orderBy: [{ documentType: 'asc' }, { priority: 'asc' }, { createdAt: 'asc' }],
  });
  return (rows || []).map(mapRule);
}

export async function upsertApprovalRule(rawInput: unknown): Promise<ApprovalRuleDto> {
  const parsed = UpsertApprovalRuleSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ApprovalWorkflowError(
      'APPROVAL_RULE_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات قانون تایید نامعتبر است.',
    );
  }
  const data = parsed.data;
  const prisma = getDb();
  const normalizedRoles = normalizeStepRoles(data.requiredSteps, data.stepRoles);

  const payloadData = {
    code: data.code,
    documentType: data.documentType,
    name: data.name,
    description: data.description || null,
    isActive: data.isActive ?? true,
    priority: data.priority ?? 100,
    minAmountToman: data.minAmountToman ?? null,
    minScrapPercent: data.minScrapPercent ?? null,
    minAbsVarianceQty: data.minAbsVarianceQty ?? null,
    alwaysRequire: data.alwaysRequire ?? false,
    requiredSteps: normalizedRoles.length,
    stepRolesJson: normalizedRoles,
    updatedByName: data.updatedByName || 'مدیر سیستم',
  };

  if (data.id) {
    const updated = await prisma.approvalRule.update({
      where: { id: data.id },
      data: payloadData,
    });
    return mapRule(updated);
  }

  const existingByCode = await prisma.approvalRule.findUnique({ where: { code: data.code } });
  if (existingByCode) {
    const updated = await prisma.approvalRule.update({
      where: { id: existingByCode.id },
      data: payloadData,
    });
    return mapRule(updated);
  }

  const created = await prisma.approvalRule.create({ data: payloadData });
  return mapRule(created);
}

export async function toggleApprovalRule(id: string, isActive: boolean, actorName?: string): Promise<ApprovalRuleDto> {
  const prisma = getDb();
  const existing = await prisma.approvalRule.findUnique({ where: { id } });
  if (!existing) {
    throw new ApprovalWorkflowError('APPROVAL_RULE_NOT_FOUND', 404, 'قانون تایید مورد نظر یافت نشد.');
  }
  const updated = await prisma.approvalRule.update({
    where: { id },
    data: {
      isActive: Boolean(isActive),
      updatedByName: actorName || 'مدیر سیستم',
    },
  });
  return mapRule(updated);
}

export async function listApprovalRequests(filter?: {
  status?: string;
  documentType?: string;
  search?: string;
  limit?: number;
}): Promise<ApprovalRequestDto[]> {
  const prisma = getDb();
  if (typeof prisma?.approvalRequest?.findMany !== 'function') {
    return [];
  }
  const where: Record<string, unknown> = {};
  if (filter?.status && VALID_REQUEST_STATUSES.has(filter.status)) {
    where.status = filter.status;
  }
  if (filter?.documentType && VALID_DOC_TYPES.has(filter.documentType)) {
    where.documentType = filter.documentType;
  }
  const take = Math.min(Math.max(Number(filter?.limit || 100), 1), 250);
  const rows = await prisma.approvalRequest.findMany({
    where,
    include: {
      rule: true,
      steps: { orderBy: { stepNumber: 'asc' } },
    },
    orderBy: [{ requestedAt: 'desc' }],
    take,
  });

  let mapped: ApprovalRequestDto[] = (rows || []).map(mapRequest);
  const q = String(filter?.search || '').trim().toLowerCase();
  if (q) {
    mapped = mapped.filter(
      (r: ApprovalRequestDto) =>
        r.requestNumber.toLowerCase().includes(q) ||
        r.summaryTitle.toLowerCase().includes(q) ||
        (r.targetDocumentNumber && r.targetDocumentNumber.toLowerCase().includes(q)) ||
        r.requesterName.toLowerCase().includes(q),
    );
  }
  return mapped;
}

export async function getApprovalRequestById(id: string): Promise<ApprovalRequestDto> {
  const prisma = getDb();
  const row = await prisma.approvalRequest.findFirst({
    where: { OR: [{ id }, { requestNumber: id }] },
    include: {
      rule: true,
      steps: { orderBy: { stepNumber: 'asc' } },
    },
  });
  if (!row) {
    throw new ApprovalWorkflowError('APPROVAL_REQUEST_NOT_FOUND', 404, 'درخواست تایید یافت نشد.');
  }
  return mapRequest(row);
}

export async function getApprovalOverview(): Promise<ApprovalOverviewDto> {
  const prisma = getDb();
  const pendingByDocType: Record<ApprovalDocumentType, number> = {
    INVENTORY_REVERSAL: 0,
    COUNT_ADJUSTMENT: 0,
    PURCHASE_REQUISITION: 0,
    PO_APPROVAL: 0,
    MO_SCRAP_OVER_NORM: 0,
  };

  if (
    typeof prisma?.approvalRequest?.findMany !== 'function' ||
    typeof prisma?.approvalRule?.findMany !== 'function'
  ) {
    return {
      pendingCount: 0,
      executedCount: 0,
      rejectedCount: 0,
      cancelledCount: 0,
      activeRulesCount: 0,
      totalRulesCount: 0,
      pendingByDocType,
    };
  }

  const [requests, rules] = await Promise.all([
    prisma.approvalRequest.findMany({
      select: { status: true, documentType: true },
    }),
    prisma.approvalRule.findMany({
      select: { isActive: true },
    }),
  ]);

  let pendingCount = 0;
  let executedCount = 0;
  let rejectedCount = 0;
  let cancelledCount = 0;

  for (const r of requests || []) {
    if (r.status === 'PENDING') {
      pendingCount += 1;
      if (VALID_DOC_TYPES.has(r.documentType)) {
        pendingByDocType[r.documentType as ApprovalDocumentType] += 1;
      }
    } else if (r.status === 'EXECUTED' || r.status === 'APPROVED') {
      executedCount += 1;
    } else if (r.status === 'REJECTED') {
      rejectedCount += 1;
    } else if (r.status === 'CANCELLED') {
      cancelledCount += 1;
    }
  }

  const totalRulesCount = (rules || []).length;
  const activeRulesCount = (rules || []).filter((r: any) => Boolean(r.isActive)).length;

  return {
    pendingCount,
    executedCount,
    rejectedCount,
    cancelledCount,
    activeRulesCount,
    totalRulesCount,
    pendingByDocType,
  };
}

/**
 * Decides the current pending step of an ApprovalRequest.
 * - On REJECTED: requires non-empty reason, marks step & request REJECTED (never executes action).
 * - On APPROVED (intermediate step): advances currentStep and leaves status PENDING.
 * - On APPROVED (final step): transitions status to APPROVED atomically (with optimistic version CAS),
 *   then runs the registered executor for the documentType and marks status EXECUTED (preventing double execution).
 */
export async function decideApprovalStep(
  requestId: string,
  rawInput: unknown,
): Promise<{
  request: ApprovalRequestDto;
  executed: boolean;
  executionResult: Record<string, unknown> | null;
}> {
  const parsed = DecideApprovalStepSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new ApprovalWorkflowError(
      'APPROVAL_DECISION_INVALID',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات تصمیم تایید نامعتبر است.',
    );
  }
  const data = parsed.data;
  if (data.decision === 'REJECTED' && !data.reason.trim()) {
    throw new ApprovalWorkflowError(
      'APPROVAL_REJECT_REASON_REQUIRED',
      400,
      'برای رد کردن درخواست، ثبت دلیل الزامی است.',
    );
  }

  const prisma = getDb();
  const now = new Date();

  const txOutcome = await (async () => {
    const run = async (tx: any) => {
      const existing = await tx.approvalRequest.findFirst({
        where: { OR: [{ id: requestId }, { requestNumber: requestId }] },
        include: {
          rule: true,
          steps: { orderBy: { stepNumber: 'asc' } },
        },
      });
      if (!existing) {
        throw new ApprovalWorkflowError('APPROVAL_REQUEST_NOT_FOUND', 404, 'درخواست تایید یافت نشد.');
      }
      if (existing.status === 'EXECUTED') {
        throw new ApprovalWorkflowError(
          'APPROVAL_ALREADY_EXECUTED',
          409,
          'این درخواست قبلاً تایید و به‌صورت قطعی اجرا شده است.',
        );
      }
      if (existing.status !== 'PENDING') {
        throw new ApprovalWorkflowError(
          'APPROVAL_NOT_PENDING',
          409,
          `این درخواست در وضعیت «${existing.status}» قرار دارد و قابل تصمیم‌گیری نیست.`,
        );
      }
      if (data.expectedVersion != null && Number(existing.version) !== data.expectedVersion) {
        throw new ApprovalWorkflowError(
          'APPROVAL_VERSION_CONFLICT',
          409,
          'وضعیت این درخواست هم‌زمان تغییر کرده است؛ لطفاً لیست را تازه‌سازی کنید.',
        );
      }

      const currentStepNum = Number(existing.currentStep || 1);
      const totalSteps = Number(existing.totalSteps || 1);
      const stepRow = (existing.steps || []).find((s: any) => Number(s.stepNumber) === currentStepNum);
      if (!stepRow) {
        throw new ApprovalWorkflowError(
          'APPROVAL_STEP_NOT_FOUND',
          500,
          `گام ${currentStepNum} برای این درخواست یافت نشد.`,
        );
      }

      await tx.approvalStepLog.update({
        where: { id: stepRow.id },
        data: {
          decision: data.decision,
          approverName: data.actorName,
          approverRef: data.actorRef || null,
          approverRoleLabel: data.actorRoleLabel || stepRow.approverRoleLabel,
          reason: data.reason.trim() || null,
          decidedAt: now,
        },
      });

      let nextStatus: ApprovalRequestStatus = 'PENDING';
      let nextStep = currentStepNum;
      let shouldExecute = false;

      if (data.decision === 'REJECTED') {
        nextStatus = 'REJECTED';
      } else if (currentStepNum >= totalSteps) {
        nextStatus = 'APPROVED';
        shouldExecute = true;
      } else {
        nextStatus = 'PENDING';
        nextStep = currentStepNum + 1;
      }

      const casRes = await tx.approvalRequest.updateMany({
        where: { id: existing.id, version: existing.version, status: 'PENDING' },
        data: {
          status: nextStatus,
          currentStep: nextStep,
          ...(nextStatus !== 'PENDING' ? { decidedAt: now } : {}),
          version: { increment: 1 },
        },
      });
      if (casRes.count !== 1) {
        throw new ApprovalWorkflowError(
          'APPROVAL_CONCURRENT_DECISION',
          409,
          'درخواست هم‌زمان توسط کاربر دیگری بررسی شده است.',
        );
      }

      if (typeof tx.auditLog?.create === 'function') {
        await tx.auditLog.create({
          data: {
            action: `APPROVAL_STEP_${data.decision}`,
            entityName: 'ApprovalRequest',
            entityId: existing.id,
            newValues: {
              requestNumber: existing.requestNumber,
              stepNumber: currentStepNum,
              totalSteps,
              decision: data.decision,
              approverName: data.actorName,
              reason: data.reason.trim() || null,
              nextStatus,
            },
          },
        });
      }

      const hydrated = await tx.approvalRequest.findUnique({
        where: { id: existing.id },
        include: {
          rule: true,
          steps: { orderBy: { stepNumber: 'asc' } },
        },
      });

      return { request: mapRequest(hydrated), shouldExecute };
    };

    if (typeof prisma.$transaction === 'function') {
      return prisma.$transaction(run, {
        isolationLevel: 'Serializable',
        maxWait: 10000,
        timeout: 25000,
      });
    }
    return run(prisma);
  })();

  if (!txOutcome.shouldExecute) {
    return {
      request: txOutcome.request,
      executed: false,
      executionResult: null,
    };
  }

  const executor = executorRegistry.get(txOutcome.request.documentType);
  if (!executor) {
    const errMsg = `اجراکننده خودکار برای نوع سند «${txOutcome.request.documentType}» ثبت نشده است.`;
    await prisma.approvalRequest.update({
      where: { id: txOutcome.request.id },
      data: { executionError: errMsg },
    });
    throw new ApprovalWorkflowError('APPROVAL_EXECUTOR_MISSING', 500, errMsg);
  }

  try {
    const executionResult = await executor({
      request: txOutcome.request,
      actorName: data.actorName,
      actorRef: data.actorRef,
      reason: data.reason.trim() || undefined,
    });

    const executedRow = await prisma.approvalRequest.update({
      where: { id: txOutcome.request.id },
      data: {
        status: 'EXECUTED',
        executedAt: new Date(),
        executionResultJson: executionResult || { ok: true },
        executionError: null,
        version: { increment: 1 },
      },
      include: {
        rule: true,
        steps: { orderBy: { stepNumber: 'asc' } },
      },
    });

    if (typeof prisma.auditLog?.create === 'function') {
      await prisma.auditLog.create({
        data: {
          action: 'APPROVAL_REQUEST_EXECUTED',
          entityName: 'ApprovalRequest',
          entityId: executedRow.id,
          newValues: {
            requestNumber: executedRow.requestNumber,
            documentType: executedRow.documentType,
            executedBy: data.actorName,
            executionResult,
          },
        },
      });
    }

    return {
      request: mapRequest(executedRow),
      executed: true,
      executionResult: executionResult || { ok: true },
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await prisma.approvalRequest.update({
      where: { id: txOutcome.request.id },
      data: {
        executionError: errMsg,
      },
    });
    throw new ApprovalWorkflowError(
      'APPROVAL_EXECUTION_FAILED',
      err && typeof err === 'object' && 'statusCode' in err ? Number((err as any).statusCode || 500) : 500,
      `تایید ثبت شد اما اجرای اتمیک سند ناموفق بود: ${errMsg}`,
    );
  }
}

export async function cancelApprovalRequest(
  requestId: string,
  actorName: string,
  reason?: string,
): Promise<ApprovalRequestDto> {
  const prisma = getDb();
  const existing = await prisma.approvalRequest.findFirst({
    where: { OR: [{ id: requestId }, { requestNumber: requestId }] },
  });
  if (!existing) {
    throw new ApprovalWorkflowError('APPROVAL_REQUEST_NOT_FOUND', 404, 'درخواست تایید یافت نشد.');
  }
  if (existing.status !== 'PENDING') {
    throw new ApprovalWorkflowError(
      'APPROVAL_CANNOT_CANCEL',
      409,
      'تنها درخواست‌های در وضعیت منتظر تایید قابل لغو هستند.',
    );
  }
  const updated = await prisma.approvalRequest.update({
    where: { id: existing.id },
    data: {
      status: 'CANCELLED',
      decidedAt: new Date(),
      executionError: reason?.trim() ? `لغو توسط ${actorName}: ${reason.trim()}` : `لغو توسط ${actorName}`,
      version: { increment: 1 },
    },
    include: {
      rule: true,
      steps: { orderBy: { stepNumber: 'asc' } },
    },
  });
  return mapRequest(updated);
}
