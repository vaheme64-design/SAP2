/**
 * Regression test suite for:
 * 1. `loadMrpRuntimeSnapshotFromDb` resilience when `public.purchase_requisition_lines`
 *    (or `boms` / `part_routes`) does not exist in PostgreSQL (prevents PG 25P02 tx abort).
 * 2. `syncSnapshotBundleToRelationalPostgres` syncing valid user records (contracts, BOMs,
 *    routings, operations, machines, dies) while safely skipping orphan legacy ECU records
 *    whose parts were removed from `parts`.
 */

import assert from 'node:assert/strict';
import { loadMrpRuntimeSnapshotFromDb } from '../src/server/relationalMrpReadModel';
import { syncSnapshotBundleToRelationalPostgres } from '../src/server/services/relationalSyncService';

async function testMrpReadModelMissingPrTableGuard() {
  let prQueryCalled = false;
  let invDocQueryCalled = false;
  let routeQueryCalled = false;
  let bomQueryCalled = false;

  const mockTx: any = {
    stockBalance: { findMany: async () => [] },
    inventoryDocument: {
      findMany: async () => {
        invDocQueryCalled = true;
        return [];
      },
    },
    inventoryReservation: { findMany: async () => [] },
    materialContract: { findMany: async () => [] },
    physicalCoil: { findMany: async () => [] },
    part: { findMany: async () => [] },
    manufacturingOrder: { findMany: async () => [] },
    productionTransfer: { findMany: async () => [] },
    customerOrder: { findMany: async () => [] },
    inventoryTransaction: { findMany: async () => [] },
    purchaseRequisitionLine: {
      findMany: async () => {
        prQueryCalled = true;
        throw new Error('The table public.purchase_requisition_lines does not exist in the current database.');
      },
    },
    partRoute: {
      findMany: async () => {
        routeQueryCalled = true;
        return [];
      },
    },
    bom: {
      findMany: async () => {
        bomQueryCalled = true;
        return [];
      },
    },
    auditLog: { findMany: async () => [] },
  };

  // Case A: purchase_requisition_lines is absent in DB
  const mockPrismaMissingPr: any = {
    $queryRawUnsafe: async () => [
      {
        pr_lines: null,
        pr_links: null,
        part_routes: 'part_routes',
        boms: 'boms',
      },
    ],
    $transaction: async (fn: any) => fn(mockTx),
  };

  const snapA = await loadMrpRuntimeSnapshotFromDb(mockPrismaMissingPr, {
    mapDbDocumentToInventoryDocument: (d: any) => d,
    fallbackParts: [],
    fallbackRoutings: [],
    fallbackCoils: [],
    fallbackBoms: [],
  });

  assert.equal(invDocQueryCalled, true, 'inventoryDocument.findMany should succeed');
  assert.equal(prQueryCalled, false, 'purchaseRequisitionLine.findMany MUST NOT run when table is absent');
  assert.equal(routeQueryCalled, true, 'partRoute.findMany should run when table exists');
  assert.equal(bomQueryCalled, true, 'bom.findMany should run when table exists');
  assert.deepEqual(snapA.purchaseRequisitionLines, []);

  // Case B: purchase_requisition_lines exists in DB
  let prQueryCalledB = false;
  const mockTxB = {
    ...mockTx,
    purchaseRequisitionLine: {
      findMany: async () => {
        prQueryCalledB = true;
        return [];
      },
    },
  };
  const mockPrismaAllPresent: any = {
    $queryRawUnsafe: async () => [
      {
        pr_lines: 'purchase_requisition_lines',
        pr_links: 'purchase_requisition_receipt_links',
        part_routes: 'part_routes',
        boms: 'boms',
      },
    ],
    $transaction: async (fn: any) => fn(mockTxB),
  };

  await loadMrpRuntimeSnapshotFromDb(mockPrismaAllPresent, {
    mapDbDocumentToInventoryDocument: (d: any) => d,
    fallbackParts: [],
    fallbackRoutings: [],
    fallbackCoils: [],
    fallbackBoms: [],
  });
  assert.equal(prQueryCalledB, true, 'purchaseRequisitionLine.findMany should run when table exists');

  console.log('PASS: testMrpReadModelMissingPrTableGuard');
}

