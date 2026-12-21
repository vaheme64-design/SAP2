import { z } from 'zod';
import { getPrismaClient } from '../db/prisma';
import { assertGaugeUsableForMeasurement } from './gaugeCalibrationService';
import type {
  SpcAnalysisResponseDto,
  SpcCharacteristicDto,
  SpcRuleViolation,
} from '../../types/qualityIatf';

export class SpcEngineError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'SpcEngineError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

let testPrismaOverride: any = null;

export function __setSpcPrismaForTests(client: any | null): void {
  testPrismaOverride = client;
}

function getDb(): any {
  return testPrismaOverride || getPrismaClient();
}

/**
 * Standard AIAG SPC 2nd Edition / Montgomery control chart constants for subgroup sizes n = 2..10.
 */
export const SPC_CONSTANTS_TABLE: Record<
  number,
  { A2: number; D3: number; D4: number; d2: number }
> = {
  2: { A2: 1.88, D3: 0, D4: 3.267, d2: 1.128 },
  3: { A2: 1.023, D3: 0, D4: 2.574, d2: 1.693 },
  4: { A2: 0.729, D3: 0, D4: 2.282, d2: 2.059 },
  5: { A2: 0.577, D3: 0, D4: 2.114, d2: 2.326 },
  6: { A2: 0.483, D3: 0, D4: 2.004, d2: 2.534 },
  7: { A2: 0.419, D3: 0.076, D4: 1.924, d2: 2.704 },
  8: { A2: 0.373, D3: 0.136, D4: 1.864, d2: 2.847 },
  9: { A2: 0.337, D3: 0.184, D4: 1.816, d2: 2.97 },
  10: { A2: 0.308, D3: 0.223, D4: 1.777, d2: 3.078 },
};

export function getSpcConstants(subgroupSize: number) {
  const n = Math.min(10, Math.max(2, Math.round(subgroupSize || 5)));
  return { n, ...SPC_CONSTANTS_TABLE[n] };
}

const round4 = (v: number): number => Math.round(v * 10000) / 10000;
const round3 = (v: number): number => Math.round(v * 1000) / 1000;

export interface RawSpcSubgroupInput {
  sampleId: string;
  subgroupNumber: number;
  values: number[];
  measuredAt: string;
  shiftCode?: string;
  moNumber?: string | null;
  operatorName?: string;
  gaugeCode?: string | null;
}

/**
 * Pure, deterministic IATF 16949 / AIAG X-bar & R calculation engine.
 * Returns zero fabricated numbers — if fewer than 2 subgroups exist, reports `insufficientData: true`.
 */
