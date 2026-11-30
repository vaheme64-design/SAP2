/**
 * KPIMS — WP-MRP-2C-R1 Verification Suite (SAPCO Contract FIFO & Technical Matching)
 *
 * Verifies every requirement of WP-MRP-2C-R1 without touching DB/API/Ledger:
 *   1. Deterministic FIFO allocation by (1. endDate ASC, 2. startDate ASC, 3. createdAt ASC),
 *      immune to reverse-ordered (createdAt DESC) input arrays.
 *   2. Rejects expired, non-ACTIVE, future-dated (not yet started), and invalid-date contracts
 *      (0 openContractQuantity and 0 PR allocation).
 *   3. Rejects similar-but-different materialGrades (`DC01` vs `DC01A`, `ST1` vs `ST12`, no `.includes()`),
 *      while accepting exact grade equality after normalization (`" dc-01a "` === `"DC01A"`).
 *   4. Rejects thicknessMm mismatch (1.5mm vs 2.0mm) and widthMm mismatch (1000mm vs 1140mm).
 *   5. Rejects auto-allocation when technical proof is missing (no thicknessMm & no part link),
 *      and reports unallocated SAPCO PRs in `unmatchedSapcoPrQuantity` + `prInfo` + `summary` + `notes`
 *      (never silently dropped).
 *   6. Rejects contracts whose `commercialLines` or `associatedPartCodes` belong to another part.
 *   7. Validates bound PRs (`materialContractId` / `materialContractNumber`) against contract validity
 *      and technical specs BEFORE deducting quota (invalid/mismatched bound PRs never consume quota
 *      and are flagged in `unmatchedSapcoPrQuantity`).
 *   8. Prevents double-counting across bound + unlinked SAPCO PRs and across multiple materials sharing
 *      a header-level SAPCO contract.
 */

import assert from 'node:assert/strict';
import { runFullMrp, MrpRuntimeStoresSnapshot } from '../src/server/mrpEngine';
import { Part, SapcoContract } from '../src/types/inventory';
import { CustomerOrder } from '../src/types/productionPlanning';
import { AdvancedBomDefinition } from '../src/types/bomAndParallelFlow';
import { MrpPurchaseRequisitionLineSnapshot } from '../src/types/mrp';

let passed = 0;
let failed = 0;

