import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getPrismaClient } from '../db/prisma';
import type {
  CuttingSlittingPlanDto,
  SlittingDemandItem,
  SlittingOptimizationResponse,
  SlittingPatternCutItem,
  SlittingPatternResult,
} from '../../types/coilSlitting';

export class CoilSlittingError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, statusCode: number, message: string) {
    super(message);
    this.name = 'CoilSlittingError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

let testPrismaOverride: any = null;

export function __setSlittingPrismaForTests(client: any | null): void {
  testPrismaOverride = client;
}

function getDb(): any {
  return testPrismaOverride || getPrismaClient();
}

const STEEL_DENSITY_KG_PER_MM3 = 7.85e-6;
const SCALE_TENTH_MM = 10; // Exact 0.1mm integer scaling avoids floating-point drift
const MAX_SEARCH_NODES = 60_000;
const MAX_CANDIDATE_PATTERNS = 40;

const round2 = (v: number): number => Math.round(v * 100) / 100;
const round3 = (v: number): number => Math.round(v * 1000) / 1000;
const toNumber = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

export const OptimizeSlittingSchema = z.object({
  coilWidthMm: z.number().positive('عرض کلاف باید بزرگ‌تر از صفر باشد.').max(3000),
  edgeTrimPerSideMm: z.number().min(0, 'حاشیه لبه نمی‌تواند منفی باشد.').max(200).optional().default(10),
  bladeKerfMm: z.number().min(0, 'تلرانس تیغه برش نمی‌تواند منفی باشد.').max(20).optional().default(1.5),
  minUsableOffcutWidthMm: z.number().min(10).max(1000).optional().default(50),
  maxPatterns: z.number().int().min(1).max(15).optional().default(5),
  demands: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        partId: z.string().trim().optional().nullable(),
        partCode: z.string().trim().min(1),
        partName: z.string().trim().min(1),
        stripWidthMm: z.number().positive('عرض نوار باید بزرگ‌تر از صفر باشد.'),
        requiredStrips: z.number().int().positive().optional().nullable(),
        priority: z.number().int().optional(),
        moNumber: z.string().trim().optional().nullable(),
      }),
    )
    .min(1, 'حداقل یک نوار/قطعه مورد نیاز برای بهینه‌سازی الزامی است.'),
});

/**
 * Pure 1D Coil Slitting Pattern Generator (bounded branch-and-bound / knapsack cutting stock).
 * Uses 0.1 mm integer arithmetic to guarantee exact kerf & edge-trim accounting.
 */
