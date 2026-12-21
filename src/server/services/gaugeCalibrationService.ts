import { z } from 'zod';
import { getPrismaClient } from '../db/prisma';
import type {
  GaugeCalibrationRecordDto,
  GaugeStatusType,
  GaugeTypeCode,
  MeasuringGaugeDto,
} from '../../types/qualityIatf';

export class GaugeCalibrationError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'GaugeCalibrationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

let testPrismaOverride: any = null;

export function __setGaugePrismaForTests(client: any | null): void {
  testPrismaOverride = client;
}

function getDb(): any {
  return testPrismaOverride || getPrismaClient();
}

const DUE_SOON_THRESHOLD_DAYS = 14;
const MS_PER_DAY = 86_400_000;

export function deriveGaugeStatus(
  storedStatus: string | null | undefined,
  nextCalibrationDueAt: Date | string | null | undefined,
  now: Date = new Date(),
): { status: GaugeStatusType; daysUntilDue: number | null } {
  if (storedStatus === 'OUT_OF_SERVICE') {
    const due = nextCalibrationDueAt ? new Date(nextCalibrationDueAt) : null;
    const days = due && !Number.isNaN(due.getTime()) ? Math.ceil((due.getTime() - now.getTime()) / MS_PER_DAY) : null;
    return { status: 'OUT_OF_SERVICE', daysUntilDue: days };
  }
  if (!nextCalibrationDueAt) {
    return {
      status: storedStatus === 'EXPIRED' ? 'EXPIRED' : 'CALIBRATED',
      daysUntilDue: null,
    };
  }
  const due = new Date(nextCalibrationDueAt);
  if (Number.isNaN(due.getTime())) {
    return { status: 'CALIBRATED', daysUntilDue: null };
  }
  const diffDays = Math.ceil((due.getTime() - now.getTime()) / MS_PER_DAY);
  if (diffDays < 0) {
    return { status: 'EXPIRED', daysUntilDue: diffDays };
  }
  if (diffDays <= DUE_SOON_THRESHOLD_DAYS) {
    return { status: 'DUE_SOON', daysUntilDue: diffDays };
  }
  return { status: 'CALIBRATED', daysUntilDue: diffDays };
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(String(val));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function mapCalibrationRecord(row: any): GaugeCalibrationRecordDto {
  return {
    id: String(row.id),
    gaugeId: String(row.gaugeId),
    certificateNumber: String(row.certificateNumber),
    labName: String(row.labName),
    calibratedAt: toIsoOrNull(row.calibratedAt) || new Date().toISOString(),
    nextDueAt: toIsoOrNull(row.nextDueAt) || new Date().toISOString(),
    measurementError: row.measurementError != null ? Number(row.measurementError) : null,
    uncertainty: row.uncertainty != null ? Number(row.uncertainty) : null,
    result: String(row.result || 'PASS'),
    performedBy: row.performedBy ? String(row.performedBy) : null,
    notes: row.notes ? String(row.notes) : null,
    createdAt: toIsoOrNull(row.createdAt) || new Date().toISOString(),
  };
}

function mapGauge(row: any, now: Date = new Date()): MeasuringGaugeDto {
  const { status, daysUntilDue } = deriveGaugeStatus(row.status, row.nextCalibrationDueAt, now);
  return {
    id: String(row.id),
    assetCode: String(row.assetCode),
    name: String(row.name),
    gaugeType: String(row.gaugeType || 'CALIPER') as GaugeTypeCode,
    serialNumber: row.serialNumber ? String(row.serialNumber) : null,
    manufacturer: row.manufacturer ? String(row.manufacturer) : null,
    model: row.model ? String(row.model) : null,
    measurementRange: row.measurementRange ? String(row.measurementRange) : null,
    resolution: row.resolution ? String(row.resolution) : null,
    accuracySpec: row.accuracySpec ? String(row.accuracySpec) : null,
    location: row.location ? String(row.location) : null,
    custodianName: row.custodianName ? String(row.custodianName) : null,
    calibrationCycleDays: Number(row.calibrationCycleDays || 180),
    lastCalibratedAt: toIsoOrNull(row.lastCalibratedAt),
    nextCalibrationDueAt: toIsoOrNull(row.nextCalibrationDueAt),
    status,
    daysUntilDue,
    notes: row.notes ? String(row.notes) : null,
    active: Boolean(row.active ?? true),
    calibrationRecords: Array.isArray(row.calibrationRecords)
      ? row.calibrationRecords.map(mapCalibrationRecord)
      : undefined,
  };
}

export const CreateGaugeSchema = z.object({
  assetCode: z.string().trim().min(2, 'کد اموال ابزار الزامی است.').max(60),
  name: z.string().trim().min(2, 'نام ابزار اندازه‌گیری الزامی است.').max(140),
  gaugeType: z
    .enum(['MICROMETER', 'CALIPER', 'CHECKING_FIXTURE', 'CMM', 'HEIGHT_GAUGE', 'TORQUE_WRENCH', 'OTHER'])
    .optional()
    .default('CALIPER'),
  serialNumber: z.string().trim().max(100).optional().nullable(),
  manufacturer: z.string().trim().max(100).optional().nullable(),
  model: z.string().trim().max(100).optional().nullable(),
  measurementRange: z.string().trim().max(80).optional().nullable(),
  resolution: z.string().trim().max(40).optional().nullable(),
  accuracySpec: z.string().trim().max(80).optional().nullable(),
  location: z.string().trim().max(120).optional().nullable(),
  custodianName: z.string().trim().max(120).optional().nullable(),
  calibrationCycleDays: z.number().int().min(7).max(1825).optional().default(180),
  lastCalibratedAt: z.string().trim().optional().nullable(),
  nextCalibrationDueAt: z.string().trim().optional().nullable(),
  status: z.enum(['CALIBRATED', 'DUE_SOON', 'EXPIRED', 'OUT_OF_SERVICE']).optional(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const RecordCalibrationSchema = z.object({
  certificateNumber: z.string().trim().min(2, 'شماره گواهی کالیبراسیون الزامی است.').max(100),
  labName: z.string().trim().min(2, 'نام آزمایشگاه کالیبراسیون الزامی است.').max(160),
  calibratedAt: z.string().trim().min(4, 'تاریخ کالیبراسیون الزامی است.'),
  nextDueAt: z.string().trim().optional().nullable(),
  measurementError: z.number().optional().nullable(),
  uncertainty: z.number().min(0).optional().nullable(),
  result: z.enum(['PASS', 'ADJUSTED_PASS', 'FAIL']).optional().default('PASS'),
  performedBy: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(600).optional().nullable(),
});

export async function listMeasuringGauges(filters?: {
  status?: string;
  gaugeType?: string;
  search?: string;
}): Promise<MeasuringGaugeDto[]> {
  const prisma = getDb();
  if (typeof prisma?.measuringGauge?.findMany !== 'function') return [];
  const rows = await prisma.measuringGauge.findMany({
    where: { active: true },
    include: {
      calibrationRecords: {
        orderBy: { calibratedAt: 'desc' },
        take: 10,
      },
    },
    orderBy: [{ nextCalibrationDueAt: 'asc' }, { assetCode: 'asc' }],
  });
  const now = new Date();
  let mapped: MeasuringGaugeDto[] = (rows || []).map((r: any) => mapGauge(r, now));
  if (filters?.status && filters.status !== 'ALL') {
    mapped = mapped.filter(g => g.status === filters.status);
  }
  if (filters?.gaugeType && filters.gaugeType !== 'ALL') {
    mapped = mapped.filter(g => g.gaugeType === filters.gaugeType);
  }
  if (filters?.search && filters.search.trim()) {
    const q = filters.search.trim().toLowerCase();
    mapped = mapped.filter(
      g =>
        g.assetCode.toLowerCase().includes(q) ||
        g.name.toLowerCase().includes(q) ||
        (g.serialNumber || '').toLowerCase().includes(q) ||
        (g.location || '').toLowerCase().includes(q),
    );
  }
  return mapped;
}

export async function createMeasuringGauge(rawInput: z.input<typeof CreateGaugeSchema>): Promise<MeasuringGaugeDto> {
  const parsed = CreateGaugeSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new GaugeCalibrationError(
      'GAUGE_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات ابزار اندازه‌گیری نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();
  const lastCal = input.lastCalibratedAt ? new Date(input.lastCalibratedAt) : null;
  const nextDue = input.nextCalibrationDueAt
    ? new Date(input.nextCalibrationDueAt)
    : lastCal && !Number.isNaN(lastCal.getTime())
      ? new Date(lastCal.getTime() + input.calibrationCycleDays * MS_PER_DAY)
      : null;
  const derived = deriveGaugeStatus(input.status, nextDue);

  const existing = await prisma.measuringGauge.findUnique?.({ where: { assetCode: input.assetCode } });
  if (existing) {
    throw new GaugeCalibrationError(
      'GAUGE_DUPLICATE_ASSET_CODE',
      409,
      `ابزار اندازه‌گیری با کد اموال «${input.assetCode}» قبلاً ثبت شده است.`,
    );
  }

  const created = await prisma.measuringGauge.create({
    data: {
      assetCode: input.assetCode,
      name: input.name,
      gaugeType: input.gaugeType,
      serialNumber: input.serialNumber || null,
      manufacturer: input.manufacturer || null,
      model: input.model || null,
      measurementRange: input.measurementRange || null,
      resolution: input.resolution || null,
      accuracySpec: input.accuracySpec || null,
      location: input.location || null,
      custodianName: input.custodianName || null,
      calibrationCycleDays: input.calibrationCycleDays,
      lastCalibratedAt: lastCal && !Number.isNaN(lastCal.getTime()) ? lastCal : null,
      nextCalibrationDueAt: nextDue && !Number.isNaN(nextDue.getTime()) ? nextDue : null,
      status: derived.status,
      notes: input.notes || null,
      active: true,
    },
    include: { calibrationRecords: true },
  });
  return mapGauge(created);
}

export async function setGaugeOutOfService(
  gaugeId: string,
  outOfService: boolean,
  notes?: string,
): Promise<MeasuringGaugeDto> {
  const prisma = getDb();
  const gauge = await prisma.measuringGauge.findFirst({
    where: { OR: [{ id: gaugeId }, { assetCode: gaugeId }] },
  });
  if (!gauge) {
    throw new GaugeCalibrationError('GAUGE_NOT_FOUND', 404, 'ابزار اندازه‌گیری مورد نظر یافت نشد.');
  }
  const nextStatus = outOfService
    ? 'OUT_OF_SERVICE'
    : deriveGaugeStatus('CALIBRATED', gauge.nextCalibrationDueAt).status;
  const updated = await prisma.measuringGauge.update({
    where: { id: gauge.id },
    data: {
      status: nextStatus,
      notes: notes !== undefined ? notes : gauge.notes,
    },
    include: { calibrationRecords: { orderBy: { calibratedAt: 'desc' }, take: 10 } },
  });
  return mapGauge(updated);
}

export async function recordGaugeCalibration(
  gaugeId: string,
  rawInput: z.input<typeof RecordCalibrationSchema>,
): Promise<{ gauge: MeasuringGaugeDto; record: GaugeCalibrationRecordDto }> {
  const parsed = RecordCalibrationSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new GaugeCalibrationError(
      'CALIBRATION_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات گواهی کالیبراسیون نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();

  const gauge = await prisma.measuringGauge.findFirst({
    where: { OR: [{ id: gaugeId }, { assetCode: gaugeId }] },
  });
  if (!gauge) {
    throw new GaugeCalibrationError('GAUGE_NOT_FOUND', 404, 'ابزار اندازه‌گیری مورد نظر یافت نشد.');
  }

  const calDate = new Date(input.calibratedAt);
  if (Number.isNaN(calDate.getTime())) {
    throw new GaugeCalibrationError('CALIBRATION_INVALID_DATE', 422, 'تاریخ کالیبراسیون معتبر نیست.');
  }
  const nextDue = input.nextDueAt
    ? new Date(input.nextDueAt)
    : new Date(calDate.getTime() + Number(gauge.calibrationCycleDays || 180) * MS_PER_DAY);
  if (Number.isNaN(nextDue.getTime())) {
    throw new GaugeCalibrationError('CALIBRATION_INVALID_DUE_DATE', 422, 'تاریخ سررسید بعدی کالیبراسیون معتبر نیست.');
  }

  const nextStatus: GaugeStatusType =
    input.result === 'FAIL'
      ? 'OUT_OF_SERVICE'
      : deriveGaugeStatus('CALIBRATED', nextDue).status;

  const run = async (tx: any) => {
    const record = await tx.gaugeCalibrationRecord.create({
      data: {
        gaugeId: gauge.id,
        certificateNumber: input.certificateNumber,
        labName: input.labName,
        calibratedAt: calDate,
        nextDueAt: nextDue,
        measurementError: input.measurementError ?? null,
        uncertainty: input.uncertainty ?? null,
        result: input.result,
        performedBy: input.performedBy || null,
        notes: input.notes || null,
      },
    });
    const updatedGauge = await tx.measuringGauge.update({
      where: { id: gauge.id },
      data: {
        lastCalibratedAt: calDate,
        nextCalibrationDueAt: nextDue,
        status: nextStatus,
      },
      include: { calibrationRecords: { orderBy: { calibratedAt: 'desc' }, take: 10 } },
    });
    return { gauge: mapGauge(updatedGauge), record: mapCalibrationRecord(record) };
  };

  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(run);
  }
  return run(prisma);
}

/**
 * Hard MSA / IATF 16949 gate: blocks registering QualityInspection, FirstArticleInspection,
 * or SpcMeasurementSample whenever the selected measuring gauge is EXPIRED or OUT_OF_SERVICE.
 */
export async function assertGaugeUsableForMeasurement(
  gaugeIdOrCode: string | null | undefined,
  prismaOverride?: any,
): Promise<{ id: string; assetCode: string; name: string; status: GaugeStatusType } | null> {
  const ref = String(gaugeIdOrCode || '').trim();
  if (!ref) return null;

  const prisma = prismaOverride || getDb();
  if (typeof prisma?.measuringGauge?.findFirst !== 'function') {
    return null;
  }

  const gauge = await prisma.measuringGauge.findFirst({
    where: {
      active: true,
      OR: [{ id: ref }, { assetCode: ref }],
    },
  });
  if (!gauge) {
    throw new GaugeCalibrationError(
      'GAUGE_NOT_FOUND',
      404,
      `ابزار اندازه‌گیری / گیج با شناسه «${ref}» در سامانه MSA یافت نشد.`,
    );
  }

  const { status, daysUntilDue } = deriveGaugeStatus(gauge.status, gauge.nextCalibrationDueAt);

  if (status === 'OUT_OF_SERVICE') {
    throw new GaugeCalibrationError(
      'GAUGE_OUT_OF_SERVICE',
      409,
      `ثبت بازرسی رد شد: ابزار «${gauge.assetCode} - ${gauge.name}» در وضعیت «خارج از سرویس» است و مجاز به استفاده در اندازه‌گیری نیست.`,
    );
  }

  if (status === 'EXPIRED') {
    const dueLabel = gauge.nextCalibrationDueAt
      ? new Date(gauge.nextCalibrationDueAt).toISOString().slice(0, 10)
      : 'نامشخص';
    const overdueDays = daysUntilDue !== null && daysUntilDue < 0 ? Math.abs(daysUntilDue) : null;
    throw new GaugeCalibrationError(
      'GAUGE_EXPIRED',
      409,
      `ثبت بازرسی رد شد: تاریخ کالیبراسیون ابزار «${gauge.assetCode} - ${gauge.name}» در ${dueLabel} منقضی شده است${overdueDays ? ` (${overdueDays} روز تاخیر)` : ''}. مطابق الزام IATF 16949 تا ثبت گواهی کالیبراسیون جدید، استفاده از این ابزار مجاز نیست.`,
    );
  }

  return {
    id: String(gauge.id),
    assetCode: String(gauge.assetCode),
    name: String(gauge.name),
    status,
  };
}

/**
 * Returns EXPIRED and DUE_SOON gauge alerts for the active Exception Center.
 */
export async function listGaugeCalibrationAlerts(): Promise<
  Array<{
    id: string;
    gaugeId: string;
    assetCode: string;
    gaugeName: string;
    status: 'EXPIRED' | 'DUE_SOON' | 'OUT_OF_SERVICE';
    daysUntilDue: number | null;
    nextCalibrationDueAt: string | null;
    severity: 'CRITICAL' | 'HIGH';
    title: string;
    description: string;
  }>
> {
  const prisma = getDb();
  if (typeof prisma?.measuringGauge?.findMany !== 'function') return [];

  const rows = await prisma.measuringGauge.findMany({
    where: { active: true },
    orderBy: [{ nextCalibrationDueAt: 'asc' }],
  });
  const now = new Date();
  const alerts: Array<{
    id: string;
    gaugeId: string;
    assetCode: string;
    gaugeName: string;
    status: 'EXPIRED' | 'DUE_SOON' | 'OUT_OF_SERVICE';
    daysUntilDue: number | null;
    nextCalibrationDueAt: string | null;
    severity: 'CRITICAL' | 'HIGH';
    title: string;
    description: string;
  }> = [];

  for (const row of rows || []) {
    const g = mapGauge(row, now);
    if (g.status === 'EXPIRED') {
      const overdue = g.daysUntilDue !== null && g.daysUntilDue < 0 ? Math.abs(g.daysUntilDue) : 0;
      alerts.push({
        id: `EX-GAUGE-EXP-${g.id}`,
        gaugeId: g.id,
        assetCode: g.assetCode,
        gaugeName: g.name,
        status: 'EXPIRED',
        daysUntilDue: g.daysUntilDue,
        nextCalibrationDueAt: g.nextCalibrationDueAt,
        severity: 'CRITICAL',
        title: `انقضای کالیبراسیون ابزار اندازه‌گیری — ${g.assetCode}`,
        description: `کالیبراسیون «${g.name}» منقضی شده است${overdue > 0 ? ` (${overdue} روز تاخیر)` : ''} و ثبت بازرسی با این ابزار مسدود است.`,
      });
    } else if (g.status === 'DUE_SOON') {
      alerts.push({
        id: `EX-GAUGE-DUE-${g.id}`,
        gaugeId: g.id,
        assetCode: g.assetCode,
        gaugeName: g.name,
        status: 'DUE_SOON',
        daysUntilDue: g.daysUntilDue,
        nextCalibrationDueAt: g.nextCalibrationDueAt,
        severity: 'HIGH',
        title: `نزدیک شدن سررسید کالیبراسیون — ${g.assetCode}`,
        description: `سررسید کالیبراسیون «${g.name}» ${g.daysUntilDue ?? 0} روز دیگر است.`,
      });
    }
  }
  return alerts;
}
