/**
 * =========================================================================
 * KPIMS — WP-MRP-1C Isolated PostgreSQL Integration Test Suite
 * =========================================================================
 * Exercises real Prisma queries, PostgreSQL relations, live Express HTTP
 * routes, and fresh-client reload persistence strictly against `kpims_test`.
 *
 * SAFETY INVARIANTS:
 *   1. Reads ONLY `TEST_DATABASE_URL` (never falls back to `DATABASE_URL`).
 *   2. Explicitly rejects Supabase / cloud-production hostnames and any
 *      database other than `kpims_test` (both URL and `current_database()`).
 *   3. Creates uniquely nonced records and deletes ONLY records created by
 *      this run in `finally` (never truncates or mutates seed/prod data).
 *
 * Usage on VPS (against isolated local `kpims_test`):
 *   TEST_DATABASE_URL="postgresql://<user>:<pass>@127.0.0.1:5432/kpims_test" \
 *     npx tsx scripts/test-wp-mrp-1c-pg-integration.ts
 * =========================================================================
 */

import express from 'express';
import type { Server } from 'node:http';
import type { PrismaClient } from '@prisma/client';
import {
  activateTestDatabaseForIntegrationTests,
  assertConnectedToTestDatabase,
  clearTestDatabaseOverride,
  createDirectTestPrismaClient,
  REQUIRED_TEST_DATABASE_NAME,
  validateTestDatabaseUrl,
} from '../src/server/db/testDatabase';
import { apiRouter, loadInventoryAppState } from '../src/server/apiRouter';
import { createManufacturingOrderDb } from '../src/server/services/productionWipService';
import { postWipProductionAtomically } from '../src/server/wipProductionLedger';
import {
  autoReserveMoMaterialsInDbTransaction,
  postInventoryDocumentInTransaction,
  queryInventoryDocumentsFromDb,
} from '../src/server/services/inventoryLedgerService';
import { loadMrpRuntimeSnapshotFromDb } from '../src/server/relationalMrpReadModel';
import { runFullMrp } from '../src/server/mrpEngine';
import type { InventoryDocument, SapMovementType } from '../src/types/inventory';
import type { AdvancedBomDefinition } from '../src/types/bomAndParallelFlow';

const FORBIDDEN_PROD_HOST_PATTERNS: readonly RegExp[] = [
  /\.supabase\.co$/i,
  /\.supabase\.com$/i,
  /\.supabase\.net$/i,
  /pooler\.supabase\./i,
  /\.rds\.amazonaws\.com$/i,
  /\.neon\.tech$/i,
  /\.render\.com$/i,
];

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`FAIL: ${message}`);
  }
  console.log(`PASS: ${message}`);
}

function assertClose(actual: number, expected: number, tolerance: number, label: string) {
  assert(
    Math.abs(actual - expected) <= tolerance,
    `${label} (expected=${expected}, actual=${actual}, tol=${tolerance})`
  );
}

/**
 * Defense-in-depth URL guard on top of `validateTestDatabaseUrl`:
 * explicitly rejects Supabase and cloud-production hosts even if someone
 * created a database named `kpims_test` on a remote production cluster.
 */
export function assertStrictLocalKpimsTestUrl(rawUrl: string | undefined): {
  url: string;
  maskedUrl: string;
  host: string;
} {
  const validation = validateTestDatabaseUrl(rawUrl);
  if (!validation.ok) {
    throw new Error(validation.error);
  }
  const hostLower = validation.host.toLowerCase();
  for (const pattern of FORBIDDEN_PROD_HOST_PATTERNS) {
    if (pattern.test(hostLower)) {
      throw new Error(
        `SAFETY ABORT: Refusing to run WP-MRP-1C PostgreSQL integration test against production/Supabase host "${validation.host}" (${validation.maskedUrl}). Only isolated local "${REQUIRED_TEST_DATABASE_NAME}" is permitted.`
      );
    }
  }
  return {
    url: validation.url,
    maskedUrl: validation.maskedUrl,
    host: validation.host,
  };
}

/**
 * Local document mapper mirroring `apiRouter.ts:mapDbDocumentToInventoryDocument`
 * for direct fresh-PrismaClient reload verification (zero shared in-memory state).
 */
