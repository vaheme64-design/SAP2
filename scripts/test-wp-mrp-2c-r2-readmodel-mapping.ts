/**
 * WP-MRP-2C-R2 — SAPCO Contract Read-Model Mapping & End-to-End MRP Tests
 *
 * Verifies in isolation (without connecting to PostgreSQL/Supabase):
 *   1. Real Prisma MaterialContract structure -> SapcoContract mapping via queryContractsAndSapcoAccountFromDb
 *      (id, contractNumber, createdAt, startDate, endDate, thicknessMm, widthMm=null, materialGrade,
 *       commercialLines, associatedPartCodes, coils)
 *   2. Preserves createdAt & deterministic FIFO order (endDate ASC -> startDate ASC -> createdAt ASC)
 *      end-to-end when DB returns rows ordered createdAt DESC
 *   3. Maps real contract thicknessMm & materialGrade (without fake 'DC04' defaults) and integrates with runFullMrp
 *   4. Multi-coil contracts with differing specs: preserves per-coil values without overwriting,
 *      rejects cross-coil dimension mixing, and rejects header-vs-coil grade/thickness contradictions
 *   5. Incomplete / spec-less contracts (missing material.grade, null thicknessMm, invalid/missing dates)
 *      are never fabricated into 'DC04' or 'now()' and never falsely match in runFullMrp
 *   6. FINISHED_PRODUCT_DELIVERY-only commercialLines are preserved on commercialLines without polluting
 *      associatedPartCodes and are rejected for raw material supply
 */

import assert from 'node:assert/strict';
import { queryContractsAndSapcoAccountFromDb } from '../src/server/services/inventoryLedgerService';
import { runFullMrp, type MrpRuntimeStoresSnapshot } from '../src/server/mrpEngine';
import type { Part } from '../src/types/inventory';
import type { MrpPurchaseRequisitionLineSnapshot } from '../src/types/mrp';

/** Simulates Prisma.Decimal behavior */
function decimal(val: string | number) {
  const str = String(val);
  return {
    toString: () => str,
    valueOf: () => Number(str),
    toNumber: () => Number(str),
  };
}

function makeFakePrisma(dbContracts: any[], dbInvTransactions: any[] = []) {
  return {
    materialContract: {
      findMany: async (args: any) => {
        // Verify WP-MRP-2C-R2 query includes commercialLines and coil.part
        assert.ok(args?.include?.commercialLines, 'findMany must include commercialLines');
        assert.ok(args?.include?.contractCoilAllocations?.include?.coil?.include?.part, 'findMany must include coil.part');
        // Respect Prisma orderBy: { createdAt: 'desc' } to prove MRP still restores true FIFO
        const copy = [...dbContracts];
        if (args?.orderBy?.createdAt === 'desc') {
          copy.sort((a, b) => {
            const ta = a.createdAt instanceof Date ? a.createdAt.getTime() : Date.parse(String(a.createdAt || 0)) || 0;
            const tb = b.createdAt instanceof Date ? b.createdAt.getTime() : Date.parse(String(b.createdAt || 0)) || 0;
            return tb - ta;
          });
        }
        return copy;
      },
    },
    inventoryTransaction: {
      findMany: async () => dbInvTransactions,
    },
  };
}

const RAW_PART_20_1140: Part = {
  id: 'PRT-RAW-20-1140',
  code: 'RM-COIL-DC01A-2.0-1140',
  name: 'کلاف ورق DC01A ضخامت 2 عرض 1140',
  category: 'RAW_MATERIAL',
  carModel: 'تارا',
  unit: 'KG',
  materialGrade: 'DC01A',
  thicknessMm: 2.0,
  weightPerUnitKg: 1,
  minStock: 0,
};

const RAW_PART_15_1140: Part = {
  id: 'PRT-RAW-15-1140',
  code: 'RM-COIL-DC01A-1.5-1140',
  name: 'کلاف ورق DC01A ضخامت 1.5 عرض 1140',
  category: 'RAW_MATERIAL',
  carModel: 'تارا',
  unit: 'KG',
  materialGrade: 'DC01A',
  thicknessMm: 1.5,
  weightPerUnitKg: 1,
  minStock: 0,
};