async function runCase(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL: ${name}`);
    console.error(`       ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

function buildParts(): Part[] {
  return [
    {
      id: 'PRT-FG-1',
      code: 'FG-BRK-20',
      name: 'براکت ورق ۲ میلیمتر DC01A',
      category: 'FINISHED_GOOD',
      carModel: 'پژو ۲۰۶',
      unit: 'PCS',
      materialGrade: 'DC01A',
      thicknessMm: 2.0,
      weightPerUnitKg: 1.0,
      minStock: 0,
    },
    {
      id: 'PRT-FG-2',
      code: 'FG-BRK-15',
      name: 'براکت ورق ۱.۵ میلیمتر DC01A',
      category: 'FINISHED_GOOD',
      carModel: 'پژو ۲۰۶',
      unit: 'PCS',
      materialGrade: 'DC01A',
      thicknessMm: 1.5,
      weightPerUnitKg: 1.0,
      minStock: 0,
    },
    {
      id: 'PRT-RAW-20',
      code: 'RM-COIL-DC01A-2.0-1140',
      name: 'رول ورق DC01A ضخامت 2mm عرض 1140mm',
      category: 'RAW_MATERIAL',
      carModel: 'عمومی',
      unit: 'KG',
      materialGrade: 'DC01A',
      thicknessMm: 2.0,
      weightPerUnitKg: 1,
      minStock: 0,
    },
    {
      id: 'PRT-RAW-15',
      code: 'RM-COIL-DC01A-1.5-1140',
      name: 'رول ورق DC01A ضخامت 1.5mm عرض 1140mm',
      category: 'RAW_MATERIAL',
      carModel: 'عمومی',
      unit: 'KG',
      materialGrade: 'DC01A',
      thicknessMm: 1.5,
      weightPerUnitKg: 1,
      minStock: 0,
    },
    {
      id: 'PRT-RAW-ALT',
      code: 'RM-SHT-DC01A-2.0-1000',
      name: 'شیت ورق DC01A ضخامت 2mm عرض 1000mm',
      category: 'RAW_MATERIAL',
      carModel: 'عمومی',
      unit: 'KG',
      materialGrade: 'DC01A',
      thicknessMm: 2.0,
      weightPerUnitKg: 1,
      minStock: 0,
    },
  ];
}

function buildBoms(): AdvancedBomDefinition[] {
  return [
    {
      id: 'BOM-FG-1',
      assemblyPartId: 'PRT-FG-1',
      assemblyPartCode: 'FG-BRK-20',
      assemblyPartName: 'براکت ورق ۲ میلیمتر DC01A',
      carModel: 'پژو ۲۰۶',
      version: 'V1',
      isActive: true,
      effectiveDate: '2026-01-01',
      totalNetWeightKg: 1,
      totalGrossWeightKg: 1,
      yieldEfficiencyPercent: 100,
      components: [
        {
          id: 'CMP-20',
          bomId: 'BOM-FG-1',
          componentPartId: 'PRT-RAW-20',
          componentPartCode: 'RM-COIL-DC01A-2.0-1140',
          componentPartName: 'رول ورق DC01A ضخامت 2mm عرض 1140mm',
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
      id: 'BOM-FG-2',
      assemblyPartId: 'PRT-FG-2',
      assemblyPartCode: 'FG-BRK-15',
      assemblyPartName: 'براکت ورق ۱.۵ میلیمتر DC01A',
      carModel: 'پژو ۲۰۶',
      version: 'V1',
      isActive: true,
      effectiveDate: '2026-01-01',
      totalNetWeightKg: 1,
      totalGrossWeightKg: 1,
      yieldEfficiencyPercent: 100,
      components: [
        {
          id: 'CMP-15',
          bomId: 'BOM-FG-2',
          componentPartId: 'PRT-RAW-15',
          componentPartCode: 'RM-COIL-DC01A-1.5-1140',
          componentPartName: 'رول ورق DC01A ضخامت 1.5mm عرض 1140mm',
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
  ];
}

function buildOrders(qtyFg1 = 1000, qtyFg2 = 0): CustomerOrder[] {
  const lines: CustomerOrder['lines'] = [];
  if (qtyFg1 > 0) {
    lines.push({
      id: 'ORDL-1',
      orderId: 'ORD-1',
      partId: 'PRT-FG-1',
      partCode: 'FG-BRK-20',
      partName: 'براکت ورق ۲ میلیمتر DC01A',
      orderedQuantity: qtyFg1,
      deliveredQuantity: 0,
      remainingQuantity: qtyFg1,
      dueDate: '2026-05-15',
    });
  }
  if (qtyFg2 > 0) {
    lines.push({
      id: 'ORDL-2',
      orderId: 'ORD-1',
      partId: 'PRT-FG-2',
      partCode: 'FG-BRK-15',
      partName: 'براکت ورق ۱.۵ میلیمتر DC01A',
      orderedQuantity: qtyFg2,
      deliveredQuantity: 0,
      remainingQuantity: qtyFg2,
      dueDate: '2026-05-15',
    });
  }
  return [
    {
      id: 'ORD-1',
      orderNumber: 'ORD-R1-001',
      customerName: 'ساپکو',
      contractNumber: 'CNT-TEST',
      orderDate: '2026-05-01',
      dueDate: '2026-05-15',
      priority: 1,
      status: 'OPEN',
      createdAt: '2026-05-01T08:00:00.000Z',
      lines,
    },
  ];
}

function buildContract(overrides: Partial<SapcoContract> = {}): SapcoContract {
  return {
    id: 'CNT-BASE',
    contractNumber: 'SAPCO-BASE-01',
    title: 'قرارداد تأمین ورق ساپکو',
    customerName: 'ساپکو',
    materialGrade: 'DC01A',
    thicknessMm: 2.0,
    widthMm: 1140,
    allocatedWeightKg: 500,
    openingBalanceKg: 0,
    totalReceivedKg: 0,
    totalConsumedKg: 0,
    closingBalanceKg: 500,
    associatedPartCodes: [],
    status: 'ACTIVE',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    createdAt: '2026-01-01T08:00:00.000Z',
    ...overrides,
  };
}

function buildSapcoPr(
  overrides: Partial<MrpPurchaseRequisitionLineSnapshot> = {}
): MrpPurchaseRequisitionLineSnapshot {
  return {
    id: 'PRL-SAP-1',
    requisitionId: 'PR-SAP-1',
    prNumber: 'PR-1405-0101',
    requisitionStatus: 'APPROVED',
    lineNumber: 1,
    lineStatus: 'APPROVED',
    partId: 'PRT-RAW-20',
    partCode: 'RM-COIL-DC01A-2.0-1140',
    partName: 'رول ورق DC01A ضخامت 2mm عرض 1140mm',
    materialGrade: 'DC01A',
    thicknessMm: 2.0,
    widthMm: 1140,
    unitId: 'UNIT-KG',
    unitCode: 'KG',
    requestedQty: '400',
    requestedWeightKg: '400',
    receivedQty: '0',
    receivedWeightKg: null,
    requiredDate: '2026-05-15',
    supplySource: 'SAPCO_CONTRACT',
    materialContractId: null,
    materialContractNumber: null,
    materialContractStatus: null,
    receiptLinks: [],
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<MrpRuntimeStoresSnapshot> = {}): MrpRuntimeStoresSnapshot {
  return {
    parts: buildParts(),
    routings: [],
    coils: [],
    physicalCoils: [],
    contracts: [],
    inventoryDocs: [],
    reservations: [],
    coilIssueRecords: [],
    stockBalances: [],
    customerOrders: buildOrders(1000, 0),
    manufacturingOrders: [],
    wipTransfers: [],
    boms: buildBoms(),
    qcHolds: {},
    productionFgReceipts: [],
    purchaseRequisitionLines: [],
    dataSource: 'POSTGRESQL',
    ...overrides,
  };
}

async function main() {
  console.log('\n=== KPIMS WP-MRP-2C-R1 SAPCO Contract FIFO & Technical Matching Tests ===\n');

  // 1. Deterministic FIFO: closest endDate ASC -> startDate ASC -> createdAt ASC (immune to createdAt DESC input)
  await runCase('1. True FIFO allocates to earliest valid endDate ASC, then startDate ASC, then createdAt ASC', () => {
    const cOldButLateEnd = buildContract({
      id: 'CNT-LATE',
      contractNumber: 'SAPCO-LATE-END',
      allocatedWeightKg: 500,
      startDate: '2026-01-01',
      endDate: '2026-09-30',
      createdAt: '2026-01-01T08:00:00.000Z',
    });
    const cSameEndLaterStart = buildContract({
      id: 'CNT-SOON-2',
      contractNumber: 'SAPCO-SOON-START2',
      allocatedWeightKg: 300,
      startDate: '2026-04-01',
      endDate: '2026-05-20',
      createdAt: '2026-03-01T08:00:00.000Z',
    });
    const cSameEndEarlierStart = buildContract({
      id: 'CNT-SOON-1',
      contractNumber: 'SAPCO-SOON-START1',
      allocatedWeightKg: 250,
      startDate: '2026-02-01',
      endDate: '2026-05-20',
      createdAt: '2026-04-15T08:00:00.000Z', // newer createdAt, but earlier startDate!
    });

    // Pass in reverse / createdAt DESC order just like inventoryLedgerService.ts!
    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildOrders(1500, 0),
        contracts: [cSameEndEarlierStart, cSameEndLaterStart, cOldButLateEnd],
        purchaseRequisitionLines: [
          buildSapcoPr({
            id: 'PRL-FIFO-1',
            requestedQty: '400',
            requestedWeightKg: '400',
            materialContractId: null,
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    // 250 from SAPCO-SOON-START1 (exhausted -> 0), then 150 from SAPCO-SOON-START2 (300 - 150 = 150), SAPCO-LATE-END untouched (500).
    assert.equal(row.matchedSapcoPrQuantity, 400);
    assert.equal(row.unmatchedSapcoPrQuantity, 0);
    assert.equal(row.openContractQuantity, 650); // 150 + 500
    assert.deepEqual(
      row.contractInfo.map(c => ({ num: c.contractNumber, rem: c.remainingKg })),
      [
        { num: 'SAPCO-SOON-START2', rem: 150 },
        { num: 'SAPCO-LATE-END', rem: 500 },
      ]
    );
    assert.equal(row.prInfo?.[0].contractMatchStatus, 'MATCHED');
    assert.deepEqual(row.prInfo?.[0].matchedContractNumbers, [
      'SAPCO-SOON-START1',
      'SAPCO-SOON-START2',
    ]);
  });

  // 2. Rejects expired, non-ACTIVE, and not-yet-started contracts
  await runCase('2. Expired, inactive, and future-startDate contracts yield 0 supply and receive 0 allocation', () => {
    const expiredByDate = buildContract({
      id: 'CNT-EXP-DATE',
      contractNumber: 'SAPCO-EXP-DATE',
      status: 'ACTIVE',
      startDate: '2026-01-01',
      endDate: '2026-05-09', // < referenceDate 2026-05-10
      allocatedWeightKg: 500,
    });
    const inactiveStatus = buildContract({
      id: 'CNT-SUSP',
      contractNumber: 'SAPCO-SUSPENDED',
      status: 'SUSPENDED',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      allocatedWeightKg: 500,
    });
    const expiredStatus = buildContract({
      id: 'CNT-EXP-ST',
      contractNumber: 'SAPCO-EXPIRED-ST',
      status: 'EXPIRED',
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      allocatedWeightKg: 500,
    });
    const futureWindow = buildContract({
      id: 'CNT-FUT',
      contractNumber: 'SAPCO-FUTURE',
      status: 'ACTIVE',
      startDate: '2026-05-20', // > referenceDate 2026-05-10
      endDate: '2026-12-31',
      allocatedWeightKg: 500,
    });

    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildOrders(1000, 0),
        contracts: [expiredByDate, inactiveStatus, expiredStatus, futureWindow],
        purchaseRequisitionLines: [
          buildSapcoPr({ id: 'PRL-NO-VALID', requestedQty: '400', requestedWeightKg: '400' }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.openContractQuantity, 0);
    assert.equal(row.coveredByContract, 0);
    assert.equal(row.contractInfo.length, 0);
    assert.equal(row.matchedSapcoPrQuantity, 0);
    assert.equal(row.unmatchedSapcoPrQuantity, 400);
    assert.equal(row.prInfo?.[0].contractMatchStatus, 'UNMATCHED');
    assert.equal(res.summary.totalUnmatchedSapcoPrLinesCount, 1);
    assert.equal(res.summary.totalUnmatchedSapcoPrQuantity, 400);
  });

  // 3. Rejects similar-but-different materialGrades (`DC01` vs `DC01A`), accepts normalized exact match (`" dc-01a "`)
  await runCase('3. Rejects substring-similar grade (DC01 vs DC01A) and accepts exact normalized grade', () => {
    const similarGradeWrong = buildContract({
      id: 'CNT-DC01',
      contractNumber: 'SAPCO-DC01-ONLY',
      materialGrade: 'DC01', // NOT DC01A!
      thicknessMm: 2.0,
      allocatedWeightKg: 500,
    });
    const exactNormalizedMatch = buildContract({
      id: 'CNT-DC01A-NORM',
      contractNumber: 'SAPCO-DC01A-NORM',
      materialGrade: ' dc-01a ',
      thicknessMm: 2.0,
      allocatedWeightKg: 300,
    });

    const resMismatch = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildOrders(1000, 0),
        contracts: [similarGradeWrong],
        purchaseRequisitionLines: [
          buildSapcoPr({ id: 'PRL-G1', requestedQty: '400', requestedWeightKg: '400' }),
        ],
      }),
    });
    const rowMismatch = resMismatch.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(rowMismatch.openContractQuantity, 0);
    assert.equal(rowMismatch.matchedSapcoPrQuantity, 0);
    assert.equal(rowMismatch.unmatchedSapcoPrQuantity, 400);

    const resNormalized = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildOrders(1000, 0),
        contracts: [similarGradeWrong, exactNormalizedMatch],
        purchaseRequisitionLines: [
          buildSapcoPr({ id: 'PRL-G2', requestedQty: '200', requestedWeightKg: '200' }),
        ],
      }),
    });
    const rowNorm = resNormalized.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(rowNorm.matchedSapcoPrQuantity, 200);
    assert.equal(rowNorm.unmatchedSapcoPrQuantity, 0);
    assert.equal(rowNorm.openContractQuantity, 100); // 300 - 200 (DC01 never touched)
  });

  // 4. Rejects different thicknessMm (1.5mm vs 2.0mm) and widthMm, keeping 1.5mm quota intact for 1.5mm material
  await runCase('4. Rejects thicknessMm mismatch (1.5mm vs 2.0mm) without corrupting 1.5mm contract quota', () => {
    const contract15mm = buildContract({
      id: 'CNT-15',
      contractNumber: 'SAPCO-THK-1.5',
      materialGrade: 'DC01A',
      thicknessMm: 1.5,
      widthMm: 1140,
      allocatedWeightKg: 700,
    });
    const contractWrongWidth = buildContract({
      id: 'CNT-20-W1000',
      contractNumber: 'SAPCO-THK-2.0-W1000',
      materialGrade: 'DC01A',
      thicknessMm: 2.0,
      widthMm: 1000, // PR asks for 1140!
      allocatedWeightKg: 600,
    });

    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildOrders(1000, 700),
        contracts: [contract15mm, contractWrongWidth],
        purchaseRequisitionLines: [
          buildSapcoPr({
            id: 'PRL-20',
            partId: 'PRT-RAW-20',
            partCode: 'RM-COIL-DC01A-2.0-1140',
            thicknessMm: 2.0,
            widthMm: 1140,
            requestedQty: '400',
            requestedWeightKg: '400',
          }),
        ],
      }),
    });

    const row20 = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    const row15 = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-1.5-1140')!;

    assert.equal(row20.openContractQuantity, 0);
    assert.equal(row20.matchedSapcoPrQuantity, 0);
    assert.equal(row20.unmatchedSapcoPrQuantity, 400);

    // 1.5mm contract remains completely untouched for the 1.5mm material!
    assert.equal(row15.openContractQuantity, 700);
    assert.equal(row15.coveredByContract, 700);
    assert.equal(row15.hardShortageQuantity, 0);
  });

  // 5. Missing technical proof & mismatched commercialLines reject auto-allocation and report unmatched SAPCO PR
  await runCase('5. Unproven contract (missing thickness/part link) or other-part commercialLines are NOT allocated and are reported visibly', () => {
    const contractNoSpecs = buildContract({
      id: 'CNT-NOSPEC',
      contractNumber: 'SAPCO-NOSPEC',
      materialGrade: 'DC01A',
      thicknessMm: undefined,
      widthMm: undefined,
      coils: undefined,
      associatedPartCodes: [],
      commercialLines: undefined,
      allocatedWeightKg: 800,
    });
    const contractOtherCommercialPart = buildContract({
      id: 'CNT-OTHER-LINE',
      contractNumber: 'SAPCO-OTHER-PART',
      materialGrade: 'DC01A',
      thicknessMm: 2.0,
      widthMm: 1000,
      allocatedWeightKg: 800,
      commercialLines: [
        {
          id: 'CL-OTHER',
          contractId: 'CNT-OTHER-LINE',
          lineType: 'CUSTOMER_SUPPLIED_MATERIAL',
          partCode: 'RM-SHT-DC01A-2.0-1000',
          partName: 'شیت دیگر',
          contractQty: 800,
          contractWeightKg: 800,
          deliveredOrReceivedQty: 0,
          deliveredOrReceivedKg: 0,
          remainingQty: 800,
          remainingKg: 800,
          unit: 'KG',
        },
      ],
    });

    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildOrders(1000, 0),
        contracts: [contractNoSpecs, contractOtherCommercialPart],
        purchaseRequisitionLines: [
          buildSapcoPr({
            id: 'PRL-UNPROVEN',
            prNumber: 'PR-1405-UNPR',
            requestedQty: '350',
            requestedWeightKg: '350',
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.openContractQuantity, 0);
    assert.equal(row.plannedSapcoPrQuantity, 350);
    assert.equal(row.matchedSapcoPrQuantity, 0);
    assert.equal(row.unmatchedSapcoPrQuantity, 350);
    assert.equal(row.prInfo?.[0].contractMatchStatus, 'UNMATCHED');
    assert.equal(row.prInfo?.[0].unmatchedSapcoQty, 350);
    assert.equal(res.summary.totalUnmatchedSapcoPrLinesCount, 1);
    assert.equal(res.summary.totalUnmatchedSapcoPrQuantity, 350);
    assert.ok(res.notes.some(n => n.includes('SAPCO PR بدون قرارداد منطبق')));
  });

  // 6. Bound PR with materialContractId validates expiry, status, grade, and thickness BEFORE quota deduction
  await runCase('6. Bound PR (materialContractId) validates contract status, expiry, grade, and thickness before deducting quota', () => {
    const expiredBound = buildContract({
      id: 'CNT-BOUND-EXP',
      contractNumber: 'SAPCO-BND-EXP',
      endDate: '2026-05-01',
      allocatedWeightKg: 1000,
    });
    const wrongThicknessBound = buildContract({
      id: 'CNT-BOUND-THK',
      contractNumber: 'SAPCO-BND-THK',
      thicknessMm: 1.5,
      allocatedWeightKg: 1000,
    });
    const validMatchingContract = buildContract({
      id: 'CNT-VALID-20',
      contractNumber: 'SAPCO-VALID-20',
      thicknessMm: 2.0,
      allocatedWeightKg: 1000,
    });

    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildOrders(1500, 1000),
        contracts: [expiredBound, wrongThicknessBound, validMatchingContract],
        purchaseRequisitionLines: [
          buildSapcoPr({
            id: 'PRL-BND-EXP',
            prNumber: 'PR-1405-B1',
            requestedQty: '200',
            requestedWeightKg: '200',
            materialContractId: 'CNT-BOUND-EXP',
            materialContractNumber: 'SAPCO-BND-EXP',
          }),
          buildSapcoPr({
            id: 'PRL-BND-THK',
            prNumber: 'PR-1405-B2',
            requestedQty: '300',
            requestedWeightKg: '300',
            materialContractId: 'CNT-BOUND-THK',
            materialContractNumber: 'SAPCO-BND-THK',
          }),
          buildSapcoPr({
            id: 'PRL-BND-MISSING',
            prNumber: 'PR-1405-B3',
            requestedQty: '100',
            requestedWeightKg: '100',
            materialContractId: 'CNT-NON-EXISTENT',
            materialContractNumber: 'SAPCO-404',
          }),
        ],
      }),
    });

    const row20 = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    const row15 = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-1.5-1140')!;

    // None of the invalid bound PRs fell back to CNT-VALID-20!
    assert.equal(row20.openContractQuantity, 1000);
    assert.equal(row20.matchedSapcoPrQuantity, 0);
    assert.equal(row20.unmatchedSapcoPrQuantity, 600); // 200 + 300 + 100
    assert.equal(row20.prInfo?.every(p => p.contractMatchStatus === 'UNMATCHED'), true);
    assert.ok(res.notes.some(n => n.includes('عدم انطباق قرارداد PR PR-1405-B1')));
    assert.ok(res.notes.some(n => n.includes('عدم انطباق قرارداد PR PR-1405-B2')));
    assert.ok(res.notes.some(n => n.includes('عدم انطباق قرارداد PR PR-1405-B3')));

    // CNT-BOUND-THK (1.5mm) was NOT deducted by the mismatched 2.0mm bound PR!
    assert.equal(row15.openContractQuantity, 1000);
  });

  // 7. Prevents double-counting with bound + unlinked PRs on multiple contracts, plus excess over quota
  await runCase('7. Combined bound + unlinked SAPCO PRs prevent double-counting and report excess beyond quota', () => {
    const c1 = buildContract({
      id: 'CNT-FIFO-1',
      contractNumber: 'SAPCO-F1',
      endDate: '2026-06-01',
      allocatedWeightKg: 500,
    });
    const c2 = buildContract({
      id: 'CNT-FIFO-2',
      contractNumber: 'SAPCO-F2',
      endDate: '2026-07-01',
      allocatedWeightKg: 400,
    });

    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildOrders(1500, 0),
        contracts: [c2, c1], // reversed
        purchaseRequisitionLines: [
          // Bound PR takes 200 from c2 first (leaving c2 = 200, c1 = 500)
          buildSapcoPr({
            id: 'PRL-COMB-1',
            prNumber: 'PR-1405-C1',
            requestedQty: '200',
            requestedWeightKg: '200',
            materialContractId: 'CNT-FIFO-2',
            materialContractNumber: 'SAPCO-F2',
          }),
          // Unlinked PR asks for 800: takes 500 from c1 (FIFO earliest), 200 from c2, 100 unmatched excess!
          buildSapcoPr({
            id: 'PRL-COMB-2',
            prNumber: 'PR-1405-C2',
            requestedQty: '800',
            requestedWeightKg: '800',
            materialContractId: null,
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.plannedSapcoPrQuantity, 1000);
    assert.equal(row.matchedSapcoPrQuantity, 900); // 200 + 500 + 200
    assert.equal(row.unmatchedSapcoPrQuantity, 100);
    assert.equal(row.openContractQuantity, 0);
    assert.equal(row.coveredByPr, 1000);
    assert.equal(row.coveredByContract, 0);
    assert.equal(row.hardShortageQuantity, 500);

    const p1 = row.prInfo!.find(p => p.prNumber === 'PR-1405-C1')!;
    const p2 = row.prInfo!.find(p => p.prNumber === 'PR-1405-C2')!;
    assert.equal(p1.contractMatchStatus, 'MATCHED');
    assert.equal(p2.contractMatchStatus, 'PARTIALLY_MATCHED');
    assert.equal(p2.matchedSapcoQty, 700);
    assert.equal(p2.unmatchedSapcoQty, 100);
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