export function optimizeCoilSlitting1D(
  rawInput: z.input<typeof OptimizeSlittingSchema>,
): SlittingOptimizationResponse {
  const parsed = OptimizeSlittingSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CoilSlittingError(
      'SLITTING_VALIDATION_ERROR',
      422,
      parsed.error.issues[0]?.message || 'پارامترهای بهینه‌سازی برش نامعتبر است.',
    );
  }
  const input = parsed.data;
  const totalEdgeTrimMm = round2(input.edgeTrimPerSideMm * 2);
  const usableWidthMm = round2(input.coilWidthMm - totalEdgeTrimMm);
  if (usableWidthMm <= 0) {
    throw new CoilSlittingError(
      'SLITTING_NO_USABLE_WIDTH',
      400,
      'عرض قابل استفاده کلاف پس از کسر حاشیه لبه (trim scrap) باید مثبت باشد.',
    );
  }

  const usableScaled = Math.floor(usableWidthMm * SCALE_TENTH_MM);
  const kerfScaled = Math.round(input.bladeKerfMm * SCALE_TENTH_MM);

  // Sort demands widest-first for fast branch pruning
  const sortedDemands: SlittingDemandItem[] = [...input.demands]
    .filter(d => Math.round(d.stripWidthMm * SCALE_TENTH_MM) <= usableScaled)
    .sort((a, b) => b.stripWidthMm - a.stripWidthMm);

  if (sortedDemands.length === 0) {
    return {
      coilWidthMm: input.coilWidthMm,
      edgeTrimPerSideMm: input.edgeTrimPerSideMm,
      totalEdgeTrimMm,
      bladeKerfMm: input.bladeKerfMm,
      usableWidthMm,
      minUsableOffcutWidthMm: input.minUsableOffcutWidthMm,
      patterns: [],
    };
  }

  const widthsScaled = sortedDemands.map(d => Math.round(d.stripWidthMm * SCALE_TENTH_MM));
  const maxCounts = sortedDemands.map((d, i) => {
    const w = widthsScaled[i];
    const physicalMax = Math.floor((usableScaled + kerfScaled) / Math.max(1, w + kerfScaled));
    if (d.requiredStrips != null && d.requiredStrips > 0) {
      return Math.min(physicalMax, d.requiredStrips);
    }
    return physicalMax;
  });

  const bestCandidates = new Map<string, { counts: number[]; usedScaled: number; totalStrips: number }>();
  let visitedNodes = 0;

  const currentCounts = new Array<number>(sortedDemands.length).fill(0);

  const recordPattern = (usedStripScaled: number, totalStrips: number) => {
    if (totalStrips === 0) return;
    const key = currentCounts.join(',');
    if (bestCandidates.has(key)) return;
    bestCandidates.set(key, {
      counts: [...currentCounts],
      usedScaled: usedStripScaled,
      totalStrips,
    });
    if (bestCandidates.size > MAX_CANDIDATE_PATTERNS * 3) {
      const sortedEntries = Array.from(bestCandidates.entries())
        .sort((a, b) => b[1].usedScaled - a[1].usedScaled)
        .slice(0, MAX_CANDIDATE_PATTERNS);
      bestCandidates.clear();
      for (const [k, v] of sortedEntries) bestCandidates.set(k, v);
    }
  };

  const dfs = (index: number, usedWithKerfScaled: number, usedStripOnlyScaled: number, totalStrips: number) => {
    if (visitedNodes >= MAX_SEARCH_NODES) return;
    visitedNodes += 1;

    if (index === sortedDemands.length) {
      recordPattern(usedStripOnlyScaled, totalStrips);
      return;
    }

    const w = widthsScaled[index];
    const rem = usableScaled - usedWithKerfScaled;
    const neededPerAdditional = (t: number) => (totalStrips === 0 ? t * w + (t - 1) * kerfScaled : t * (w + kerfScaled));
    let maxHere = 0;
    while (maxHere < maxCounts[index] && neededPerAdditional(maxHere + 1) <= rem) {
      maxHere += 1;
    }

    // Try high counts first so tight-fit patterns are discovered immediately
    for (let c = maxHere; c >= 0; c -= 1) {
      currentCounts[index] = c;
      const addWithKerf = c === 0 ? 0 : neededPerAdditional(c);
      const addStripOnly = c * w;
      dfs(index + 1, usedWithKerfScaled + addWithKerf, usedStripOnlyScaled + addStripOnly, totalStrips + c);
      if (visitedNodes >= MAX_SEARCH_NODES) break;
    }
    currentCounts[index] = 0;
  };

  dfs(0, 0, 0, 0);

  const scoredPatterns: SlittingPatternResult[] = Array.from(bestCandidates.values())
    .map(cand => {
      const cuts: SlittingPatternCutItem[] = [];
      let usedStripMm = 0;
      cand.counts.forEach((count, i) => {
        if (count <= 0) return;
        const d = sortedDemands[i];
        const totalWidthMm = round2(count * d.stripWidthMm);
        usedStripMm = round2(usedStripMm + totalWidthMm);
        cuts.push({
          demandId: d.id,
          partId: d.partId ?? null,
          partCode: d.partCode,
          partName: d.partName,
          stripWidthMm: d.stripWidthMm,
          count,
          totalWidthMm,
          moNumber: d.moNumber ?? null,
        });
      });

      const kerfLossMm = round2(Math.max(0, cand.totalStrips - 1) * input.bladeKerfMm);
      const remnantWidthMm = round2(Math.max(0, usableWidthMm - usedStripMm - kerfLossMm));
      const totalWasteMm = round2(input.coilWidthMm - usedStripMm);
      const trimWastePercent = round3((totalWasteMm / input.coilWidthMm) * 100);
      const canSaveOffcut = remnantWidthMm >= input.minUsableOffcutWidthMm;
      const effectiveWasteMm = canSaveOffcut ? round2(totalEdgeTrimMm + kerfLossMm) : totalWasteMm;
      const effectiveWastePercent = round3((effectiveWasteMm / input.coilWidthMm) * 100);
      const utilizationPercent = round3(Math.max(0, 100 - trimWastePercent));
      const patternLabel = cuts.map(c => `${c.count}×${c.stripWidthMm}mm`).join(' + ');

      return {
        rank: 0,
        cuts,
        totalStrips: cand.totalStrips,
        usedStripWidthMm: usedStripMm,
        kerfLossMm,
        edgeTrimMm: totalEdgeTrimMm,
        remnantWidthMm,
        totalWasteMm,
        trimWastePercent,
        effectiveWastePercent,
        utilizationPercent,
        canSaveOffcut,
        patternLabel,
      };
    })
    .sort((a, b) => {
      if (Math.abs(a.trimWastePercent - b.trimWastePercent) > 1e-6) {
        return a.trimWastePercent - b.trimWastePercent;
      }
      if (a.cuts.length !== b.cuts.length) return b.cuts.length - a.cuts.length;
      return a.totalStrips - b.totalStrips;
    })
    .slice(0, input.maxPatterns)
    .map((p, idx) => ({ ...p, rank: idx + 1 }));

  return {
    coilWidthMm: input.coilWidthMm,
    edgeTrimPerSideMm: input.edgeTrimPerSideMm,
    totalEdgeTrimMm,
    bladeKerfMm: input.bladeKerfMm,
    usableWidthMm,
    minUsableOffcutWidthMm: input.minUsableOffcutWidthMm,
    patterns: scoredPatterns,
  };
}

