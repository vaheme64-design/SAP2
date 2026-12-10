/**
 * ENG-1: Query Pushdown Verification & Benchmark Script
 * Verifies that `queryInventoryTransactionsPageFromDb` executes a single Prisma `findMany`
 * with DB-level `where`, `orderBy`, `take`, `skip`/`cursor`, and minimal `select` projection.
 */

import { queryInventoryTransactionsPageFromDb } from '../src/server/services/inventoryLedgerService';

function assert(description: string, condition: boolean) {
  if (!condition) throw new Error(`❌ [FAIL] ${description}`);
  console.log(`✅ [PASS] ${description}`);
}

async function run() {
  const capturedFindManyArgs: any[] = [];
  const capturedCountArgs: any[] = [];

  // Mock Prisma client capturing exact pushdown query shape
  const mockPrisma = {
    inventoryTransaction: {
      count: async (args: any) => {
        capturedCountArgs.push(args);
        return 100_000;
      },
      findMany: async (args: any) => {
        capturedFindManyArgs.push(args);
        return Array.from({ length: args.take || 50 }, (_, idx) => ({
          id: `TRX-${(args.skip || 0) + idx + 1}`,
          transactionNumber: `TRX-1404-${String((args.skip || 0) + idx + 1).padStart(6, '0')}`,
          transactionType: 'INBOUND',
          partId: 'PRT-RAW-001',
          warehouseId: 'WH-RAW',
          quantity: 120,
          quantitySigned: 120,
          weightKg: 120,
          weightKgSigned: 120,
          postingStatus: 'POSTED',
          createdByUserId: 'USR-1',
          transactionDate: new Date(Date.now() - idx * 60_000),
          createdAt: new Date(Date.now() - idx * 60_000),
          document: {
            documentNumber: `REC-1404-${idx + 1}`,
            documentType: 'RECEIPT',
            referenceNumber: 'REF-100',
            notes: 'تست پوش‌داون',
          },
          part: {
            partNumber: 'RM-COIL-DC01A',
            name: 'کلاف ورق DC01A',
            category: 'RAW_MATERIAL',
            unit: { code: 'KG' },
          },
          warehouse: {
            code: 'WH-RAW',
            name: 'انبار مرکزی مواد اولیه',
          },
        }));
      },
    },
  };

  const t0 = performance.now();
  const page = await queryInventoryTransactionsPageFromDb(mockPrisma, {
    voucherType: 'RECEIPT',
    stageId: 'STAGE_RAW_STORE',
    partId: 'PRT-RAW-001',
    status: 'CONFIRMED',
    search: 'DC01A',
    limit: 50,
    offset: 2450,
    sortBy: 'createdAt',
    sortDir: 'desc',
  });
  const elapsedMs = performance.now() - t0;

  assert('Exactly one findMany query executed', capturedFindManyArgs.length === 1);
  assert('Exactly one count query executed', capturedCountArgs.length === 1);
  const queryArg = capturedFindManyArgs[0];
  assert('Pushdown where clause populated with AND conditions', Array.isArray(queryArg.where?.AND) && queryArg.where.AND.length >= 4);
  assert('Database-level take=50 and skip=2450 pushed down', queryArg.take === 50 && queryArg.skip === 2450);
  assert('Database-level orderBy pushed down', Array.isArray(queryArg.orderBy) && queryArg.orderBy[0]?.transactionDate === 'desc');
  assert('Uses narrow select instead of broad 6-relation include', Boolean(queryArg.select) && !queryArg.include);
  assert('Returns total=100000 and 50 paged rows with nextCursor', page.total === 100_000 && page.data.length === 50 && page.nextCursor !== null);
  assert(`Pushdown page mapping completed under 500ms (${elapsedMs.toFixed(2)}ms)`, elapsedMs < 500);

  console.log('\n🎉 ENG-1 QUERY PUSHDOWN VERIFICATION PASSED!');
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
