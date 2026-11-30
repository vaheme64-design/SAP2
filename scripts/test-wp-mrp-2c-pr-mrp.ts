/**
 * KPIMS — WP-MRP-2C Offline Unit & Mocked Verification Suite
 *
 * Covers PostgreSQL Purchase Requisition (PR) integration with `relationalMrpReadModel.ts`
 * and `mrpEngine.ts` across 12 isolated scenarios:
 *   1. OPEN PR produces 0 planned supply (informational only)
 *   2. APPROVED & ORDERED PRs provide planned supply and reduce shortage
 *   3. PARTIALLY_RECEIVED PR counts only valid remaining quantity
 *   4. CLOSED & CANCELLED PRs produce 0 planned supply (header or line level)
 *   5. Released inventory receipt linked to PR prevents double-counting (+ reversal restoration)
 *   6. Quarantined / Quality-Blocked receipt linked to PR yields 0 reliable supply
 *   7. SAPCO_CONTRACT PR does NOT double-count open SAPCO contract quota
 *   8. Horizon filtering (OVERDUE, IN_HORIZON, BEYOND_HORIZON, UNDATED) in Asia/Tehran
 *   9. Multi-PR aggregation & exact DECIMAL(18,6) BigInt arithmetic (0.1 + 0.2 = 0.3)
 *  10. On-hand StockBalance / netAvailable remains completely independent from PRs
 *  11. PG Read Model runs in RepeatableRead, preserves Decimal strings, stays read-only, and Fails Closed on DB error
 *  12. Legacy fallback mode without PostgreSQL snapshot preserves prior behavior
 */

import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import {
  runFullMrp,
  mrpPurchaseRequisitionsStore,
  MrpRuntimeStoresSnapshot,
} from '../src/server/mrpEngine';
import { loadMrpRuntimeSnapshotFromDb } from '../src/server/relationalMrpReadModel';
import { Part, DetailedStockBalance, SapcoContract } from '../src/types/inventory';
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

function buildTestParts(): Part[] {
  return [
    {
      id: 'PRT-FG-BRK',
      code: 'FG-BRK-2C',
      name: 'براکت تست WP-MRP-2C',
      category: 'FINISHED_GOOD',
      carModel: 'پژو ۲۰۶',
      unit: 'PCS',
      materialGrade: 'DC01A',
      thicknessMm: 2.0,
      weightPerUnitKg: 1.5,
      minStock: 0,
    },
    {
      id: 'PRT-RAW-COIL',
      code: 'RM-COIL-DC01A-2.0-1140',
      name: 'رول ورق DC01A',
      category: 'RAW_MATERIAL',
      carModel: 'عمومی',
      unit: 'KG',
      materialGrade: 'DC01A',
      thicknessMm: 2.0,
      weightPerUnitKg: 1,
      minStock: 0,
    },
    {
      id: 'PRT-NUT-M6',
      code: 'FST-NUT-WELD-M6',
      name: 'مهره جوشی M6',
      category: 'RAW_MATERIAL',
      carModel: 'عمومی',
      unit: 'PCS',
      weightPerUnitKg: 0.006,
      minStock: 0,
    },
  ];
}