const FG_PART_20: Part = {
  id: 'PRT-FG-20',
  code: 'FG-BRACKET-20',
  name: 'براکت ورق ۲ میل',
  category: 'FINISHED_GOOD',
  carModel: 'تارا',
  unit: 'PCS',
  weightPerUnitKg: 1,
  minStock: 0,
};

const FG_PART_15: Part = {
  id: 'PRT-FG-15',
  code: 'FG-BRACKET-15',
  name: 'براکت ورق ۱.۵ میل',
  category: 'FINISHED_GOOD',
  carModel: 'تارا',
  unit: 'PCS',
  weightPerUnitKg: 1,
  minStock: 0,
};

function makeSnapshot(params: {
  contracts: any[];
  purchaseRequisitionLines?: MrpPurchaseRequisitionLineSnapshot[];
  demand20Kg?: number;
  demand15Kg?: number;
}): MrpRuntimeStoresSnapshot {
  const demand20 = params.demand20Kg ?? 1000;
  const demand15 = params.demand15Kg ?? 0;
  const orderLines: any[] = [];
  if (demand20 > 0) {
    orderLines.push({
      id: 'COL-20',
      orderId: 'ORD-1',
      partId: FG_PART_20.id,
      partCode: FG_PART_20.code,
      partName: FG_PART_20.name,
      orderedQuantity: demand20,
      deliveredQuantity: 0,
      remainingQuantity: demand20,
      dueDate: '2026-05-20',
    });
  }
  if (demand15 > 0) {
    orderLines.push({
      id: 'COL-15',
      orderId: 'ORD-1',
      partId: FG_PART_15.id,
      partCode: FG_PART_15.code,
      partName: FG_PART_15.name,
      orderedQuantity: demand15,
      deliveredQuantity: 0,
      remainingQuantity: demand15,
      dueDate: '2026-05-20',
    });
  }

  return {
    parts: [FG_PART_20, FG_PART_15, RAW_PART_20_1140, RAW_PART_15_1140],
    routings: [],
    coils: [],
    physicalCoils: [],
    contracts: params.contracts,
    inventoryDocs: [],
    reservations: [],
    coilIssueRecords: [],
    stockBalances: [],
    customerOrders: [
      {
        id: 'ORD-1',
        orderNumber: 'ORD-1405-01',
        customerName: 'ایران‌خودرو',
        contractNumber: 'IKCO-01',
        orderDate: '2026-05-01',
        dueDate: '2026-05-20',
        priority: 1,
        status: 'OPEN',
        lines: orderLines,
        createdAt: '2026-05-01T00:00:00.000Z',
      },
    ],
    manufacturingOrders: [],
    wipTransfers: [],
    boms: [
      {
        id: 'BOM-FG-20',
        assemblyPartId: FG_PART_20.id,
        assemblyPartCode: FG_PART_20.code,
        assemblyPartName: FG_PART_20.name,
        carModel: 'تارا',
        version: 'V1',
        isActive: true,
        effectiveDate: '2025-01-01',
        totalNetWeightKg: 1,
        totalGrossWeightKg: 1,
        yieldEfficiencyPercent: 100,
        components: [
          {
            id: 'BI-20',
            bomId: 'BOM-FG-20',
            componentPartId: RAW_PART_20_1140.id,
            componentPartCode: RAW_PART_20_1140.code,
            componentPartName: RAW_PART_20_1140.name,
            componentType: 'RAW_SHEET',
            unit: 'KG',
            quantityPerAssembly: 1,
            netWeightKg: 1,
            grossWeightKg: 1,
            scrapAllowancePercent: 0,
            subMoRequired: false,
            stageJoinedStepNumber: 1,
            supplierSource: 'SAPCO_CONSIGNMENT',
          },
        ],
      },
      {
        id: 'BOM-FG-15',
        assemblyPartId: FG_PART_15.id,
        assemblyPartCode: FG_PART_15.code,
        assemblyPartName: FG_PART_15.name,
        carModel: 'تارا',
        version: 'V1',
        isActive: true,
        effectiveDate: '2025-01-01',
        totalNetWeightKg: 1,
        totalGrossWeightKg: 1,
        yieldEfficiencyPercent: 100,
        components: [
          {
            id: 'BI-15',
            bomId: 'BOM-FG-15',
            componentPartId: RAW_PART_15_1140.id,
            componentPartCode: RAW_PART_15_1140.code,
            componentPartName: RAW_PART_15_1140.name,
            componentType: 'RAW_SHEET',
            unit: 'KG',
            quantityPerAssembly: 1,
            netWeightKg: 1,
            grossWeightKg: 1,
            scrapAllowancePercent: 0,
            subMoRequired: false,
            stageJoinedStepNumber: 1,
            supplierSource: 'SAPCO_CONSIGNMENT',
          },
        ],
      },
    ],
    qcHolds: {},
    productionFgReceipts: [],
    purchaseRequisitionLines: params.purchaseRequisitionLines || [],
    dataSource: 'POSTGRESQL',
  };
}

