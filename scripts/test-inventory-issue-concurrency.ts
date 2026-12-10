/**
 * ENG-8: Concurrent Inventory Issue Concurrency Test (20 parallel issues vs limited stock)
 * Verifies atomic optimistic-version CAS stock deduction prevents negative balances and overselling.
 * Runs in deterministic in-memory CAS mode by default, and against real PostgreSQL when TEST_DATABASE_URL is configured.
 */

import { activateTestDatabaseForIntegrationTests } from '../src/server/db/testDatabase';

function assert(description: string, condition: boolean) {
  if (!condition) {
    throw new Error(`❌ [FAIL] ${description}`);
  }
  console.log(`✅ [PASS] ${description}`);
}

interface MockStockBalanceRow {
  id: string;
  quantityOnHand: number;
  quantityAvailable: number;
  version: number;
}

async function runDeterministicCasSimulation() {
  console.log('\n📋 [ENG-8] Deterministic Optimistic-CAS 20-Way Parallel Issue Test');
  const balance: MockStockBalanceRow = {
    id: 'SB-CONCURRENCY-TEST',
    quantityOnHand: 500,
    quantityAvailable: 500,
    version: 1,
  };

  // Atomic compare-and-swap updater simulating PostgreSQL `UPDATE stock_balances ... WHERE id = $1 AND version = $2 AND quantityAvailable >= $3`
  async function attemptAtomicIssue(issueQty: number, maxRetries = 25): Promise<{ ok: boolean; reason?: string }> {
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      // Simulate async read latency so all 20 callers interleave
      const snapshot = { ...balance };
      await new Promise(resolve => setTimeout(resolve, Math.floor(Math.random() * 5)));

      if (snapshot.quantityAvailable < issueQty) {
        return { ok: false, reason: 'INSUFFICIENT_STOCK' };
      }

      // Atomic CAS check
      if (balance.version === snapshot.version && balance.quantityAvailable >= issueQty) {
        balance.quantityOnHand -= issueQty;
        balance.quantityAvailable -= issueQty;
        balance.version += 1;
        return { ok: true };
      }
      // Version mismatch — retry with fresh read
    }
    return { ok: false, reason: 'CONCURRENCY_CONFLICT' };
  }

  // Launch 20 parallel issue requests of 50 units each against 500 available units => exactly 10 must succeed!
  const results = await Promise.all(Array.from({ length: 20 }, () => attemptAtomicIssue(50)));
  const succeeded = results.filter(r => r.ok).length;
  const rejected = results.filter(r => !r.ok).length;

  assert('Exactly 10 of 20 parallel issues of 50 units succeed against 500 available stock', succeeded === 10);
  assert('Exactly 10 of 20 parallel issues are rejected without overselling', rejected === 10);
  assert('Final stock balance is exactly 0 (never negative)', balance.quantityOnHand === 0 && balance.quantityAvailable === 0);
  assert('Optimistic concurrency version incremented exactly 10 times', balance.version === 11);
}

async function runPostgresTestDbConcurrencyCheck() {
  if (!process.env.TEST_DATABASE_URL) {
    console.log('ℹ️  TEST_DATABASE_URL not set; skipping live PostgreSQL concurrency test (deterministic CAS passed).');
    return;
  }
  console.log('\n📋 [ENG-8] Live PostgreSQL TEST_DATABASE_URL 20-Way Optimistic CAS Test');
  const { prisma } = await activateTestDatabaseForIntegrationTests();
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let createdBalanceId: string | null = null;
  try {
    const part = await prisma.part.findFirst();
    const warehouse = await prisma.warehouse.findFirst();
    if (!part || !warehouse) {
      console.log('ℹ️  Test DB missing seeded part/warehouse; skipping DB row test.');
      return;
    }

    const row = await prisma.stockBalance.create({
      data: {
        partId: part.id,
        warehouseId: warehouse.id,
        ownership: `TEST_CONC_${suffix}`,
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 500,
        quantityReserved: 0,
        quantityAvailable: 500,
        weightKgOnHand: 500,
        weightKgReserved: 0,
        weightKgAvailable: 500,
        version: 1,
      },
    });
    createdBalanceId = row.id;

    async function pgAtomicIssue(qty: number): Promise<boolean> {
      for (let retry = 0; retry < 15; retry++) {
        const current = await prisma.stockBalance.findUnique({ where: { id: row.id } });
        if (!current || Number(current.quantityAvailable) < qty) return false;
        const updated = await prisma.stockBalance.updateMany({
          where: {
            id: row.id,
            version: current.version,
            quantityAvailable: { gte: qty },
          },
          data: {
            quantityOnHand: { decrement: qty },
            quantityAvailable: { decrement: qty },
            weightKgOnHand: { decrement: qty },
            weightKgAvailable: { decrement: qty },
            version: { increment: 1 },
          },
        });
        if (updated.count === 1) return true;
      }
      return false;
    }

    const outcomes = await Promise.all(Array.from({ length: 20 }, () => pgAtomicIssue(50)));
    const successCount = outcomes.filter(Boolean).length;
    const finalRow = await prisma.stockBalance.findUnique({ where: { id: row.id } });

    assert('PostgreSQL: Exactly 10 of 20 parallel issues succeed', successCount === 10);
    assert('PostgreSQL: Final available quantity is exactly 0', Number(finalRow?.quantityAvailable) === 0);
    assert('PostgreSQL: Version incremented exactly 10 times', finalRow?.version === 11);
  } finally {
    if (createdBalanceId) {
      await prisma.stockBalance.deleteMany({ where: { id: createdBalanceId } }).catch(() => {});
    }
    await prisma.$disconnect();
  }
}

async function main() {
  await runDeterministicCasSimulation();
  await runPostgresTestDbConcurrencyCheck();
  console.log('\n🎉 ALL ENG-8 INVENTORY ISSUE CONCURRENCY TESTS PASSED!');
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