function mapSlittingPlan(row: any): CuttingSlittingPlanDto {
  return {
    id: String(row.id),
    planNumber: String(row.planNumber),
    coilId: row.coilId ? String(row.coilId) : null,
    coilCode: String(row.coilCode),
    coilWidthMm: toNumber(row.coilWidthMm),
    coilThicknessMm: toNumber(row.coilThicknessMm),
    materialGrade: String(row.materialGrade),
    bladeKerfMm: toNumber(row.bladeKerfMm),
    edgeTrimMm: toNumber(row.edgeTrimMm),
    usedWidthMm: toNumber(row.usedWidthMm),
    remnantWidthMm: toNumber(row.remnantWidthMm),
    trimWasteMm: toNumber(row.trimWasteMm),
    trimWastePercent: toNumber(row.trimWastePercent),
    pattern: row.patternJson as SlittingPatternResult,
    status: row.status as 'PROPOSED' | 'CONVERTED' | 'COMPLETED',
    cuttingProgramId: row.cuttingProgramId ? String(row.cuttingProgramId) : null,
    cuttingProgramNumber: row.cuttingProgramNumber ? String(row.cuttingProgramNumber) : null,
    generatedOffcutId: row.generatedOffcutId ? String(row.generatedOffcutId) : null,
    generatedOffcutCode: row.generatedOffcutCode ? String(row.generatedOffcutCode) : null,
    createdBy: String(row.createdBy || 'کاربر سیستم'),
    notes: row.notes ? String(row.notes) : null,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  };
}