function mapDbDocForReloadCheck(
  dbDoc: any,
  auditPostedDoc?: Partial<InventoryDocument> | null
): InventoryDocument {
  const docTypeMap: Record<string, InventoryDocument['documentType']> = {
    RECEIPT: 'RECEIPT_FINISHED_GOODS',
    ISSUE: 'ISSUE_FINISHED_GOODS',
    TRANSFER: 'TRANSFER',
    ADJUSTMENT: 'ADJUSTMENT',
    REVERSAL: 'REVERSAL',
    PRODUCTION_RECEIPT: 'RECEIPT_FINISHED_GOODS',
    PRODUCTION_ISSUE: 'ISSUE_RAW_MATERIAL',
  };
  const resolvedDocType: InventoryDocument['documentType'] =
    (auditPostedDoc?.documentType as InventoryDocument['documentType']) ||
    docTypeMap[String(dbDoc.documentType || '')] ||
    'RECEIPT_FINISHED_GOODS';

  const lines = (dbDoc.lines || []).map((l: any, idx: number) => ({
    id: l.id,
    documentId: dbDoc.id,
    lineNumber: Number(l.lineNumber ?? idx + 1),
    partId: l.partId,
    partCode: l.part?.partNumber || l.partId,
    partName: l.part?.name || l.part?.partNumber || l.partId,
    quantity: Number(l.quantity ?? 0),
    unit: (l.unit?.code || 'PCS') as 'PCS' | 'KG' | 'M',
    quantityKg: Number(l.weightKg ?? 0),
    locationCode: l.location?.code || undefined,
    targetLocationCode: l.targetLocation?.code || undefined,
    ownership: (l.ownership || auditPostedDoc?.ownership || 'COMPANY_OWNED') as any,
    qualityStatus: (l.qualityStatus || 'AVAILABLE') as any,
    manufacturingOrderId:
      l.manufacturingOrderId || auditPostedDoc?.lines?.[idx]?.manufacturingOrderId || undefined,
  }));

  const refType =
    (auditPostedDoc?.referenceType as any) ||
    (dbDoc.referenceType ? String(dbDoc.referenceType) : undefined);

  return {
    id: dbDoc.id,
    documentNumber: dbDoc.documentNumber,
    documentType: resolvedDocType,
    movementType: auditPostedDoc?.movementType,
    documentDate: (dbDoc.documentDate instanceof Date
      ? dbDoc.documentDate
      : new Date(dbDoc.documentDate || Date.now())
    )
      .toISOString()
      .slice(0, 10),
    warehouseId: dbDoc.warehouse?.code || dbDoc.warehouseId,
    warehouseName: dbDoc.warehouse?.name || dbDoc.warehouseId,
    targetWarehouseId: dbDoc.targetWarehouse?.code || dbDoc.targetWarehouseId || undefined,
    ownership: (auditPostedDoc?.ownership || 'COMPANY_OWNED') as any,
    referenceType: refType,
    referenceNumber: dbDoc.referenceNumber || auditPostedDoc?.referenceNumber || undefined,
    manufacturingOrderId:
      auditPostedDoc?.manufacturingOrderId ||
      lines.find((l: any) => l.manufacturingOrderId)?.manufacturingOrderId ||
      undefined,
    documentStatus: dbDoc.documentStatus || 'CONFIRMED',
    postingStatus: dbDoc.isReversed ? 'REVERSED' : dbDoc.postingStatus || 'POSTED',
    reversalOfDocumentId: dbDoc.reversalOfId || auditPostedDoc?.reversalOfDocumentId || undefined,
    reversalOfDocumentNumber: auditPostedDoc?.reversalOfDocumentNumber || undefined,
    reversalDisposition: auditPostedDoc?.reversalDisposition,
    adjustmentReason: auditPostedDoc?.adjustmentReason || dbDoc.notes || undefined,
    auditNote: auditPostedDoc?.auditNote || dbDoc.notes || undefined,
    lines,
    totalQuantity: lines.reduce((s: number, l: any) => s + Number(l.quantity || 0), 0),
    totalWeightKg: lines.reduce((s: number, l: any) => s + Number(l.quantityKg || 0), 0),
    createdByUid: dbDoc.postedByUserId || 'SYSTEM',
    createdByName: auditPostedDoc?.createdByName || 'SYSTEM',
    postedAt: dbDoc.postedAt ? new Date(dbDoc.postedAt).toISOString() : undefined,
    createdAt: dbDoc.createdAt ? new Date(dbDoc.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: dbDoc.updatedAt ? new Date(dbDoc.updatedAt).toISOString() : new Date().toISOString(),
  };
}

async function requestJson(
  baseUrl: string,
  routePath: string,
  method: 'GET' | 'POST' = 'GET',
  body?: unknown,
  extraHeaders?: Record<string, string>
) {
  const headers: Record<string, string> = {
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(extraHeaders || {}),
  };
  const response = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

interface CreatedRecords {
  partIds: string[];
  routeIds: string[];
  moIds: string[];
  customerOrderIds: string[];
  documentIds: string[];
  stockBalanceIds: string[];
  reservationIds: string[];
  auditEntityIds: string[];
}

async function cleanupCreatedRecords(prisma: PrismaClient, created: CreatedRecords) {
  // Collect all document IDs linked to our created parts/MOs (including reversals created via HTTP)
  const extraDocs =
    created.partIds.length > 0
      ? await prisma.inventoryDocument.findMany({
          where: {
            OR: [
              { id: { in: created.documentIds } },
              { lines: { some: { partId: { in: created.partIds } } } },
            ],
          },
          select: { id: true },
        })
      : [];
  const allDocIds = Array.from(new Set([...created.documentIds, ...extraDocs.map(d => d.id)]));
  const allAuditEntityIds = Array.from(
    new Set([...created.auditEntityIds, ...allDocIds, ...created.moIds, ...created.reservationIds])
  );

  // Clean up strictly ONLY records created by this test run in reverse FK order
  if (allAuditEntityIds.length > 0) {
    await prisma.auditLog.deleteMany({
      where: { entityId: { in: allAuditEntityIds } },
    });
  }

  if (created.moIds.length > 0 || created.partIds.length > 0 || created.reservationIds.length > 0) {
    await prisma.inventoryReservation.deleteMany({
      where: {
        OR: [
          ...(created.reservationIds.length > 0 ? [{ id: { in: created.reservationIds } }] : []),
          ...(created.moIds.length > 0 ? [{ reservedForMOId: { in: created.moIds } }] : []),
          ...(created.partIds.length > 0 ? [{ partId: { in: created.partIds } }] : []),
        ],
      },
    });
  }

  if (allDocIds.length > 0 || created.moIds.length > 0 || created.partIds.length > 0) {
    // Break self-referencing reversalOfTrxId first
    await prisma.inventoryTransaction.updateMany({
      where: {
        OR: [
          ...(allDocIds.length > 0 ? [{ documentId: { in: allDocIds } }] : []),
          ...(created.moIds.length > 0 ? [{ manufacturingOrderId: { in: created.moIds } }] : []),
          ...(created.partIds.length > 0 ? [{ partId: { in: created.partIds } }] : []),
        ],
      },
      data: { reversalOfTrxId: null },
    });
    await prisma.inventoryTransaction.deleteMany({
      where: {
        OR: [
          ...(allDocIds.length > 0 ? [{ documentId: { in: allDocIds } }] : []),
          ...(created.moIds.length > 0 ? [{ manufacturingOrderId: { in: created.moIds } }] : []),
          ...(created.partIds.length > 0 ? [{ partId: { in: created.partIds } }] : []),
        ],
      },
    });
  }

  if (allDocIds.length > 0) {
    await prisma.inventoryDocumentLine.deleteMany({
      where: { documentId: { in: allDocIds } },
    });
    await prisma.inventoryDocument.updateMany({
      where: { id: { in: allDocIds } },
      data: { reversalOfId: null },
    });
    await prisma.inventoryDocument.deleteMany({
      where: { id: { in: allDocIds } },
    });
  }

  if (created.moIds.length > 0) {
    await prisma.productionActivityLog.deleteMany({
      where: { manufacturingOrderId: { in: created.moIds } },
    });
    await prisma.productionTransfer.deleteMany({
      where: { manufacturingOrderId: { in: created.moIds } },
    });
    const reports = await prisma.productionReport.findMany({
      where: { manufacturingOrderId: { in: created.moIds } },
      select: { id: true },
    });
    if (reports.length > 0) {
      await prisma.productionScrap.deleteMany({
        where: { productionReportId: { in: reports.map(r => r.id) } },
      });
    }
    await prisma.productionReport.deleteMany({
      where: { manufacturingOrderId: { in: created.moIds } },
    });
    await prisma.productionOperation.deleteMany({
      where: { manufacturingOrderId: { in: created.moIds } },
    });
    await prisma.manufacturingOrder.deleteMany({
      where: { id: { in: created.moIds } },
    });
  }

  if (created.customerOrderIds.length > 0) {
    await prisma.customerOrderLine.deleteMany({
      where: { orderId: { in: created.customerOrderIds } },
    });
    await prisma.customerOrder.deleteMany({
      where: { id: { in: created.customerOrderIds } },
    });
  }

  if (created.partIds.length > 0 || created.stockBalanceIds.length > 0) {
    await prisma.stockBalance.deleteMany({
      where: {
        OR: [
          ...(created.stockBalanceIds.length > 0 ? [{ id: { in: created.stockBalanceIds } }] : []),
          ...(created.partIds.length > 0 ? [{ partId: { in: created.partIds } }] : []),
        ],
      },
    });
  }

  if (created.routeIds.length > 0) {
    await prisma.routeOperation.deleteMany({
      where: { routeId: { in: created.routeIds } },
    });
    await prisma.partRoute.deleteMany({
      where: { id: { in: created.routeIds } },
    });
  }

  if (created.partIds.length > 0) {
    await prisma.part.deleteMany({
      where: { id: { in: created.partIds } },
    });
  }
}

async function run() {
  // Guard check mode (offline): allows verifying production/Supabase URL rejection without connecting
  if (process.argv.includes('--verify-guard')) {
    const cases: Array<{ label: string; url: string | undefined; expectPass: boolean }> = [
      { label: 'Reject empty TEST_DATABASE_URL', url: '', expectPass: false },
      {
        label: 'Reject Supabase pooler URL even if db name is kpims_test',
        url: 'postgresql://postgres:secret@aws-0-eu-central-1.pooler.supabase.com:6543/kpims_test',
        expectPass: false,
      },
      {
        label: 'Reject Supabase direct URL',
        url: 'postgresql://postgres:secret@db.abcdefg.supabase.co:5432/postgres',
        expectPass: false,
      },
      {
        label: 'Reject non-kpims_test local database',
        url: 'postgresql://kpims:secret@127.0.0.1:5432/kpims_prod',
        expectPass: false,
      },
      {
        label: 'Accept isolated local kpims_test URL',
        url: 'postgresql://kpims:secret@127.0.0.1:5432/kpims_test',
        expectPass: true,
      },
    ];
    for (const c of cases) {
      let passed = false;
      try {
        assertStrictLocalKpimsTestUrl(c.url);
        passed = true;
      } catch {
        passed = false;
      }
      assert(passed === c.expectPass, `[Guard] ${c.label}`);
    }
    console.log('✅ All offline safety guard checks passed.');
    return;
  }

  // 1. Strict URL & production/Supabase rejection BEFORE any DB connection
  const { maskedUrl } = assertStrictLocalKpimsTestUrl(process.env.TEST_DATABASE_URL);
  console.log(`→ Validated isolated test target: ${maskedUrl}`);

  const { prisma, serverVersion } = await activateTestDatabaseForIntegrationTests();
  console.log(`→ Connected to PostgreSQL ${serverVersion} (current_database() === "${REQUIRED_TEST_DATABASE_NAME}")`);

  const nonce = `WPMRP1C-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`;
  const created: CreatedRecords = {
    partIds: [],
    routeIds: [],
    moIds: [],
    customerOrderIds: [],
    documentIds: [],
    stockBalanceIds: [],
    reservationIds: [],
    auditEntityIds: [],
  };

  let server: Server | undefined;
  let freshPrisma: PrismaClient | undefined;

  try {
    // -----------------------------------------------------------------------
    // Prerequisites lookup from seeded kpims_test master data
    // -----------------------------------------------------------------------
    const [
      unitPcs,
      unitKg,
      customer,
      user,
      shift,
      rawWarehouse,
      fgWarehouse,
      scrapWarehouse,
      operations,
      activeMachines,
      capabilityCount,
    ] = await Promise.all([
      prisma.unitOfMeasure.findFirst({ where: { code: 'PCS', active: true } }),
      prisma.unitOfMeasure.findFirst({ where: { code: 'KG', active: true } }),
      prisma.customer.findFirst({ where: { active: true }, orderBy: { createdAt: 'asc' } }),
      prisma.user.findFirst({ where: { active: true }, orderBy: { id: 'asc' } }),
      prisma.shift.findFirst({ where: { active: true }, orderBy: { code: 'asc' } }),
      prisma.warehouse.findFirst({
        where: { active: true, type: 'RAW_MATERIALS' },
        include: { locations: { where: { active: true }, orderBy: { code: 'asc' }, take: 1 } },
      }),
      prisma.warehouse.findFirst({
        where: { active: true, type: 'FINISHED_GOODS' },
        include: { locations: { where: { active: true }, orderBy: { code: 'asc' }, take: 1 } },
      }),
      prisma.warehouse.findFirst({
        where: { active: true, type: 'SCRAP' },
        include: { locations: { where: { active: true }, orderBy: { code: 'asc' }, take: 1 } },
      }),
      prisma.operation.findMany({ where: { active: true }, orderBy: { code: 'asc' } }),
      prisma.machine.findMany({
        where: { active: true, status: 'ACTIVE' },
        include: { capabilities: { include: { operation: true } } },
        orderBy: { code: 'asc' },
      }),
      prisma.machineCapability.count(),
    ]);

    assert(unitPcs, 'Prerequisite: active PCS UnitOfMeasure exists in kpims_test');
    assert(unitKg, 'Prerequisite: active KG UnitOfMeasure exists in kpims_test');
    assert(customer, 'Prerequisite: active Customer exists in kpims_test');
    assert(user, 'Prerequisite: active User exists in kpims_test');
    assert(shift, 'Prerequisite: active Shift exists in kpims_test');
    assert(rawWarehouse?.locations[0], 'Prerequisite: active RAW_MATERIALS warehouse with location exists');
    assert(fgWarehouse?.locations[0], 'Prerequisite: active FINISHED_GOODS warehouse with location exists');
    assert(scrapWarehouse?.locations[0], 'Prerequisite: active SCRAP warehouse with location exists');
    assert(activeMachines.length > 0 && operations.length > 0, 'Prerequisite: active Machines and Operations exist');

    // Pick an operation + eligible machine honoring machine_capabilities (avoids BRK-CNC-01 mismatch)
    const eligiblePair = operations
      .map(op => {
        const machine =
          capabilityCount === 0
            ? activeMachines[0]
            : activeMachines.find(m =>
                m.capabilities.some(
                  c => c.operationId === op.id || (op.processType && c.operation?.processType === op.processType)
                )
              );
        return machine ? { op, machine } : null;
      })
      .find((x): x is { op: (typeof operations)[number]; machine: (typeof activeMachines)[number] } => Boolean(x));

    assert(eligiblePair, 'Prerequisite: at least one Operation has an eligible ACTIVE Machine');

    const rawLoc = rawWarehouse.locations[0];
    const fgLoc = fgWarehouse.locations[0];
    const testUser = { uid: user.id, displayName: user.fullName || 'WP-MRP-1C Test User' };
    const dueDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const todayIso = new Date().toISOString().slice(0, 10);

    // -----------------------------------------------------------------------
    // SCENARIO 1: Snapshot Isolation & Real Prisma Query Validity
    // -----------------------------------------------------------------------
    console.log('\n--- Scenario 1: Snapshot Isolation & Real PostgreSQL Read Model ---');
    let observedTxIsolationArg: string | undefined;
    let observedPgIsolationLevel: string | undefined;
    const txSpyPrisma = new Proxy(prisma, {
      get(target, prop, receiver) {
        if (prop === '$transaction') {
          return (fn: any, opts?: any) => {
            observedTxIsolationArg = opts?.isolationLevel;
            return (target.$transaction as any)(async (tx: any) => {
              const isoRows = await tx.$queryRawUnsafe('SHOW transaction_isolation');
              observedPgIsolationLevel = String(isoRows?.[0]?.transaction_isolation || '').toLowerCase();
              return fn(tx);
            }, opts);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const baselineSnap = await loadMrpRuntimeSnapshotFromDb(txSpyPrisma, {
      mapDbDocumentToInventoryDocument: mapDbDocForReloadCheck,
      fallbackParts: [],
      fallbackRoutings: [],
      fallbackCoils: [],
      fallbackBoms: [],
    });

    assert(baselineSnap.dataSource === 'POSTGRESQL', 'loadMrpRuntimeSnapshotFromDb returned POSTGRESQL snapshot');
    assert(
      observedTxIsolationArg === 'RepeatableRead' && observedPgIsolationLevel === 'repeatable read',
      `loadMrpRuntimeSnapshotFromDb uses RepeatableRead snapshot isolation (arg=${String(
        observedTxIsolationArg
      )}, pg=${String(observedPgIsolationLevel)})`
    );

    // -----------------------------------------------------------------------
    // SCENARIO 2: Final-Operation Production Completion -> FG Stock + MRP
    // -----------------------------------------------------------------------
    console.log('\n--- Scenario 2: Final-Operation Production Completion + MRP Recalculation ---');
    const partFinal = await prisma.part.create({
      data: {
        partNumber: `${nonce}-FG-FINAL`,
        name: `قطعه تست مرحله نهایی ${nonce}`,
        category: 'FINISHED_GOOD',
        unitId: unitPcs.id,
        weightNetKg: 0.45,
        weightGrossKg: 0.5,
        active: true,
      },
    });
    created.partIds.push(partFinal.id);

    const routeFinal = await prisma.partRoute.create({
      data: {
        partId: partFinal.id,
        version: 'V1-FINAL',
        status: 'ACTIVE',
        isDefault: true,
        operations: {
          create: [
            {
              operationId: eligiblePair.op.id,
              stepNumber: 10,
              stepCode: 'OP10_FINAL',
              stepName: 'عملیات نهایی تست MRP',
              machineId: eligiblePair.machine.id,
              setupTimeMin: 5,
              standardCycleTimeSec: 15,
              scrapNormPercent: 0,
              transferBatchQty: 100,
            },
          ],
        },
      },
    });
    created.routeIds.push(routeFinal.id);

    const coFinal = await prisma.customerOrder.create({
      data: {
        orderNumber: `${nonce}-CO-FINAL`,
        customerId: customer.id,
        orderDate: new Date(),
        requestedDeliveryDate: dueDate,
        documentStatus: 'CONFIRMED',
        orderLines: {
          create: [
            {
              partId: partFinal.id,
              lineNumber: 1,
              orderedQty: 1000,
              deliveredQty: 0,
              requestedDate: dueDate,
              status: 'PENDING',
            },
          ],
        },
      },
    });
    created.customerOrderIds.push(coFinal.id);

    const srcBalFinal = await prisma.stockBalance.create({
      data: {
        partId: partFinal.id,
        warehouseId: rawWarehouse.id,
        locationId: rawLoc.id,
        ownership: 'COMPANY_OWNED',
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 1000,
        quantityReserved: 0,
        quantityAvailable: 1000,
        weightKgOnHand: 450,
        weightKgReserved: 0,
        weightKgAvailable: 450,
      },
    });
    created.stockBalanceIds.push(srcBalFinal.id);

    const moFinalDto = await createManufacturingOrderDb({
      partId: partFinal.id,
      routingId: routeFinal.id,
      targetQuantity: 1000,
      initialInputQuantity: 1000,
      sourceStockBalanceId: srcBalFinal.id,
      notes: 'WP-MRP-1C final-op completion test',
      createdBy: testUser.displayName,
      createdByUserId: user.id,
    });
    created.moIds.push(moFinalDto.id);

    const dbMoFinal = await prisma.manufacturingOrder.findUnique({
      where: { id: moFinalDto.id },
      include: { operations: { orderBy: [{ sequence: 'asc' }, { stepNumber: 'asc' }] } },
    });
    assert(dbMoFinal && dbMoFinal.operations.length === 1, 'Final-op test MO created with 1 operation');
    const opFinal = dbMoFinal.operations[0];

    const finalPost = await postWipProductionAtomically({
      wipManufacturingOrderId: dbMoFinal.id,
      wipOperationId: opFinal.id,
      idempotencyKey: `${nonce}-FINAL-600`,
      machineId: opFinal.plannedMachineId || eligiblePair.machine.id,
      shiftId: shift.id,
      createdByUserId: user.id,
      goodQty: 600,
      scrapQty: 0,
      reworkQty: 0,
      rejectedQty: 0,
      operatorName: testUser.displayName,
      expectedVersion: opFinal.version,
    });
    assert(!finalPost.duplicate && Number(finalPost.report.goodQuantity) === 600, 'Posted 600 good PCS on final operation');

    const [reloadedMoFinal, directFgTrxs] = await Promise.all([
      prisma.manufacturingOrder.findUnique({ where: { id: dbMoFinal.id } }),
      prisma.inventoryTransaction.findMany({
        where: {
          manufacturingOrderId: dbMoFinal.id,
          partId: partFinal.id,
          transactionType: 'INBOUND',
          postingStatus: 'POSTED',
          warehouse: { type: 'FINISHED_GOODS' },
        },
      }),
    ]);
    assert(Number(reloadedMoFinal?.completedQty) === 600, 'ManufacturingOrder.completedQty incremented to 600');
    assert(
      directFgTrxs.length === 1 && Number(directFgTrxs[0].quantity) === 600 && directFgTrxs[0].documentId === null,
      'Final-op completion wrote direct FINISHED_GOODS InventoryTransaction linked to MO'
    );

    const snapAfterFinal = await loadMrpRuntimeSnapshotFromDb(prisma, {
      mapDbDocumentToInventoryDocument: mapDbDocForReloadCheck,
      fallbackParts: [],
      fallbackRoutings: [],
      fallbackCoils: [],
      fallbackBoms: [],
    });
    const mrpAfterFinal = runFullMrp({
      partIds: [partFinal.id],
      horizonDays: 30,
      includeWip: true,
      includeConsignment: true,
      referenceDate: todayIso,
      runtimeSnapshot: snapAfterFinal,
    });
    const rowFinal = mrpAfterFinal.parts.find(p => p.partId === partFinal.id);
    assert(rowFinal, 'MRP produced row for final-op finished good');
    assertClose(rowFinal.coveredByFgStock, 600, 0.001, 'Final-op FG stock counted once (600)');
    assertClose(
      Number(rowFinal.completedAwaitingReceipt || 0),
      0,
      0.001,
      'Final-op direct FG stock reconciles MO completedQty to 0 awaiting receipt (zero double-counting)'
    );

    // -----------------------------------------------------------------------
    // SCENARIO 3 & 4: Partial Receipt, QC-Blocked Receipt, Customer Return,
    //                 Receipt Reversal (PHYSICAL_REVERSAL vs PENDING_RERECEIPT),
    //                 and Restart/Reload Persistence
    // -----------------------------------------------------------------------
    console.log('\n--- Scenarios 3 & 4: Receipts, QC-Block, Customer Return, Reversal & Reload ---');
    const partLifecycle = await prisma.part.create({
      data: {
        partNumber: `${nonce}-FG-LIFE`,
        name: `قطعه تست چرخه رسید و ابطال ${nonce}`,
        category: 'FINISHED_GOOD',
        unitId: unitPcs.id,
        weightNetKg: 1.0,
        weightGrossKg: 1.0,
        active: true,
      },
    });
    created.partIds.push(partLifecycle.id);

    const routeLifecycle = await prisma.partRoute.create({
      data: {
        partId: partLifecycle.id,
        version: 'V1-LIFE',
        status: 'ACTIVE',
        isDefault: true,
        operations: {
          create: [
            {
              operationId: eligiblePair.op.id,
              stepNumber: 10,
              stepCode: 'OP10_LIFE',
              stepName: 'عملیات تست رسید و ابطال',
              machineId: eligiblePair.machine.id,
              setupTimeMin: 5,
              standardCycleTimeSec: 15,
              scrapNormPercent: 0,
              transferBatchQty: 100,
            },
          ],
        },
      },
    });
    created.routeIds.push(routeLifecycle.id);

    const coLifecycle = await prisma.customerOrder.create({
      data: {
        orderNumber: `${nonce}-CO-LIFE`,
        customerId: customer.id,
        orderDate: new Date(),
        requestedDeliveryDate: dueDate,
        documentStatus: 'CONFIRMED',
        orderLines: {
          create: [
            {
              partId: partLifecycle.id,
              lineNumber: 1,
              orderedQty: 1000,
              deliveredQty: 0,
              requestedDate: dueDate,
              status: 'PENDING',
            },
          ],
        },
      },
    });
    created.customerOrderIds.push(coLifecycle.id);

    // MO with 600 completed units awaiting warehouse FG receipt
    const moLifecycle = await prisma.manufacturingOrder.create({
      data: {
        moNumber: `${nonce}-MO-LIFE`,
        partId: partLifecycle.id,
        routeId: routeLifecycle.id,
        targetQty: 1000,
        initialInputQty: 1000,
        completedQty: 600,
        status: 'IN_PROGRESS',
        scheduledStartDate: new Date(),
        scheduledEndDate: dueDate,
        createdByName: testUser.displayName,
      },
    });
    created.moIds.push(moLifecycle.id);

    const runLifecycleMrp = async (client: PrismaClient = prisma) => {
      const snap = await loadMrpRuntimeSnapshotFromDb(client, {
        mapDbDocumentToInventoryDocument: mapDbDocForReloadCheck,
        fallbackParts: [],
        fallbackRoutings: [],
        fallbackCoils: [],
        fallbackBoms: [],
      });
      const res = runFullMrp({
        partIds: [partLifecycle.id],
        horizonDays: 30,
        includeWip: true,
        includeConsignment: true,
        referenceDate: todayIso,
        runtimeSnapshot: snap,
      });
      const row = res.parts.find(p => p.partId === partLifecycle.id);
      assert(row, 'MRP row found for lifecycle part');
      return { snap, row };
    };

    // 3A. Baseline BEFORE any FG receipt
    const { row: rowBefore } = await runLifecycleMrp();
    assertClose(rowBefore.coveredByFgStock, 0, 0.001, 'Before receipt: coveredByFgStock = 0');
    assertClose(
      Number(rowBefore.completedAwaitingReceipt || 0),
      600,
      0.001,
      'Before receipt: completedAwaitingReceipt = 600'
    );
    assertClose(rowBefore.netRequirement, 400, 0.001, 'Before receipt: netRequirement = 400');

    // Helper to build a FG receipt document
    const buildFgReceiptDoc = (params: {
      docNumber: string;
      qty: number;
      qualityStatus: 'AVAILABLE' | 'QUALITY_BLOCKED';
      referenceType: 'MANUFACTURING_ORDER' | 'PRODUCTION_REPORT' | 'CUSTOMER_RETURN';
      referenceNumber: string;
      movementType?: SapMovementType;
      manufacturingOrderId?: string;
    }): InventoryDocument => ({
      id: `TMP-${params.docNumber}`,
      documentNumber: params.docNumber,
      documentType: 'RECEIPT_FINISHED_GOODS',
      movementType: params.movementType || (params.referenceType === 'CUSTOMER_RETURN' ? '602' : '101'),
      documentDate: todayIso,
      warehouseId: fgWarehouse.code,
      warehouseName: fgWarehouse.name,
      ownership: 'COMPANY_OWNED',
      referenceType: params.referenceType,
      referenceNumber: params.referenceNumber,
      manufacturingOrderId: params.manufacturingOrderId,
      documentStatus: 'CONFIRMED',
      postingStatus: 'POSTED',
      lines: [
        {
          id: `LINE-${params.docNumber}-1`,
          documentId: `TMP-${params.docNumber}`,
          lineNumber: 1,
          partId: partLifecycle.id,
          partCode: partLifecycle.partNumber,
          partName: partLifecycle.name,
          quantity: params.qty,
          unit: 'PCS',
          quantityKg: params.qty,
          locationCode: fgLoc.code,
          ownership: 'COMPANY_OWNED',
          qualityStatus: params.qualityStatus,
          manufacturingOrderId: params.manufacturingOrderId,
        },
      ],
      totalQuantity: params.qty,
      totalWeightKg: params.qty,
      createdByUid: testUser.uid,
      createdByName: testUser.displayName,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    // 3B. Partial FG receipt: 250 AVAILABLE linked to MO
    const partialRecRes = await postInventoryDocumentInTransaction(
      buildFgReceiptDoc({
        docNumber: `${nonce}-REC-PARTIAL-250`,
        qty: 250,
        qualityStatus: 'AVAILABLE',
        referenceType: 'MANUFACTURING_ORDER',
        referenceNumber: moLifecycle.moNumber,
        manufacturingOrderId: moLifecycle.id,
      }),
      testUser,
      { prismaClient: prisma, idempotencyKey: `${nonce}-IDEMP-REC-250` }
    );
    assert(partialRecRes.success && partialRecRes.dbDocumentId, `Partial FG receipt posted (${partialRecRes.error || 'ok'})`);
    created.documentIds.push(partialRecRes.dbDocumentId);

    const { row: rowAfterPartial } = await runLifecycleMrp();
    assertClose(rowAfterPartial.coveredByFgStock, 250, 0.001, 'After partial receipt (250): coveredByFgStock = 250');
    assertClose(
      Number(rowAfterPartial.completedAwaitingReceipt || 0),
      350,
      0.001,
      'After partial receipt (250): completedAwaitingReceipt = 350 (no duplicate supply)'
    );
    assertClose(rowAfterPartial.netRequirement, 400, 0.001, 'After partial receipt (250): netRequirement stays 400');

    // 3C. Quality-blocked FG receipt: 150 QUALITY_BLOCKED linked to MO
    const qcBlockedRes = await postInventoryDocumentInTransaction(
      buildFgReceiptDoc({
        docNumber: `${nonce}-REC-QC-150`,
        qty: 150,
        qualityStatus: 'QUALITY_BLOCKED',
        referenceType: 'MANUFACTURING_ORDER',
        referenceNumber: moLifecycle.moNumber,
        manufacturingOrderId: moLifecycle.id,
      }),
      testUser,
      { prismaClient: prisma, idempotencyKey: `${nonce}-IDEMP-REC-QC-150` }
    );
    assert(qcBlockedRes.success && qcBlockedRes.dbDocumentId, `QC-blocked FG receipt posted (${qcBlockedRes.error || 'ok'})`);
    created.documentIds.push(qcBlockedRes.dbDocumentId);

    const { row: rowAfterQc } = await runLifecycleMrp();
    assertClose(
      rowAfterQc.coveredByFgStock,
      250,
      0.001,
      'After QC-blocked receipt (150): coveredByFgStock stays 250 (quarantined never available)'
    );
    assertClose(
      Number(rowAfterQc.completedAwaitingReceipt || 0),
      200,
      0.001,
      'After QC-blocked receipt (150): completedAwaitingReceipt drops to 200'
    );
    assertClose(
      Number(rowAfterQc.quarantinedFgReceiptsQty || 0),
      150,
      0.001,
      'After QC-blocked receipt (150): quarantinedFgReceiptsQty = 150'
    );
    assertClose(rowAfterQc.netRequirement, 550, 0.001, 'After QC-blocked receipt: netRequirement increases to 550');

    // 3D. Customer return: 100 AVAILABLE (must NEVER reconcile MO)
    const custRetRes = await postInventoryDocumentInTransaction(
      buildFgReceiptDoc({
        docNumber: `${nonce}-CUST-RET-100`,
        qty: 100,
        qualityStatus: 'AVAILABLE',
        referenceType: 'CUSTOMER_RETURN',
        referenceNumber: coLifecycle.orderNumber,
        movementType: '602',
      }),
      testUser,
      { prismaClient: prisma, idempotencyKey: `${nonce}-IDEMP-CUST-RET-100` }
    );
    assert(custRetRes.success && custRetRes.dbDocumentId, `Customer return posted (${custRetRes.error || 'ok'})`);
    created.documentIds.push(custRetRes.dbDocumentId);

    const custRetTxs = await prisma.inventoryTransaction.findMany({
      where: { documentId: custRetRes.dbDocumentId },
    });
    assert(
      custRetTxs.length === 1 && custRetTxs[0].manufacturingOrderId === null,
      'Customer return InventoryTransaction has manufacturingOrderId = NULL in PostgreSQL'
    );

    const { row: rowAfterCustRet } = await runLifecycleMrp();
    assertClose(
      Number(rowAfterCustRet.completedAwaitingReceipt || 0),
      200,
      0.001,
      'Customer return does NOT consume MO completedAwaitingReceipt (remains 200)'
    );
    assertClose(
      rowAfterCustRet.coveredByFgStock,
      350,
      0.001,
      'Customer return adds 100 unrestricted FG stock (250 + 100 = 350)'
    );

    // 3E. Second partial MO receipt (100 AVAILABLE) using referenceType: 'PRODUCTION_REPORT'
    // Verifies PostgreSQL stores valid DocReferenceType='MANUFACTURING_ORDER' (never NULL)
    // while audit_logs preserves fine-grained 'PRODUCTION_REPORT' across reload.
    const secondRecRes = await postInventoryDocumentInTransaction(
      buildFgReceiptDoc({
        docNumber: `${nonce}-REC-PARTIAL-100`,
        qty: 100,
        qualityStatus: 'AVAILABLE',
        referenceType: 'PRODUCTION_REPORT',
        referenceNumber: moLifecycle.moNumber,
        manufacturingOrderId: moLifecycle.id,
      }),
      testUser,
      { prismaClient: prisma, idempotencyKey: `${nonce}-IDEMP-REC-100` }
    );
    assert(secondRecRes.success && secondRecRes.dbDocumentId, 'Second partial MO receipt (100, PRODUCTION_REPORT) posted');
    created.documentIds.push(secondRecRes.dbDocumentId);

    const dbSecondRec = await prisma.inventoryDocument.findUnique({
      where: { id: secondRecRes.dbDocumentId },
      select: { referenceType: true, referenceNumber: true },
    });
    assert(
      dbSecondRec?.referenceType === 'MANUFACTURING_ORDER',
      `PRODUCTION_REPORT receipt persisted valid Prisma DocReferenceType=MANUFACTURING_ORDER (actual=${String(
        dbSecondRec?.referenceType
      )})`
    );

    // Boot live ephemeral Express server with real apiRouter for HTTP reversal tests
    await loadInventoryAppState();
    const app = express();
    app.use(express.json({ limit: '2mb' }));
    app.use('/api', apiRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve, reject) => {
      server!.once('listening', resolve);
      server!.once('error', reject);
    });
    const addr = server.address();
    assert(addr && typeof addr === 'object', 'Ephemeral HTTP test server bound to 127.0.0.1');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 4A. Reverse 250-PCS receipt with PHYSICAL_REVERSAL (must NOT recreate phantom supply!)
    const revPhysical = await requestJson(
      baseUrl,
      `/api/inventory/documents/${partialRecRes.dbDocumentId}/reverse`,
      'POST',
      {
        reason: 'تست ابطال فیزیکی رسید ۲۵۰ عددی',
        reversalDisposition: 'PHYSICAL_REVERSAL',
        idempotencyKey: `${nonce}-REV-PHYS-250`,
        user: testUser,
      },
      { 'x-kpims-role': 'ADMIN' }
    );
    assert(
      revPhysical.response.status === 200 && revPhysical.payload.success === true,
      `HTTP PHYSICAL_REVERSAL succeeded (${JSON.stringify(revPhysical.payload)})`
    );

    // 4A-ii. Same idempotencyKey + SAME reversalDisposition -> 200 idempotentReplay
    const revPhysicalReplay = await requestJson(
      baseUrl,
      `/api/inventory/documents/${partialRecRes.dbDocumentId}/reverse`,
      'POST',
      {
        reason: 'تست ابطال فیزیکی رسید ۲۵۰ عددی',
        reversalDisposition: 'PHYSICAL_REVERSAL',
        idempotencyKey: `${nonce}-REV-PHYS-250`,
        user: testUser,
      },
      { 'x-kpims-role': 'ADMIN' }
    );
    assert(
      revPhysicalReplay.response.status === 200 &&
        revPhysicalReplay.payload.idempotentReplay === true &&
        revPhysicalReplay.payload.reversalDoc?.reversalDisposition === 'PHYSICAL_REVERSAL',
      'Same idempotencyKey + same reversalDisposition replays safely with HTTP 200'
    );

    // 4A-iii. Same idempotencyKey + DIFFERENT reversalDisposition -> 409 IDEMPOTENCY_PAYLOAD_MISMATCH
    const revPhysicalConflict = await requestJson(
      baseUrl,
      `/api/inventory/documents/${partialRecRes.dbDocumentId}/reverse`,
      'POST',
      {
        reason: 'تست ابطال فیزیکی رسید ۲۵۰ عددی',
        reversalDisposition: 'PENDING_RERECEIPT',
        idempotencyKey: `${nonce}-REV-PHYS-250`,
        user: testUser,
      },
      { 'x-kpims-role': 'ADMIN' }
    );
    assert(
      revPhysicalConflict.response.status === 409 &&
        revPhysicalConflict.payload.code === 'IDEMPOTENCY_PAYLOAD_MISMATCH',
      `Same idempotencyKey + different reversalDisposition rejected with HTTP 409 IDEMPOTENCY_PAYLOAD_MISMATCH (status=${revPhysicalConflict.response.status}, code=${String(
        revPhysicalConflict.payload?.code
      )})`
    );

    const moAfterRev = await prisma.manufacturingOrder.findUnique({ where: { id: moLifecycle.id } });
    assertClose(
      Number(moAfterRev?.completedQty || 0),
      600,
      0.001,
      'Receipt reversal does NOT mutate ManufacturingOrder.completedQty (remains 600)'
    );

    const { row: rowAfterPhysRev } = await runLifecycleMrp();
    assertClose(
      rowAfterPhysRev.coveredByFgStock,
      200,
      0.001,
      'After PHYSICAL_REVERSAL of 250: coveredByFgStock = 200 (100 return + 100 second MO receipt)'
    );
    assertClose(
      Number(rowAfterPhysRev.completedAwaitingReceipt || 0),
      100,
      0.001,
      'After PHYSICAL_REVERSAL of 250: completedAwaitingReceipt stays 100 (NO phantom supply!)'
    );

    // 4B. Reverse 100-PCS receipt with PENDING_RERECEIPT (explicitly restores awaiting receipt!)
    const revRereceipt = await requestJson(
      baseUrl,
      `/api/inventory/documents/${secondRecRes.dbDocumentId}/reverse`,
      'POST',
      {
        reason: 'ابطال اداری جهت ثبت مجدد رسید ۱۰۰ عددی',
        reversalDisposition: 'PENDING_RERECEIPT',
        idempotencyKey: `${nonce}-REV-RERECEIPT-100`,
        user: testUser,
      },
      { 'x-kpims-role': 'ADMIN' }
    );
    assert(
      revRereceipt.response.status === 200 && revRereceipt.payload.success === true,
      `HTTP PENDING_RERECEIPT reversal succeeded (${JSON.stringify(revRereceipt.payload)})`
    );

    const { row: rowAfterPendingRev } = await runLifecycleMrp();
    assertClose(rowAfterPendingRev.coveredByFgStock, 100, 0.001, 'After PENDING_RERECEIPT reversal of 100: coveredByFgStock = 100');
    assertClose(
      Number(rowAfterPendingRev.completedAwaitingReceipt || 0),
      200,
      0.001,
      'After PENDING_RERECEIPT reversal of 100: completedAwaitingReceipt explicitly restored to 200'
    );

    // 4C. Simulate full process restart: brand-new PrismaClient with zero shared in-memory state
    console.log('\n--- Scenario 4C: Database Reload / Restart Survival of reversalDisposition ---');
    const direct = createDirectTestPrismaClient();
    freshPrisma = direct.prisma;
    await assertConnectedToTestDatabase(freshPrisma);

    const reloadedDocs = await queryInventoryDocumentsFromDb(freshPrisma, mapDbDocForReloadCheck);
    const reloadedPhysRev = reloadedDocs.find(d => d.reversalOfDocumentId === partialRecRes.dbDocumentId);
    const reloadedPendingRev = reloadedDocs.find(d => d.reversalOfDocumentId === secondRecRes.dbDocumentId);

    assert(
      reloadedPhysRev?.reversalDisposition === 'PHYSICAL_REVERSAL',
      `Fresh-client reload preserved reversalDisposition=PHYSICAL_REVERSAL (actual=${String(
        reloadedPhysRev?.reversalDisposition
      )})`
    );
    assert(
      reloadedPendingRev?.reversalDisposition === 'PENDING_RERECEIPT',
      `Fresh-client reload preserved reversalDisposition=PENDING_RERECEIPT (actual=${String(
        reloadedPendingRev?.reversalDisposition
      )})`
    );
    const reloadedProdReportRec = reloadedDocs.find(d => d.id === secondRecRes.dbDocumentId);
    assert(
      reloadedProdReportRec?.referenceType === 'PRODUCTION_REPORT',
      `Fresh-client reload preserved fine-grained referenceType=PRODUCTION_REPORT (actual=${String(
        reloadedProdReportRec?.referenceType
      )})`
    );

    const { row: rowAfterRestart } = await runLifecycleMrp(freshPrisma);
    assertClose(
      rowAfterRestart.coveredByFgStock,
      rowAfterPendingRev.coveredByFgStock,
      0.001,
      'Post-restart MRP coveredByFgStock matches pre-restart'
    );
    assertClose(
      Number(rowAfterRestart.completedAwaitingReceipt || 0),
      Number(rowAfterPendingRev.completedAwaitingReceipt || 0),
      0.001,
      'Post-restart MRP completedAwaitingReceipt matches pre-restart'
    );
    assertClose(
      rowAfterRestart.netRequirement,
      rowAfterPendingRev.netRequirement,
      0.001,
      'Post-restart MRP netRequirement matches pre-restart'
    );

    // Verify HTTP POST /api/mrp/run also succeeds on PostgreSQL without runtime error
    const httpMrp = await requestJson(baseUrl, '/api/mrp/run', 'POST', {
      partIds: [partLifecycle.id],
      horizonDays: 30,
      includeWip: true,
      includeConsignment: true,
      referenceDate: todayIso,
    });
    assert(
      httpMrp.response.status === 200 && httpMrp.payload.success === true,
      `HTTP POST /api/mrp/run succeeded on PostgreSQL (${JSON.stringify(httpMrp.payload?.error || 'ok')})`
    );

    // -----------------------------------------------------------------------
    // SCENARIO 5: BOM Fastener & Sheet-Metal Quantities/Weights in Actual PG Reservation
    // -----------------------------------------------------------------------
    console.log('\n--- Scenario 5: BOM Fastener & Sheet-Metal Reservation from RAW_MATERIALS Warehouse ---');
    const [asmPart, nutPart, boltPart, sheetPart] = await Promise.all([
      prisma.part.create({
        data: {
          partNumber: `${nonce}-ASM-1000`,
          name: `مجموعه تست پیچ و مهره ${nonce}`,
          category: 'FINISHED_GOOD',
          unitId: unitPcs.id,
          weightNetKg: 2.0,
          weightGrossKg: 2.2,
          active: true,
        },
      }),
      prisma.part.create({
        data: {
          partNumber: `${nonce}-NUT-M8`,
          name: `مهره تست M8 ${nonce}`,
          category: 'CONSUMABLE',
          unitId: unitPcs.id,
          weightNetKg: 0.006,
          weightGrossKg: 0.006,
          active: true,
        },
      }),
      prisma.part.create({
        data: {
          partNumber: `${nonce}-BOLT-M8`,
          name: `پیچ تست M8 ${nonce}`,
          category: 'CONSUMABLE',
          unitId: unitPcs.id,
          weightNetKg: 0.008,
          weightGrossKg: 0.008,
          active: true,
        },
      }),
      prisma.part.create({
        data: {
          partNumber: `${nonce}-SHEET-DC04`,
          name: `ورق تست DC04 ${nonce}`,
          category: 'RAW_MATERIAL',
          unitId: unitKg.id,
          weightNetKg: 1.0,
          weightGrossKg: 1.0,
          thicknessMm: 1.5,
          active: true,
        },
      }),
    ]);
    created.partIds.push(asmPart.id, nutPart.id, boltPart.id, sheetPart.id);

    const routeAsm = await prisma.partRoute.create({
      data: {
        partId: asmPart.id,
        version: 'V1-ASM',
        status: 'ACTIVE',
        isDefault: true,
        operations: {
          create: [
            {
              operationId: eligiblePair.op.id,
              stepNumber: 10,
              stepCode: 'OP10_ASM',
              stepName: 'مونتاژ تست',
              machineId: eligiblePair.machine.id,
              setupTimeMin: 5,
              standardCycleTimeSec: 15,
              scrapNormPercent: 0,
              transferBatchQty: 100,
            },
          ],
        },
      },
    });
    created.routeIds.push(routeAsm.id);

    // Real RAW_MATERIALS warehouse stock for fasteners AND sheet metal (sufficient for 1,000 assemblies)
    const [nutBal, boltBal, sheetBal] = await Promise.all([
      prisma.stockBalance.create({
        data: {
          partId: nutPart.id,
          warehouseId: rawWarehouse.id,
          locationId: rawLoc.id,
          ownership: 'COMPANY_OWNED',
          qualityStatus: 'AVAILABLE',
          quantityOnHand: 20000,
          quantityReserved: 0,
          quantityAvailable: 20000,
          weightKgOnHand: 120,
          weightKgReserved: 0,
          weightKgAvailable: 120,
        },
      }),
      prisma.stockBalance.create({
        data: {
          partId: boltPart.id,
          warehouseId: rawWarehouse.id,
          locationId: rawLoc.id,
          ownership: 'COMPANY_OWNED',
          qualityStatus: 'AVAILABLE',
          quantityOnHand: 5000,
          quantityReserved: 0,
          quantityAvailable: 5000,
          weightKgOnHand: 40,
          weightKgReserved: 0,
          weightKgAvailable: 40,
        },
      }),
      prisma.stockBalance.create({
        data: {
          partId: sheetPart.id,
          warehouseId: rawWarehouse.id,
          locationId: rawLoc.id,
          ownership: 'SAPCO_SUPPLIER_OWNED',
          qualityStatus: 'AVAILABLE',
          quantityOnHand: 3000,
          quantityReserved: 0,
          quantityAvailable: 3000,
          weightKgOnHand: 3000,
          weightKgReserved: 0,
          weightKgAvailable: 3000,
        },
      }),
    ]);
    created.stockBalanceIds.push(nutBal.id, boltBal.id, sheetBal.id);

    const moAsm = await prisma.manufacturingOrder.create({
      data: {
        moNumber: `${nonce}-MO-ASM`,
        partId: asmPart.id,
        routeId: routeAsm.id,
        targetQty: 1000,
        initialInputQty: 1000,
        completedQty: 0,
        status: 'PLANNED',
        scheduledStartDate: new Date(),
        scheduledEndDate: dueDate,
        createdByName: testUser.displayName,
      },
    });
    created.moIds.push(moAsm.id);

    const fastenerBom: AdvancedBomDefinition = {
      id: `BOM-${nonce}`,
      assemblyPartId: asmPart.id,
      assemblyPartCode: asmPart.partNumber,
      assemblyPartName: asmPart.name,
      carModel: 'تست',
      version: 'V1',
      isActive: true,
      effectiveDate: todayIso,
      totalNetWeightKg: 1.306,
      totalGrossWeightKg: 1.606,
      yieldEfficiencyPercent: 81.3,
      components: [
        {
          id: `CMP-NUT-${nonce}`,
          bomId: `BOM-${nonce}`,
          componentPartId: nutPart.id,
          componentPartCode: nutPart.partNumber,
          componentPartName: nutPart.name,
          componentType: 'FASTENER_HARDWARE',
          unit: 'PCS',
          quantityPerAssembly: 15,
          // Explicit BOM grossWeightKg per assembly = 15 * 0.006 = 0.09 kg (must NOT multiply by 15 again!)
          grossWeightKg: 0.09,
          netWeightKg: 0.09,
          scrapAllowancePercent: 0,
          subMoRequired: false,
          supplierSource: 'PURCHASED_MARKET',
        },
        {
          id: `CMP-BOLT-${nonce}`,
          bomId: `BOM-${nonce}`,
          componentPartId: boltPart.id,
          componentPartCode: boltPart.partNumber,
          componentPartName: boltPart.name,
          componentType: 'FASTENER_HARDWARE',
          unit: 'PCS',
          quantityPerAssembly: 2,
          // Explicit BOM grossWeightKg per assembly = 2 * 0.008 = 0.016 kg (must NOT multiply by 2 again!)
          grossWeightKg: 0.016,
          netWeightKg: 0.016,
          scrapAllowancePercent: 0,
          subMoRequired: false,
          supplierSource: 'PURCHASED_MARKET',
        },
        {
          id: `CMP-SHEET-${nonce}`,
          bomId: `BOM-${nonce}`,
          componentPartId: sheetPart.id,
          componentPartCode: sheetPart.partNumber,
          componentPartName: sheetPart.name,
          componentType: 'RAW_SHEET',
          unit: 'KG',
          quantityPerAssembly: 1,
          grossWeightKg: 1.5,
          netWeightKg: 1.2,
          scrapAllowancePercent: 0,
          subMoRequired: false,
          supplierSource: 'SAPCO_CONSIGNMENT',
        },
      ],
    };

    const reserveRes = await autoReserveMoMaterialsInDbTransaction(prisma, moAsm.id, {
      fallbackBoms: [fastenerBom],
      user: testUser,
    });
    assert(
      reserveRes.success && (reserveRes.data?.shortages?.length ?? 0) === 0,
      `autoReserveMoMaterialsInDbTransaction reserved fasteners AND sheet metal from RAW_MATERIALS warehouse with 0 shortages (${JSON.stringify(
        reserveRes
      )})`
    );

    const dbReservations = await prisma.inventoryReservation.findMany({
      where: { reservedForMOId: moAsm.id, status: 'ACTIVE' },
    });
    for (const r of dbReservations) created.reservationIds.push(r.id);

    const nutRes = dbReservations.find(r => r.partId === nutPart.id);
    const boltRes = dbReservations.find(r => r.partId === boltPart.id);
    const sheetRes = dbReservations.find(r => r.partId === sheetPart.id);
    assert(nutRes, 'PostgreSQL InventoryReservation created for nut fastener');
    assert(boltRes, 'PostgreSQL InventoryReservation created for bolt fastener');
    assert(sheetRes, 'PostgreSQL InventoryReservation created for sheet-metal material');

    assertClose(Number(nutRes.quantity), 15000, 0.001, 'PG Nut reservation quantity = 15,000 PCS');
    assertClose(Number(nutRes.weightKg), 90, 0.01, 'PG Nut reservation weight = 90 kg (NOT 1,350 kg)');
    assertClose(Number(boltRes.quantity), 2000, 0.001, 'PG Bolt reservation quantity = 2,000 PCS');
    assertClose(Number(boltRes.weightKg), 16, 0.01, 'PG Bolt reservation weight = 16 kg (NOT 32 kg)');
    assertClose(Number(sheetRes.quantity), 1500, 0.01, 'PG Sheet-metal reservation quantity = 1,500 kg');
    assertClose(Number(sheetRes.weightKg), 1500, 0.01, 'PG Sheet-metal reservation weight = 1,500 kg');

    // Also verify BOM fastener & sheet-metal behavior in runFullMrp against PostgreSQL snapshot:
    // 5A) First verify anti-double-counting: when 1,000 CO demand is 100% covered by PLANNED moAsm
    //     (whose raw materials are already reserved above), MRP nets coveredByActiveMos = 1,000 ->
    //     netRequirement = 0 and must NOT redundantly explode moAsm's already-reserved BOM lines.
    const coAsm = await prisma.customerOrder.create({
      data: {
        orderNumber: `${nonce}-CO-ASM`,
        customerId: customer.id,
        orderDate: new Date(),
        requestedDeliveryDate: dueDate,
        documentStatus: 'CONFIRMED',
        orderLines: {
          create: [
            {
              partId: asmPart.id,
              lineNumber: 1,
              orderedQty: 1000,
              deliveredQty: 0,
              requestedDate: dueDate,
              status: 'PENDING',
            },
          ],
        },
      },
    });
    created.customerOrderIds.push(coAsm.id);

    const snapAsmCovered = await loadMrpRuntimeSnapshotFromDb(prisma, {
      mapDbDocumentToInventoryDocument: mapDbDocForReloadCheck,
      fallbackParts: [],
      fallbackRoutings: [],
      fallbackCoils: [],
      fallbackBoms: [fastenerBom],
    });
    const mrpAsmCovered = runFullMrp({
      partIds: [asmPart.id],
      horizonDays: 30,
      includeWip: false,
      includeConsignment: true,
      referenceDate: todayIso,
      runtimeSnapshot: snapAsmCovered,
    });
    const asmPartRowCovered = mrpAsmCovered.parts.find(p => p.partId === asmPart.id || p.partCode === asmPart.partNumber);
    assert(asmPartRowCovered, `MRP returned part row for ${asmPart.partNumber} in Scenario 5A`);
    assertClose(asmPartRowCovered.grossDemand, 1000, 0.001, 'Scenario 5A grossDemand = 1,000');
    assertClose(asmPartRowCovered.coveredByActiveMos, 1000, 0.001, 'Scenario 5A PLANNED moAsm covers 1,000 via coveredByActiveMos');
    assertClose(asmPartRowCovered.netRequirement, 0, 0.001, 'Scenario 5A netRequirement = 0 (already covered by PLANNED moAsm)');
    assert(asmPartRowCovered.hasBom === true, 'Scenario 5A linked fastenerBom on PostgreSQL snapshot');
    assert(
      !mrpAsmCovered.materials.some(m => m.materialCode === nutPart.partNumber || m.materialCode === boltPart.partNumber),
      'Scenario 5A does NOT duplicate-explode fastener BOM lines when netRequirement = 0'
    );

    // 5B) Add 1,000 additional uncovered customer demand (total grossDemand = 2,000; coveredByActiveMos = 1,000;
    //     netRequirement = 1,000) so runFullMrp explodes fastenerBom for the 1,000 net new assemblies.
    const coAsmUncovered = await prisma.customerOrder.create({
      data: {
        orderNumber: `${nonce}-CO-ASM-NET`,
        customerId: customer.id,
        orderDate: new Date(),
        requestedDeliveryDate: dueDate,
        documentStatus: 'CONFIRMED',
        orderLines: {
          create: [
            {
              partId: asmPart.id,
              lineNumber: 1,
              orderedQty: 1000,
              deliveredQty: 0,
              requestedDate: dueDate,
              status: 'PENDING',
            },
          ],
        },
      },
    });
    created.customerOrderIds.push(coAsmUncovered.id);

    const snapAsm = await loadMrpRuntimeSnapshotFromDb(prisma, {
      mapDbDocumentToInventoryDocument: mapDbDocForReloadCheck,
      fallbackParts: [],
      fallbackRoutings: [],
      fallbackCoils: [],
      fallbackBoms: [fastenerBom],
    });
    const mrpAsm = runFullMrp({
      partIds: [asmPart.id],
      horizonDays: 30,
      includeWip: true,
      includeConsignment: true,
      referenceDate: todayIso,
      runtimeSnapshot: snapAsm,
    });
    const asmPartRowNet = mrpAsm.parts.find(p => p.partId === asmPart.id || p.partCode === asmPart.partNumber);
    assert(asmPartRowNet, `MRP returned part row for ${asmPart.partNumber} in Scenario 5B`);
    assertClose(asmPartRowNet.grossDemand, 2000, 0.001, 'Scenario 5B grossDemand = 2,000');
    assertClose(asmPartRowNet.coveredByActiveMos, 1000, 0.001, 'Scenario 5B coveredByActiveMos = 1,000');
    assertClose(asmPartRowNet.netRequirement, 1000, 0.001, 'Scenario 5B netRequirement = 1,000');

    const mrpNut = mrpAsm.materials.find(m => m.materialCode === nutPart.partNumber);
    const mrpBolt = mrpAsm.materials.find(m => m.materialCode === boltPart.partNumber);
    const mrpSheet = mrpAsm.materials.find(m => m.materialCode === sheetPart.partNumber);
    const scenario5Diagnostics = JSON.stringify({
      partRow: {
        partCode: asmPartRowNet.partCode,
        grossDemand: asmPartRowNet.grossDemand,
        coveredByFgStock: asmPartRowNet.coveredByFgStock,
        coveredByWip: asmPartRowNet.coveredByWip,
        coveredByActiveMos: asmPartRowNet.coveredByActiveMos,
        netRequirement: asmPartRowNet.netRequirement,
        hasBom: asmPartRowNet.hasBom,
      },
      expected: [
        { materialCode: nutPart.partNumber, unitCode: 'PCS', requiredQuantity: 15000, requiredWeightKg: 90 },
        { materialCode: boltPart.partNumber, unitCode: 'PCS', requiredQuantity: 2000, requiredWeightKg: 16 },
        { materialCode: sheetPart.partNumber, unitCode: 'KG', requiredQuantity: 1500, requiredWeightKg: 1500 },
      ],
      actualMaterials: mrpAsm.materials.map(m => ({
        materialCode: m.materialCode,
        unitCode: m.unitCode,
        requiredQuantity: m.requiredQuantity,
        requiredWeightKg: m.requiredWeightKg,
        reservedActive: m.reservedActive,
      })),
    });
    assert(
      mrpNut && mrpBolt && mrpSheet,
      `MRP exploded both fastener BOM lines and sheet metal from PostgreSQL snapshot | diagnostics=${scenario5Diagnostics}`
    );
    assert(
      mrpNut.unitCode === 'PCS' && mrpBolt.unitCode === 'PCS' && mrpSheet.unitCode === 'KG',
      `MRP BOM line units match (nut=${mrpNut.unitCode}, bolt=${mrpBolt.unitCode}, sheet=${mrpSheet.unitCode}) | diagnostics=${scenario5Diagnostics}`
    );
    assertClose(mrpNut.requiredQuantity, 15000, 0.001, 'MRP Nut demand = 15,000 PCS');
    assertClose(mrpNut.requiredWeightKg, 90, 0.01, 'MRP Nut weight = 90 kg');
    assertClose(mrpNut.reservedActive, 15000, 0.001, 'MRP Nut reflects 15,000 PCS active PG reservation');
    assertClose(mrpBolt.requiredQuantity, 2000, 0.001, 'MRP Bolt demand = 2,000 PCS');
    assertClose(mrpBolt.requiredWeightKg, 16, 0.01, 'MRP Bolt weight = 16 kg');
    assertClose(mrpBolt.reservedActive, 2000, 0.001, 'MRP Bolt reflects 2,000 PCS active PG reservation');
    assertClose(mrpSheet.requiredQuantity, 1500, 0.01, 'MRP Sheet demand = 1,500 KG');
    assertClose(mrpSheet.requiredWeightKg, 1500, 0.01, 'MRP Sheet weight = 1,500 kg');
    assertClose(mrpSheet.reservedActive, 1500, 0.01, 'MRP Sheet reflects 1,500 kg active PG reservation');

    console.log('\n✅ PASS: All WP-MRP-1C isolated PostgreSQL integration assertions succeeded on kpims_test.');
  } finally {
    if (server) {
      await new Promise<void>(resolve => server!.close(() => resolve()));
    }
    if (freshPrisma) {
      await freshPrisma.$disconnect().catch(() => {});
    }
    try {
      await cleanupCreatedRecords(prisma, created);
      console.log(`→ Cleaned up strictly test-created records for nonce ${nonce}.`);
    } catch (cleanupErr) {
      console.error(`⚠️ Cleanup warning for nonce ${nonce}:`, cleanupErr);
    }
    await prisma.$disconnect().catch(() => {});
    clearTestDatabaseOverride();
  }
}

run().catch(err => {
  console.error('❌ WP-MRP-1C PostgreSQL integration test failed:', err);
  process.exitCode = 1;
});
