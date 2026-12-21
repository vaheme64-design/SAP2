import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getPrismaClient } from '../db/prisma';
import {
  DEFAULT_PPAP_18_ELEMENTS,
  type EightDFiveWhyItem,
  type EightDStatusType,
  type EightDTeamMember,
  type PartQualityEngineeringDossierDto,
  type PfmeaRiskItem,
  type PpapDocumentChecklistItem,
  type PpapStatusType,
  type QualityEightDReportDto,
} from '../../types/qualityIatf';

export class QualityIatfError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'QualityIatfError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

let testPrismaOverride: any = null;

export function __setQualityIatfPrismaForTests(client: any | null): void {
  testPrismaOverride = client;
}

function getDb(): any {
  return testPrismaOverride || getPrismaClient();
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(String(val));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function computeEightDCompleteness(row: any): number {
  let filled = 0;
  const team = Array.isArray(row.d1TeamJson) ? row.d1TeamJson : [];
  if (team.length > 0) filled += 1;
  if (String(row.d2ProblemDescription || '').trim()) filled += 1;
  if (String(row.d3ContainmentAction || '').trim()) filled += 1;
  const whys = Array.isArray(row.d4FiveWhysJson) ? row.d4FiveWhysJson : [];
  if (String(row.d4RootCauseAnalysis || '').trim() || whys.some((w: any) => String(w?.answer || '').trim())) filled += 1;
  if (String(row.d5PermanentCorrectiveAction || '').trim()) filled += 1;
  if (String(row.d6ImplementationValidation || '').trim()) filled += 1;
  if (String(row.d7PreventiveStandardization || '').trim()) filled += 1;
  if (String(row.d8TeamRecognitionClosure || '').trim()) filled += 1;
  return Math.round((filled / 8) * 100);
}

function mapEightD(row: any): QualityEightDReportDto {
  const d1Team: EightDTeamMember[] = Array.isArray(row.d1TeamJson)
    ? row.d1TeamJson.map((m: any) => ({
        name: String(m?.name || ''),
        role: String(m?.role || ''),
        department: String(m?.department || ''),
      }))
    : [];
  const d4FiveWhys: EightDFiveWhyItem[] = Array.isArray(row.d4FiveWhysJson)
    ? row.d4FiveWhysJson.map((w: any, idx: number) => ({
        step: Number(w?.step || idx + 1),
        question: String(w?.question || ''),
        answer: String(w?.answer || ''),
      }))
    : [];

  return {
    id: String(row.id),
    reportNumber: String(row.reportNumber),
    nonconformanceId: String(row.nonconformanceId),
    ncrNumber: String(row.ncrNumber || row.nonconformance?.ncrNumber || ''),
    partCode: row.nonconformance?.partCode ? String(row.nonconformance.partCode) : undefined,
    partName: row.nonconformance?.partName ? String(row.nonconformance.partName) : undefined,
    defectLabelFa: row.nonconformance?.defectLabelFa ? String(row.nonconformance.defectLabelFa) : undefined,
    severity: row.nonconformance?.severity ? String(row.nonconformance.severity) : undefined,
    status: String(row.status || 'OPEN') as EightDStatusType,
    title: String(row.title),
    d1Team,
    d2ProblemDescription: String(row.d2ProblemDescription || ''),
    d3ContainmentAction: String(row.d3ContainmentAction || ''),
    d4RootCauseAnalysis: String(row.d4RootCauseAnalysis || ''),
    d4FiveWhys,
    d5PermanentCorrectiveAction: String(row.d5PermanentCorrectiveAction || ''),
    d6ImplementationValidation: String(row.d6ImplementationValidation || ''),
    d7PreventiveStandardization: String(row.d7PreventiveStandardization || ''),
    d8TeamRecognitionClosure: String(row.d8TeamRecognitionClosure || ''),
    completenessPercent: computeEightDCompleteness(row),
    targetCloseDate: toIsoOrNull(row.targetCloseDate),
    closedAt: toIsoOrNull(row.closedAt),
    createdBy: String(row.createdBy || ''),
    updatedBy: row.updatedBy ? String(row.updatedBy) : null,
    createdAt: toIsoOrNull(row.createdAt) || new Date().toISOString(),
    updatedAt: toIsoOrNull(row.updatedAt) || new Date().toISOString(),
  };
}

export const CreateEightDSchema = z.object({
  nonconformanceId: z.string().trim().min(1, 'انتخاب گزارش عدم انطباق (NCR) الزامی است.'),
  title: z.string().trim().min(2).max(200).optional(),
  targetCloseDate: z.string().trim().optional().nullable(),
  createdBy: z.string().trim().min(1).max(120).optional().default('مهندس تضمین کیفیت'),
});

export const UpdateEightDSchema = z.object({
  title: z.string().trim().min(2).max(200).optional(),
  status: z.enum(['OPEN', 'IN_PROGRESS', 'VERIFIED', 'CLOSED']).optional(),
  d1Team: z
    .array(
      z.object({
        name: z.string().trim().max(120),
        role: z.string().trim().max(120),
        department: z.string().trim().max(120),
      }),
    )
    .optional(),
  d2ProblemDescription: z.string().max(4000).optional(),
  d3ContainmentAction: z.string().max(4000).optional(),
  d4RootCauseAnalysis: z.string().max(4000).optional(),
  d4FiveWhys: z
    .array(
      z.object({
        step: z.number().int().min(1).max(10),
        question: z.string().max(500),
        answer: z.string().max(1000),
      }),
    )
    .optional(),
  d5PermanentCorrectiveAction: z.string().max(4000).optional(),
  d6ImplementationValidation: z.string().max(4000).optional(),
  d7PreventiveStandardization: z.string().max(4000).optional(),
  d8TeamRecognitionClosure: z.string().max(4000).optional(),
  targetCloseDate: z.string().trim().optional().nullable(),
  updatedBy: z.string().trim().max(120).optional().default('مهندس تضمین کیفیت'),
});

export async function listEightDReports(status?: string): Promise<QualityEightDReportDto[]> {
  const prisma = getDb();
  if (typeof prisma?.qualityEightDReport?.findMany !== 'function') return [];
  const rows = await prisma.qualityEightDReport.findMany({
    where: status && status !== 'ALL' ? { status } : undefined,
    include: { nonconformance: true },
    orderBy: { createdAt: 'desc' },
  });
  return (rows || []).map(mapEightD);
}

export async function createEightDReport(
  rawInput: z.input<typeof CreateEightDSchema>,
): Promise<QualityEightDReportDto> {
  const parsed = CreateEightDSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new QualityIatfError('EIGHT_D_VALIDATION_ERROR', 422, parsed.error.issues[0]?.message || 'اطلاعات گزارش 8D نامعتبر است.');
  }
  const input = parsed.data;
  const prisma = getDb();

  const ncr = await prisma.qualityNonconformance.findFirst({
    where: { OR: [{ id: input.nonconformanceId }, { ncrNumber: input.nonconformanceId }] },
  });
  if (!ncr) {
    throw new QualityIatfError('NCR_NOT_FOUND', 404, 'گزارش عدم انطباق (NCR) انتخاب‌شده یافت نشد.');
  }

  const reportNumber = `8D-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
  const created = await prisma.qualityEightDReport.create({
    data: {
      reportNumber,
      nonconformanceId: ncr.id,
      ncrNumber: ncr.ncrNumber,
      status: 'OPEN',
      title: input.title || `گزارش اقدام اصلاحی 8D — ${ncr.title}`,
      d1TeamJson: [],
      d2ProblemDescription: ncr.description || '',
      d3ContainmentAction: ncr.containmentAction || '',
      d4RootCauseAnalysis: ncr.rootCause || '',
      d4FiveWhysJson: [
        { step: 1, question: 'چرا این عدم انطباق رخ داد؟', answer: '' },
        { step: 2, question: 'چرا علت مرحله ۱ اتفاق افتاد؟', answer: '' },
        { step: 3, question: 'چرا علت مرحله ۲ رخ داد؟', answer: '' },
        { step: 4, question: 'چرا سیستم کنترلی از آن جلوگیری نکرد؟', answer: '' },
        { step: 5, question: 'ریشه اصلی سیستمی چیست؟', answer: '' },
      ],
      d5PermanentCorrectiveAction: ncr.correctiveAction || '',
      targetCloseDate: input.targetCloseDate ? new Date(input.targetCloseDate) : null,
      createdBy: input.createdBy,
    },
    include: { nonconformance: true },
  });
  return mapEightD(created);
}

export async function updateEightDReport(
  reportId: string,
  rawInput: z.input<typeof UpdateEightDSchema>,
): Promise<QualityEightDReportDto> {
  const parsed = UpdateEightDSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new QualityIatfError('EIGHT_D_VALIDATION_ERROR', 422, parsed.error.issues[0]?.message || 'بروزرسانی گزارش 8D نامعتبر است.');
  }
  const input = parsed.data;
  const prisma = getDb();

  const existing = await prisma.qualityEightDReport.findFirst({
    where: { OR: [{ id: reportId }, { reportNumber: reportId }] },
  });
  if (!existing) {
    throw new QualityIatfError('EIGHT_D_NOT_FOUND', 404, 'گزارش 8D مورد نظر یافت نشد.');
  }

  const nextStatus = input.status || existing.status;
  const updateData: any = {
    ...(input.title !== undefined ? { title: input.title } : {}),
    status: nextStatus,
    ...(input.d1Team !== undefined ? { d1TeamJson: input.d1Team } : {}),
    ...(input.d2ProblemDescription !== undefined ? { d2ProblemDescription: input.d2ProblemDescription } : {}),
    ...(input.d3ContainmentAction !== undefined ? { d3ContainmentAction: input.d3ContainmentAction } : {}),
    ...(input.d4RootCauseAnalysis !== undefined ? { d4RootCauseAnalysis: input.d4RootCauseAnalysis } : {}),
    ...(input.d4FiveWhys !== undefined ? { d4FiveWhysJson: input.d4FiveWhys } : {}),
    ...(input.d5PermanentCorrectiveAction !== undefined ? { d5PermanentCorrectiveAction: input.d5PermanentCorrectiveAction } : {}),
    ...(input.d6ImplementationValidation !== undefined ? { d6ImplementationValidation: input.d6ImplementationValidation } : {}),
    ...(input.d7PreventiveStandardization !== undefined ? { d7PreventiveStandardization: input.d7PreventiveStandardization } : {}),
    ...(input.d8TeamRecognitionClosure !== undefined ? { d8TeamRecognitionClosure: input.d8TeamRecognitionClosure } : {}),
    ...(input.targetCloseDate !== undefined
      ? { targetCloseDate: input.targetCloseDate ? new Date(input.targetCloseDate) : null }
      : {}),
    ...(nextStatus === 'CLOSED' && !existing.closedAt ? { closedAt: new Date() } : {}),
    updatedBy: input.updatedBy,
  };

  const updated = await prisma.qualityEightDReport.update({
    where: { id: existing.id },
    data: updateData,
    include: { nonconformance: true },
  });
  return mapEightD(updated);
}

// ============================================================================
// PPAP & PFMEA Engineering Dossier per Part
// ============================================================================

function normalizePfmeaItems(raw: any): PfmeaRiskItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item: any, idx: number) => {
    const s = Math.min(10, Math.max(1, Math.round(Number(item?.severity || 1))));
    const o = Math.min(10, Math.max(1, Math.round(Number(item?.occurrence || 1))));
    const d = Math.min(10, Math.max(1, Math.round(Number(item?.detection || 1))));
    return {
      id: String(item?.id || `pfmea-${idx + 1}`),
      processStep: String(item?.processStep || ''),
      failureMode: String(item?.failureMode || ''),
      effect: String(item?.effect || ''),
      cause: String(item?.cause || ''),
      severity: s,
      occurrence: o,
      detection: d,
      rpn: s * o * d,
      currentControls: String(item?.currentControls || ''),
      recommendedAction: String(item?.recommendedAction || ''),
      owner: String(item?.owner || ''),
      status: ['OPEN', 'IN_PROGRESS', 'DONE'].includes(item?.status) ? item.status : 'OPEN',
    };
  });
}

function mapDossier(row: any): PartQualityEngineeringDossierDto {
  const pfmeaItems = normalizePfmeaItems(row.pfmeaItemsJson);
  const maxRpn = pfmeaItems.reduce((m, item) => Math.max(m, item.rpn), 0);
  const highRiskCount = pfmeaItems.filter(item => item.rpn >= 100).length;
  const checklist: PpapDocumentChecklistItem[] =
    Array.isArray(row.documentsChecklistJson) && row.documentsChecklistJson.length > 0
      ? row.documentsChecklistJson
      : DEFAULT_PPAP_18_ELEMENTS;

  return {
    id: String(row.id),
    partId: String(row.partId),
    partCode: String(row.part?.partNumber || ''),
    partName: String(row.part?.name || ''),
    customerName: String(row.customerName || 'ساپکو'),
    ppapLevel: Number(row.ppapLevel || 3),
    ppapStatus: String(row.ppapStatus || 'NOT_STARTED') as PpapStatusType,
    pswNumber: row.pswNumber ? String(row.pswNumber) : null,
    pswDate: toIsoOrNull(row.pswDate),
    controlPlanVersion: row.controlPlanVersion ? String(row.controlPlanVersion) : null,
    controlPlanStatus: String(row.controlPlanStatus || 'DRAFT'),
    pfmeaVersion: row.pfmeaVersion ? String(row.pfmeaVersion) : null,
    pfmeaItems,
    documentsChecklist: checklist,
    maxRpn,
    highRiskCount,
    notes: row.notes ? String(row.notes) : null,
    updatedBy: row.updatedBy ? String(row.updatedBy) : null,
    updatedAt: toIsoOrNull(row.updatedAt) || new Date().toISOString(),
  };
}

export const UpsertDossierSchema = z.object({
  customerName: z.string().trim().min(1).max(120).optional().default('ساپکو'),
  ppapLevel: z.number().int().min(1).max(5).optional().default(3),
  ppapStatus: z
    .enum(['NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'APPROVED', 'INTERIM_APPROVED', 'REJECTED'])
    .optional()
    .default('NOT_STARTED'),
  pswNumber: z.string().trim().max(100).optional().nullable(),
  pswDate: z.string().trim().optional().nullable(),
  controlPlanVersion: z.string().trim().max(40).optional().nullable(),
  controlPlanStatus: z.enum(['DRAFT', 'REVIEW', 'APPROVED']).optional().default('DRAFT'),
  pfmeaVersion: z.string().trim().max(40).optional().nullable(),
  pfmeaItems: z.array(z.any()).optional(),
  documentsChecklist: z.array(z.any()).optional(),
  notes: z.string().max(2000).optional().nullable(),
  updatedBy: z.string().trim().max(120).optional().default('مهندس تضمین کیفیت'),
});

export async function listQualityDossiers(): Promise<PartQualityEngineeringDossierDto[]> {
  const prisma = getDb();
  if (typeof prisma?.partQualityEngineeringDossier?.findMany !== 'function') return [];
  const rows = await prisma.partQualityEngineeringDossier.findMany({
    include: { part: true },
    orderBy: [{ maxRpn: 'desc' }, { updatedAt: 'desc' }],
  });
  return (rows || []).map(mapDossier);
}

export async function upsertQualityDossier(
  partId: string,
  rawInput: z.input<typeof UpsertDossierSchema>,
): Promise<PartQualityEngineeringDossierDto> {
  const parsed = UpsertDossierSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new QualityIatfError('DOSSIER_VALIDATION_ERROR', 422, parsed.error.issues[0]?.message || 'اطلاعات پرونده PPAP/PFMEA نامعتبر است.');
  }
  const input = parsed.data;
  const prisma = getDb();

  const part = await prisma.part.findFirst({
    where: { OR: [{ id: partId }, { partNumber: partId }] },
  });
  if (!part) {
    throw new QualityIatfError('PART_NOT_FOUND', 404, 'قطعه مورد نظر یافت نشد.');
  }

  const pfmeaItems = normalizePfmeaItems(input.pfmeaItems);
  const maxRpn = pfmeaItems.reduce((m, item) => Math.max(m, item.rpn), 0);
  const checklist =
    Array.isArray(input.documentsChecklist) && input.documentsChecklist.length > 0
      ? input.documentsChecklist
      : DEFAULT_PPAP_18_ELEMENTS;

  const saved = await prisma.partQualityEngineeringDossier.upsert({
    where: { partId: part.id },
    update: {
      customerName: input.customerName,
      ppapLevel: input.ppapLevel,
      ppapStatus: input.ppapStatus,
      pswNumber: input.pswNumber || null,
      pswDate: input.pswDate ? new Date(input.pswDate) : null,
      controlPlanVersion: input.controlPlanVersion || null,
      controlPlanStatus: input.controlPlanStatus,
      pfmeaVersion: input.pfmeaVersion || null,
      pfmeaItemsJson: pfmeaItems,
      documentsChecklistJson: checklist,
      maxRpn,
      notes: input.notes || null,
      updatedBy: input.updatedBy,
    },
    create: {
      partId: part.id,
      customerName: input.customerName,
      ppapLevel: input.ppapLevel,
      ppapStatus: input.ppapStatus,
      pswNumber: input.pswNumber || null,
      pswDate: input.pswDate ? new Date(input.pswDate) : null,
      controlPlanVersion: input.controlPlanVersion || null,
      controlPlanStatus: input.controlPlanStatus,
      pfmeaVersion: input.pfmeaVersion || null,
      pfmeaItemsJson: pfmeaItems,
      documentsChecklistJson: checklist,
      maxRpn,
      notes: input.notes || null,
      updatedBy: input.updatedBy,
    },
    include: { part: true },
  });
  return mapDossier(saved);
}