export function computeSpcAnalysis(
  characteristic: SpcCharacteristicDto,
  subgroups: RawSpcSubgroupInput[],
): SpcAnalysisResponseDto {
  const constants = getSpcConstants(characteristic.subgroupSize);
  const validSubgroups = subgroups
    .map(s => {
      const vals = (Array.isArray(s.values) ? s.values : [])
        .map(v => Number(v))
        .filter(v => Number.isFinite(v));
      if (vals.length === 0) return null;
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const minV = Math.min(...vals);
      const maxV = Math.max(...vals);
      const range = maxV - minV;
      return {
        ...s,
        values: vals,
        mean: round4(mean),
        range: round4(range),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.subgroupNumber - b.subgroupNumber);

  if (validSubgroups.length < 2) {
    return {
      characteristic,
      insufficientData: true,
      message:
        'برای محاسبه واقعی حدود کنترل (UCL/LCL) و شاخص‌های قابلیت فرآیند (Cp/Cpk) حداقل ۲ زیرگروه اندازه‌گیری واقعی لازم است.',
      constants,
      subgroupCount: validSubgroups.length,
      totalObservations: validSubgroups.reduce((acc, s) => acc + s.values.length, 0),
      xDoubleBar: validSubgroups.length === 1 ? validSubgroups[0].mean : null,
      rBar: validSubgroups.length === 1 ? validSubgroups[0].range : null,
      uclX: null,
      lclX: null,
      uclR: null,
      lclR: null,
      sigmaWithin: null,
      sigmaOverall: null,
      cp: null,
      cpk: null,
      pp: null,
      ppk: null,
      capabilityStatus: 'INSUFFICIENT_DATA',
      points: validSubgroups.map(s => ({
        sampleId: s.sampleId,
        subgroupNumber: s.subgroupNumber,
        label: `#${s.subgroupNumber}`,
        measuredAt: s.measuredAt,
        shiftCode: s.shiftCode || 'MORNING',
        moNumber: s.moNumber || null,
        operatorName: s.operatorName || '',
        gaugeCode: s.gaugeCode || null,
        values: s.values,
        mean: s.mean,
        range: s.range,
        outOfControlX: false,
        outOfControlR: false,
      })),
      violations: [],
    };
  }

  const k = validSubgroups.length;
  const xDoubleBarRaw = validSubgroups.reduce((acc, s) => acc + s.mean, 0) / k;
  const rBarRaw = validSubgroups.reduce((acc, s) => acc + s.range, 0) / k;

  const uclXRaw = xDoubleBarRaw + constants.A2 * rBarRaw;
  const lclXRaw = xDoubleBarRaw - constants.A2 * rBarRaw;
  const uclRRaw = constants.D4 * rBarRaw;
  const lclRRaw = constants.D3 * rBarRaw;

  const sigmaWithinRaw = constants.d2 > 0 ? rBarRaw / constants.d2 : 0;
  const sigmaXbarRaw = (constants.A2 * rBarRaw) / 3; // equals sigmaWithin / sqrt(n)

  const allValues = validSubgroups.flatMap(s => s.values);
  const overallMean = allValues.reduce((a, b) => a + b, 0) / allValues.length;
  const varianceOverall =
    allValues.length > 1
      ? allValues.reduce((acc, v) => acc + (v - overallMean) ** 2, 0) / (allValues.length - 1)
      : 0;
  const sigmaOverallRaw = Math.sqrt(varianceOverall);

  const usl = Number(characteristic.usl);
  const lsl = Number(characteristic.lsl);
  const hasValidSpec = Number.isFinite(usl) && Number.isFinite(lsl) && usl > lsl;

  const cpRaw = hasValidSpec && sigmaWithinRaw > 1e-12 ? (usl - lsl) / (6 * sigmaWithinRaw) : null;
  const cpkRaw =
    hasValidSpec && sigmaWithinRaw > 1e-12
      ? Math.min((usl - xDoubleBarRaw) / (3 * sigmaWithinRaw), (xDoubleBarRaw - lsl) / (3 * sigmaWithinRaw))
      : null;

  const ppRaw = hasValidSpec && sigmaOverallRaw > 1e-12 ? (usl - lsl) / (6 * sigmaOverallRaw) : null;
  const ppkRaw =
    hasValidSpec && sigmaOverallRaw > 1e-12
      ? Math.min((usl - overallMean) / (3 * sigmaOverallRaw), (overallMean - lsl) / (3 * sigmaOverallRaw))
      : null;

  // Detect Western Electric / AIAG out-of-control rules
  const violations: SpcRuleViolation[] = [];
  const oocXSet = new Set<string>();
  const oocRSet = new Set<string>();

  for (let i = 0; i < validSubgroups.length; i++) {
    const s = validSubgroups[i];

    // Rule 1: Point outside UCL / LCL on X-bar or R chart
    if (s.mean > uclXRaw + 1e-9 || s.mean < lclXRaw - 1e-9) {
      oocXSet.add(s.sampleId);
      violations.push({
        subgroupNumber: s.subgroupNumber,
        sampleId: s.sampleId,
        chart: 'XBAR',
        ruleCode: 'WE_RULE_1_OOC',
        severity: 'CRITICAL',
        messageFa: `زیرگروه ${s.subgroupNumber}: میانگین (${round4(s.mean)}) خارج از حدود کنترل [${round4(lclXRaw)} , ${round4(uclXRaw)}] است.`,
        value: s.mean,
      });
    }
    if (s.range > uclRRaw + 1e-9 || s.range < lclRRaw - 1e-9) {
      oocRSet.add(s.sampleId);
      violations.push({
        subgroupNumber: s.subgroupNumber,
        sampleId: s.sampleId,
        chart: 'R',
        ruleCode: 'WE_RULE_1_OOC',
        severity: 'CRITICAL',
        messageFa: `زیرگروه ${s.subgroupNumber}: دامنه R (${round4(s.range)}) خارج از حدود کنترل [${round4(lclRRaw)} , ${round4(uclRRaw)}] است.`,
        value: s.range,
      });
    }

    if (sigmaXbarRaw > 1e-12) {
      // Rule 2: 2 out of 3 consecutive points beyond ±2σ on same side
      if (i >= 2) {
        const win = validSubgroups.slice(i - 2, i + 1);
        const above2 = win.filter(p => p.mean > xDoubleBarRaw + 2 * sigmaXbarRaw).length;
        const below2 = win.filter(p => p.mean < xDoubleBarRaw - 2 * sigmaXbarRaw).length;
        if (above2 >= 2 || below2 >= 2) {
          oocXSet.add(s.sampleId);
          violations.push({
            subgroupNumber: s.subgroupNumber,
            sampleId: s.sampleId,
            chart: 'XBAR',
            ruleCode: 'WE_RULE_2_2OF3_2SIGMA',
            severity: 'WARNING',
            messageFa: `زیرگروه ${s.subgroupNumber}: قانون وسترن الکتریک ۲ (۲ نقطه از ۳ نقطه متوالی فراتر از ±2σ در یک سمت خط مرکزی).`,
            value: s.mean,
          });
        }
      }

      // Rule 3: 4 out of 5 consecutive points beyond ±1σ on same side
      if (i >= 4) {
        const win = validSubgroups.slice(i - 4, i + 1);
        const above1 = win.filter(p => p.mean > xDoubleBarRaw + sigmaXbarRaw).length;
        const below1 = win.filter(p => p.mean < xDoubleBarRaw - sigmaXbarRaw).length;
        if (above1 >= 4 || below1 >= 4) {
          oocXSet.add(s.sampleId);
          violations.push({
            subgroupNumber: s.subgroupNumber,
            sampleId: s.sampleId,
            chart: 'XBAR',
            ruleCode: 'WE_RULE_3_4OF5_1SIGMA',
            severity: 'WARNING',
            messageFa: `زیرگروه ${s.subgroupNumber}: قانون وسترن الکتریک ۳ (۴ نقطه از ۵ نقطه متوالی فراتر از ±1σ در یک سمت خط مرکزی).`,
            value: s.mean,
          });
        }
      }
    }

    // Rule 4: 7 consecutive points on one side of the center line
    if (i >= 6) {
      const win = validSubgroups.slice(i - 6, i + 1);
      const allAbove = win.every(p => p.mean > xDoubleBarRaw + 1e-9);
      const allBelow = win.every(p => p.mean < xDoubleBarRaw - 1e-9);
      if (allAbove || allBelow) {
        oocXSet.add(s.sampleId);
        violations.push({
          subgroupNumber: s.subgroupNumber,
          sampleId: s.sampleId,
          chart: 'XBAR',
          ruleCode: 'WE_RULE_4_7_SIDE',
          severity: 'WARNING',
          messageFa: `زیرگروه ${s.subgroupNumber}: شیفت فرآیند — ۷ نقطه متوالی در یک سمت خط مرکزی (${allAbove ? 'بالا' : 'پایین'}).`,
          value: s.mean,
        });
      }

      // Rule 5: 7 consecutive points strictly trending up or down
      let strictUp = true;
      let strictDown = true;
      for (let j = 1; j < win.length; j++) {
        if (!(win[j].mean > win[j - 1].mean + 1e-9)) strictUp = false;
        if (!(win[j].mean < win[j - 1].mean - 1e-9)) strictDown = false;
      }
      if (strictUp || strictDown) {
        oocXSet.add(s.sampleId);
        violations.push({
          subgroupNumber: s.subgroupNumber,
          sampleId: s.sampleId,
          chart: 'XBAR',
          ruleCode: 'WE_RULE_5_7_TREND',
          severity: 'WARNING',
          messageFa: `زیرگروه ${s.subgroupNumber}: روند ۷ نقطه‌ای متوالی ${strictUp ? 'صعودی' : 'نزولی'} (احتمال سایش ابزار یا تغییر شرایط فرآیند).`,
          value: s.mean,
        });
      }
    }
  }

  let capabilityStatus: SpcAnalysisResponseDto['capabilityStatus'] = 'INSUFFICIENT_DATA';
  if (cpkRaw !== null) {
    if (cpkRaw >= 1.33) capabilityStatus = 'CAPABLE';
    else if (cpkRaw >= 1.0) capabilityStatus = 'MARGINAL';
    else capabilityStatus = 'NOT_CAPABLE';
  }

  return {
    characteristic,
    insufficientData: false,
    message: null,
    constants,
    subgroupCount: k,
    totalObservations: allValues.length,
    xDoubleBar: round4(xDoubleBarRaw),
    rBar: round4(rBarRaw),
    uclX: round4(uclXRaw),
    lclX: round4(lclXRaw),
    uclR: round4(uclRRaw),
    lclR: round4(lclRRaw),
    sigmaWithin: round4(sigmaWithinRaw),
    sigmaOverall: round4(sigmaOverallRaw),
    cp: cpRaw !== null ? round3(cpRaw) : null,
    cpk: cpkRaw !== null ? round3(cpkRaw) : null,
    pp: ppRaw !== null ? round3(ppRaw) : null,
    ppk: ppkRaw !== null ? round3(ppkRaw) : null,
    capabilityStatus,
    points: validSubgroups.map(s => ({
      sampleId: s.sampleId,
      subgroupNumber: s.subgroupNumber,
      label: `#${s.subgroupNumber}`,
      measuredAt: s.measuredAt,
      shiftCode: s.shiftCode || 'MORNING',
      moNumber: s.moNumber || null,
      operatorName: s.operatorName || '',
      gaugeCode: s.gaugeCode || null,
      values: s.values,
      mean: s.mean,
      range: s.range,
      outOfControlX: oocXSet.has(s.sampleId),
      outOfControlR: oocRSet.has(s.sampleId),
    })),
    violations,
  };
}

export const CreateSpcCharacteristicSchema = z.object({
  code: z.string().trim().min(2, 'کد پارامتر کنترلی الزامی است.').max(60),
  name: z.string().trim().min(2, 'نام پارامتر کنترلی الزامی است.').max(140),
  partId: z.string().trim().min(1, 'انتخاب قطعه الزامی است.'),
  machineId: z.string().trim().optional().nullable(),
  stationName: z.string().trim().min(1, 'نام ایستگاه / پرس الزامی است.').max(120),
  unit: z.string().trim().min(1).max(20).optional().default('mm'),
  nominal: z.number(),
  usl: z.number(),
  lsl: z.number(),
  subgroupSize: z.number().int().min(2).max(10).optional().default(5),
  isCritical: z.boolean().optional().default(false),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const RecordSpcSampleSchema = z.object({
  characteristicId: z.string().trim().min(1, 'انتخاب پارامتر SPC الزامی است.'),
  values: z.array(z.number().finite()).min(2, 'حداقل ۲ مقدار اندازه‌گیری در هر زیرگروه لازم است.').max(10),
  gaugeId: z.string().trim().optional().nullable(),
  shiftCode: z.string().trim().optional().default('MORNING'),
  moNumber: z.string().trim().max(80).optional().nullable(),
  operatorName: z.string().trim().min(2, 'نام اپراتور یا بازرس الزامی است.').max(120),
  measuredAt: z.string().trim().optional(),
  notes: z.string().trim().max(400).optional().nullable(),
});

function mapCharacteristic(row: any): SpcCharacteristicDto {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    partId: String(row.partId),
    partCode: String(row.part?.partNumber || ''),
    partName: String(row.part?.name || ''),
    machineId: row.machineId ? String(row.machineId) : null,
    machineCode: row.machine?.code ? String(row.machine.code) : null,
    machineName: row.machine?.name ? String(row.machine.name) : null,
    stationName: String(row.stationName),
    unit: String(row.unit || 'mm'),
    nominal: Number(row.nominal),
    usl: Number(row.usl),
    lsl: Number(row.lsl),
    subgroupSize: Number(row.subgroupSize || 5),
    isCritical: Boolean(row.isCritical),
    notes: row.notes ? String(row.notes) : null,
    active: Boolean(row.active ?? true),
    sampleCount: Number(row._count?.samples ?? (Array.isArray(row.samples) ? row.samples.length : 0)),
  };
}

export async function listSpcCharacteristics(partId?: string): Promise<SpcCharacteristicDto[]> {
  const prisma = getDb();
  if (typeof prisma?.spcCharacteristic?.findMany !== 'function') return [];
  const rows = await prisma.spcCharacteristic.findMany({
    where: {
      active: true,
      ...(partId ? { partId } : {}),
    },
    include: {
      part: true,
      machine: true,
      _count: { select: { samples: true } },
    },
    orderBy: [{ isCritical: 'desc' }, { code: 'asc' }],
  });
  return (rows || []).map(mapCharacteristic);
}

export async function createSpcCharacteristic(
  rawInput: z.input<typeof CreateSpcCharacteristicSchema>,
): Promise<SpcCharacteristicDto> {
  const parsed = CreateSpcCharacteristicSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new SpcEngineError(
      'SPC_CHAR_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'اطلاعات پارامتر SPC نامعتبر است.',
    );
  }
  const input = parsed.data;
  if (!(input.usl > input.lsl)) {
    throw new SpcEngineError('SPC_INVALID_LIMITS', 422, 'حد بالای مجاز (USL) باید بزرگ‌تر از حد پایین مجاز (LSL) باشد.');
  }
  if (input.nominal < input.lsl || input.nominal > input.usl) {
    throw new SpcEngineError('SPC_NOMINAL_OUT_OF_RANGE', 422, 'مقدار اسمی (Nominal) باید بین LSL و USL باشد.');
  }

  const prisma = getDb();
  const created = await prisma.spcCharacteristic.create({
    data: {
      code: input.code,
      name: input.name,
      partId: input.partId,
      machineId: input.machineId || null,
      stationName: input.stationName,
      unit: input.unit,
      nominal: input.nominal,
      usl: input.usl,
      lsl: input.lsl,
      subgroupSize: input.subgroupSize,
      isCritical: input.isCritical,
      notes: input.notes || null,
      active: true,
    },
    include: {
      part: true,
      machine: true,
      _count: { select: { samples: true } },
    },
  });
  return mapCharacteristic(created);
}

export async function recordSpcMeasurementSample(
  rawInput: z.input<typeof RecordSpcSampleSchema>,
): Promise<SpcAnalysisResponseDto> {
  const parsed = RecordSpcSampleSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new SpcEngineError(
      'SPC_SAMPLE_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'داده‌های نمونه‌برداری SPC نامعتبر است.',
    );
  }
  const input = parsed.data;
  const prisma = getDb();

  const charRow = await prisma.spcCharacteristic.findUnique({
    where: { id: input.characteristicId },
    include: { part: true, machine: true },
  });
  if (!charRow) {
    throw new SpcEngineError('SPC_CHAR_NOT_FOUND', 404, 'پارامتر SPC مورد نظر یافت نشد.');
  }

  // Enforce MSA gauge calibration lock BEFORE recording sample
  const verifiedGauge = input.gaugeId
    ? await assertGaugeUsableForMeasurement(input.gaugeId, prisma)
    : null;

  const vals = input.values.map(Number);
  const sampleMean = round4(vals.reduce((a, b) => a + b, 0) / vals.length);
  const sampleRange = round4(Math.max(...vals) - Math.min(...vals));

  const lastSample = await prisma.spcMeasurementSample.findFirst({
    where: { characteristicId: charRow.id },
    orderBy: { subgroupNumber: 'desc' },
    select: { subgroupNumber: true },
  });
  const nextSubgroupNumber = Number(lastSample?.subgroupNumber || 0) + 1;

  await prisma.spcMeasurementSample.create({
    data: {
      characteristicId: charRow.id,
      gaugeId: verifiedGauge?.id || null,
      gaugeCode: verifiedGauge?.assetCode || null,
      subgroupNumber: nextSubgroupNumber,
      subgroupSize: vals.length,
      valuesJson: vals,
      sampleMean,
      sampleRange,
      shiftCode: input.shiftCode,
      moNumber: input.moNumber || null,
      operatorName: input.operatorName,
      measuredAt: input.measuredAt ? new Date(input.measuredAt) : new Date(),
      notes: input.notes || null,
    },
  });

  return getSpcCharacteristicAnalysis(charRow.id);
}

export async function getSpcCharacteristicAnalysis(
  characteristicId: string,
): Promise<SpcAnalysisResponseDto> {
  const prisma = getDb();
  const charRow = await prisma.spcCharacteristic.findUnique({
    where: { id: characteristicId },
    include: {
      part: true,
      machine: true,
      samples: {
        orderBy: [{ subgroupNumber: 'asc' }],
      },
    },
  });
  if (!charRow) {
    throw new SpcEngineError('SPC_CHAR_NOT_FOUND', 404, 'پارامتر SPC مورد نظر یافت نشد.');
  }
  const dto = mapCharacteristic(charRow);
  const subgroups: RawSpcSubgroupInput[] = (charRow.samples || []).map((s: any) => ({
    sampleId: String(s.id),
    subgroupNumber: Number(s.subgroupNumber),
    values: Array.isArray(s.valuesJson) ? s.valuesJson.map(Number) : [],
    measuredAt: s.measuredAt instanceof Date ? s.measuredAt.toISOString() : String(s.measuredAt),
    shiftCode: String(s.shiftCode || 'MORNING'),
    moNumber: s.moNumber ? String(s.moNumber) : null,
    operatorName: String(s.operatorName || ''),
    gaugeCode: s.gaugeCode ? String(s.gaugeCode) : null,
  }));
  return computeSpcAnalysis(dto, subgroups);
}