async function testRelationalSyncSkipsLegacyOrphansAndSyncsRealUserData() {
  const db: Record<string, any[]> = {
    units: [{ id: 'U-PCS', code: 'PCS', name: 'عدد', symbol: 'pcs', isBase: true, active: true }],
    materials: [{ id: 'MAT-DC01A', code: 'MAT-DC01A', grade: 'DC01A', name: 'DC01A', active: true }],
    warehouses: [],
    customers: [],
    shifts: [],
    parts: [
      { id: 'P-611402', partNumber: '611402', name: 'کمربند مخزن گاز YG', category: 'FINISHED_GOOD', active: true, unitId: 'U-PCS' },
      { id: 'P-150001', partNumber: '150001', name: 'لاستیک شیاردار کمربند سمند', category: 'RAW_MATERIAL', active: true, unitId: 'U-PCS' },
    ],
    operations: [],
    machines: [],
    dies: [],
    partRoutes: [],
    routeOperations: [],
    boms: [],
    bomItems: [],
    contracts: [],
    commercialLines: [],
  };

  const matches = (row: any, where: any): boolean => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some(sub => matches(row, sub))) return false;
        continue;
      }
      if (v !== undefined && row[k] !== v) return false;
    }
    return true;
  };

  const ALLOWED_FIELDS: Record<string, Set<string>> = {
    units: new Set(['id', 'code', 'name', 'symbol', 'isBase', 'active', 'createdAt']),
    materials: new Set([
      'id', 'code', 'name', 'grade', 'standard', 'densityKgM3',
      'tensileStrengthMpa', 'yieldStrengthMpa', 'elongationPercent', 'active', 'createdAt', 'updatedAt',
    ]),
    warehouses: new Set(['id', 'code', 'name', 'type', 'address', 'managerName', 'active', 'createdAt', 'updatedAt']),
    warehouseLocations: new Set([
      'id', 'warehouseId', 'code', 'aisle', 'rack', 'shelf', 'bin', 'maxCapacityKg', 'active', 'createdAt',
    ]),
    customers: new Set([
      'id', 'code', 'name', 'commercialCode', 'nationalId', 'economicCode',
      'phone', 'contactPerson', 'address', 'active', 'createdAt', 'updatedAt',
    ]),
    shifts: new Set([
      'id', 'code', 'name', 'startTime', 'endTime', 'breakDurationMin', 'productiveHours', 'active', 'createdAt',
    ]),
    machines: new Set([
      'id', 'code', 'name', 'machineType', 'tonnageCapacity', 'bolsterLengthMm', 'bolsterWidthMm',
      'strokeLengthMm', 'maxStrokesPerMinute', 'shutHeightMm', 'hallLocation', 'status', 'active',
      'createdAt', 'updatedAt',
    ]),
    dies: new Set([
      'id', 'code', 'name', 'partId', 'dieType', 'tonnageRequired', 'shutHeightMm',
      'upperWeightKg', 'lowerWeightKg', 'totalWeightKg', 'totalStrokeTarget', 'currentStrokes',
      'lastMaintenanceStrokes', 'strokesBetweenSharpening', 'status', 'storageLocation', 'active',
      'createdAt', 'updatedAt',
    ]),
    contracts: new Set([
      'id', 'contractNumber', 'supplierCustomerId', 'title', 'materialId', 'thicknessMm',
      'totalAllocatedWeightKg', 'receivedWeightKg', 'startDate', 'endDate', 'status', 'notes',
      'createdAt', 'updatedAt',
    ]),
    commercialLines: new Set([
      'id', 'contractId', 'lineType', 'partId', 'partCode', 'partName', 'contractQty',
      'contractWeightKg', 'deliveredOrReceivedQty', 'deliveredOrReceivedKg', 'remainingQty',
      'remainingKg', 'unit', 'notes', 'createdAt',
    ]),
  };

  db.warehouseLocations = [];

  const assertSchemaFields = (key: string, data: Record<string, any>) => {
    const allowed = ALLOWED_FIELDS[key];
    if (!allowed) return;
    for (const field of Object.keys(data)) {
      if (!allowed.has(field)) {
        throw new Error(`Invalid prisma.${key} invocation: Unknown argument \`${field}\`.`);
      }
    }
  };

  const makeModel = (key: string) => ({
    findMany: async (args?: any) => db[key].filter(r => matches(r, args?.where)),
    findFirst: async (args?: any) => db[key].find(r => matches(r, args?.where)) || null,
    findUnique: async (args?: any) => db[key].find(r => matches(r, args?.where)) || null,
    create: async (args: any) => {
      assertSchemaFields(key, args.data || {});
      const row = { id: args.data.id || `${key}-${db[key].length + 1}`, ...args.data };
      db[key].push(row);
      return row;
    },
    update: async (args: any) => {
      assertSchemaFields(key, args.data || {});
      const idx = db[key].findIndex(r => matches(r, args.where));
      if (idx >= 0) {
        db[key][idx] = { ...db[key][idx], ...args.data };
        return db[key][idx];
      }
      throw new Error(`Not found in ${key}`);
    },
    deleteMany: async (args?: any) => {
      const before = db[key].length;
      db[key] = db[key].filter(r => !matches(r, args?.where));
      return { count: before - db[key].length };
    },
  });

  const mockPrisma: any = {
    unitOfMeasure: makeModel('units'),
    material: makeModel('materials'),
    warehouse: makeModel('warehouses'),
    warehouseLocation: makeModel('warehouseLocations'),
    customer: makeModel('customers'),
    shift: makeModel('shifts'),
    part: makeModel('parts'),
    operation: makeModel('operations'),
    machine: makeModel('machines'),
    die: makeModel('dies'),
    partRoute: {
      ...makeModel('partRoutes'),
      findUnique: async (args: any) => {
        const row = db.partRoutes.find(r => matches(r, args?.where));
        if (!row) return null;
        return {
          ...row,
          part: db.parts.find(p => p.id === row.partId) || null,
          operations: db.routeOperations
            .filter(o => o.routeId === row.id)
            .map(o => ({
              ...o,
              operation: db.operations.find(op => op.id === o.operationId) || null,
              machine: db.machines.find(m => m.id === o.machineId) || null,
              die: db.dies.find(d => d.id === o.dieId) || null,
            })),
        };
      },
    },
    routeOperation: makeModel('routeOperations'),
    bom: {
      ...makeModel('boms'),
      findUnique: async (args: any) => {
        const row = db.boms.find(r => matches(r, args?.where));
        if (!row) return null;
        return {
          ...row,
          assemblyPart: db.parts.find(p => p.id === row.assemblyPartId) || null,
          items: db.bomItems
            .filter(i => i.bomId === row.id)
            .map(i => ({
              ...i,
              componentPart: db.parts.find(p => p.id === i.componentPartId) || null,
            })),
        };
      },
    },
    bomItem: makeModel('bomItems'),
    materialContract: makeModel('contracts'),
    contractCommercialLine: makeModel('commercialLines'),
    $transaction: async (fn: any) => fn(mockPrisma),
  };

  const snapshot = {
    units: [{ id: 'U-KG', symbol: 'KG', title: 'کیلوگرم', isBaseUnit: false }],
    materialGrades: [{ code: 'ST14', name: 'ST14' }],
    warehouses: [
      {
        id: 'WH-RAW',
        code: 'WH-RAW',
        name: 'انبار مرکزی رول و ورق مواد اولیه',
        type: 'RAW_MATERIALS',
        location: 'سالن ۱',
        managerName: 'مسئول انبار مواد اولیه',
        locations: ['LOC-RAW-A1', 'LOC-RAW-B1'],
      },
    ],
    customers: [{ id: 'CUST-SAPCO', code: 'CUST-SAPCO', name: 'ساپکو' }],
    shifts: [
      {
        id: 'SH-1',
        code: 'SHIFT-A',
        name: 'شیفت صبح',
        startTime: '07:00',
        endTime: '15:00',
        effectiveMinutes: 450,
      },
    ],
    operations: [{ id: 'OP-10', code: 'OP-10', name: 'برش رول', category: 'SHEARING', cycleTimeSec: 10, setupTimeMin: 30 }],
    machines: [{ id: 'MCH-80T', code: 'PRS-80T-401', name: 'پرس 80تن', tonnage: 80 }],
    dies: [
      { id: 'DIE-REAL', code: 'DIE-611402-675', name: 'پانچ YG', partId: 'P-611402', partCode: '611402' },
      { id: 'DIE-ECU-BLK-01', code: 'DIE-ECU-BLK-01', name: 'قالب قدیمی ECU', partId: 'PRT-WIP-ECU-MAIN', partCode: 'WIP-ECU-MAIN-BRK' },
    ],
    routings: [
      {
        id: 'RTG-611402',
        partId: 'P-611402',
        partCode: '611402',
        partName: 'کمربند مخزن گاز YG',
        version: 'V1.0',
        operations: [{ stepNumber: 10, stepCode: 'OP-10', stepName: 'برش رول', machineId: 'MCH-80T', standardCycleTimeSec: 10, setupTimeMin: 30 }],
      },
      {
        id: 'RTG-ECU-MAIN',
        partId: 'PRT-WIP-ECU-MAIN',
        partCode: 'WIP-ECU-MAIN-BRK',
        version: 'V1.0',
        operations: [{ stepNumber: 10, stepCode: 'OP-10', stepName: 'برش' }],
      },
    ],
    advancedBoms: [
      {
        id: 'BOM-611402',
        assemblyPartId: 'P-611402',
        assemblyPartCode: '611402',
        assemblyPartName: 'کمربند مخزن گاز YG',
        version: 'V1.0',
        components: [
          {
            id: 'BI-1',
            componentPartId: 'P-150001',
            componentPartCode: '150001',
            componentPartName: 'لاستیک شیاردار',
            quantityPerAssembly: 1,
            unit: 'PCS',
            grossWeightKg: 1.15,
            netWeightKg: 1.0,
            scrapAllowancePercent: 15,
          },
        ],
      },
      {
        id: 'BOM-ECU-ANTI-THEFT',
        assemblyPartId: 'PRT-FGD-ECU-BRK',
        assemblyPartCode: 'SAPCO-ASY-ECU-BRK-01',
        version: 'V1.0',
        components: [{ id: 'BI-ECU', componentPartId: 'PRT-WIP-ECU-MAIN', componentPartCode: 'WIP-ECU-MAIN-BRK', quantityPerAssembly: 1 }],
      },
    ],
    contracts: [
      {
        id: 'CNT-215205',
        contractNumber: '215205',
        title: 'تولید قطعه کمربند YG',
        supplierName: 'شرکت ساپکو',
        materialGrade: 'S235JR',
        thicknessMm: 1.5,
        allocatedWeightKg: 30000,
        totalReceivedKg: 0,
        status: 'ACTIVE',
        commercialLines: [
          {
            id: 'CL-215205-1',
            lineType: 'FINISHED_PRODUCT_DELIVERY',
            partId: 'P-611402',
            partCode: '611402',
            contractQty: 1000,
            contractWeightKg: 1200,
            deliveredOrReceivedQty: 100,
            deliveredOrReceivedKg: 120,
            remainingQty: 900,
            remainingKg: 1080,
            unit: 'PCS',
          },
        ],
      },
    ],
  };

  const result = await syncSnapshotBundleToRelationalPostgres(mockPrisma, snapshot, {});

  assert.equal(result.warehousesSynced, 1, 'Warehouse WH-RAW must sync without invalid `location` column');
  assert.equal(result.shiftsSynced, 1, 'Shift SHIFT-A must sync without invalid `effectiveMinutes` column');
  assert.equal(result.contractsSynced, 1, 'Real contract 215205 must be synced');
  assert.equal(result.bomsSynced, 1, 'Real BOM 611402 must be synced');
  assert.equal(result.routingsSynced, 1, 'Real Routing 611402 must be synced');
  assert.equal(result.diesSynced, 1, 'Real Die 611402 must be synced');
  assert.equal(result.machinesSynced, 1, 'Real Machine PRS-80T-401 must be synced');
  assert.equal(result.operationsSynced, 1, 'Real Operation OP-10 must be synced');
  assert.equal(db.warehouses.length, 1);
  assert.equal(db.warehouses[0].address, 'سالن ۱');
  assert.equal(db.warehouseLocations.length, 2, 'Warehouse locations must also be synced');
  assert.equal(db.shifts.length, 1);
  assert.equal(Number(db.shifts[0].productiveHours), 7.5, 'effectiveMinutes=450 must map to productiveHours=7.5');
  assert.equal(db.contracts.length, 1);
  assert.equal(db.contracts[0].contractNumber, '215205');
  assert.equal(db.commercialLines.length, 1);
  assert.equal(db.boms.length, 1);
  assert.equal(db.partRoutes.length, 1);
  assert.equal(db.dies.length, 1);
  assert.ok(result.skippedOrphans.length >= 3, 'Legacy ECU orphans should be skipped cleanly without failing');
  assert.equal(result.warnings.length, 0, `Unexpected warnings: ${result.warnings.join('; ')}`);

  // Pass 2: Simulate receiving updated data on Pull (verify existing rows are UPDATED, not silently skipped)
  const updatedSnapshot = {
    ...snapshot,
    warehouses: [
      {
        id: 'WH-RAW',
        code: 'WH-RAW',
        name: 'انبار مرکزی ورق (به‌روزرسانی‌شده)',
        type: 'RAW_MATERIALS',
        address: 'سالن ۲',
        managerName: 'مدیر جدید',
        locations: ['LOC-RAW-A1', 'LOC-RAW-B1', 'LOC-RAW-C1'],
      },
    ],
    shifts: [
      {
        id: 'SH-1',
        code: 'SHIFT-A',
        name: 'شیفت صبح جدید',
        startTime: '06:30',
        endTime: '15:00',
        breakDurationMin: 45,
        productiveHours: 7.75,
      },
    ],
    machines: [{ id: 'MCH-80T', code: 'PRS-80T-401', name: 'پرس 80تن اصلاح‌شده', tonnage: 100 }],
    dies: [
      { id: 'DIE-REAL', code: 'DIE-611402-675', name: 'پانچ YG جدید', partId: 'P-611402', partCode: '611402', currentStrokes: 12500 },
    ],
    contracts: [
      {
        ...snapshot.contracts[0],
        title: 'تولید قطعه کمربند YG (الحاقیه ۲)',
        thicknessMm: 2.0,
        allocatedWeightKg: 45000,
        totalReceivedKg: 12000,
        commercialLines: [
          {
            ...snapshot.contracts[0].commercialLines[0],
            contractQty: 1500,
            deliveredOrReceivedQty: 400,
            remainingQty: 1100,
          },
        ],
      },
    ],
  };

  const result2 = await syncSnapshotBundleToRelationalPostgres(mockPrisma, updatedSnapshot, {});
  assert.equal(result2.warnings.length, 0, `Unexpected warnings on update pass: ${result2.warnings.join('; ')}`);
  assert.equal(db.warehouses[0].name, 'انبار مرکزی ورق (به‌روزرسانی‌شده)');
  assert.equal(db.warehouses[0].address, 'سالن ۲');
  assert.equal(db.warehouseLocations.length, 3, 'New warehouse location must be added on Pull update');
  assert.equal(db.shifts[0].name, 'شیفت صبح جدید');
  assert.equal(db.shifts[0].breakDurationMin, 45);
  assert.equal(Number(db.shifts[0].productiveHours), 7.75);
  assert.equal(db.machines[0].name, 'پرس 80تن اصلاح‌شده');
  assert.equal(Number(db.machines[0].tonnageCapacity), 100);
  assert.equal(db.dies[0].currentStrokes, 12500);
  assert.equal(db.contracts[0].title, 'تولید قطعه کمربند YG (الحاقیه ۲)');
  assert.equal(Number(db.contracts[0].thicknessMm), 2);
  assert.equal(Number(db.contracts[0].totalAllocatedWeightKg), 45000);
  assert.equal(Number(db.commercialLines[0].contractQty), 1500);
  assert.equal(Number(db.commercialLines[0].remainingQty), 1100);

  console.log('PASS: testRelationalSyncSkipsLegacyOrphansAndSyncsRealUserData');
}

(async () => {
  await testMrpReadModelMissingPrTableGuard();
  await testRelationalSyncSkipsLegacyOrphansAndSyncsRealUserData();
  console.log('ALL REGRESSION TESTS PASSED');
})().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