export async function listSlittingPlans(): Promise<CuttingSlittingPlanDto[]> {
  const prisma = getDb();
  if (typeof prisma?.cuttingSlittingPlan?.findMany !== 'function') return [];
  const rows = await prisma.cuttingSlittingPlan.findMany({
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return (rows || []).map(mapSlittingPlan);
}

export const SaveSlittingPlanSchema = z.object({
  coilId: z.string().trim().optional().nullable(),
  coilCode: z.string().trim().min(1),
  coilWidthMm: z.number().positive(),
  coilThicknessMm: z.number().positive(),
  materialGrade: z.string().trim().min(1),
  bladeKerfMm: z.number().min(0),
  edgeTrimMm: z.number().min(0),
  pattern: z.any(),
  createdBy: z.string().trim().optional().default('مهندس برنامه‌ریزی'),
  notes: z.string().trim().max(500).optional(),
});

export async function saveSlittingPlan(rawInput: z.input<typeof SaveSlittingPlanSchema>): Promise<CuttingSlittingPlanDto> {
  const parsed = SaveSlittingPlanSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new CoilSlittingError('SLITTING_SAVE_INVALID', 422, parsed.error.issues[0]?.message || 'اطلاعات الگوی برش نامعتبر است.');
  }
  const input = parsed.data;
  const pattern = input.pattern as SlittingPatternResult;
  if (!pattern || !Array.isArray(pattern.cuts) || pattern.cuts.length === 0) {
    throw new CoilSlittingError('SLITTING_PATTERN_EMPTY', 400, 'الگوی برش انتخاب‌شده خالی است.');
  }

  const prisma = getDb();
  const planNumber = `SLT-${new Date().getFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
  const created = await prisma.cuttingSlittingPlan.create({
    data: {
      planNumber,
      coilId: input.coilId || null,
      coilCode: input.coilCode,
      coilWidthMm: input.coilWidthMm,
      coilThicknessMm: input.coilThicknessMm,
      materialGrade: input.materialGrade,
      bladeKerfMm: input.bladeKerfMm,
      edgeTrimMm: input.edgeTrimMm,
      usedWidthMm: toNumber(pattern.usedStripWidthMm),
      remnantWidthMm: toNumber(pattern.remnantWidthMm),
      trimWasteMm: toNumber(pattern.totalWasteMm),
      trimWastePercent: toNumber(pattern.trimWastePercent),
      patternJson: pattern,
      status: 'PROPOSED',
      createdBy: input.createdBy,
      notes: input.notes || null,
    },
  });
  return mapSlittingPlan(created);
}

/**
 * Converts a saved `CuttingSlittingPlan` directly into a real `CuttingProgram` + `CuttingProgramRow`
 * rows inside PostgreSQL.
 */
export async function convertSlittingPlanToCuttingProgram(
  planId: string,
  opts: {
    planDateJalali?: string;
    shiftName?: string;
    machineName?: string;
    operatorName?: string;
    cutLengthMm?: number;
    actorName?: string;
  } = {},
): Promise<{ plan: CuttingSlittingPlanDto; cuttingProgram: any }> {
  const prisma = getDb();
  const now = new Date();
  const cutLengthMm = opts.cutLengthMm && opts.cutLengthMm > 0 ? opts.cutLengthMm : 1000;

  const run = async (tx: any) => {
    const plan = await tx.cuttingSlittingPlan.findFirst({
      where: { OR: [{ id: planId }, { planNumber: planId }] },
    });
    if (!plan) {
      throw new CoilSlittingError('SLITTING_PLAN_NOT_FOUND', 404, 'الگوی برشکاری یافت نشد.');
    }
    if (plan.status === 'CONVERTED' || plan.status === 'COMPLETED') {
      throw new CoilSlittingError(
        'SLITTING_PLAN_ALREADY_CONVERTED',
        409,
        `این الگو قبلاً به برنامه برشکاری ${plan.cuttingProgramNumber || ''} تبدیل شده است.`,
      );
    }

    const pattern = plan.patternJson as SlittingPatternResult;
    const thicknessMm = toNumber(plan.coilThicknessMm);
    const programNumber = `CP-SLT-${now.getFullYear()}-${randomUUID().slice(0, 5).toUpperCase()}`;

    const rowsData = (pattern.cuts || []).map((cut, idx) => {
      const stripWeightKg = round3(cut.stripWidthMm * cutLengthMm * thicknessMm * STEEL_DENSITY_KG_PER_MM3);
      return {
        rowOrder: idx + 1,
        partId: cut.partId || null,
        partNumber: cut.partCode,
        partName: cut.partName,
        plannedQty: cut.count,
        materialGrade: plan.materialGrade,
        sheetThicknessMm: thicknessMm,
        stripWidthMm: cut.stripWidthMm,
        stripLengthMm: cutLengthMm,
        piecesPerStrip: 1,
        stripWeightKg,
        unitGrossWeightKg: stripWeightKg,
        requiredStrips: cut.count,
        requiredWeightKg: round3(stripWeightKg * cut.count),
        allocatedCoilPackNumber: plan.coilCode,
        allocatedCoilWeightKg: null,
        moNumber: cut.moNumber || null,
        notes: `ایجاد خودکار از الگوی نواربری ${plan.planNumber} (پرت ${toNumber(plan.trimWastePercent)}٪)`,
      };
    });

    const program = await tx.cuttingProgram.create({
      data: {
        programNumber,
        title: `برنامه نواربری بهینه کلاف ${plan.coilCode} (${pattern.patternLabel || plan.planNumber})`,
        status: 'DRAFT',
        planDateJalali: opts.planDateJalali || now.toISOString().slice(0, 10),
        shiftName: opts.shiftName || 'صبح',
        machineName: opts.machineName || 'خط اسلیتر / نواربری',
        operatorName: opts.operatorName || null,
        warehouseCode: 'WH-RAW',
        notes: `تولید‌شده از بهینه‌ساز برش ${plan.planNumber} — عرض باقیمانده: ${toNumber(plan.remnantWidthMm)}mm`,
        createdBy: opts.actorName || plan.createdBy,
        rows: { create: rowsData },
      },
      include: { rows: true },
    });

    const updatedPlan = await tx.cuttingSlittingPlan.update({
      where: { id: plan.id },
      data: {
        status: 'CONVERTED',
        cuttingProgramId: program.id,
        cuttingProgramNumber: program.programNumber,
      },
    });

    if (typeof tx.auditLog?.create === 'function') {
      await tx.auditLog.create({
        data: {
          action: 'SLITTING_PLAN_CONVERTED_TO_PROGRAM',
          entityName: 'CuttingSlittingPlan',
          entityId: plan.id,
          newValues: {
            planNumber: plan.planNumber,
            cuttingProgramNumber: program.programNumber,
            coilCode: plan.coilCode,
            trimWastePercent: toNumber(plan.trimWastePercent),
          },
        },
      });
    }

    return { plan: mapSlittingPlan(updatedPlan), cuttingProgram: program };
  };

  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(run, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 15000 });
  }
  return run(prisma);
}

/**
 * Completes a cutting slitting plan and automatically registers the usable leftover strip
 * as a `UsableOffcut` record in PostgreSQL when `remnantWidthMm >= minOffcutWidthMm`.
 */
export async function completeSlittingPlanAndCreateOffcut(
  planId: string,
  opts: {
    actualRemnantWidthMm?: number;
    remnantLengthMm?: number;
    actualRemnantWeightKg?: number;
    rackLocation?: string;
    minOffcutWidthMm?: number;
    actorName?: string;
  } = {},
): Promise<{ plan: CuttingSlittingPlanDto; createdOffcut: any | null }> {
  const prisma = getDb();
  const minOffcutWidthMm = opts.minOffcutWidthMm ?? 50;
  const now = new Date();

  const run = async (tx: any) => {
    const plan = await tx.cuttingSlittingPlan.findFirst({
      where: { OR: [{ id: planId }, { planNumber: planId }] },
    });
    if (!plan) {
      throw new CoilSlittingError('SLITTING_PLAN_NOT_FOUND', 404, 'الگوی برشکاری یافت نشد.');
    }
    if (plan.status === 'COMPLETED') {
      throw new CoilSlittingError('SLITTING_PLAN_ALREADY_COMPLETED', 409, 'این الگوی برش قبلاً تکمیل شده است.');
    }

    const remnantWidthMm =
      opts.actualRemnantWidthMm != null && opts.actualRemnantWidthMm >= 0
        ? round2(opts.actualRemnantWidthMm)
        : toNumber(plan.remnantWidthMm);
    const remnantLengthMm = opts.remnantLengthMm && opts.remnantLengthMm > 0 ? round2(opts.remnantLengthMm) : 1000;
    const thicknessMm = toNumber(plan.coilThicknessMm);

    let createdOffcut: any = null;
    if (remnantWidthMm >= minOffcutWidthMm && typeof tx.usableOffcut?.create === 'function') {
      const weightKg =
        opts.actualRemnantWeightKg && opts.actualRemnantWeightKg > 0
          ? round3(opts.actualRemnantWeightKg)
          : round3(remnantWidthMm * remnantLengthMm * thicknessMm * STEEL_DENSITY_KG_PER_MM3);
      const offcutCode = `OFF-SLT-${now.getFullYear()}-${randomUUID().slice(0, 5).toUpperCase()}`;

      createdOffcut = await tx.usableOffcut.create({
        data: {
          offcutCode,
          sourceCoilPackNumber: plan.coilCode,
          sourceCuttingProgramNumber: plan.cuttingProgramNumber || plan.planNumber,
          materialGrade: plan.materialGrade,
          thicknessMm,
          widthMm: remnantWidthMm,
          lengthMm: remnantLengthMm,
          sheetCount: 1,
          weightKg,
          warehouseCode: 'WH-OFFCUT',
          rackLocation: opts.rackLocation || 'قفسه نوار مازاد برشکاری',
          status: 'AVAILABLE',
          createdBy: opts.actorName || plan.createdBy,
          notes: `ثبت خودکار از باقیمانده الگوی برش ${plan.planNumber} (کلاف ${plan.coilCode})`,
        },
      });
    }

    const updatedPlan = await tx.cuttingSlittingPlan.update({
      where: { id: plan.id },
      data: {
        status: 'COMPLETED',
        remnantWidthMm,
        ...(createdOffcut
          ? {
              generatedOffcutId: createdOffcut.id,
              generatedOffcutCode: createdOffcut.offcutCode,
            }
          : {}),
      },
    });

    if (typeof tx.auditLog?.create === 'function') {
      await tx.auditLog.create({
        data: {
          action: 'SLITTING_PLAN_COMPLETED',
          entityName: 'CuttingSlittingPlan',
          entityId: plan.id,
          newValues: {
            planNumber: plan.planNumber,
            remnantWidthMm,
            generatedOffcutCode: createdOffcut?.offcutCode || null,
          },
        },
      });
    }

    return { plan: mapSlittingPlan(updatedPlan), createdOffcut };
  };

  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(run, { isolationLevel: 'Serializable', maxWait: 10000, timeout: 15000 });
  }
  return run(prisma);
}