function buildTestBoms(): AdvancedBomDefinition[] {
  return [
    {
      id: 'BOM-2C',
      assemblyPartId: 'PRT-FG-BRK',
      assemblyPartCode: 'FG-BRK-2C',
      assemblyPartName: 'براکت تست WP-MRP-2C',
      carModel: 'پژو ۲۰۶',
      version: 'V1',
      isActive: true,
      effectiveDate: '2026-05-01',
      totalNetWeightKg: 1.012,
      totalGrossWeightKg: 1.012,
      yieldEfficiencyPercent: 100,
      components: [
        {
          id: 'CMP-SHEET',
          bomId: 'BOM-2C',
          componentPartId: 'PRT-RAW-COIL',
          componentPartCode: 'RM-COIL-DC01A-2.0-1140',
          componentPartName: 'رول ورق DC01A',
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
        {
          id: 'CMP-NUT',
          bomId: 'BOM-2C',
          componentPartId: 'PRT-NUT-M6',
          componentPartCode: 'FST-NUT-WELD-M6',
          componentPartName: 'مهره جوشی M6',
          componentType: 'FASTENER_HARDWARE',
          unit: 'PCS',
          quantityPerAssembly: 2,
          netWeightKg: 0.006,
          grossWeightKg: 0.006,
          scrapAllowancePercent: 0,
          subMoRequired: false,
          stageJoinedStepNumber: 2,
          supplierSource: 'PURCHASED_MARKET',
        },
      ],
    },
  ];
}

function buildTestOrders(orderedQty = 1000, dueDate = '2026-05-15'): CustomerOrder[] {
  return [
    {
      id: 'ORD-2C-1',
      orderNumber: 'ORD-2C-001',
      customerName: 'ساپکو',
      contractNumber: 'CNT-TEST',
      orderDate: '2026-05-01',
      dueDate,
      priority: 1,
      status: 'OPEN',
      createdAt: '2026-05-01T08:00:00.000Z',
      lines: [
        {
          id: 'ORDL-2C-1',
          orderId: 'ORD-2C-1',
          partId: 'PRT-FG-BRK',
          partCode: 'FG-BRK-2C',
          partName: 'براکت تست WP-MRP-2C',
          orderedQuantity: orderedQty,
          deliveredQuantity: 0,
          remainingQuantity: orderedQty,
          dueDate,
        },
      ],
    },
  ];
}

function buildBalance(overrides: Partial<DetailedStockBalance> = {}): DetailedStockBalance {
  return {
    id: 'BAL-RAW-1',
    partId: 'PRT-RAW-COIL',
    partCode: 'RM-COIL-DC01A-2.0-1140',
    partName: 'رول ورق DC01A',
    category: 'RAW_MATERIAL',
    warehouseId: 'WH-RAW',
    warehouseName: 'انبار مرکزی مواد اولیه',
    locationCode: 'LOC-RAW-A1',
    ownership: 'COMPANY_OWNED',
    physicalQty: 0,
    ownedQty: 0,
    supplierOwnedQty: 0,
    unrestrictedQty: 0,
    qualityInspectionQty: 0,
    blockedQty: 0,
    reservedQty: 0,
    qualityBlockedQty: 0,
    availableQty: 0,
    physicalKg: 0,
    unrestrictedKg: 0,
    qualityInspectionKg: 0,
    blockedKg: 0,
    ownedKg: 0,
    supplierOwnedKg: 0,
    reservedKg: 0,
    qualityBlockedKg: 0,
    availableKg: 0,
    unit: 'KG',
    lastTransactionAt: '2026-05-01T00:00:00.000Z',
    ...overrides,
  };
}

function buildPrLine(
  overrides: Partial<MrpPurchaseRequisitionLineSnapshot> = {}
): MrpPurchaseRequisitionLineSnapshot {
  return {
    id: 'PRL-1',
    requisitionId: 'PR-1',
    prNumber: 'PR-1405-0001',
    requisitionStatus: 'APPROVED',
    lineNumber: 1,
    lineStatus: 'APPROVED',
    partId: 'PRT-RAW-COIL',
    partCode: 'RM-COIL-DC01A-2.0-1140',
    partName: 'رول ورق DC01A',
    materialGrade: 'DC01A',
    unitId: 'UNIT-KG',
    unitCode: 'KG',
    requestedQty: '500',
    requestedWeightKg: '500',
    receivedQty: '0',
    receivedWeightKg: null,
    requiredDate: '2026-05-15',
    supplySource: 'MARKET_PURCHASE',
    materialContractId: null,
    materialContractNumber: null,
    materialContractStatus: null,
    receiptLinks: [],
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<MrpRuntimeStoresSnapshot> = {}): MrpRuntimeStoresSnapshot {
  return {
    parts: buildTestParts(),
    routings: [],
    coils: [],
    physicalCoils: [],
    contracts: [],
    inventoryDocs: [],
    reservations: [],
    coilIssueRecords: [],
    stockBalances: [],
    customerOrders: buildTestOrders(1000),
    manufacturingOrders: [],
    wipTransfers: [],
    boms: buildTestBoms(),
    qcHolds: {},
    productionFgReceipts: [],
    purchaseRequisitionLines: [],
    dataSource: 'POSTGRESQL',
    ...overrides,
  };
}

async function main() {
  console.log('\n=== KPIMS WP-MRP-2C PR -> MRP Engine Verification ===\n');

  // 1. OPEN PR produces 0 planned supply
  await runCase('1. OPEN PR creates 0 planned supply and does NOT reduce shortage', () => {
    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-OPEN',
            prNumber: 'PR-1405-0001',
            requisitionStatus: 'OPEN',
            lineStatus: 'OPEN',
            requestedQty: '600',
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.requiredWeightKg, 1000);
    assert.equal(row.netAvailable, 0);
    assert.equal(row.openPrQuantity, 600);
    assert.equal(row.plannedPrQuantity, 0);
    assert.equal(row.coveredByPr, 0);
    assert.equal(row.shortageBeforePr, 1000);
    assert.equal(row.shortageQuantity, 1000);
    assert.equal(row.hardShortageQuantity, 1000);
    assert.equal(row.severity, 'HARD_SHORTAGE');
  });

  // 2. APPROVED and ORDERED PRs create planned supply and reduce shortage
  await runCase('2. APPROVED and ORDERED PRs create planned supply and accurately reduce shortage', () => {
    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-APP',
            prNumber: 'PR-1405-0002',
            requisitionStatus: 'APPROVED',
            lineStatus: 'APPROVED',
            requestedQty: '400',
          }),
          buildPrLine({
            id: 'PRL-ORD',
            prNumber: 'PR-1405-0003',
            requisitionStatus: 'ORDERED',
            lineStatus: 'ORDERED',
            requestedQty: '600',
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.shortageBeforePr, 1000);
    assert.equal(row.plannedPrQuantity, 1000);
    assert.equal(row.coveredByPr, 1000);
    assert.equal(row.shortageQuantity, 0);
    assert.equal(row.hardShortageQuantity, 0);
    assert.equal(row.severity, 'OK');
  });

  // 3. PARTIALLY_RECEIVED PR counts only valid remaining quantity
  await runCase('3. PARTIALLY_RECEIVED PR counts only remaining unreceived quantity', () => {
    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-PART',
            prNumber: 'PR-1405-0004',
            requisitionStatus: 'PARTIALLY_RECEIVED',
            lineStatus: 'PARTIALLY_RECEIVED',
            requestedQty: '1000',
            receivedQty: '350',
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.plannedPrQuantity, 650);
    assert.equal(row.coveredByPr, 650);
    assert.equal(row.shortageQuantity, 350);
    assert.equal(row.hardShortageQuantity, 350);
  });

  // 4. CLOSED & CANCELLED PRs create 0 planned supply (header or line level)
  await runCase('4. CLOSED and CANCELLED PRs produce 0 planned supply', () => {
    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-CLOSED-HDR',
            prNumber: 'PR-1405-0005',
            requisitionStatus: 'CLOSED',
            lineStatus: 'CLOSED',
            requestedQty: '500',
          }),
          buildPrLine({
            id: 'PRL-CANCEL-HDR',
            prNumber: 'PR-1405-0006',
            requisitionStatus: 'CANCELLED',
            lineStatus: 'CANCELLED',
            requestedQty: '500',
          }),
          buildPrLine({
            id: 'PRL-CANCEL-LINE',
            prNumber: 'PR-1405-0007',
            requisitionStatus: 'APPROVED',
            lineStatus: 'CANCELLED',
            requestedQty: '500',
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.plannedPrQuantity, 0);
    assert.equal(row.openPrQuantity, 0);
    assert.equal(row.coveredByPr, 0);
    assert.equal(row.shortageQuantity, 1000);
    assert.equal(row.hardShortageQuantity, 1000);
  });

  // 5. Released Inventory Receipt linked to PR does NOT double-count (and Reversed restores)
  await runCase('5. Released inventory receipt linked to PR prevents double-counting; reversed restores', () => {
    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        stockBalances: [
          buildBalance({
            physicalQty: 400,
            ownedQty: 400,
            unrestrictedQty: 400,
            availableQty: 400,
          }),
        ],
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-LINKED-REL',
            prNumber: 'PR-1405-0008',
            requisitionStatus: 'PARTIALLY_RECEIVED',
            lineStatus: 'PARTIALLY_RECEIVED',
            requestedQty: '1000',
            // Test even if receivedQty lags behind OR matches active link
            receivedQty: '400',
            receiptLinks: [
              {
                id: 'RL-1',
                inventoryDocumentId: 'DOC-1',
                documentStatus: 'CONFIRMED',
                postingStatus: 'POSTED',
                documentIsReversed: false,
                inventoryDocumentLineId: 'DOCL-1',
                lineQualityStatus: 'AVAILABLE',
                creditedQty: '400',
                creditedWeightKg: '400',
                isReversed: false,
              },
            ],
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.netAvailable, 400);
    assert.equal(row.shortageBeforePr, 600);
    assert.equal(row.plannedPrQuantity, 600); // 1000 - 400, NOT 1000 again!
    assert.equal(row.coveredByPr, 600);
    assert.equal(row.shortageQuantity, 0);
    assert.equal(row.netAvailable + (row.plannedPrQuantity ?? 0), 1000);

    // Reversed receipt link restores pending PR supply back to 1000
    const resRev = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        stockBalances: [],
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-LINKED-REV',
            prNumber: 'PR-1405-0008R',
            requisitionStatus: 'ORDERED',
            lineStatus: 'ORDERED',
            requestedQty: '1000',
            receivedQty: '0',
            receiptLinks: [
              {
                id: 'RL-REV',
                inventoryDocumentId: 'DOC-2',
                documentStatus: 'CONFIRMED',
                postingStatus: 'REVERSED',
                documentIsReversed: true,
                inventoryDocumentLineId: 'DOCL-2',
                lineQualityStatus: 'AVAILABLE',
                creditedQty: '400',
                creditedWeightKg: '400',
                isReversed: true,
              },
            ],
          }),
        ],
      }),
    });
    const rowRev = resRev.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(rowRev.plannedPrQuantity, 1000);
    assert.equal(rowRev.shortageQuantity, 0);
  });

  // 6. Quarantined / Quality-Blocked Receipt linked to PR creates ZERO reliable supply
  await runCase('6. Quarantined or quality-blocked receipt yields 0 reliable supply', () => {
    // Full PR arrived into QUARANTINE
    const resFullQ = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        stockBalances: [
          buildBalance({
            physicalQty: 500,
            ownedQty: 500,
            unrestrictedQty: 0,
            qualityBlockedQty: 500,
            blockedQty: 500,
            availableQty: 0,
          }),
        ],
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-QUAR-FULL',
            prNumber: 'PR-1405-0009',
            requisitionStatus: 'ORDERED',
            lineStatus: 'ORDERED',
            requestedQty: '500',
            receivedQty: '0',
            receiptLinks: [
              {
                id: 'RL-Q1',
                inventoryDocumentId: 'DOC-Q1',
                documentStatus: 'CONFIRMED',
                postingStatus: 'POSTED',
                documentIsReversed: false,
                inventoryDocumentLineId: 'DOCL-Q1',
                lineQualityStatus: 'QUARANTINE',
                creditedQty: '500',
                creditedWeightKg: '500',
                isReversed: false,
              },
            ],
          }),
        ],
      }),
    });

    const rowFullQ = resFullQ.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(rowFullQ.onHandQuarantined, 500);
    assert.equal(rowFullQ.netAvailable, 0);
    assert.equal(rowFullQ.quarantinedPrQuantity, 500);
    assert.equal(rowFullQ.plannedPrQuantity, 0);
    assert.equal(rowFullQ.coveredByPr, 0);
    assert.equal(rowFullQ.shortageQuantity, 1000);
    assert.equal(rowFullQ.hardShortageQuantity, 1000);

    // Partial QUALITY_BLOCKED receipt (400 blocked out of 1000): only 600 pending remains
    const resPartQ = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        stockBalances: [
          buildBalance({
            physicalQty: 400,
            ownedQty: 400,
            unrestrictedQty: 0,
            qualityBlockedQty: 400,
            blockedQty: 400,
            availableQty: 0,
          }),
        ],
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-QUAR-PART',
            prNumber: 'PR-1405-0010',
            requisitionStatus: 'PARTIALLY_RECEIVED',
            lineStatus: 'PARTIALLY_RECEIVED',
            requestedQty: '1000',
            receivedQty: '0',
            receiptLinks: [
              {
                id: 'RL-Q2',
                inventoryDocumentId: 'DOC-Q2',
                documentStatus: 'CONFIRMED',
                postingStatus: 'POSTED',
                documentIsReversed: false,
                inventoryDocumentLineId: 'DOCL-Q2',
                lineQualityStatus: 'QUALITY_BLOCKED',
                creditedQty: '400',
                creditedWeightKg: '400',
                isReversed: false,
              },
            ],
          }),
        ],
      }),
    });

    const rowPartQ = resPartQ.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(rowPartQ.netAvailable, 0);
    assert.equal(rowPartQ.quarantinedPrQuantity, 400);
    assert.equal(rowPartQ.plannedPrQuantity, 600);
    assert.equal(rowPartQ.coveredByPr, 600);
    assert.equal(rowPartQ.shortageQuantity, 400);
    assert.equal(rowPartQ.hardShortageQuantity, 400);
  });

  // 7. SAPCO_CONTRACT PR does NOT double-count open contract quota
  await runCase('7. SAPCO_CONTRACT PR deducts from contract remaining quota (no double-count)', () => {
    const sapcoContract: SapcoContract = {
      id: 'CNT-SAPCO-1',
      contractNumber: 'SAPCO-1405-01',
      title: 'قرارداد تأمین ورق ساپکو',
      customerName: 'ساپکو',
      materialGrade: 'DC01A',
      allocatedWeightKg: 1000,
      openingBalanceKg: 1000,
      totalReceivedKg: 0,
      totalConsumedKg: 0,
      closingBalanceKg: 1000,
      associatedPartCodes: ['RM-COIL-DC01A-2.0-1140'],
      startDate: '2026-01-01',
      endDate: '2026-12-31',
      status: 'ACTIVE',
      commercialLines: [
        {
          id: 'CNTL-1',
          contractId: 'CNT-SAPCO-1',
          lineType: 'CUSTOMER_SUPPLIED_MATERIAL',
          partCode: 'RM-COIL-DC01A-2.0-1140',
          partName: 'رول ورق DC01A',
          contractQty: 1000,
          contractWeightKg: 1000,
          deliveredOrReceivedQty: 0,
          deliveredOrReceivedKg: 0,
          remainingQty: 1000,
          remainingKg: 1000,
          unit: 'KG',
        },
      ],
    };

    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildTestOrders(1500),
        contracts: [sapcoContract],
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-SAPCO-1',
            prNumber: 'PR-1405-0011',
            requisitionStatus: 'APPROVED',
            lineStatus: 'APPROVED',
            requestedQty: '600',
            supplySource: 'SAPCO_CONTRACT',
            materialContractId: 'CNT-SAPCO-1',
            materialContractNumber: 'SAPCO-1405-01',
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.requiredWeightKg, 1500);
    assert.equal(row.shortageBeforePr, 1500);
    assert.equal(row.plannedPrQuantity, 600);
    assert.equal(row.plannedSapcoPrQuantity, 600);
    assert.equal(row.coveredByPr, 600);
    assert.equal(row.shortageQuantity, 900);
    // Remaining open contract is 1000 - 600 = 400 (NOT 1000!)
    assert.equal(row.openContractQuantity, 400);
    assert.equal(row.coveredByContract, 400);
    // Total covered = 600 (PR) + 400 (Contract) = 1000; hard shortage = 500!
    assert.equal(row.hardShortageQuantity, 500);
    assert.equal(row.severity, 'HARD_SHORTAGE');
  });

  // 8. Horizon filtering: OVERDUE, IN_HORIZON, BEYOND_HORIZON, UNDATED
  await runCase('8. requiredDate horizon filtering segregates overdue, in-horizon, beyond-horizon, and undated PRs', () => {
    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 10, // [2026-05-10 .. 2026-05-19]
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildTestOrders(1000, '2026-05-15'),
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-OVERDUE',
            prNumber: 'PR-1405-OVD',
            requiredDate: '2026-05-05', // < 2026-05-10
            requestedQty: '100',
          }),
          buildPrLine({
            id: 'PRL-IN',
            prNumber: 'PR-1405-IN',
            requiredDate: '2026-05-18', // within [10..19]
            requestedQty: '250',
          }),
          buildPrLine({
            id: 'PRL-BEYOND',
            prNumber: 'PR-1405-BYD',
            requiredDate: '2026-05-25', // > 2026-05-19
            requestedQty: '600',
          }),
          buildPrLine({
            id: 'PRL-UNDATED',
            prNumber: 'PR-1405-UND',
            requiredDate: null,
            requestedQty: '300',
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.overduePrQuantity, 100);
    assert.equal(row.inHorizonFuturePrQuantity, 250);
    assert.equal(row.beyondHorizonPrQuantity, 600);
    assert.equal(row.undatedPrQuantity, 300);
    // Only OVERDUE (100) + IN_HORIZON (250) = 350 reduces current horizon shortage
    assert.equal(row.plannedPrQuantity, 350);
    assert.equal(row.coveredByPr, 350);
    assert.equal(row.shortageQuantity, 650);
    assert.equal(res.summary.totalOverduePrLinesCount, 1);
    assert.equal(res.summary.totalBeyondHorizonPrLinesCount, 1);
    assert.ok(res.notes.some(n => n.includes('معوق') || n.includes('Overdue PR')));
    assert.ok(res.notes.some(n => n.includes('خارج از افق')));
  });

  // 9. Multi-PR aggregation & exact DECIMAL(18,6) precision
  await runCase('9. Multiple PRs aggregate accurately without IEEE-754 floating-point drift (0.1 + 0.2 === 0.3)', () => {
    const parts = buildTestParts();
    parts[1] = {
      ...parts[1],
      unit: 'KG',
      weightPerUnitKg: 0.3,
    };
    const boms: AdvancedBomDefinition[] = [
      {
        ...buildTestBoms()[0],
        components: [
          {
            id: 'CMP-PREC',
            bomId: 'BOM-2C',
            componentPartId: 'PRT-RAW-COIL',
            componentPartCode: 'RM-COIL-DC01A-2.0-1140',
            componentPartName: 'رول ورق DC01A',
            componentType: 'RAW_SHEET',
            unit: 'KG',
            quantityPerAssembly: 1,
            netWeightKg: 0.3,
            grossWeightKg: 0.3,
            scrapAllowancePercent: 0,
            subMoRequired: false,
            stageJoinedStepNumber: 1,
            supplierSource: 'PURCHASED_MARKET',
          },
        ],
      },
    ];

    const res = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        parts,
        boms,
        customerOrders: buildTestOrders(1, '2026-05-15'), // totalWeightKg = 0.3
        purchaseRequisitionLines: [
          buildPrLine({
            id: 'PRL-P1',
            prNumber: 'PR-1405-P1',
            requestedQty: '0.1',
          }),
          buildPrLine({
            id: 'PRL-P2',
            prNumber: 'PR-1405-P2',
            requestedQty: '0.2',
          }),
        ],
      }),
    });

    const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.plannedPrQuantity, 0.3);
    assert.equal(row.coveredByPr, 0.3);
    assert.equal(row.shortageQuantity, 0);
    assert.equal(row.hardShortageQuantity, 0);

    // Sub-6-decimal precision test: 12.345678 + 7.654322 = 20
    const resMicro = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        customerOrders: buildTestOrders(20, '2026-05-15'),
        purchaseRequisitionLines: [
          buildPrLine({ id: 'PRL-M1', prNumber: 'PR-1405-M1', requestedQty: '12.345678' }),
          buildPrLine({ id: 'PRL-M2', prNumber: 'PR-1405-M2', requestedQty: '7.654322' }),
        ],
      }),
    });
    const rowMicro = resMicro.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(rowMicro.plannedPrQuantity, 20);
    assert.equal(rowMicro.coveredByPr, 20);
    assert.equal(rowMicro.shortageQuantity, 0);
  });

  // 10. On-hand StockBalance / netAvailable completely untouched by PRs
  await runCase('10. PRs never alter onHandOwned, onHandConsignment, reservedActive, or netAvailable', () => {
    const baseRes = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        stockBalances: [
          buildBalance({
            physicalQty: 300,
            ownedQty: 200,
            supplierOwnedQty: 100,
            unrestrictedQty: 300,
            reservedQty: 50,
            availableQty: 250,
          }),
        ],
        reservations: [
          {
            id: 'RES-1',
            reservationNumber: 'RES-001',
            partId: 'PRT-RAW-COIL',
            partCode: 'RM-COIL-DC01A-2.0-1140',
            partName: 'رول ورق DC01A',
            warehouseId: 'WH-RAW',
            warehouseName: 'انبار مرکزی مواد اولیه',
            ownership: 'COMPANY_OWNED',
            reservedFor: 'MO-TEST-1',
            quantity: 50,
            quantityKg: 50,
            unit: 'KG',
            status: 'ACTIVE',
            validUntil: '2026-06-01',
            createdAt: '2026-05-01T00:00:00.000Z',
          },
        ],
        purchaseRequisitionLines: [],
      }),
    });

    const withPrRes = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: makeSnapshot({
        stockBalances: [
          buildBalance({
            physicalQty: 300,
            ownedQty: 200,
            supplierOwnedQty: 100,
            unrestrictedQty: 300,
            reservedQty: 50,
            availableQty: 250,
          }),
        ],
        reservations: [
          {
            id: 'RES-1',
            reservationNumber: 'RES-001',
            partId: 'PRT-RAW-COIL',
            partCode: 'RM-COIL-DC01A-2.0-1140',
            partName: 'رول ورق DC01A',
            warehouseId: 'WH-RAW',
            warehouseName: 'انبار مرکزی مواد اولیه',
            ownership: 'COMPANY_OWNED',
            reservedFor: 'MO-TEST-1',
            quantity: 50,
            quantityKg: 50,
            unit: 'KG',
            status: 'ACTIVE',
            validUntil: '2026-06-01',
            createdAt: '2026-05-01T00:00:00.000Z',
          },
        ],
        purchaseRequisitionLines: [
          buildPrLine({ id: 'PRL-INDEP', requestedQty: '500', requisitionStatus: 'APPROVED', lineStatus: 'APPROVED' }),
        ],
      }),
    });

    const b = baseRes.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    const p = withPrRes.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(p.onHandOwned, b.onHandOwned);
    assert.equal(p.onHandConsignment, b.onHandConsignment);
    assert.equal(p.onHandQuarantined, b.onHandQuarantined);
    assert.equal(p.reservedActive, b.reservedActive);
    assert.equal(p.netAvailable, b.netAvailable);
  });

  // 11. PostgreSQL Read Model: RepeatableRead, read-only, Decimal preservation & Fail-Closed DB error
  await runCase('11. PG Read Model loads PRs in RepeatableRead, preserves Decimals, is read-only, and Fails Closed on DB error', async () => {
    let observedIsolationLevel: unknown = null;
    let mutationsCalled = 0;

    const fakeDecimal = (s: string) => ({ toString: () => s });

    const mockPrisma = {
      async $transaction(fn: any, opts: any) {
        observedIsolationLevel = opts?.isolationLevel;
        return fn({
          stockBalance: {
            findMany: async () => [],
          },
          inventoryDocument: {
            findMany: async () => [],
          },
          inventoryReservation: {
            findMany: async () => [],
          },
          materialContract: {
            findMany: async () => [],
          },
          sapcoAccountSummary: {
            findFirst: async () => null,
          },
          part: {
            findMany: async () => [
              {
                id: 'PRT-RAW-COIL',
                partNumber: 'RM-COIL-DC01A-2.0-1140',
                name: 'رول ورق DC01A',
                category: 'RAW_MATERIAL',
                unit: { code: 'KG' },
                material: { grade: 'DC01A' },
                thicknessMm: 2.0,
                weightGrossKg: 1,
                minSafetyStock: 0,
              },
            ],
          },
          physicalCoil: { findMany: async () => [] },
          manufacturingOrder: { findMany: async () => [] },
          productionTransfer: { findMany: async () => [] },
          customerOrder: { findMany: async () => [] },
          inventoryTransaction: { findMany: async () => [] },
          purchaseRequisitionLine: {
            create: async () => {
              mutationsCalled++;
            },
            update: async () => {
              mutationsCalled++;
            },
            delete: async () => {
              mutationsCalled++;
            },
            findMany: async () => [
              {
                id: 'PRL-DB-1',
                requisitionId: 'PR-DB-1',
                lineNumber: 1,
                partId: 'PRT-RAW-COIL',
                unitId: 'UNIT-KG',
                requestedQty: fakeDecimal('123.456789'),
                requestedWeightKg: null,
                receivedQty: fakeDecimal('23.456789'),
                receivedWeightKg: null,
                requiredDate: new Date('2026-05-15T00:00:00.000Z'),
                supplySource: 'MARKET_PURCHASE',
                materialContractId: null,
                status: 'PARTIALLY_RECEIVED',
                requisition: {
                  id: 'PR-DB-1',
                  prNumber: 'PR-1405-0099',
                  status: 'PARTIALLY_RECEIVED',
                  createdAt: new Date('2026-05-01T00:00:00.000Z'),
                },
                part: {
                  id: 'PRT-RAW-COIL',
                  partNumber: 'RM-COIL-DC01A-2.0-1140',
                  name: 'رول ورق DC01A',
                  unit: { id: 'UNIT-KG', code: 'KG', name: 'کیلوگرم' },
                  material: { grade: 'DC01A' },
                },
                unit: { id: 'UNIT-KG', code: 'KG', name: 'کیلوگرم' },
                materialContract: null,
                receiptLinks: [],
              },
            ],
          },
        });
      },
    };

    const snap = await loadMrpRuntimeSnapshotFromDb(mockPrisma, {
      mapDbDocumentToInventoryDocument: (d: any) => d,
    });

    assert.equal(observedIsolationLevel, Prisma.TransactionIsolationLevel.RepeatableRead);
    assert.equal(mutationsCalled, 0);
    assert.equal(snap.dataSource, 'POSTGRESQL');
    assert.ok(Array.isArray(snap.purchaseRequisitionLines));
    assert.equal(snap.purchaseRequisitionLines!.length, 1);
    assert.equal(snap.purchaseRequisitionLines![0].requestedQty, '123.456789');
    assert.equal(snap.purchaseRequisitionLines![0].receivedQty, '23.456789');
    assert.equal(snap.purchaseRequisitionLines![0].requestedWeightKg, null);

    // Feed snapshot to runFullMrp and verify exact 100 remaining planned PR qty
    const mrpRes = runFullMrp({
      referenceDate: '2026-05-10',
      horizonDays: 30,
      runtimeSnapshot: {
        ...snap,
        parts: buildTestParts(),
        boms: buildTestBoms(),
        customerOrders: buildTestOrders(150, '2026-05-15'),
      },
    });
    const row = mrpRes.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(row.plannedPrQuantity, 100);
    assert.equal(row.coveredByPr, 100);
    assert.equal(row.shortageQuantity, 50);

    // Fail-Closed check: PR query error MUST propagate, NEVER silently return 0 supply
    const failingPrisma = {
      async $transaction(fn: any) {
        return fn({
          stockBalance: { findMany: async () => [] },
          inventoryDocument: { findMany: async () => [] },
          inventoryReservation: { findMany: async () => [] },
          materialContract: { findMany: async () => [] },
          sapcoAccountSummary: { findFirst: async () => null },
          part: { findMany: async () => [] },
          physicalCoil: { findMany: async () => [] },
          manufacturingOrder: { findMany: async () => [] },
          productionTransfer: { findMany: async () => [] },
          customerOrder: { findMany: async () => [] },
          inventoryTransaction: { findMany: async () => [] },
          purchaseRequisitionLine: {
            findMany: async () => {
              throw new Error('PG_CONNECTION_LOST_ON_PR_TABLE');
            },
          },
        });
      },
    };

    await assert.rejects(
      () =>
        loadMrpRuntimeSnapshotFromDb(failingPrisma, {
          mapDbDocumentToInventoryDocument: (d: any) => d,
        }),
      /PG_CONNECTION_LOST_ON_PR_TABLE/
    );
  });

  // 12. Legacy fallback mode preserves prior behavior (ignores legacy store)
  await runCase('12. Legacy fallback mode without purchaseRequisitionLines preserves prior behavior', () => {
    mrpPurchaseRequisitionsStore.push({
      id: 'LEGACY-PR-1',
      prNumber: 'PR-LEGACY-001',
      materialCode: 'RM-COIL-DC01A-2.0-1140',
      materialName: 'رول ورق DC01A',
      quantity: 999,
      unit: 'KG',
      status: 'APPROVED',
      requestedBy: 'Legacy',
      createdAt: '2026-05-01T00:00:00.000Z',
      createdAtFa: '۱۴۰۵/۰۲/۱۱',
    });

    try {
      const legacySnap = makeSnapshot({
        dataSource: 'IN_MEMORY_FALLBACK',
        purchaseRequisitionLines: undefined,
      });
      delete legacySnap.purchaseRequisitionLines;

      const res = runFullMrp({
        referenceDate: '2026-05-10',
        horizonDays: 30,
        runtimeSnapshot: legacySnap,
      });

      const row = res.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
      assert.equal(res.scope.dataSource, 'IN_MEMORY_FALLBACK');
      assert.equal(row.plannedPrQuantity, 0);
      assert.equal(row.coveredByPr, 0);
      assert.equal(row.shortageQuantity, 1000);
    } finally {
      mrpPurchaseRequisitionsStore.length = 0;
    }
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