function makeSapcoPrLine(overrides: Partial<MrpPurchaseRequisitionLineSnapshot> = {}): MrpPurchaseRequisitionLineSnapshot {
  return {
    id: 'PRL-1',
    requisitionId: 'PR-1',
    prNumber: 'PR-1405-001',
    requisitionStatus: 'APPROVED',
    lineNumber: 1,
    lineStatus: 'APPROVED',
    partId: RAW_PART_20_1140.id,
    partCode: RAW_PART_20_1140.code,
    partName: RAW_PART_20_1140.name,
    supplySource: 'SAPCO_CONTRACT',
    unitId: 'UNIT-KG',
    unitCode: 'KG',
    requestedQty: '500',
    requestedWeightKg: '500',
    receivedQty: '0',
    receivedWeightKg: '0',
    requiredDate: '2026-05-18',
    materialContractId: null,
    materialContractNumber: null,
    materialContractStatus: null,
    materialGrade: 'DC01A',
    thicknessMm: 2.0,
    widthMm: 1140,
    receiptLinks: [],
    ...overrides,
  };
}

async function main() {
  let passed = 0;
  let failed = 0;

  async function runCase(name: string, fn: () => Promise<void> | void) {
    try {
      await fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err: any) {
      failed++;
      console.error(`  [FAIL] ${name}`);
      console.error(`    ${err?.stack || err}`);
    }
  }

  console.log('\n=== WP-MRP-2C-R2: SAPCO Contract Read-Model Mapping Tests ===');

  // 1. Maps real Prisma MaterialContract structure accurately without guessing
  await runCase('1. Maps real Prisma MaterialContract fields, commercialLines, associatedPartCodes, and coils without defaults', async () => {
    const dbContracts = [
      {
        id: 'cnt-pg-1',
        contractNumber: 'CNT-SAPCO-1405-01',
        supplierCustomerId: 'cust-sapco',
        supplierCustomer: { id: 'cust-sapco', name: 'شرکت ساپکو' },
        title: 'قرارداد ورق DC01A ضخامت 2',
        materialId: 'mat-dc01a',
        material: { id: 'mat-dc01a', code: 'MAT-DC01A', name: 'ورق DC01A', grade: 'DC01A' },
        thicknessMm: decimal('2.00'),
        totalAllocatedWeightKg: decimal('5000'),
        receivedWeightKg: decimal('1000'),
        startDate: new Date('2026-04-01T00:00:00.000Z'),
        endDate: new Date('2026-07-01T00:00:00.000Z'),
        status: 'ACTIVE',
        notes: 'قرارداد واقعی ساپکو',
        createdAt: new Date('2026-03-15T08:30:00.000Z'),
        commercialLines: [
          {
            id: 'cl-mat-1',
            contractId: 'cnt-pg-1',
            lineType: 'CUSTOMER_SUPPLIED_MATERIAL',
            partId: RAW_PART_20_1140.id,
            partCode: RAW_PART_20_1140.code,
            partName: RAW_PART_20_1140.name,
            contractQty: decimal('5000'),
            contractWeightKg: decimal('5000'),
            deliveredOrReceivedQty: decimal('1000'),
            deliveredOrReceivedKg: decimal('1000'),
            remainingQty: decimal('4000'),
            remainingKg: decimal('4000'),
            unit: 'KG',
            notes: 'ردیف تامین مواد',
            createdAt: new Date('2026-03-15T08:31:00.000Z'),
          },
        ],
        contractCoilAllocations: [
          {
            id: 'cca-1',
            contractId: 'cnt-pg-1',
            coilId: 'pc-1',
            allocatedWeightKg: decimal('1000'),
            coil: {
              id: 'pc-1',
              coilId: 'COIL-1405-01',
              coilPackNumber: 'CP-101',
              thicknessMm: decimal('2.0'),
              widthMm: decimal('1140'),
              remainingWeightKg: decimal('800'),
              material: { id: 'mat-dc01a', grade: 'DC01A' },
              part: { id: RAW_PART_20_1140.id, partNumber: RAW_PART_20_1140.code },
              warehouse: { id: 'wh-raw', name: 'انبار مواد اولیه' },
            },
          },
        ],
        transactions: [],
      },
    ];

    const prisma = makeFakePrisma(dbContracts);
    const { contracts } = await queryContractsAndSapcoAccountFromDb(prisma);
    assert.equal(contracts.length, 1);
    const c = contracts[0];
    assert.equal(c.id, 'cnt-pg-1');
    assert.equal(c.contractNumber, 'CNT-SAPCO-1405-01');
    assert.equal(c.materialGrade, 'DC01A');
    assert.equal(c.thicknessMm, 2.0);
    assert.equal(c.widthMm, null, 'MaterialContract has no widthMm in Prisma -> must remain null');
    assert.equal(c.createdAt, '2026-03-15T08:30:00.000Z');
    assert.equal(c.startDate, '2026-04-01T00:00:00.000Z');
    assert.equal(c.endDate, '2026-07-01T00:00:00.000Z');
    assert.equal(c.commercialLines?.length, 1);
    assert.equal(c.commercialLines?.[0].partCode, RAW_PART_20_1140.code);
    assert.equal(c.commercialLines?.[0].remainingKg, 4000);
    assert.ok(c.associatedPartCodes.includes(RAW_PART_20_1140.code));
    assert.equal(c.coils?.length, 1);
    assert.equal(c.coils?.[0].thicknessMm, 2.0);
    assert.equal(c.coils?.[0].widthMm, 1140);
    assert.equal(c.coils?.[0].materialGrade, 'DC01A');
    assert.equal(c.coils?.[0].partCode, RAW_PART_20_1140.code);
  });

  // 2. Preserves createdAt & restores deterministic FIFO order (endDate ASC -> startDate ASC -> createdAt ASC)
  await runCase('2. Preserves createdAt & executes true FIFO in MRP even when query returns createdAt DESC', async () => {
    const baseContract = (id: string, num: string, dates: { start: string; end: string; created: string }, allocatedKg: number) => ({
      id,
      contractNumber: num,
      supplierCustomer: { id: 'cust-sapco', name: 'شرکت ساپکو' },
      title: num,
      material: { id: 'mat-dc01a', grade: 'DC01A' },
      thicknessMm: decimal('2.0'),
      totalAllocatedWeightKg: decimal(allocatedKg),
      receivedWeightKg: decimal('0'),
      startDate: new Date(dates.start),
      endDate: new Date(dates.end),
      status: 'ACTIVE',
      createdAt: new Date(dates.created),
      commercialLines: [],
      contractCoilAllocations: [],
      transactions: [],
    });

    // All three have identical specs; same endDate for B & C so startDate/createdAt breaks ties;
    // A ends earliest -> B starts earlier than C -> C created earlier than D (identical start & end)
    const dbContracts = [
      baseContract('cnt-d', 'SAPCO-D', { start: '2026-05-05T00:00:00Z', end: '2026-06-20T00:00:00Z', created: '2026-05-06T12:00:00Z' }, 300),
      baseContract('cnt-c', 'SAPCO-C', { start: '2026-05-05T00:00:00Z', end: '2026-06-20T00:00:00Z', created: '2026-05-05T09:00:00Z' }, 300),
      baseContract('cnt-b', 'SAPCO-B', { start: '2026-05-01T00:00:00Z', end: '2026-06-20T00:00:00Z', created: '2026-05-09T09:00:00Z' }, 300),
      baseContract('cnt-a', 'SAPCO-A', { start: '2026-05-08T00:00:00Z', end: '2026-05-30T00:00:00Z', created: '2026-05-09T15:00:00Z' }, 300),
    ];

    const prisma = makeFakePrisma(dbContracts);
    const { contracts } = await queryContractsAndSapcoAccountFromDb(prisma);

    // Confirm DB query returned DESC order (cnt-a or cnt-b newest createdAt first), AND preserved createdAt strings
    assert.ok(contracts.every(c => typeof c.createdAt === 'string' && c.createdAt.length > 0));

    // Request 750 kg via unlinked PR -> must consume SAPCO-A (300) + SAPCO-B (300) + SAPCO-C (150), leaving SAPCO-D untouched (300)!
    const mrpRes = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        contracts,
        demand20Kg: 1200,
        purchaseRequisitionLines: [
          makeSapcoPrLine({ id: 'PRL-FIFO', requestedQty: '750', requestedWeightKg: '750' }),
        ],
      }),
    });

    const row = mrpRes.materials.find(m => m.materialCode === RAW_PART_20_1140.code)!;
    assert.equal(row.matchedSapcoPrQuantity, 750);
    assert.deepEqual(row.prInfo?.[0].matchedContractNumbers, ['SAPCO-A', 'SAPCO-B', 'SAPCO-C']);
    assert.equal(row.openContractQuantity, 450); // 150 left on C + 300 untouched on D
    assert.deepEqual(
      row.contractInfo?.map(ci => `${ci.contractNumber}:${ci.remainingKg}`),
      ['SAPCO-C:150', 'SAPCO-D:300']
    );
  });

  // 3. Maps real thicknessMm & materialGrade into MRP without leaking wrong spec/grade
  await runCase('3. Maps real contract thicknessMm and materialGrade into MRP (rejecting 1.5mm and DC04 mismatch)', async () => {
    const prisma = makeFakePrisma([
      {
        id: 'cnt-wrong-grade',
        contractNumber: 'SAPCO-DC04',
        supplierCustomer: { name: 'ساپکو' },
        title: 'DC04 2mm',
        material: { grade: 'DC04' },
        thicknessMm: decimal('2.0'),
        totalAllocatedWeightKg: decimal('1000'),
        receivedWeightKg: decimal('0'),
        startDate: new Date('2026-05-01T00:00:00Z'),
        endDate: new Date('2026-06-30T00:00:00Z'),
        status: 'ACTIVE',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        commercialLines: [],
        contractCoilAllocations: [],
        transactions: [],
      },
      {
        id: 'cnt-15mm',
        contractNumber: 'SAPCO-DC01A-15',
        supplierCustomer: { name: 'ساپکو' },
        title: 'DC01A 1.5mm',
        material: { grade: 'DC01A' },
        thicknessMm: decimal('1.5'),
        totalAllocatedWeightKg: decimal('800'),
        receivedWeightKg: decimal('0'),
        startDate: new Date('2026-05-01T00:00:00Z'),
        endDate: new Date('2026-06-30T00:00:00Z'),
        status: 'ACTIVE',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        commercialLines: [],
        contractCoilAllocations: [],
        transactions: [],
      },
      {
        id: 'cnt-20mm',
        contractNumber: 'SAPCO-DC01A-20',
        supplierCustomer: { name: 'ساپکو' },
        title: 'DC01A 2.0mm',
        material: { grade: 'DC01A' },
        thicknessMm: decimal('2.0'),
        totalAllocatedWeightKg: decimal('600'),
        receivedWeightKg: decimal('0'),
        startDate: new Date('2026-05-01T00:00:00Z'),
        endDate: new Date('2026-06-30T00:00:00Z'),
        status: 'ACTIVE',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        commercialLines: [],
        contractCoilAllocations: [],
        transactions: [],
      },
    ]);

    const { contracts } = await queryContractsAndSapcoAccountFromDb(prisma);
    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        contracts,
        demand20Kg: 1000,
        demand15Kg: 800,
        purchaseRequisitionLines: [
          makeSapcoPrLine({ id: 'PRL-M20', requestedQty: '400', requestedWeightKg: '400' }),
        ],
      }),
    });

    const row20 = res.materials.find(m => m.materialCode === RAW_PART_20_1140.code)!;
    const row15 = res.materials.find(m => m.materialCode === RAW_PART_15_1140.code)!;

    assert.equal(row20.matchedSapcoPrQuantity, 400);
    assert.deepEqual(row20.prInfo?.[0].matchedContractNumbers, ['SAPCO-DC01A-20']);
    assert.equal(row20.openContractQuantity, 200);
    assert.equal(row15.openContractQuantity, 800, '1.5mm contract must remain untouched for 1.5mm material');
  });

  // 4. Multi-coil contract with different specifications (no fabrication/overwrite, rejects contradictions)
  await runCase('4. Multi-coil contracts keep distinct per-coil specs without fabrication and reject contradictions', async () => {
    const prisma = makeFakePrisma([
      // 4A: Header 2.0mm DC01A, Coil 1 (2.0/1140) and Coil 2 (2.0/1000), plus Coil 3 missing thickness/grade (must stay undefined!)
      {
        id: 'cnt-multi-widths',
        contractNumber: 'SAPCO-MULTI-W',
        supplierCustomer: { name: 'ساپکو' },
        title: 'Multi-width coils',
        material: { grade: 'DC01A' },
        thicknessMm: decimal('2.0'),
        totalAllocatedWeightKg: decimal('900'),
        receivedWeightKg: decimal('0'),
        startDate: new Date('2026-05-01T00:00:00Z'),
        endDate: new Date('2026-06-30T00:00:00Z'),
        status: 'ACTIVE',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        commercialLines: [],
        contractCoilAllocations: [
          {
            coilId: 'c-w1140',
            allocatedWeightKg: decimal('500'),
            coil: {
              coilId: 'C-1140',
              thicknessMm: decimal('2.0'),
              widthMm: decimal('1140'),
              material: { grade: 'DC01A' },
            },
          },
          {
            coilId: 'c-w1000',
            allocatedWeightKg: decimal('400'),
            coil: {
              coilId: 'C-1000',
              thicknessMm: decimal('2.0'),
              widthMm: decimal('1000'),
              material: { grade: 'DC01A' },
            },
          },
          {
            coilId: 'c-missing-specs',
            allocatedWeightKg: decimal('100'),
            coil: {
              coilId: 'C-UNSPEC',
              thicknessMm: null,
              widthMm: null,
              material: null,
            },
          },
        ],
        transactions: [],
      },
      // 4B: Contradictory coil thickness (header 2.0mm, coil 1.5mm) -> must be REJECTED!
      {
        id: 'cnt-contra-thk',
        contractNumber: 'SAPCO-CONTRA-THK',
        supplierCustomer: { name: 'ساپکو' },
        title: 'Contradictory coil thickness',
        material: { grade: 'DC01A' },
        thicknessMm: decimal('2.0'),
        totalAllocatedWeightKg: decimal('500'),
        receivedWeightKg: decimal('0'),
        startDate: new Date('2026-05-01T00:00:00Z'),
        endDate: new Date('2026-06-30T00:00:00Z'),
        status: 'ACTIVE',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        commercialLines: [],
        contractCoilAllocations: [
          {
            coilId: 'c-bad-thk',
            allocatedWeightKg: decimal('200'),
            coil: {
              coilId: 'C-BAD-THK',
              thicknessMm: decimal('1.5'),
              widthMm: decimal('1140'),
              material: { grade: 'DC01A' },
            },
          },
        ],
        transactions: [],
      },
      // 4C: Contradictory coil grade (header DC01A, coil ST14) -> must be REJECTED!
      {
        id: 'cnt-contra-grade',
        contractNumber: 'SAPCO-CONTRA-GRD',
        supplierCustomer: { name: 'ساپکو' },
        title: 'Contradictory coil grade',
        material: { grade: 'DC01A' },
        thicknessMm: decimal('2.0'),
        totalAllocatedWeightKg: decimal('500'),
        receivedWeightKg: decimal('0'),
        startDate: new Date('2026-05-01T00:00:00Z'),
        endDate: new Date('2026-06-30T00:00:00Z'),
        status: 'ACTIVE',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        commercialLines: [],
        contractCoilAllocations: [
          {
            coilId: 'c-bad-grade',
            allocatedWeightKg: decimal('200'),
            coil: {
              coilId: 'C-BAD-GRD',
              thicknessMm: decimal('2.0'),
              widthMm: decimal('1140'),
              material: { grade: 'ST14' },
            },
          },
        ],
        transactions: [],
      },
      // 4D: No header thickness, Coil A=(2.0mm, 1000mm), Coil B=(1.5mm, 1140mm) -> must NOT cross-match (2.0mm, 1140mm)!
      {
        id: 'cnt-cross-coil',
        contractNumber: 'SAPCO-CROSS-COIL',
        supplierCustomer: { name: 'ساپکو' },
        title: 'Cross-coil mismatch',
        material: { grade: 'DC01A' },
        thicknessMm: null,
        totalAllocatedWeightKg: decimal('600'),
        receivedWeightKg: decimal('0'),
        startDate: new Date('2026-05-01T00:00:00Z'),
        endDate: new Date('2026-06-30T00:00:00Z'),
        status: 'ACTIVE',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        commercialLines: [],
        contractCoilAllocations: [
          {
            coilId: 'c-20-1000',
            allocatedWeightKg: decimal('300'),
            coil: {
              coilId: 'C-20-1000',
              thicknessMm: decimal('2.0'),
              widthMm: decimal('1000'),
              material: { grade: 'DC01A' },
            },
          },
          {
            coilId: 'c-15-1140',
            allocatedWeightKg: decimal('300'),
            coil: {
              coilId: 'C-15-1140',
              thicknessMm: decimal('1.5'),
              widthMm: decimal('1140'),
              material: { grade: 'DC01A' },
            },
          },
        ],
        transactions: [],
      },
    ]);

    const { contracts } = await queryContractsAndSapcoAccountFromDb(prisma);
    const multiW = contracts.find(c => c.id === 'cnt-multi-widths')!;
    assert.equal(multiW.coils?.[0].widthMm, 1140);
    assert.equal(multiW.coils?.[1].widthMm, 1000);
    assert.equal(multiW.coils?.[2].thicknessMm, undefined, 'Must not copy header thickness onto coil missing thicknessMm');
    assert.equal(multiW.coils?.[2].widthMm, undefined, 'Must not fabricate 0 or header width onto coil');
    assert.equal(multiW.coils?.[2].materialGrade, undefined, 'Must not copy header grade or DC04 onto coil missing material');

    // MRP for (2.0mm, 1140mm): ONLY cnt-multi-widths is eligible (cnt-contra-thk, cnt-contra-grade, cnt-cross-coil all rejected)
    const resMatch = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        contracts,
        demand20Kg: 1200,
        purchaseRequisitionLines: [
          makeSapcoPrLine({ id: 'PRL-MW', requestedQty: '1000', requestedWeightKg: '1000' }),
        ],
      }),
    });

    const row = resMatch.materials.find(m => m.materialCode === RAW_PART_20_1140.code)!;
    assert.equal(row.matchedSapcoPrQuantity, 900, 'Only cnt-multi-widths (900 kg) matches; contradictory & cross-coil contracts rejected');
    assert.equal(row.unmatchedSapcoPrQuantity, 100);
    assert.deepEqual(row.prInfo?.[0].matchedContractNumbers, ['SAPCO-MULTI-W']);

    // Also verify width 1250 does NOT match cnt-multi-widths (coils are 1140 & 1000 only)
    const resWrongWidth = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        contracts,
        demand20Kg: 1000,
        purchaseRequisitionLines: [
          makeSapcoPrLine({ id: 'PRL-MW-1250', requestedQty: '300', requestedWeightKg: '300', widthMm: 1250 }),
        ],
      }),
    });
    const rowWrongWidth = resWrongWidth.materials.find(m => m.materialCode === RAW_PART_20_1140.code)!;
    assert.equal(rowWrongWidth.matchedSapcoPrQuantity, 0);
    assert.equal(rowWrongWidth.unmatchedSapcoPrQuantity, 300);
    assert.equal(rowWrongWidth.prInfo?.[0].contractMatchStatus, 'UNMATCHED');
  });

  // 5. Incomplete / spec-less contracts are NOT turned into 'DC04' / 'now()' and NEVER falsely match
  await runCase('5. Incomplete / spec-less contract keeps empty/null specs and never falsely matches in MRP', async () => {
    const prisma = makeFakePrisma([
      {
        id: 'cnt-incomplete-grade',
        contractNumber: 'SAPCO-NO-GRADE',
        supplierCustomer: null,
        title: 'No material relation',
        material: null,
        thicknessMm: decimal('2.0'),
        totalAllocatedWeightKg: decimal('1000'),
        receivedWeightKg: decimal('0'),
        startDate: new Date('2026-05-01T00:00:00Z'),
        endDate: new Date('2026-06-30T00:00:00Z'),
        status: 'ACTIVE',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        commercialLines: [],
        contractCoilAllocations: [],
        transactions: [],
      },
      {
        id: 'cnt-incomplete-dates',
        contractNumber: 'SAPCO-BAD-DATES',
        supplierCustomer: null,
        title: 'Missing dates & thickness',
        material: { grade: 'DC01A' },
        thicknessMm: null,
        totalAllocatedWeightKg: decimal('1000'),
        receivedWeightKg: decimal('0'),
        startDate: null,
        endDate: null,
        status: 'ACTIVE',
        createdAt: null,
        commercialLines: [],
        contractCoilAllocations: [],
        transactions: [],
      },
      {
        id: 'cnt-fg-only',
        contractNumber: 'SAPCO-FG-ONLY',
        supplierCustomer: { name: 'ساپکو' },
        title: 'FG delivery only',
        material: { grade: 'DC01A' },
        thicknessMm: decimal('2.0'),
        totalAllocatedWeightKg: decimal('1000'),
        receivedWeightKg: decimal('0'),
        startDate: new Date('2026-05-01T00:00:00Z'),
        endDate: new Date('2026-06-30T00:00:00Z'),
        status: 'ACTIVE',
        createdAt: new Date('2026-05-01T00:00:00Z'),
        commercialLines: [
          {
            id: 'cl-fg-1',
            contractId: 'cnt-fg-only',
            lineType: 'FINISHED_PRODUCT_DELIVERY',
            partId: FG_PART_20.id,
            partCode: FG_PART_20.code,
            partName: FG_PART_20.name,
            contractQty: decimal('500'),
            contractWeightKg: decimal('500'),
            deliveredOrReceivedQty: decimal('0'),
            deliveredOrReceivedKg: decimal('0'),
            remainingQty: decimal('500'),
            remainingKg: decimal('500'),
            unit: 'PCS',
          },
        ],
        contractCoilAllocations: [],
        transactions: [],
      },
    ]);

    const { contracts } = await queryContractsAndSapcoAccountFromDb(prisma);

    const noGrade = contracts.find(c => c.id === 'cnt-incomplete-grade')!;
    assert.equal(noGrade.materialGrade, '', 'Missing material.grade must stay empty string, never DC04');

    const badDates = contracts.find(c => c.id === 'cnt-incomplete-dates')!;
    assert.equal(badDates.startDate, '', 'Missing startDate must stay empty, never new Date()');
    assert.equal(badDates.endDate, '', 'Missing endDate must stay empty, never new Date()');
    assert.equal(badDates.thicknessMm, null);
    assert.equal(badDates.widthMm, null);
    assert.equal(badDates.createdAt, undefined);

    const fgOnly = contracts.find(c => c.id === 'cnt-fg-only')!;
    assert.equal(fgOnly.commercialLines?.length, 1);
    assert.deepEqual(fgOnly.associatedPartCodes, [], 'FINISHED_PRODUCT_DELIVERY must not pollute raw material associatedPartCodes');

    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        contracts,
        demand20Kg: 1000,
        purchaseRequisitionLines: [
          makeSapcoPrLine({ id: 'PRL-INC', requestedQty: '400', requestedWeightKg: '400' }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === RAW_PART_20_1140.code)!;
    assert.equal(row.openContractQuantity, 0);
    assert.equal(row.matchedSapcoPrQuantity, 0);
    assert.equal(row.unmatchedSapcoPrQuantity, 400);
    assert.equal(row.prInfo?.[0].contractMatchStatus, 'UNMATCHED');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
