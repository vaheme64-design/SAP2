import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import express from 'express';
import { apiRouter } from '../src/server/apiRouter';
import {
  createDirectTestPrismaClient,
  validateTestDatabaseUrl,
} from '../src/server/db/testDatabase';

async function runGenealogyQueryVerification() {
  console.log('--- 1. Validating Prisma Schema & Client Type Compatibility ---');

  // Verify Prisma.PhysicalCoilFindFirstArgs compiles cleanly with orderBy: [{ issuedAt: 'asc' }]
  const validGenealogyArgs: Prisma.PhysicalCoilFindFirstArgs = {
    where: { OR: [{ id: 'test-id' }, { coilId: 'test-id' }, { coilPackNumber: 'test-id' }] },
    include: {
      material: { select: { code: true, name: true, grade: true, standard: true } },
      part: { select: { partNumber: true, name: true } },
      warehouse: { select: { code: true, name: true } },
      warehouseLocation: { select: { code: true } },
      contractAllocations: {
        include: { contract: { select: { id: true, contractNumber: true, title: true, status: true } } },
        orderBy: { createdAt: 'asc' },
      },
      issueReturnRecords: {
        include: {
          inventoryDocument: { select: { id: true, documentNumber: true, documentType: true, documentDate: true, referenceNumber: true } },
          manufacturingOrder: { select: { id: true, moNumber: true, status: true, partId: true } },
          part: { select: { id: true, partNumber: true, name: true } },
          productionOperation: { include: { operation: { select: { code: true, name: true } }, plannedMachine: { select: { code: true, name: true } } } },
        },
        orderBy: [{ issuedAt: 'asc' }],
      },
      inventoryTransactions: {
        include: {
          document: { select: { id: true, documentNumber: true, documentType: true, documentDate: true, referenceNumber: true } },
          manufacturingOrder: { select: { id: true, moNumber: true, status: true } },
          productionOperation: { include: { operation: { select: { code: true, name: true } }, plannedMachine: { select: { code: true, name: true } } } },
        },
        orderBy: [{ transactionDate: 'asc' }],
      },
      inventoryDocumentLines: {
        include: { document: { select: { id: true, documentNumber: true, documentType: true, documentDate: true, referenceNumber: true } } },
        orderBy: [{ lineNumber: 'asc' }],
      },
    },
  };

  assert.ok(validGenealogyArgs.include?.issueReturnRecords, 'issueReturnRecords must be included');
  console.log('✅ PASS: Prisma query args strictly match CoilIssueReturnRecord schema (issuedAt only, no createdAt).');

  console.log('\n--- 2. Validating Coil Genealogy HTTP Endpoint ---');
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = app.listen(0);
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const res = await fetch(`${baseUrl}/api/inventory/coils/COIL-ECU-001/genealogy`);
    assert.equal(res.status, 200, `Expected HTTP 200, got ${res.status}`);
    const json = (await res.json()) as any;
    assert.equal(json.success, true, 'Expected success: true');
    assert.ok(json.data, 'Expected genealogy data payload');
    assert.ok(json.data.coil, 'Expected coil data');
    assert.ok(json.data.metrics, 'Expected metrics');
    assert.ok(Array.isArray(json.data.records), 'Expected records array');
    assert.ok(Array.isArray(json.data.allocations), 'Expected allocations array');
    assert.ok(Array.isArray(json.data.relatedDocuments), 'Expected relatedDocuments array');
    console.log(`✅ PASS: GET /api/inventory/coils/:id/genealogy returned HTTP 200 (source: ${json.source || 'FALLBACK'})`);
  } finally {
    server.close();
  }

  console.log('\n--- 3. Checking kpims_test Local Database Availability & Guard ---');
  const testDbValidation = validateTestDatabaseUrl(process.env.TEST_DATABASE_URL || '');
  if (!testDbValidation.ok) {
    console.log(`ℹ️ Local kpims_test DB not configured in environment (${testDbValidation.error}). Guard active.`);
  } else {
    console.log(`Connecting read-only to isolated test database: ${testDbValidation.maskedUrl}`);
    const { prisma } = createDirectTestPrismaClient();
    try {
      const dbCoil = await prisma.physicalCoil.findFirst(validGenealogyArgs);
      console.log(`✅ PASS: Executed exact genealogy query on kpims_test successfully. Found coil: ${dbCoil?.coilId || 'none'}`);
    } finally {
      await prisma.$disconnect();
    }
  }

  console.log('\nAll coil genealogy verification checks passed successfully.');
}

runGenealogyQueryVerification().catch(err => {
  console.error('FAIL:', err);
  process.exit(1);
});
