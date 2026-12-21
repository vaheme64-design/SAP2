import assert from 'node:assert/strict';
import {
  __setSlittingPrismaForTests,
  CoilSlittingError,
  completeSlittingPlanAndCreateOffcut,
  convertSlittingPlanToCuttingProgram,
  optimizeCoilSlitting1D,
  saveSlittingPlan,
} from '../src/server/services/coilSlittingOptimizer';

function createSlittingMockPrisma() {
  const plans: any[] = [];
  const programs: any[] = [];
  const offcuts: any[] = [];
  const audits: any[] = [];

  const db: any = {
    $transaction: async (fn: any) => fn(db),
    cuttingSlittingPlan: {
      findFirst: async ({ where }: any) => {
        if (where?.OR) {
          return (
            plans.find(p => where.OR.some((c: any) => (c.id && p.id === c.id) || (c.planNumber && p.planNumber === c.planNumber))) ||
            null
          );
        }
        return null;
      },
      findMany: async () => [...plans].reverse(),
      create: async ({ data }: any) => {
        const rec = {
          id: `slt-${plans.length + 1}`,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        plans.push(rec);
        return rec;
      },
      update: async ({ where, data }: any) => {
        const rec = plans.find(p => p.id === where.id);
        Object.assign(rec, data, { updatedAt: new Date() });
        return rec;
      },
    },
    cuttingProgram: {
      create: async ({ data }: any) => {
        const rec = {
          id: `cp-${programs.length + 1}`,
          ...data,
          rows: data.rows?.create || [],
        };
        programs.push(rec);
        return rec;
      },
    },
    usableOffcut: {
      create: async ({ data }: any) => {
        const rec = { id: `off-${offcuts.length + 1}`, ...data };
        offcuts.push(rec);
        return rec;
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        audits.push(data);
        return data;
      },
    },
    _debug: { plans, programs, offcuts, audits },
  };
  return db;
}

async function run() {
  // 1. Exact 1D knapsack accounting with kerf & edge trim (no float drift)
  const opt = optimizeCoilSlitting1D({
    coilWidthMm: 1250,
    edgeTrimPerSideMm: 10,
    bladeKerfMm: 1.5,
    minUsableOffcutWidthMm: 50,
    maxPatterns: 5,
    demands: [
      { id: 'd1', partCode: 'A', partName: 'نوار ۳۰۰', stripWidthMm: 300 },
      { id: 'd2', partCode: 'B', partName: 'نوار ۲۰۰', stripWidthMm: 200 },
    ],
  });
  assert.equal(opt.totalEdgeTrimMm, 20);
  assert.equal(opt.usableWidthMm, 1230);
  assert.ok(opt.patterns.length > 0);
  for (const p of opt.patterns) {
    const sum = p.usedStripWidthMm + p.kerfLossMm + p.edgeTrimMm + p.remnantWidthMm;
    assert.ok(Math.abs(sum - opt.coilWidthMm) < 0.01, `Sum mismatch: ${sum} vs ${opt.coilWidthMm}`);
  }
  // Best pattern should fit 4×300 (1200 + 3×1.5 kerf = 1204.5 <= 1230) or 6×200 (1200 + 5×1.5 = 1207.5 <= 1230)
  assert.equal(opt.patterns[0].rank, 1);
  assert.equal(opt.patterns[0].usedStripWidthMm, 1200);
  assert.equal(opt.patterns[0].totalWasteMm, 50);
  assert.equal(opt.patterns[0].trimWastePercent, 4);

  // 2. Respect requiredStrips cap and flag usable remnant offcut
  const capped = optimizeCoilSlitting1D({
    coilWidthMm: 1000,
    edgeTrimPerSideMm: 10,
    bladeKerfMm: 2,
    minUsableOffcutWidthMm: 50,
    demands: [
      { id: 'd1', partCode: 'A', partName: 'نوار ۳۰۰', stripWidthMm: 300, requiredStrips: 2 },
    ],
  });
  assert.equal(capped.patterns[0].totalStrips, 2);
  assert.equal(capped.patterns[0].remnantWidthMm, 378); // 980 - (600 + 2) = 378
  assert.equal(capped.patterns[0].canSaveOffcut, true);

  // 3. Reject invalid edge trim exceeding coil width
  assert.throws(
    () =>
      optimizeCoilSlitting1D({
        coilWidthMm: 100,
        edgeTrimPerSideMm: 60,
        demands: [{ id: 'd1', partCode: 'A', partName: 'نوار', stripWidthMm: 20 }],
      }),
    (err: unknown) => err instanceof CoilSlittingError && err.code === 'SLITTING_NO_USABLE_WIDTH',
  );

  // 4. Save plan → convert to CuttingProgram → prevent double conversion → complete & auto-create UsableOffcut
  const mock = createSlittingMockPrisma();
  __setSlittingPrismaForTests(mock);
  try {
    const saved = await saveSlittingPlan({
      coilCode: 'PK-1250-A',
      coilWidthMm: 1000,
      coilThicknessMm: 0.8,
      materialGrade: 'ST14',
      bladeKerfMm: 2,
      edgeTrimMm: 20,
      pattern: capped.patterns[0],
      createdBy: 'مهندس برشکاری',
    });
    assert.equal(saved.status, 'PROPOSED');

    const converted = await convertSlittingPlanToCuttingProgram(saved.id, {
      cutLengthMm: 1000,
      actorName: 'مهندس برشکاری',
    });
    assert.equal(converted.plan.status, 'CONVERTED');
    assert.ok(converted.plan.cuttingProgramNumber?.startsWith('CP-SLT-'));
    assert.equal(mock._debug.programs.length, 1);
    assert.equal(mock._debug.programs[0].rows.length, 1);

    await assert.rejects(
      () => convertSlittingPlanToCuttingProgram(saved.id),
      (err: unknown) => err instanceof CoilSlittingError && err.code === 'SLITTING_PLAN_ALREADY_CONVERTED',
    );

    const completed = await completeSlittingPlanAndCreateOffcut(saved.id, {
      minOffcutWidthMm: 50,
      remnantLengthMm: 1000,
      actorName: 'اپراتور اسلیتر',
    });
    assert.equal(completed.plan.status, 'COMPLETED');
    assert.ok(completed.createdOffcut);
    assert.equal(mock._debug.offcuts.length, 1);
    assert.equal(mock._debug.offcuts[0].status, 'AVAILABLE');
    assert.equal(mock._debug.offcuts[0].widthMm, 378);

    // 5. Small remnant below minOffcutWidthMm skips UsableOffcut creation
    const savedSmall = await saveSlittingPlan({
      coilCode: 'PK-1250-B',
      coilWidthMm: 1250,
      coilThicknessMm: 0.8,
      materialGrade: 'ST14',
      bladeKerfMm: 1.5,
      edgeTrimMm: 20,
      pattern: opt.patterns[0],
      createdBy: 'مهندس برشکاری',
    });
    const completedSmall = await completeSlittingPlanAndCreateOffcut(savedSmall.id, {
      minOffcutWidthMm: 50,
    });
    assert.equal(completedSmall.createdOffcut, null);
    assert.equal(mock._debug.offcuts.length, 1);

    console.log('test-coil-slitting-optimizer: 5/5 checks PASSED');
  } finally {
    __setSlittingPrismaForTests(null);
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
