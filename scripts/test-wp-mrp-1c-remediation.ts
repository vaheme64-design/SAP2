/**
 * KPIMS — WP-MRP-1C Comprehensive Regression & Reliability Verification Suite
 *
 * Explicitly separates test categories per ECC discipline:
 *   [UNIT]         Pure unit tests of validators, BOM contract, and reconciliation logic
 *   [IN-MEMORY]    Deterministic fallback-mode MRP & inventory reconciliation scenarios
 *   [PG-READMODEL] PostgreSQL read-model & service tests using an in-process mock Prisma client
 *                  (NOT a live PostgreSQL database integration test)
 *   [HTTP-ROUTE]   Actual HTTP requests against Express mounting `apiRouter`
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  runFullMrp,
  checkMoMaterialAvailability,
  calculateBomComponentDemand,
  validateBomContract,
  reconcileMoCompletedOutputWithFgReceipts,
  parseStrictHorizonDays,
  parseStrictDemandGrowthPercent,
  parseStrictReferenceDate,
  MrpValidationError,
  MrpRuntimeStoresSnapshot,
} from '../src/server/mrpEngine';
import { loadMrpRuntimeSnapshotFromDb } from '../src/server/relationalMrpReadModel';
import { calculateFallbackBackflushRequirements } from '../src/server/inMemoryRelationalFallback';
import {
  calculateDetailedStockBalances,
  createReversalDocument,
} from '../src/server/inventoryEngine';
import { applyQcHoldsToBalances } from '../src/server/managementReportsEngine';
import {
  autoReserveMoMaterialsInDbTransaction,
  buildDocumentRequestFingerprint,
  mapToPrismaDocReferenceType,
  postInventoryDocumentInTransaction,
  queryDetailedStockBalancesFromDb,
  queryInventoryDocumentsFromDb,
} from '../src/server/services/inventoryLedgerService';
import { MrpService } from '../src/server/services/MrpService';
import { saveAdvancedBom, BomValidationError } from '../src/server/bomAndParallelEngine';
import { apiRouter } from '../src/server/apiRouter';
import {
  Part,
  InventoryDocument,
  DetailedStockBalance,
} from '../src/types/inventory';
import { CustomerOrder } from '../src/types/productionPlanning';
import { ManufacturingOrder } from '../src/types/productionWip';
import { AdvancedBomDefinition } from '../src/types/bomAndParallelFlow';

let passed = 0;
let failed = 0;

async function runCase(category: string, name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS [${category}] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL [${category}] ${name}`);
    console.error(`       ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

function makePart(overrides: Partial<Part> & { id: string; code: string; name: string }): Part {
  return {
    category: 'FINISHED_GOOD',
    carModel: 'پژو ۲۰۶',
    unit: 'PCS',
    weightPerUnitKg: 0,
    minStock: 0,
    ...overrides,
  };
}

function makeMo(
  overrides: Partial<ManufacturingOrder> & { id: string; moNumber: string; partId: string; partCode: string }
): ManufacturingOrder {
  const nowIso = '2026-05-01T08:00:00.000Z';
  return {
    partName: overrides.partCode,
    targetQuantity: 1000,
    initialInputQuantity: overrides.targetQuantity ?? 1000,
    completedQuantity: 0,
    totalScrapQuantity: 0,
    totalReworkQuantity: 0,
    totalRejectedQuantity: 0,
    routingId: 'RT-TEST',
    routingVersion: 'V1',
    status: 'IN_PROGRESS',
    startDate: '2026-05-01',
    dueDate: '2026-05-20',
    operations: [],
    createdBy: 'TEST',
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
  };
}

function makeOrder(
  overrides: Omit<Partial<CustomerOrder>, 'lines'> & {
    id: string;
    orderNumber: string;
    lines: Array<
      Omit<CustomerOrder['lines'][number], 'orderId'> & {
        orderId?: string;
        unit?: string;
      }
    >;
  }
): CustomerOrder {
  const { lines, ...rest } = overrides;
  return {
    customerName: 'ساپکو',
    contractNumber: 'CNT-TEST',
    orderDate: '2026-05-01',
    dueDate: '2026-05-20',
    priority: 1,
    status: 'OPEN',
    createdAt: '2026-05-01T08:00:00.000Z',
    ...rest,
    lines: lines.map(({ unit: _unit, ...line }) => ({
      orderId: overrides.id,
      ...line,
    })),
  };
}

function makeFgReceiptDoc(
  overrides: Partial<InventoryDocument> & {
    id: string;
    documentNumber: string;
    partId: string;
    partCode: string;
    quantity: number;
  }
): InventoryDocument {
  const { partId, partCode, quantity, ...docRest } = overrides;
  const now = '2026-05-10T08:00:00.000Z';
  const qualityStatus = docRest.lines?.[0]?.qualityStatus || 'AVAILABLE';
  return {
    documentType: 'RECEIPT_FINISHED_GOODS',
    documentDate: now,
    documentStatus: 'CONFIRMED',
    postingStatus: 'POSTED',
    warehouseId: 'WH-FINISHED',
    warehouseName: 'انبار محصول نهایی',
    ownership: 'COMPANY_OWNED',
    lines: [
      {
        id: `LN-${overrides.id}`,
        documentId: overrides.id,
        lineNumber: 1,
        partId,
        partCode,
        partName: partCode,
        lotNumber: `LOT-${overrides.id}`,
        ownership: 'COMPANY_OWNED',
        quantity,
        unit: 'PCS',
        quantityKg: quantity * 1.2,
        qualityStatus,
      },
    ],
    totalQuantity: quantity,
    totalWeightKg: quantity * 1.2,
    createdByUid: 'USR-TEST',
    createdByName: 'تست',
    createdAt: now,
    updatedAt: now,
    ...docRest,
  };
}

function makeBaseSnapshot(overrides?: Partial<MrpRuntimeStoresSnapshot>): MrpRuntimeStoresSnapshot {
  const fgPart = makePart({
    id: 'PRT-FG-1',
    code: 'FG-BRK-01',
    name: 'براکت نهایی',
    category: 'FINISHED_GOOD',
    unit: 'PCS',
    materialGrade: 'DC01A',
    thicknessMm: 2.0,
    weightPerUnitKg: 1.5,
  });
  const nutPart = makePart({
    id: 'PRT-NUT-M6',
    code: 'FST-NUT-M6',
    name: 'مهره جوشی M6',
    category: 'RAW_MATERIAL',
    unit: 'PCS',
    weightPerUnitKg: 0.006,
  });
  const boltPart = makePart({
    id: 'PRT-BOLT-M6',
    code: 'FST-BOLT-M6',
    name: 'پیچ جوشی M6x20',
    category: 'RAW_MATERIAL',
    unit: 'PCS',
    weightPerUnitKg: 0.008,
  });
  const rawSheetPart = makePart({
    id: 'PRT-RAW-DC01A',
    code: 'RM-DC01A-2.0',
    name: 'ورق DC01A',
    category: 'RAW_MATERIAL',
    unit: 'KG',
    materialGrade: 'DC01A',
    thicknessMm: 2.0,
  });

  return {
    parts: [fgPart, nutPart, boltPart, rawSheetPart],
    routings: [],
    coils: [],
    physicalCoils: [],
    contracts: [],
    inventoryDocs: [],
    reservations: [],
    coilIssueRecords: [],
    customerOrders: [],
    manufacturingOrders: [],
    wipTransfers: [],
    boms: [],
    qcHolds: {},
    dataSource: 'IN_MEMORY_FALLBACK',
    ...overrides,
  };
}

async function main() {
  console.log('=== KPIMS WP-MRP-1C Remediation Verification Suite ===\n');

  // =========================================================================
  // 1. WORKSTREAM C — BOM & FALLBACK CALCULATION CONSISTENCY [UNIT]
  // =========================================================================
  await runCase('UNIT', 'C1: 1,000 assemblies x 15 nuts = 15,000 PCS / 90 kg; 1,000 x 2 bolts = 2,000 PCS / 16 kg (no double-multiplication)', () => {
    const bom: AdvancedBomDefinition = {
      id: 'BOM-TEST-ECU',
      assemblyPartId: 'PRT-FG-1',
      assemblyPartCode: 'FG-BRK-01',
      assemblyPartName: 'براکت',
      carModel: 'پژو ۲۰۶',
      version: 'V1.0',
      isActive: true,
      effectiveDate: '1405/02/01',
      totalNetWeightKg: 1.206,
      totalGrossWeightKg: 1.506,
      yieldEfficiencyPercent: 80.1,
      notes: '',
      approvedBy: 'مهندسی',
      subMoLinkedCount: 0,
      components: [
        {
          id: 'C1',
          bomId: 'BOM-TEST-ECU',
          componentPartId: 'PRT-NUT-M6',
          componentPartCode: 'FST-NUT-M6',
          componentPartName: 'مهره M6',
          componentType: 'FASTENER_HARDWARE',
          quantityPerAssembly: 15,
          unit: 'PCS',
          grossWeightKg: 0.09,
          netWeightKg: 0.09,
          scrapAllowancePercent: 0,
          joiningProcess: 'SPOT_WELD',
          subMoRequired: false,
          stageJoinedStepNumber: 50,
          supplierSource: 'SAPCO_CONSIGNMENT',
        },
        {
          id: 'C2',
          bomId: 'BOM-TEST-ECU',
          componentPartId: 'PRT-BOLT-M6',
          componentPartCode: 'FST-BOLT-M6',
          componentPartName: 'پیچ M6x20',
          componentType: 'FASTENER_HARDWARE',
          quantityPerAssembly: 2,
          unit: 'PCS',
          grossWeightKg: 0.016,
          netWeightKg: 0.016,
          scrapAllowancePercent: 0,
          joiningProcess: 'SPOT_WELD',
          subMoRequired: false,
          stageJoinedStepNumber: 50,
          supplierSource: 'SAPCO_CONSIGNMENT',
        },
      ],
    };
    const parts = makeBaseSnapshot().parts;
    const nutPart = parts.find(p => p.id === 'PRT-NUT-M6');
    const boltPart = parts.find(p => p.id === 'PRT-BOLT-M6');
    const nutDemand = calculateBomComponentDemand(bom.components[0], 1000, nutPart);
    const boltDemand = calculateBomComponentDemand(bom.components[1], 1000, boltPart);

    assert.equal(nutDemand.requiredQuantity, 15000);
    assert.equal(nutDemand.requiredWeightKg, 90);
    assert.equal(boltDemand.requiredQuantity, 2000);
    assert.equal(boltDemand.requiredWeightKg, 16);

    // Fallback backflush MUST produce exact same quantities and weights
    const fallbackReqs = calculateFallbackBackflushRequirements({
      bom,
      matchedPart: parts[0],
      goodQty: 1000,
      scrapQty: 0,
      parts,
    });
    const nutBf = fallbackReqs.find(r => r.partCode === 'FST-NUT-M6');
    const boltBf = fallbackReqs.find(r => r.partCode === 'FST-BOLT-M6');
    assert.equal(nutBf?.quantity, 15000);
    assert.equal(nutBf?.quantityKg, 90);
    assert.equal(boltBf?.quantity, 2000);
    assert.equal(boltBf?.quantityKg, 16);
  });

  await runCase('UNIT', 'C2: BOM gross weight fallback from part master, zero/missing weight without fabrication, and legacy single-piece anomaly warning without mutating BOM', () => {
    const parts = [
      makePart({ id: 'P-NO-WT', code: 'NO-WT', name: 'بدون وزن', category: 'RAW_MATERIAL', unit: 'PCS', weightPerUnitKg: 0 }),
      makePart({ id: 'P-WITH-WT', code: 'WITH-WT', name: 'با وزن', category: 'RAW_MATERIAL', unit: 'PCS', weightPerUnitKg: 0.006 }),
    ];

    // Missing/zero weight -> must stay 0, NEVER fabricated 0.05/0.1/1.0
    const zeroDemand = calculateBomComponentDemand(
      {
        componentType: 'FASTENER_HARDWARE',
        quantityPerAssembly: 10,
        unit: 'PCS',
        grossWeightKg: 0,
        netWeightKg: 0,
        scrapAllowancePercent: 0,
      },
      100,
      parts[0]
    );
    assert.equal(zeroDemand.requiredQuantity, 1000);
    assert.equal(zeroDemand.requiredWeightKg, 0);

    // Fallback weight from part master when BOM explicit grossWeightKg is 0: 100 * 15 * 0.006 = 9 kg
    const fallbackDemand = calculateBomComponentDemand(
      {
        componentType: 'FASTENER_HARDWARE',
        quantityPerAssembly: 15,
        unit: 'PCS',
        grossWeightKg: 0,
        netWeightKg: 0,
        scrapAllowancePercent: 0,
      },
      100,
      parts[1]
    );
    assert.equal(fallbackDemand.requiredQuantity, 1500);
    assert.equal(fallbackDemand.requiredWeightKg, 9);

    // Legacy single-piece anomaly detection: quantityPerAssembly=15, grossWeightKg=0.006 (equals 1 piece instead of 0.09)
    const legacyBom: AdvancedBomDefinition = {
      id: 'BOM-LEGACY',
      assemblyPartId: 'PRT-FG-1',
      assemblyPartCode: 'FG-BRK-01',
      assemblyPartName: 'براکت',
      carModel: 'پژو ۲۰۶',
      version: 'V1.0',
      isActive: true,
      effectiveDate: '1405/02/01',
      totalNetWeightKg: 0.006,
      totalGrossWeightKg: 0.006,
      yieldEfficiencyPercent: 100,
      notes: '',
      approvedBy: 'تست',
      subMoLinkedCount: 0,
      components: [
        {
          id: 'C-LEG',
          bomId: 'BOM-LEGACY',
          componentPartId: 'P-WITH-WT',
          componentPartCode: 'WITH-WT',
          componentPartName: 'با وزن',
          componentType: 'FASTENER_HARDWARE',
          quantityPerAssembly: 15,
          unit: 'PCS',
          grossWeightKg: 0.006,
          netWeightKg: 0.006,
          scrapAllowancePercent: 0,
          joiningProcess: 'SPOT_WELD',
          subMoRequired: false,
          stageJoinedStepNumber: 50,
          supplierSource: 'SAPCO_CONSIGNMENT',
        },
      ],
    };
    const origGross = legacyBom.components[0].grossWeightKg;
    const issues = validateBomContract(legacyBom, parts);
    assert.equal(issues.filter(i => i.severity === 'ERROR').length, 0);
    assert.ok(
      issues.some(i => i.code === 'LEGACY_SINGLE_PIECE_WEIGHT_ANOMALY'),
      'Expected legacy single-piece anomaly warning'
    );
    assert.equal(legacyBom.components[0].grossWeightKg, origGross, 'Existing BOM must NOT be silently mutated');

    // Invalid BOM: gross < net -> ERROR issue + rejected on save
    const invalidIssues = validateBomContract({
      ...legacyBom,
      components: [
        {
          ...legacyBom.components[0],
          grossWeightKg: 0.5,
          netWeightKg: 0.8,
        },
      ],
    });
    assert.ok(invalidIssues.some(i => i.severity === 'ERROR' && i.code === 'GROSS_LESS_THAN_NET'));
    assert.throws(
      () =>
        saveAdvancedBom({
          ...legacyBom,
          components: [{ ...legacyBom.components[0], grossWeightKg: 0.5, netWeightKg: 0.8 }],
        }),
      (err: unknown) => err instanceof BomValidationError && err.statusCode === 400
    );
  });

  await runCase('IN-MEMORY', 'C3: No silent 15% scrap allowance in no-BOM MRP fallback & no silent 10% scrap in fallback backflush', () => {
    const partNoScrap = makePart({
      id: 'PRT-NOBOM',
      code: 'NOBOM-01',
      name: 'قطعه بدون BOM',
      category: 'FINISHED_GOOD',
      materialGrade: 'DC01A',
      thicknessMm: 2.0,
      weightPerUnitKg: 2.0,
      // No scrapNormPercent defined -> must NOT silently apply 15% or 10%
    });
    const rawSheet = makePart({
      id: 'PRT-RAW-1',
      code: 'RM-DC01A-2.0',
      name: 'ورق DC01A',
      category: 'RAW_MATERIAL',
      unit: 'KG',
      materialGrade: 'DC01A',
      thicknessMm: 2.0,
    });
    const snapshot = makeBaseSnapshot({
      parts: [partNoScrap, rawSheet],
      customerOrders: [
        makeOrder({
          id: 'ORD-1',
          orderNumber: 'CO-1',
          lines: [
            {
              id: 'L1',
              partId: partNoScrap.id,
              partCode: partNoScrap.code,
              partName: partNoScrap.name,
              orderedQuantity: 100,
              deliveredQuantity: 0,
              remainingQuantity: 100,
              unit: 'PCS',
              dueDate: '2026-05-15',
            },
          ],
        }),
      ],
      boms: [],
    });

    const mrp = runFullMrp({ referenceDate: '2026-05-10', horizonDays: 30, runtimeSnapshot: snapshot });
    const matRow = mrp.materials.find(m => m.materialGrade === 'DC01A');
    assert.ok(matRow, 'Expected DC01A material requirement');
    // 100 pcs * 2.0 kg * (1 + 0%) = 200 kg (NOT 230 kg from silent 15% scrap!)
    assert.equal(matRow.requiredWeightKg, 200);

    const bfReqs = calculateFallbackBackflushRequirements({
      matchedPart: partNoScrap,
      goodQty: 100,
      scrapQty: 0,
      parts: [partNoScrap, rawSheet],
    });
    assert.equal(bfReqs.length, 1);
    // 100 * 2.0 kg = 200 kg (NOT 220 kg from silent 10% scrap!)
    assert.equal(bfReqs[0].quantity, 200);
  });

  // =========================================================================
  // 2. WORKSTREAM B — COMPLETED MO OUTPUT, FG RECEIPTS, REVERSALS & QC HOLDS
  // =========================================================================
  await runCase('UNIT', 'B1-B5: Multi-MO partial receipts, exact reference only, no substring guessing, no unlinked allocation, customer return ignored, single consumption', () => {
    const mo1 = makeMo({ id: 'MO-1', moNumber: 'MO-100', partId: 'PRT-FG-1', partCode: 'FG-BRK-01', targetQuantity: 500, completedQuantity: 300 });
    const mo2 = makeMo({ id: 'MO-2', moNumber: 'MO-1001', partId: 'PRT-FG-1', partCode: 'FG-BRK-01', targetQuantity: 500, completedQuantity: 200 });

    const docs: InventoryDocument[] = [
      // Partial receipt explicitly for MO-1 (120 pcs)
      makeFgReceiptDoc({
        id: 'DOC-R1',
        documentNumber: 'RCV-001',
        partId: 'PRT-FG-1',
        partCode: 'FG-BRK-01',
        quantity: 120,
        referenceType: 'MANUFACTURING_ORDER',
        referenceNumber: 'MO-100',
      }),
      // Partial receipt explicitly for MO-2 (80 pcs) — must NOT collide with MO-100 via substring!
      makeFgReceiptDoc({
        id: 'DOC-R2',
        documentNumber: 'RCV-002',
        partId: 'PRT-FG-1',
        partCode: 'FG-BRK-01',
        quantity: 80,
        referenceType: 'MANUFACTURING_ORDER',
        referenceNumber: 'MO-1001',
      }),
      // Free-text auditNote mentions MO-100, but NO structured MO reference -> must remain UNLINKED
      makeFgReceiptDoc({
        id: 'DOC-UNLINKED',
        documentNumber: 'RCV-003',
        partId: 'PRT-FG-1',
        partCode: 'FG-BRK-01',
        quantity: 100,
        referenceType: 'MANUAL',
        referenceNumber: 'MAN-555',
        auditNote: 'مربوط به MO-100 به صورت توضیح متنی آزاد',
      }),
      // Customer return mentioning MO-100 -> must NEVER reconcile MO output!
      makeFgReceiptDoc({
        id: 'DOC-CRET',
        documentNumber: 'RET-651',
        partId: 'PRT-FG-1',
        partCode: 'FG-BRK-01',
        quantity: 90,
        referenceType: 'CUSTOMER_RETURN',
        movementType: '651' as any,
        referenceNumber: 'MO-100',
      }),
      // Cancelled & unposted receipts -> must be ignored
      makeFgReceiptDoc({
        id: 'DOC-CANCEL',
        documentNumber: 'RCV-CANC',
        partId: 'PRT-FG-1',
        partCode: 'FG-BRK-01',
        quantity: 50,
        documentStatus: 'CANCELLED',
        postingStatus: 'POSTED',
        referenceType: 'MANUFACTURING_ORDER',
        referenceNumber: 'MO-100',
      }),
      makeFgReceiptDoc({
        id: 'DOC-DRAFT',
        documentNumber: 'RCV-DRAFT',
        partId: 'PRT-FG-1',
        partCode: 'FG-BRK-01',
        quantity: 50,
        documentStatus: 'DRAFT',
        postingStatus: 'UNPOSTED',
        referenceType: 'MANUFACTURING_ORDER',
        referenceNumber: 'MO-100',
      }),
    ];

    const recon = reconcileMoCompletedOutputWithFgReceipts({
      part: { id: 'PRT-FG-1', code: 'FG-BRK-01' },
      mosWithCompletedOutput: [mo1, mo2],
      inventoryDocs: docs,
    });

    // MO-1: 300 completed - 120 reconciled = 180 awaiting
    // MO-2: 200 completed - 80 reconciled = 120 awaiting
    // Total awaiting = 300; reconciled = 200; unlinked = 0 (DOC-UNLINKED has referenceType=MANUAL, ignored as non-production!)
    assert.equal(recon.reconciledAvailableQty, 200);
    assert.equal(recon.completedAwaitingReceipt, 300);
    assert.equal(recon.perMoBreakdown.find(x => x.moId === 'MO-1')?.awaitingReceiptQty, 180);
    assert.equal(recon.perMoBreakdown.find(x => x.moId === 'MO-2')?.awaitingReceiptQty, 120);

    // Also verify an unlinked MANUFACTURING_ORDER receipt (without valid MO ref) is tracked as unlinked & NOT allocated
    const unlinkedProdDoc = makeFgReceiptDoc({
      id: 'DOC-UNLINKED-PROD',
      documentNumber: 'RCV-UNL-PROD',
      partId: 'PRT-FG-1',
      partCode: 'FG-BRK-01',
      quantity: 100,
      referenceType: 'MANUFACTURING_ORDER',
      referenceNumber: '',
      auditNote: 'مربوط به MO-100 بدون ارجاع ساختاریافته',
    });
    const recon2 = reconcileMoCompletedOutputWithFgReceipts({
      part: { id: 'PRT-FG-1', code: 'FG-BRK-01' },
      mosWithCompletedOutput: [mo1, mo2],
      inventoryDocs: [...docs, unlinkedProdDoc],
    });
    assert.equal(recon2.unlinkedProductionReceiptsQty, 100);
    assert.equal(recon2.completedAwaitingReceipt, 300, 'Unlinked receipt must NOT be arbitrarily allocated across MOs');
  });

  await runCase('IN-MEMORY', 'B6-B9: Reversed FG receipt never creates phantom supply & never mutates MO completedQuantity; PENDING_RERECEIPT restores awaiting explicitly', () => {
    const mo = makeMo({
      id: 'MO-REV',
      moNumber: 'MO-REV-1',
      partId: 'PRT-FG-1',
      partCode: 'FG-BRK-01',
      targetQuantity: 200,
      completedQuantity: 200,
      status: 'COMPLETED',
    });
    const receiptDoc = makeFgReceiptDoc({
      id: 'DOC-FG-1',
      documentNumber: 'RCV-FG-1',
      partId: 'PRT-FG-1',
      partCode: 'FG-BRK-01',
      quantity: 200,
      referenceType: 'MANUFACTURING_ORDER',
      referenceNumber: 'MO-REV-1',
    });

    const { balances } = calculateDetailedStockBalances([receiptDoc], [], makeBaseSnapshot().parts);
    const revRes = createReversalDocument(
      receiptDoc,
      'ابطال به دلیل رد کیفی پس از تحویل',
      { uid: 'U1', displayName: 'انباردار' },
      balances,
      { reversalDisposition: 'PHYSICAL_REVERSAL' }
    );
    assert.equal(revRes.success, true);
    assert.ok(revRes.reversalDocument);
    // MO completedQuantity must NOT be automatically decremented
    assert.equal(mo.completedQuantity, 200);

    const snapshotBlocked = makeBaseSnapshot({
      manufacturingOrders: [mo],
      inventoryDocs: [revRes.reversalDocument, receiptDoc],
      customerOrders: [
        makeOrder({
          id: 'ORD-REV',
          orderNumber: 'CO-REV',
          lines: [
            {
              id: 'LR1',
              partId: 'PRT-FG-1',
              partCode: 'FG-BRK-01',
              partName: 'براکت',
              orderedQuantity: 200,
              deliveredQuantity: 0,
              remainingQuantity: 200,
              unit: 'PCS',
              dueDate: '2026-05-15',
            },
          ],
        }),
      ],
    });
    const mrpAfterPhysicalRev = runFullMrp({ referenceDate: '2026-05-10', horizonDays: 30, runtimeSnapshot: snapshotBlocked });
    const row1 = mrpAfterPhysicalRev.parts.find(r => r.partId === 'PRT-FG-1')!;
    // Stock is 0 after reversal AND awaiting receipt is 0 (no phantom supply resurrected!)
    assert.equal(row1.coveredByFgStock, 0);
    assert.equal(row1.completedAwaitingReceipt, 0);
    assert.equal(row1.reversedFgReceiptsBlockedQty, 200);
    assert.equal(row1.netRequirement, 200);

    // Now test explicit PENDING_RERECEIPT disposition (e.g. wrong lot code, goods physically exist awaiting corrected receipt)
    const receiptDoc2 = makeFgReceiptDoc({
      id: 'DOC-FG-2',
      documentNumber: 'RCV-FG-2',
      partId: 'PRT-FG-1',
      partCode: 'FG-BRK-01',
      quantity: 200,
      referenceType: 'MANUFACTURING_ORDER',
      referenceNumber: 'MO-REV-1',
    });
    const { balances: bal2 } = calculateDetailedStockBalances([receiptDoc2], [], makeBaseSnapshot().parts);
    const revResPending = createReversalDocument(
      receiptDoc2,
      'اصلاح شماره بچ — کالا سالم و آماده رسید مجدد',
      { uid: 'U1', displayName: 'انباردار' },
      bal2,
      { reversalDisposition: 'PENDING_RERECEIPT' }
    );
    assert.equal(revResPending.success, true);
    const snapshotPending = makeBaseSnapshot({
      manufacturingOrders: [mo],
      inventoryDocs: [revResPending.reversalDocument!, receiptDoc2],
      customerOrders: snapshotBlocked.customerOrders,
    });
    const mrpPending = runFullMrp({ referenceDate: '2026-05-10', horizonDays: 30, runtimeSnapshot: snapshotPending });
    const row2 = mrpPending.parts.find(r => r.partId === 'PRT-FG-1')!;
    assert.equal(row2.coveredByFgStock, 0);
    assert.equal(row2.completedAwaitingReceipt, 200);
    assert.equal(row2.netRequirement, 0);
  });

  await runCase('IN-MEMORY', 'B9-B11: Quarantined/quality-blocked receipts never become unrestricted supply; WH-WIP QC hold does NOT leak into WH-FINISHED; REWORK/REJECTED/SCRAP excluded', () => {
    const mo = makeMo({
      id: 'MO-QC',
      moNumber: 'MO-QC-1',
      partId: 'PRT-FG-1',
      partCode: 'FG-BRK-01',
      targetQuantity: 300,
      completedQuantity: 300,
      status: 'COMPLETED',
    });
    // 100 AVAILABLE + 100 QUARANTINE + 100 QUALITY_BLOCKED
    const docAvail = makeFgReceiptDoc({
      id: 'DOC-Q-1',
      documentNumber: 'RCV-Q-1',
      partId: 'PRT-FG-1',
      partCode: 'FG-BRK-01',
      quantity: 100,
      referenceType: 'MANUFACTURING_ORDER',
      referenceNumber: 'MO-QC-1',
      lines: [
        {
          id: 'LQ1',
          documentId: 'DOC-Q-1',
          lineNumber: 1,
          partId: 'PRT-FG-1',
          partCode: 'FG-BRK-01',
          partName: 'براکت',
          lotNumber: 'SHARED-LOT-99',
          ownership: 'COMPANY_OWNED',
          quantity: 100,
          unit: 'PCS',
          quantityKg: 120,
          qualityStatus: 'AVAILABLE',
        },
      ],
    });
    const docQuar = makeFgReceiptDoc({
      id: 'DOC-Q-2',
      documentNumber: 'RCV-Q-2',
      partId: 'PRT-FG-1',
      partCode: 'FG-BRK-01',
      quantity: 100,
      referenceType: 'MANUFACTURING_ORDER',
      referenceNumber: 'MO-QC-1',
      lines: [
        {
          id: 'LQ2',
          documentId: 'DOC-Q-2',
          lineNumber: 1,
          partId: 'PRT-FG-1',
          partCode: 'FG-BRK-01',
          partName: 'براکت',
          lotNumber: 'LOT-QUAR-1',
          ownership: 'COMPANY_OWNED',
          quantity: 100,
          unit: 'PCS',
          quantityKg: 120,
          qualityStatus: 'QUARANTINE',
        },
      ],
    });
    const docBlocked = makeFgReceiptDoc({
      id: 'DOC-Q-3',
      documentNumber: 'RCV-Q-3',
      partId: 'PRT-FG-1',
      partCode: 'FG-BRK-01',
      quantity: 100,
      referenceType: 'MANUFACTURING_ORDER',
      referenceNumber: 'MO-QC-1',
      lines: [
        {
          id: 'LQ3',
          documentId: 'DOC-Q-3',
          lineNumber: 1,
          partId: 'PRT-FG-1',
          partCode: 'FG-BRK-01',
          partName: 'براکت',
          lotNumber: 'LOT-BLK-1',
          ownership: 'COMPANY_OWNED',
          quantity: 100,
          unit: 'PCS',
          quantityKg: 120,
          qualityStatus: 'QUALITY_BLOCKED',
        },
      ],
    });

    // QC hold in WH-WIP on SHARED-LOT-99 must NOT block WH-FINISHED stock!
    const qcHolds = {
      'SHARED-LOT-99': {
        key: 'SHARED-LOT-99',
        isHeld: true,
        warehouseId: 'WH-WIP-PRESS',
        partId: 'PRT-FG-1',
        heldQty: 100,
        heldWeightKg: 120,
        reasonFa: 'تست تفکیک انبار قرنطینه',
        updatedAt: '2026-05-10T08:00:00.000Z',
      },
    };

    const { balances } = calculateDetailedStockBalances([docAvail, docQuar, docBlocked], [], makeBaseSnapshot().parts, qcHolds);
    const fgAvailBalance = balances.find(b => b.warehouseId === 'WH-FINISHED' && b.lotNumber === 'SHARED-LOT-99');
    assert.equal(fgAvailBalance?.availableQty, 100, 'WH-WIP hold must NOT reduce WH-FINISHED balance');

    const withReportHolds = applyQcHoldsToBalances(balances as any, qcHolds);
    const fgReportBal = withReportHolds.find(b => b.warehouseId === 'WH-FINISHED' && b.lotNumber === 'SHARED-LOT-99');
    assert.equal(fgReportBal?.availableQty, 100, 'applyQcHoldsToBalances must respect warehouseId scope');

    const snapshot = makeBaseSnapshot({
      manufacturingOrders: [mo],
      inventoryDocs: [docAvail, docQuar, docBlocked],
      qcHolds,
      customerOrders: [
        makeOrder({
          id: 'ORD-QC',
          orderNumber: 'CO-QC',
          lines: [
            {
              id: 'LOQ1',
              partId: 'PRT-FG-1',
              partCode: 'FG-BRK-01',
              partName: 'براکت',
              orderedQuantity: 300,
              deliveredQuantity: 0,
              remainingQuantity: 300,
              unit: 'PCS',
              dueDate: '2026-05-15',
            },
          ],
        }),
      ],
    });
    const mrp = runFullMrp({ referenceDate: '2026-05-10', horizonDays: 30, runtimeSnapshot: snapshot });
    const partRow = mrp.parts.find(r => r.partId === 'PRT-FG-1')!;
    // Only 100 AVAILABLE is unrestricted; 200 quarantined/blocked reduced completedAwaitingReceipt to 0 without becoming supply!
    assert.equal(partRow.coveredByFgStock, 100);
    assert.equal(partRow.completedAwaitingReceipt, 0);
    assert.equal(partRow.quarantinedFgReceiptsQty, 200);
    assert.equal(partRow.netRequirement, 200);
  });

  // =========================================================================
  // 3. WORKSTREAM A — PG READ-MODEL CONSISTENCY & EQUIVALENCE [PG-READMODEL]
  // =========================================================================
  await runCase('PG-READMODEL', 'A1: queryDetailedStockBalancesFromDb excludes REWORK and IN_TRANSIT from availableQty/unrestrictedQty', async () => {
    const mockPrisma = {
      stockBalance: {
        findMany: async () => [
          {
            id: 'SB-AVAIL',
            partId: 'PRT-FG-1',
            warehouseId: 'WH-FIN-ID',
            quantityOnHand: 50,
            weightKgOnHand: 60,
            quantityReserved: 0,
            weightKgReserved: 0,
            quantityAvailable: 50,
            weightKgAvailable: 60,
            qualityStatus: 'AVAILABLE',
            ownership: 'COMPANY_OWNED',
            part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت', unit: { code: 'PCS' } },
            warehouse: { id: 'WH-FIN-ID', code: 'WH-FINISHED', name: 'انبار محصول نهایی' },
          },
          {
            id: 'SB-REWORK',
            partId: 'PRT-FG-1',
            warehouseId: 'WH-FIN-ID',
            quantityOnHand: 40,
            weightKgOnHand: 48,
            quantityReserved: 0,
            weightKgReserved: 0,
            quantityAvailable: 40,
            weightKgAvailable: 48,
            qualityStatus: 'REWORK',
            ownership: 'COMPANY_OWNED',
            part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت', unit: { code: 'PCS' } },
            warehouse: { id: 'WH-FIN-ID', code: 'WH-FINISHED', name: 'انبار محصول نهایی' },
          },
          {
            id: 'SB-TRANSIT',
            partId: 'PRT-FG-1',
            warehouseId: 'WH-FIN-ID',
            quantityOnHand: 30,
            weightKgOnHand: 36,
            quantityReserved: 0,
            weightKgReserved: 0,
            quantityAvailable: 30,
            weightKgAvailable: 36,
            qualityStatus: 'IN_TRANSIT',
            ownership: 'COMPANY_OWNED',
            part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت', unit: { code: 'PCS' } },
            warehouse: { id: 'WH-FIN-ID', code: 'WH-FINISHED', name: 'انبار محصول نهایی' },
          },
        ],
      },
      inventoryDocument: { count: async () => 0 },
      materialContract: { count: async () => 0 },
    };

    const res = await queryDetailedStockBalancesFromDb(mockPrisma);
    const avail = res.balances.find(b => b.id === 'SB-AVAIL')!;
    const rework = res.balances.find(b => b.id === 'SB-REWORK')!;
    const transit = res.balances.find(b => b.id === 'SB-TRANSIT')!;

    assert.equal(avail.availableQty, 50);
    assert.equal(avail.unrestrictedQty, 50);
    assert.equal(rework.availableQty, 0);
    assert.equal(rework.unrestrictedQty, 0);
    assert.equal(rework.blockedQty, 40);
    assert.equal(transit.availableQty, 0);
    assert.equal(transit.unrestrictedQty, 0);
    assert.equal(transit.blockedQty, 30);
  });

  await runCase('PG-READMODEL', 'A2: loadMrpRuntimeSnapshotFromDb reconciles direct PG final-op FG transaction without double-counting & matches fallback semantics', async () => {
    // Scenario: MO completed 250 pcs via direct postWipProductionDb final-op transaction into WH-FINISHED
    // (no InventoryDocument created!), customer ordered 400 pcs -> net production needed MUST be 150 (NOT 0!)
    const mockTx = {
      stockBalance: {
        findMany: async () => [
          {
            id: 'SB-1',
            partId: 'PRT-FG-1',
            warehouseId: 'WH-FIN-ID',
            quantityOnHand: 250,
            weightKgOnHand: 375,
            quantityReserved: 0,
            weightKgReserved: 0,
            quantityAvailable: 250,
            weightKgAvailable: 375,
            qualityStatus: 'AVAILABLE',
            ownership: 'COMPANY_OWNED',
            part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت نهایی', unit: { code: 'PCS' } },
            warehouse: { id: 'WH-FIN-ID', code: 'WH-FINISHED', name: 'انبار محصول نهایی' },
          },
        ],
      },
      inventoryDocument: {
        findMany: async () => [],
        count: async () => 0,
      },
      inventoryReservation: { findMany: async () => [] },
      materialContract: { findMany: async () => [], count: async () => 0 },
      part: {
        findMany: async () => [
          {
            id: 'PRT-FG-1',
            partNumber: 'FG-BRK-01',
            name: 'براکت نهایی',
            category: 'FINISHED_GOOD',
            unit: { code: 'PCS' },
            material: { grade: 'DC01A' },
            thicknessMm: 2.0,
            weightGrossKg: 1.5,
            weightNetKg: 1.2,
          },
        ],
      },
      physicalCoil: { findMany: async () => [] },
      manufacturingOrder: {
        findMany: async () => [
          {
            id: 'MO-PG-1',
            moNumber: 'MO-PG-100',
            partId: 'PRT-FG-1',
            part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت نهایی', carModel: { name: 'پژو ۲۰۶' } },
            targetQty: 250,
            completedQty: 250,
            scrapQty: 0,
            status: 'COMPLETED',
            scheduledStartDate: new Date('2026-05-01T00:00:00Z'),
            scheduledEndDate: new Date('2026-05-10T00:00:00Z'),
            operations: [],
            transfers: [],
          },
        ],
      },
      productionTransfer: { findMany: async () => [] },
      customerOrder: {
        findMany: async () => [
          {
            id: 'CO-PG-1',
            orderNumber: 'ORD-PG-1',
            documentStatus: 'CONFIRMED',
            priority: 1,
            customer: { id: 'C1', name: 'ساپکو' },
            orderDate: new Date('2026-05-01T00:00:00Z'),
            requestedDeliveryDate: new Date('2026-05-20T00:00:00Z'),
            orderLines: [
              {
                id: 'COL-1',
                lineNumber: 1,
                partId: 'PRT-FG-1',
                orderedQty: 400,
                deliveredQty: 0,
                requestedDate: new Date('2026-05-20T00:00:00Z'),
                status: 'PENDING',
                part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت نهایی', unit: { code: 'PCS' } },
              },
            ],
          },
        ],
      },
      inventoryTransaction: {
        findMany: async () => [
          {
            id: 'TRX-FINAL-OP-1',
            documentId: null,
            productionReportId: 'REP-1',
            manufacturingOrderId: 'MO-PG-1',
            manufacturingOrder: { id: 'MO-PG-1', moNumber: 'MO-PG-100' },
            partId: 'PRT-FG-1',
            part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01' },
            warehouseId: 'WH-FIN-ID',
            warehouse: { id: 'WH-FIN-ID', code: 'WH-FINISHED', type: 'FINISHED_GOODS' },
            transactionType: 'INBOUND',
            postingStatus: 'POSTED',
            quantity: 250,
            qualityStatus: 'AVAILABLE',
            isReversal: false,
            reversalOfTrxId: null,
          },
        ],
      },
    };

    const mockPrisma = {
      $transaction: async <T>(fn: (tx: any) => Promise<T>) => fn(mockTx),
    };

    const pgSnapshot = await loadMrpRuntimeSnapshotFromDb(mockPrisma, {
      mapDbDocumentToInventoryDocument: (d: any) => d,
    });
    assert.equal(pgSnapshot.dataSource, 'POSTGRESQL');

    const pgMrp = runFullMrp({ referenceDate: '2026-05-10', horizonDays: 30, runtimeSnapshot: pgSnapshot });
    const pgRow = pgMrp.parts.find(r => r.partId === 'PRT-FG-1')!;
    assert.equal(pgRow.coveredByFgStock, 250);
    assert.equal(pgRow.completedAwaitingReceipt, 0, 'Direct PG final-op receipt must reconcile MO completedQuantity');
    assert.equal(pgRow.netRequirement, 150, 'Must NOT double-count 250 FG stock + 250 completedAwaitingReceipt');
    assert.equal(pgMrp.scope.dataSource, 'POSTGRESQL');

    // Equivalent Fallback Snapshot -> must produce IDENTICAL MRP quantities!
    const fallbackSnapshot = makeBaseSnapshot({
      manufacturingOrders: [
        makeMo({
          id: 'MO-PG-1',
          moNumber: 'MO-PG-100',
          partId: 'PRT-FG-1',
          partCode: 'FG-BRK-01',
          targetQuantity: 250,
          completedQuantity: 250,
          status: 'COMPLETED',
        }),
      ],
      inventoryDocs: [
        makeFgReceiptDoc({
          id: 'DOC-EQ-1',
          documentNumber: 'RCV-EQ-1',
          partId: 'PRT-FG-1',
          partCode: 'FG-BRK-01',
          quantity: 250,
          referenceType: 'MANUFACTURING_ORDER',
          referenceNumber: 'MO-PG-100',
        }),
      ],
      customerOrders: [
        makeOrder({
          id: 'CO-PG-1',
          orderNumber: 'ORD-PG-1',
          lines: [
            {
              id: 'COL-1',
              partId: 'PRT-FG-1',
              partCode: 'FG-BRK-01',
              partName: 'براکت نهایی',
              orderedQuantity: 400,
              deliveredQuantity: 0,
              remainingQuantity: 400,
              unit: 'PCS',
              dueDate: '2026-05-20',
            },
          ],
        }),
      ],
    });
    const fbMrp = runFullMrp({ referenceDate: '2026-05-10', horizonDays: 30, runtimeSnapshot: fallbackSnapshot });
    const fbRow = fbMrp.parts.find(r => r.partId === 'PRT-FG-1')!;
    assert.equal(fbRow.coveredByFgStock, pgRow.coveredByFgStock);
    assert.equal(fbRow.completedAwaitingReceipt, pgRow.completedAwaitingReceipt);
    assert.equal(fbRow.netRequirement, pgRow.netRequirement);
    assert.equal(fbMrp.materials[0]?.requiredWeightKg, pgMrp.materials[0]?.requiredWeightKg);
  });

  await runCase('PG-READMODEL', 'A3: MrpService propagates DB errors honestly instead of returning fabricated WO-1404-1001 demo data', async () => {
    await assert.rejects(
      () => MrpService.calculateMaterialRequirements('NON-EXISTENT-WO-999'),
      (err: unknown) => err instanceof Error
    );
  });

  await runCase('PG-READMODEL', 'A4 (Blocker A+B): loadMrpRuntimeSnapshotFromDb uses RepeatableRead, strict schema-valid includes (no carModel relation), single tx, and exact Prisma fields', async () => {
    let capturedTxOptions: any = null;
    const partFindArgs: any[] = [];
    const moFindArgs: any[] = [];

    const mockTx: any = {
      stockBalance: { findMany: async () => [] },
      inventoryDocument: { findMany: async () => [], count: async () => 0 },
      auditLog: { findMany: async () => [] },
      inventoryReservation: { findMany: async () => [] },
      materialContract: { findMany: async () => [], count: async () => 0 },
      part: {
        findMany: async (args: any) => {
          partFindArgs.push(args);
          assert.equal(
            args?.include?.carModel,
            undefined,
            'Part.carModel is a scalar String? and must NEVER be included as a Prisma relation'
          );
          return [
            {
              id: 'PRT-SCHEMA-1',
              partNumber: 'FG-SCHEMA-01',
              name: 'قطعه تست اسکیما',
              category: 'FINISHED_GOOD',
              carModel: 'تارا اتوماتیک',
              minSafetyStock: 75,
              weightGrossKg: 1.4,
              weightNetKg: 1.1,
              thicknessMm: 1.5,
              leadTimeDays: 4,
              unit: { code: 'PCS' },
              material: { grade: 'DC04' },
            },
          ];
        },
      },
      physicalCoil: {
        findMany: async () => [
          {
            id: 'COIL-DB-1',
            coilId: 'COIL-1405-01',
            coilPackNumber: 'PK-1405-01',
            partId: 'PRT-RAW-1',
            thicknessMm: 1.5,
            widthMm: 1000,
            originalWeightKg: 5000,
            remainingWeightKg: 4200,
            warehouseId: 'WH-RAW-ID',
            warehouse: { code: 'WH-RAW', name: 'انبار ورق' },
            warehouseLocation: { code: 'LOC-RAW-A1' },
            material: { grade: 'DC04' },
            ownership: 'SAPCO_SUPPLIER_OWNED',
            qualityStatus: 'AVAILABLE',
            physicalStatus: 'PARTIALLY_ISSUED',
            receiptDate: new Date('2026-05-01T00:00:00Z'),
            contractAllocations: [
              {
                id: 'ALLOC-1',
                contractId: 'CNT-1',
                contract: { contractNumber: 'SAPCO-1405-99' },
                allocatedWeightKg: 4200,
                ownership: 'SAPCO_SUPPLIER_OWNED',
                createdAt: new Date('2026-05-02T10:30:00Z'),
              },
            ],
          },
        ],
      },
      manufacturingOrder: {
        findMany: async (args: any) => {
          moFindArgs.push(args);
          assert.equal(
            args?.include?.part?.include?.carModel,
            undefined,
            'ManufacturingOrder.part must NEVER include scalar carModel as a relation'
          );
          assert.equal(args?.include?.part?.include?.unit, true, 'MO query must include part.unit');
          assert.ok(args?.include?.route, 'MO query must include route for routingVersion');
          assert.ok(args?.include?.parentMo, 'MO query must include parentMo');
          assert.equal(args?.include?.outputWarehouse, true, 'MO query must include outputWarehouse');
          assert.equal(args?.include?.outputLocation, true, 'MO query must include outputLocation');
          assert.equal(args?.include?.operations?.include?.warehouse, true, 'MO ops must include warehouse');
          assert.equal(args?.include?.operations?.include?.location, true, 'MO ops must include location');
          assert.equal(args?.include?.operations?.include?.plannedDie, true, 'MO ops must include plannedDie');
          return [
            {
              id: 'MO-SCHEMA-1',
              moNumber: 'MO-SCHEMA-100',
              partId: 'PRT-SCHEMA-1',
              routeId: 'RT-SCHEMA-1',
              part: { id: 'PRT-SCHEMA-1', partNumber: 'FG-SCHEMA-01', name: 'قطعه تست اسکیما', unit: { code: 'PCS' } },
              route: { id: 'RT-SCHEMA-1', version: 'V2.3' },
              parentMoId: 'MO-PARENT-1',
              parentMo: { id: 'MO-PARENT-1', moNumber: 'MO-PARENT-01' },
              targetQty: 500,
              initialInputQty: 500,
              completedQty: 120,
              scrapQty: 5,
              totalReworkQty: 7,
              totalRejectedQty: 3,
              status: 'IN_PROGRESS',
              scheduledStartDate: new Date('2026-05-01T00:00:00Z'),
              scheduledEndDate: new Date('2026-05-15T00:00:00Z'),
              createdByName: 'مهندس تولید',
              createdAt: new Date('2026-05-01T00:00:00Z'),
              updatedAt: new Date('2026-05-02T00:00:00Z'),
              operations: [
                {
                  id: 'OP-1',
                  stepNumber: 10,
                  sequence: 1,
                  stepCode: 'OP10',
                  stepName: 'بلنکینگ',
                  status: 'IN_PROGRESS',
                  waitingInputQty: 100,
                  inProgressQty: 80,
                  outputGoodQty: 120,
                  outputScrapQty: 5,
                  outputReworkQty: 7,
                  outputRejectedQty: 3,
                  readyForTransferQty: 0,
                  transferredQty: 0,
                  location: { code: 'LOC-WIP-BL10' },
                  warehouse: { code: 'WH-WIP' },
                  operation: { code: 'OP-BLANK', name: 'بلنکینگ', processType: 'BLANKING' },
                  plannedMachine: { id: 'M1', name: 'پرس ۴۰۰ تن' },
                  plannedDie: { id: 'D1', name: 'قالب بلنک' },
                },
              ],
              transfers: [],
            },
          ];
        },
      },
      productionTransfer: { findMany: async () => [] },
      customerOrder: {
        findMany: async () => [
          {
            id: 'CO-SCHEMA-1',
            orderNumber: 'CO-1405-77',
            customerContractNumber: 'SAPCO-CNT-777',
            documentStatus: 'CONFIRMED',
            priority: 1,
            customer: { id: 'C1', name: 'ساپکو' },
            orderDate: new Date('2026-05-01T00:00:00Z'),
            requestedDeliveryDate: new Date('2026-05-20T00:00:00Z'),
            orderLines: [],
          },
        ],
      },
      inventoryTransaction: { findMany: async () => [] },
    };

    // Root prisma proxy forbids any direct query outside the transaction client
    const mockPrisma: any = {
      part: { findMany: async () => { throw new Error('Query bypassed transaction client tx!'); } },
      stockBalance: { findMany: async () => { throw new Error('Query bypassed transaction client tx!'); } },
      $transaction: async <T>(fn: (tx: any) => Promise<T>, options?: any): Promise<T> => {
        capturedTxOptions = options;
        return fn(mockTx);
      },
    };

    const snap = await loadMrpRuntimeSnapshotFromDb(mockPrisma, {
      mapDbDocumentToInventoryDocument: (d: any) => d,
    });

    assert.equal(capturedTxOptions?.isolationLevel, 'RepeatableRead', 'Must pass RepeatableRead isolationLevel to $transaction');
    assert.ok(partFindArgs.length >= 1 && moFindArgs.length === 1);
    assert.equal(snap.parts[0].carModel, 'تارا اتوماتیک', 'Scalar Part.carModel mapped accurately');
    assert.equal(snap.parts[0].minStock, 75, 'Part.minSafetyStock mapped to minStock');
    assert.equal(snap.customerOrders?.[0].contractNumber, 'SAPCO-CNT-777', 'CustomerOrder.customerContractNumber mapped to contractNumber');
    assert.equal(snap.manufacturingOrders?.[0].totalReworkQuantity, 7, 'MO.totalReworkQty mapped');
    assert.equal(snap.manufacturingOrders?.[0].totalRejectedQuantity, 3, 'MO.totalRejectedQty mapped');
    assert.equal(snap.manufacturingOrders?.[0].routingVersion, 'V2.3', 'MO.route.version mapped');
    assert.equal(snap.manufacturingOrders?.[0].parentMoNumber, 'MO-PARENT-01', 'MO.parentMo.moNumber mapped');
    assert.equal(snap.manufacturingOrders?.[0].operations[0].warehouseLocation, 'LOC-WIP-BL10', 'Op location.code mapped');
    assert.equal(snap.physicalCoils[0].allocations[0].createdAt, '2026-05-02T10:30:00.000Z', 'ContractCoilAllocation.createdAt preserved');

    // Error propagation check: DB error must reject (never silently fall back)
    const failingPrisma = {
      $transaction: async () => {
        throw new Error('PG_CONN_RESET');
      },
    };
    await assert.rejects(
      () => loadMrpRuntimeSnapshotFromDb(failingPrisma, { mapDbDocumentToInventoryDocument: (d: any) => d }),
      /PG_CONN_RESET/
    );
  });

  await runCase('PG-READMODEL', 'A5 (Blocker C): autoReserveMoMaterialsInDbTransaction reserves BOTH fasteners (PCS) and sheet metal (KG) from RAW_MATERIALS warehouse', async () => {
    const createdReservations: any[] = [];
    const balances: any[] = [
      {
        id: 'SB-NUT',
        partId: 'PRT-NUT-M6',
        warehouseId: 'WH-RAW-ID',
        warehouse: { id: 'WH-RAW-ID', code: 'WH-RAW', type: 'RAW_MATERIALS' },
        locationId: 'LOC-RAW-1',
        ownership: 'COMPANY_OWNED',
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 20000,
        quantityReserved: 0,
        quantityAvailable: 20000,
        weightKgOnHand: 120,
        weightKgReserved: 0,
        weightKgAvailable: 120,
        version: 1,
      },
      {
        id: 'SB-BOLT',
        partId: 'PRT-BOLT-M6',
        warehouseId: 'WH-RAW-ID',
        warehouse: { id: 'WH-RAW-ID', code: 'WH-RAW', type: 'RAW_MATERIALS' },
        locationId: 'LOC-RAW-1',
        ownership: 'COMPANY_OWNED',
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 5000,
        quantityReserved: 0,
        quantityAvailable: 5000,
        weightKgOnHand: 40,
        weightKgReserved: 0,
        weightKgAvailable: 40,
        version: 1,
      },
      {
        id: 'SB-SHEET',
        partId: 'PRT-RAW-DC01A',
        warehouseId: 'WH-RAW-ID',
        warehouse: { id: 'WH-RAW-ID', code: 'WH-RAW', type: 'RAW_MATERIALS' },
        locationId: 'LOC-RAW-1',
        ownership: 'SAPCO_SUPPLIER_OWNED',
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 3000,
        quantityReserved: 0,
        quantityAvailable: 3000,
        weightKgOnHand: 3000,
        weightKgReserved: 0,
        weightKgAvailable: 3000,
        version: 1,
      },
    ];
    const partsById: Record<string, any> = {
      'PRT-FG-1': { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت نهایی', category: 'FINISHED_GOOD', unit: { code: 'PCS' }, weightGrossKg: 1.5, weightNetKg: 1.2 },
      'PRT-NUT-M6': { id: 'PRT-NUT-M6', partNumber: 'FST-NUT-M6', name: 'مهره M6', category: 'CONSUMABLE', unit: { code: 'PCS' }, weightGrossKg: 0.006, weightNetKg: 0.006 },
      'PRT-BOLT-M6': { id: 'PRT-BOLT-M6', partNumber: 'FST-BOLT-M6', name: 'پیچ M6', category: 'CONSUMABLE', unit: { code: 'PCS' }, weightGrossKg: 0.008, weightNetKg: 0.008 },
      'PRT-RAW-DC01A': { id: 'PRT-RAW-DC01A', partNumber: 'RM-DC01A-2.0', name: 'ورق DC01A', category: 'RAW_MATERIAL', unit: { code: 'KG' }, weightGrossKg: 1, weightNetKg: 1 },
    };

    const mockTx: any = {
      manufacturingOrder: {
        findFirst: async () => ({
          id: 'MO-RES-1',
          moNumber: 'MO-1405-RES-1',
          partId: 'PRT-FG-1',
          targetQty: 1000,
          status: 'PLANNED',
          part: partsById['PRT-FG-1'],
        }),
      },
      user: { findFirst: async () => ({ id: 'USR-1', username: 'admin', fullName: 'مدیر' }) },
      part: {
        findFirst: async ({ where }: any) => {
          const orList = where?.OR || [];
          for (const cond of orList) {
            if (cond.id && partsById[cond.id]) return partsById[cond.id];
            if (cond.partNumber) {
              const found = Object.values(partsById).find(p => p.partNumber === cond.partNumber);
              if (found) return found;
            }
          }
          return null;
        },
      },
      inventoryTransaction: { findMany: async () => [] },
      inventoryReservation: {
        findMany: async () => [],
        create: async ({ data }: any) => {
          const row = { id: `RES-${createdReservations.length + 1}`, ...data };
          createdReservations.push(row);
          return row;
        },
      },
      stockBalance: {
        findMany: async ({ where }: any) => balances.filter(b => b.partId === where.partId && b.quantityAvailable > 0),
        updateMany: async ({ where, data }: any) => {
          const sb = balances.find(b => b.id === where.id);
          if (!sb) return { count: 0 };
          sb.quantityReserved += data.quantityReserved.increment;
          sb.quantityAvailable -= data.quantityAvailable.decrement;
          sb.weightKgReserved += data.weightKgReserved.increment;
          sb.weightKgAvailable -= data.weightKgAvailable.decrement;
          sb.version += 1;
          return { count: 1 };
        },
      },
      auditLog: { create: async () => ({}) },
    };

    const mockPrisma = { $transaction: async <T>(fn: (tx: any) => Promise<T>) => fn(mockTx) };
    const bom: AdvancedBomDefinition = {
      id: 'BOM-RES-1',
      assemblyPartId: 'PRT-FG-1',
      assemblyPartCode: 'FG-BRK-01',
      assemblyPartName: 'براکت نهایی',
      carModel: 'تارا',
      version: 'V1',
      isActive: true,
      effectiveDate: '1405/02/01',
      totalNetWeightKg: 1.306,
      totalGrossWeightKg: 1.606,
      yieldEfficiencyPercent: 81.3,
      components: [
        {
          id: 'C-NUT',
          bomId: 'BOM-RES-1',
          componentPartId: 'PRT-NUT-M6',
          componentPartCode: 'FST-NUT-M6',
          componentPartName: 'مهره M6',
          componentType: 'FASTENER_HARDWARE',
          unit: 'PCS',
          quantityPerAssembly: 15,
          grossWeightKg: 0.09,
          netWeightKg: 0.09,
          scrapAllowancePercent: 0,
          subMoRequired: false,
        },
        {
          id: 'C-BOLT',
          bomId: 'BOM-RES-1',
          componentPartId: 'PRT-BOLT-M6',
          componentPartCode: 'FST-BOLT-M6',
          componentPartName: 'پیچ M6',
          componentType: 'FASTENER_HARDWARE',
          unit: 'PCS',
          quantityPerAssembly: 2,
          grossWeightKg: 0.016,
          netWeightKg: 0.016,
          scrapAllowancePercent: 0,
          subMoRequired: false,
        },
        {
          id: 'C-SHEET',
          bomId: 'BOM-RES-1',
          componentPartId: 'PRT-RAW-DC01A',
          componentPartCode: 'RM-DC01A-2.0',
          componentPartName: 'ورق DC01A',
          componentType: 'RAW_SHEET',
          unit: 'KG',
          quantityPerAssembly: 1,
          grossWeightKg: 1.5,
          netWeightKg: 1.2,
          scrapAllowancePercent: 0,
          subMoRequired: false,
        },
      ],
    };

    const res = await autoReserveMoMaterialsInDbTransaction(mockPrisma, 'MO-RES-1', {
      fallbackBoms: [bom],
      user: { uid: 'USR-1', displayName: 'مدیر' },
    });

    assert.equal(res.success, true, `Auto-reserve must succeed: ${res.error}`);
    assert.equal(res.data?.shortages.length, 0, 'Must find RAW_MATERIALS warehouse balances with 0 shortages');
    const nutRes = createdReservations.find(r => r.partId === 'PRT-NUT-M6');
    const boltRes = createdReservations.find(r => r.partId === 'PRT-BOLT-M6');
    const sheetRes = createdReservations.find(r => r.partId === 'PRT-RAW-DC01A');
    assert.ok(nutRes && boltRes && sheetRes, 'Must reserve fasteners AND sheet metal');
    assert.equal(nutRes.quantity, 15000);
    assert.equal(nutRes.weightKg, 90);
    assert.equal(boltRes.quantity, 2000);
    assert.equal(boltRes.weightKg, 16);
    assert.equal(sheetRes.quantity, 1500);
    assert.equal(sheetRes.weightKg, 1500);
  });

  await runCase('PG-READMODEL', 'A6 (Blocker D): reversalDisposition is fingerprinted, conflicts on mismatch (409), survives reload, and PRODUCTION_REPORT maps to MANUFACTURING_ORDER without NULL', async () => {
    const revBase: InventoryDocument = {
      id: 'REV-1',
      documentNumber: 'REV-DOC-100',
      documentType: 'REVERSAL',
      documentDate: '2026-05-10',
      documentStatus: 'DRAFT',
      postingStatus: 'UNPOSTED',
      warehouseId: 'WH-FINISHED',
      warehouseName: 'انبار محصول نهایی',
      ownership: 'COMPANY_OWNED',
      reversalOfDocumentId: 'DOC-ORIG-1',
      reversalOfDocumentNumber: 'DOC-100',
      reversalDisposition: 'PHYSICAL_REVERSAL',
      adjustmentReason: 'ابطال آزمایشی',
      lines: [],
      totalQuantity: -100,
      totalWeightKg: -100,
      createdByUid: 'USR-1',
      createdByName: 'مدیر',
      createdAt: '2026-05-10T08:00:00Z',
      updatedAt: '2026-05-10T08:00:00Z',
    };

    const fpPhysical = buildDocumentRequestFingerprint({ ...revBase, reversalDisposition: 'PHYSICAL_REVERSAL' });
    const fpPending = buildDocumentRequestFingerprint({ ...revBase, reversalDisposition: 'PENDING_RERECEIPT' });
    const fpScrap = buildDocumentRequestFingerprint({ ...revBase, reversalDisposition: 'REJECTED_OR_SCRAP' });
    assert.notEqual(fpPhysical, fpPending, 'Fingerprint must differ between PHYSICAL_REVERSAL and PENDING_RERECEIPT');
    assert.notEqual(fpPhysical, fpScrap, 'Fingerprint must differ between PHYSICAL_REVERSAL and REJECTED_OR_SCRAP');
    assert.notEqual(fpPending, fpScrap, 'Fingerprint must differ between PENDING_RERECEIPT and REJECTED_OR_SCRAP');

    // Verify postInventoryDocumentInTransaction returns 409 IDEMPOTENCY_PAYLOAD_MISMATCH on disposition conflict
    const storedRevDoc = {
      id: 'DB-REV-1',
      documentNumber: 'REV-DOC-100',
      postingStatus: 'POSTED',
      idempotencyKey: 'IDEMP-REV-1',
      requestFingerprint: fpPhysical,
      postedAt: new Date('2026-05-10T09:00:00Z'),
      lines: [],
      transactions: [],
    };
    const storedAuditLog = {
      entityName: 'InventoryDocument',
      entityId: 'DB-REV-1',
      action: 'DOCUMENT_REVERSE',
      timestamp: new Date('2026-05-10T09:00:00Z'),
      newValues: {
        postedDocument: { ...revBase, id: 'DB-REV-1', postingStatus: 'POSTED', reversalDisposition: 'PHYSICAL_REVERSAL' },
      },
    };
    const conflictTx: any = {
      inventoryDocument: {
        findUnique: async ({ where }: any) => (where.idempotencyKey === 'IDEMP-REV-1' ? storedRevDoc : null),
      },
      auditLog: {
        findFirst: async () => storedAuditLog,
      },
    };
    const conflictPrisma = { $transaction: async <T>(fn: (tx: any) => Promise<T>) => fn(conflictTx) };

    const mismatchRes = await postInventoryDocumentInTransaction(
      { ...revBase, reversalDisposition: 'PENDING_RERECEIPT' },
      { uid: 'USR-1', displayName: 'مدیر' },
      { prismaClient: conflictPrisma, idempotencyKey: 'IDEMP-REV-1' }
    );
    assert.equal(mismatchRes.success, false, 'Different reversalDisposition with same idempotencyKey MUST fail');
    assert.equal(mismatchRes.statusCode, 409);
    assert.equal(mismatchRes.errorCode, 'IDEMPOTENCY_PAYLOAD_MISMATCH');

    const replayRes = await postInventoryDocumentInTransaction(
      { ...revBase, reversalDisposition: 'PHYSICAL_REVERSAL' },
      { uid: 'USR-1', displayName: 'مدیر' },
      { prismaClient: conflictPrisma, idempotencyKey: 'IDEMP-REV-1' }
    );
    assert.equal(replayRes.success, true, 'Identical reversalDisposition with same idempotencyKey MUST replay');
    assert.equal(replayRes.idempotentReplay, true);
    assert.equal(replayRes.postedDocument?.reversalDisposition, 'PHYSICAL_REVERSAL');

    // Verify PRODUCTION_REPORT mapping onto existing Prisma DocReferenceType enum (never NULL, never invented enum)
    assert.equal(mapToPrismaDocReferenceType('PRODUCTION_REPORT'), 'MANUFACTURING_ORDER');
    assert.equal(mapToPrismaDocReferenceType('CUSTOMER_RETURN'), 'CUSTOMER_ORDER');
    assert.equal(mapToPrismaDocReferenceType('MANUFACTURING_ORDER'), 'MANUFACTURING_ORDER');
    assert.equal(mapToPrismaDocReferenceType('UNKNOWN_FOO'), undefined);

    // Verify fresh-client reload via queryInventoryDocumentsFromDb restores both reversalDisposition and PRODUCTION_REPORT
    const reloadPrisma: any = {
      inventoryDocument: {
        findMany: async () => [
          {
            id: 'DB-PROD-REC-1',
            documentNumber: 'REC-PROD-1',
            documentType: 'RECEIPT',
            documentStatus: 'CONFIRMED',
            postingStatus: 'POSTED',
            referenceType: 'MANUFACTURING_ORDER',
            referenceNumber: 'MO-100',
            warehouseId: 'WH-FIN',
            warehouse: { code: 'WH-FINISHED', name: 'انبار محصول نهایی' },
            documentDate: new Date('2026-05-10T08:00:00Z'),
            createdAt: new Date('2026-05-10T08:00:00Z'),
            updatedAt: new Date('2026-05-10T08:00:00Z'),
            lines: [],
            transactions: [],
          },
          {
            id: 'DB-REV-1',
            documentNumber: 'REV-DOC-100',
            documentType: 'COUNT_ADJUSTMENT',
            documentStatus: 'CONFIRMED',
            postingStatus: 'POSTED',
            reversalOfId: 'DOC-ORIG-1',
            warehouseId: 'WH-FIN',
            warehouse: { code: 'WH-FINISHED', name: 'انبار محصول نهایی' },
            documentDate: new Date('2026-05-10T09:00:00Z'),
            createdAt: new Date('2026-05-10T09:00:00Z'),
            updatedAt: new Date('2026-05-10T09:00:00Z'),
            lines: [],
            transactions: [],
          },
        ],
      },
      auditLog: {
        findMany: async () => [
          storedAuditLog,
          {
            entityName: 'InventoryDocument',
            entityId: 'DB-PROD-REC-1',
            action: 'DOCUMENT_POST',
            timestamp: new Date('2026-05-10T08:00:00Z'),
            newValues: {
              postedDocument: { referenceType: 'PRODUCTION_REPORT', documentType: 'RECEIPT_FINISHED_GOODS' },
            },
          },
        ],
      },
    };
    const reloaded = await queryInventoryDocumentsFromDb(reloadPrisma, (dbDoc, auditDoc) => ({
      ...revBase,
      id: dbDoc.id,
      documentNumber: dbDoc.documentNumber,
      referenceType: auditDoc?.referenceType || dbDoc.referenceType,
      reversalDisposition: auditDoc?.reversalDisposition,
      reversalOfDocumentId: dbDoc.reversalOfId || undefined,
    }));
    const prodRec = reloaded.find(d => d.id === 'DB-PROD-REC-1');
    const revRec = reloaded.find(d => d.id === 'DB-REV-1');
    assert.equal(prodRec?.referenceType, 'PRODUCTION_REPORT', 'Reload restores exact PRODUCTION_REPORT from audit_logs');
    assert.equal(revRec?.reversalDisposition, 'PHYSICAL_REVERSAL', 'Reload restores reversalDisposition from audit_logs');
  });

  await runCase('PG-READMODEL', 'A7 (Scenario 5 Regression): PLANNED MO prevents duplicate fastener explosion (5A), and uncovered net demand explodes both fasteners + sheet metal with exact codes, units, quantities, weights & reservations (5B)', async () => {
    const dueDate = new Date('2026-05-17T00:00:00Z');
    const orderDate = new Date('2026-05-10T00:00:00Z');
    const referenceDate = '2026-05-10';
    const rawWh = { id: 'WH-RAW-ID', code: 'WH-RAW', name: 'انبار مواد اولیه', type: 'RAW_MATERIALS' };
    const asmPartRow = {
      id: 'PRT-ASM-S5',
      partNumber: 'S5-ASM-1000',
      name: 'مجموعه تست پیچ و مهره',
      category: 'FINISHED_GOOD',
      carModel: 'تارا',
      unit: { code: 'PCS' },
      weightNetKg: 2.0,
      weightGrossKg: 2.2,
      minSafetyStock: 0,
      active: true,
    };
    const nutPartRow = {
      id: 'PRT-NUT-S5',
      partNumber: 'S5-NUT-M8',
      name: 'مهره تست M8',
      category: 'CONSUMABLE',
      unit: { code: 'PCS' },
      weightNetKg: 0.006,
      weightGrossKg: 0.006,
      minSafetyStock: 0,
      active: true,
    };
    const boltPartRow = {
      id: 'PRT-BOLT-S5',
      partNumber: 'S5-BOLT-M8',
      name: 'پیچ تست M8',
      category: 'CONSUMABLE',
      unit: { code: 'PCS' },
      weightNetKg: 0.008,
      weightGrossKg: 0.008,
      minSafetyStock: 0,
      active: true,
    };
    const sheetPartRow = {
      id: 'PRT-SHEET-S5',
      partNumber: 'S5-SHEET-DC04',
      name: 'ورق تست DC04',
      category: 'RAW_MATERIAL',
      unit: { code: 'KG' },
      weightNetKg: 1.0,
      weightGrossKg: 1.0,
      thicknessMm: 1.5,
      minSafetyStock: 0,
      active: true,
    };

    const fastenerBom: AdvancedBomDefinition = {
      id: 'BOM-S5',
      assemblyPartId: asmPartRow.id,
      assemblyPartCode: asmPartRow.partNumber,
      assemblyPartName: asmPartRow.name,
      carModel: 'تارا',
      version: 'V1',
      isActive: true,
      effectiveDate: referenceDate,
      totalNetWeightKg: 1.306,
      totalGrossWeightKg: 1.606,
      yieldEfficiencyPercent: 81.3,
      components: [
        {
          id: 'CMP-S5-NUT',
          bomId: 'BOM-S5',
          componentPartId: nutPartRow.id,
          componentPartCode: nutPartRow.partNumber,
          componentPartName: nutPartRow.name,
          componentType: 'FASTENER_HARDWARE',
          unit: 'PCS',
          quantityPerAssembly: 15,
          grossWeightKg: 0.09,
          netWeightKg: 0.09,
          scrapAllowancePercent: 0,
          subMoRequired: false,
        },
        {
          id: 'CMP-S5-BOLT',
          bomId: 'BOM-S5',
          componentPartId: boltPartRow.id,
          componentPartCode: boltPartRow.partNumber,
          componentPartName: boltPartRow.name,
          componentType: 'FASTENER_HARDWARE',
          unit: 'PCS',
          quantityPerAssembly: 2,
          grossWeightKg: 0.016,
          netWeightKg: 0.016,
          scrapAllowancePercent: 0,
          subMoRequired: false,
        },
        {
          id: 'CMP-S5-SHEET',
          bomId: 'BOM-S5',
          componentPartId: sheetPartRow.id,
          componentPartCode: sheetPartRow.partNumber,
          componentPartName: sheetPartRow.name,
          componentType: 'RAW_SHEET',
          unit: 'KG',
          quantityPerAssembly: 1,
          grossWeightKg: 1.5,
          netWeightKg: 1.2,
          scrapAllowancePercent: 0,
          subMoRequired: false,
        },
      ],
    };

    const customerOrdersInDb: any[] = [
      {
        id: 'CO-S5-1',
        orderNumber: 'S5-CO-ASM',
        customerContractNumber: 'CTR-S5',
        customer: { id: 'CUST-1', name: 'ساپکو' },
        orderDate,
        requestedDeliveryDate: dueDate,
        documentStatus: 'CONFIRMED',
        priority: 1,
        createdAt: orderDate,
        orderLines: [
          {
            id: 'COL-S5-1',
            partId: asmPartRow.id,
            part: asmPartRow,
            lineNumber: 1,
            orderedQty: 1000,
            deliveredQty: 0,
            requestedDate: dueDate,
            status: 'PENDING',
          },
        ],
      },
    ];

    const buildMockPrismaForS5 = () => {
      const tx: any = {
        stockBalance: {
          findMany: async () => [
            {
              id: 'SB-S5-NUT',
              partId: nutPartRow.id,
              part: nutPartRow,
              warehouseId: rawWh.id,
              warehouse: rawWh,
              locationId: 'LOC-1',
              location: { code: 'LOC-RAW-1' },
              ownership: 'COMPANY_OWNED',
              qualityStatus: 'AVAILABLE',
              quantityOnHand: 20000,
              quantityReserved: 15000,
              quantityAvailable: 5000,
              weightKgOnHand: 120,
              weightKgReserved: 90,
              weightKgAvailable: 30,
              updatedAt: orderDate,
            },
            {
              id: 'SB-S5-BOLT',
              partId: boltPartRow.id,
              part: boltPartRow,
              warehouseId: rawWh.id,
              warehouse: rawWh,
              locationId: 'LOC-1',
              location: { code: 'LOC-RAW-1' },
              ownership: 'COMPANY_OWNED',
              qualityStatus: 'AVAILABLE',
              quantityOnHand: 5000,
              quantityReserved: 2000,
              quantityAvailable: 3000,
              weightKgOnHand: 40,
              weightKgReserved: 16,
              weightKgAvailable: 24,
              updatedAt: orderDate,
            },
            {
              id: 'SB-S5-SHEET',
              partId: sheetPartRow.id,
              part: sheetPartRow,
              warehouseId: rawWh.id,
              warehouse: rawWh,
              locationId: 'LOC-1',
              location: { code: 'LOC-RAW-1' },
              ownership: 'SAPCO_SUPPLIER_OWNED',
              qualityStatus: 'AVAILABLE',
              quantityOnHand: 3000,
              quantityReserved: 1500,
              quantityAvailable: 1500,
              weightKgOnHand: 3000,
              weightKgReserved: 1500,
              weightKgAvailable: 1500,
              updatedAt: orderDate,
            },
          ],
        },
        inventoryDocument: { findMany: async () => [], count: async () => 0 },
        auditLog: { findMany: async () => [] },
        inventoryReservation: {
          findMany: async () => [
            {
              id: 'RES-S5-NUT',
              reservationNumber: 'RES-S5-1',
              partId: nutPartRow.id,
              part: nutPartRow,
              warehouseId: rawWh.id,
              warehouse: rawWh,
              ownership: 'COMPANY_OWNED',
              quantity: 15000,
              weightKg: 90,
              status: 'ACTIVE',
              reservedForMO: { moNumber: 'S5-MO-ASM' },
              createdAt: orderDate,
            },
            {
              id: 'RES-S5-BOLT',
              reservationNumber: 'RES-S5-2',
              partId: boltPartRow.id,
              part: boltPartRow,
              warehouseId: rawWh.id,
              warehouse: rawWh,
              ownership: 'COMPANY_OWNED',
              quantity: 2000,
              weightKg: 16,
              status: 'ACTIVE',
              reservedForMO: { moNumber: 'S5-MO-ASM' },
              createdAt: orderDate,
            },
            {
              id: 'RES-S5-SHEET',
              reservationNumber: 'RES-S5-3',
              partId: sheetPartRow.id,
              part: sheetPartRow,
              warehouseId: rawWh.id,
              warehouse: rawWh,
              ownership: 'SAPCO_SUPPLIER_OWNED',
              quantity: 1500,
              weightKg: 1500,
              status: 'ACTIVE',
              reservedForMO: { moNumber: 'S5-MO-ASM' },
              createdAt: orderDate,
            },
          ],
        },
        materialContract: { findMany: async () => [], count: async () => 0 },
        part: { findMany: async () => [asmPartRow, nutPartRow, boltPartRow, sheetPartRow] },
        physicalCoil: { findMany: async () => [] },
        manufacturingOrder: {
          findMany: async () => [
            {
              id: 'MO-S5-1',
              moNumber: 'S5-MO-ASM',
              partId: asmPartRow.id,
              part: asmPartRow,
              routeId: 'RT-S5',
              route: { id: 'RT-S5', version: 'V1-ASM' },
              targetQty: 1000,
              initialInputQty: 1000,
              completedQty: 0,
              scrapQty: 0,
              totalReworkQty: 0,
              totalRejectedQty: 0,
              status: 'PLANNED',
              scheduledStartDate: orderDate,
              scheduledEndDate: dueDate,
              operations: [],
              transfers: [],
              createdByName: 'مدیر',
              createdAt: orderDate,
              updatedAt: orderDate,
            },
          ],
        },
        productionTransfer: { findMany: async () => [] },
        customerOrder: { findMany: async () => customerOrdersInDb },
        inventoryTransaction: { findMany: async () => [] },
      };
      return {
        $transaction: async <T>(fn: (client: any) => Promise<T>) => fn(tx),
      };
    };

    const dummyDocMapper = (dbDoc: any): InventoryDocument => ({
      id: dbDoc.id,
      documentNumber: dbDoc.documentNumber,
      documentType: 'RECEIPT_FINISHED_GOODS',
      documentDate: referenceDate,
      documentStatus: 'CONFIRMED',
      postingStatus: 'POSTED',
      warehouseId: 'WH-FINISHED',
      warehouseName: 'انبار محصول نهایی',
      ownership: 'COMPANY_OWNED',
      lines: [],
      totalQuantity: 0,
      totalWeightKg: 0,
      createdByUid: 'USR-1',
      createdByName: 'مدیر',
      createdAt: orderDate.toISOString(),
      updatedAt: orderDate.toISOString(),
    });

    // 5A: 1,000 CO covered 100% by PLANNED MO (targetQty = 1,000) -> netRequirement = 0 -> no duplicate explosion
    const snapCovered = await loadMrpRuntimeSnapshotFromDb(buildMockPrismaForS5(), {
      mapDbDocumentToInventoryDocument: dummyDocMapper,
      fallbackBoms: [fastenerBom],
    });
    const mrpCovered = runFullMrp({
      partIds: [asmPartRow.id],
      horizonDays: 30,
      includeWip: false,
      includeConsignment: true,
      referenceDate,
      runtimeSnapshot: snapCovered,
    });
    const rowCovered = mrpCovered.parts.find(p => p.partId === asmPartRow.id);
    assert.ok(rowCovered, '5A part row must exist');
    assert.equal(rowCovered.grossDemand, 1000);
    assert.equal(rowCovered.coveredByActiveMos, 1000);
    assert.equal(rowCovered.netRequirement, 0);
    assert.equal(
      mrpCovered.materials.some(m => m.materialCode === nutPartRow.partNumber || m.materialCode === boltPartRow.partNumber),
      false,
      '5A must NOT duplicate-explode fastener BOM lines when PLANNED MO already covers 100% of demand'
    );

    // 5B: Add 1,000 additional uncovered CO demand (total 2,000 -> netRequirement = 1,000) -> explode both fasteners & sheet
    customerOrdersInDb.push({
      id: 'CO-S5-2',
      orderNumber: 'S5-CO-ASM-NET',
      customerContractNumber: 'CTR-S5',
      customer: { id: 'CUST-1', name: 'ساپکو' },
      orderDate,
      requestedDeliveryDate: dueDate,
      documentStatus: 'CONFIRMED',
      priority: 1,
      createdAt: orderDate,
      orderLines: [
        {
          id: 'COL-S5-2',
          partId: asmPartRow.id,
          part: asmPartRow,
          lineNumber: 1,
          orderedQty: 1000,
          deliveredQty: 0,
          requestedDate: dueDate,
          status: 'PENDING',
        },
      ],
    });
    const snapNet = await loadMrpRuntimeSnapshotFromDb(buildMockPrismaForS5(), {
      mapDbDocumentToInventoryDocument: dummyDocMapper,
      fallbackBoms: [fastenerBom],
    });
    const mrpNet = runFullMrp({
      partIds: [asmPartRow.id],
      horizonDays: 30,
      includeWip: true,
      includeConsignment: true,
      referenceDate,
      runtimeSnapshot: snapNet,
    });
    const rowNet = mrpNet.parts.find(p => p.partId === asmPartRow.id);
    assert.ok(rowNet, '5B part row must exist');
    assert.equal(rowNet.grossDemand, 2000);
    assert.equal(rowNet.coveredByActiveMos, 1000);
    assert.equal(rowNet.netRequirement, 1000);

    const mrpNut = mrpNet.materials.find(m => m.materialCode === nutPartRow.partNumber);
    const mrpBolt = mrpNet.materials.find(m => m.materialCode === boltPartRow.partNumber);
    const mrpSheet = mrpNet.materials.find(m => m.materialCode === sheetPartRow.partNumber);
    assert.ok(mrpNut && mrpBolt && mrpSheet, '5B must explode both fastener lines AND sheet metal');
    assert.equal(mrpNut.unitCode, 'PCS');
    assert.equal(mrpNut.requiredQuantity, 15000);
    assert.equal(mrpNut.requiredWeightKg, 90);
    assert.equal(mrpNut.reservedActive, 15000);
    assert.equal(mrpBolt.unitCode, 'PCS');
    assert.equal(mrpBolt.requiredQuantity, 2000);
    assert.equal(mrpBolt.requiredWeightKg, 16);
    assert.equal(mrpBolt.reservedActive, 2000);
    assert.equal(mrpSheet.unitCode, 'KG');
    assert.equal(mrpSheet.requiredQuantity, 1500);
    assert.equal(mrpSheet.requiredWeightKg, 1500);
    assert.equal(mrpSheet.reservedActive, 1500);
  });

  // =========================================================================
  // 4. WORKSTREAM D — STRICT VALIDATION, UNDATED DEMAND & TIMEZONE BOUNDARIES
  // =========================================================================
  await runCase('UNIT', 'D1: Strict horizonDays, demandGrowthPercent, and referenceDate validators reject every invalid shape', () => {
    const invalidHorizons: unknown[] = [
      true,
      false,
      [30],
      {},
      '',
      '   ',
      0,
      '0',
      -5,
      '-5',
      3.5,
      '3.5',
      NaN,
      'NaN',
      Infinity,
      'Infinity',
      '30days',
    ];
    for (const bad of invalidHorizons) {
      assert.throws(
        () => parseStrictHorizonDays(bad),
        (err: unknown) => err instanceof MrpValidationError && err.statusCode === 400,
        `Expected horizonDays=${JSON.stringify(bad)} to be rejected`
      );
    }
    assert.equal(parseStrictHorizonDays(undefined), undefined);
    assert.equal(parseStrictHorizonDays(30), 30);
    assert.equal(parseStrictHorizonDays(' 45 '), 45);

    const invalidGrowths: unknown[] = [-1, '-10', true, false, [], {}, '', '   ', 'abc', NaN, Infinity];
    for (const bad of invalidGrowths) {
      assert.throws(
        () => parseStrictDemandGrowthPercent(bad),
        (err: unknown) => err instanceof MrpValidationError && err.statusCode === 400,
        `Expected demandGrowthPercent=${JSON.stringify(bad)} to be rejected`
      );
    }
    assert.equal(parseStrictDemandGrowthPercent(undefined), 0);
    assert.equal(parseStrictDemandGrowthPercent(0), 0);
    assert.equal(parseStrictDemandGrowthPercent('12.5'), 12.5);

    const invalidRefDates: unknown[] = ['', '   ', 'not-a-date', '2026-02-30', '2026-13-01', 123, true, {}];
    for (const bad of invalidRefDates) {
      assert.throws(
        () => parseStrictReferenceDate(bad),
        (err: unknown) => err instanceof MrpValidationError && err.statusCode === 400,
        `Expected referenceDate=${JSON.stringify(bad)} to be rejected`
      );
    }
    assert.equal(parseStrictReferenceDate('2026-05-10'), '2026-05-10');
  });

  await runCase('IN-MEMORY', 'D2: Undated / invalid dueDate demand is NOT silently classified into horizon; exposed as undatedDemand + totalOpenDemand + warning; Tehran 30-day boundary exact', () => {
    const snapshot = makeBaseSnapshot({
      customerOrders: [
        makeOrder({
          id: 'ORD-DATES',
          orderNumber: 'CO-DATES',
          dueDate: '',
          lines: [
            // In-horizon (day 0 = 2026-05-10, day 29 = 2026-06-08)
            {
              id: 'L-IN',
              partId: 'PRT-FG-1',
              partCode: 'FG-BRK-01',
              partName: 'براکت',
              orderedQuantity: 100,
              deliveredQuantity: 0,
              remainingQuantity: 100,
              unit: 'PCS',
              dueDate: '2026-06-08',
            },
            // Out-of-horizon (day 30 = 2026-06-09)
            {
              id: 'L-OUT',
              partId: 'PRT-FG-1',
              partCode: 'FG-BRK-01',
              partName: 'براکت',
              orderedQuantity: 200,
              deliveredQuantity: 0,
              remainingQuantity: 200,
              unit: 'PCS',
              dueDate: '2026-06-09',
            },
            // Missing dueDate -> undatedDemand
            {
              id: 'L-MISSING',
              partId: 'PRT-FG-1',
              partCode: 'FG-BRK-01',
              partName: 'براکت',
              orderedQuantity: 75,
              deliveredQuantity: 0,
              remainingQuantity: 75,
              unit: 'PCS',
              dueDate: '',
            },
            // Invalid calendar date -> undatedDemand
            {
              id: 'L-BAD',
              partId: 'PRT-FG-1',
              partCode: 'FG-BRK-01',
              partName: 'براکت',
              orderedQuantity: 25,
              deliveredQuantity: 0,
              remainingQuantity: 25,
              unit: 'PCS',
              dueDate: '2026-02-30',
            },
          ],
        }),
      ],
    });

    const mrp = runFullMrp({ referenceDate: '2026-05-10', horizonDays: 30, runtimeSnapshot: snapshot });
    const row = mrp.parts.find(r => r.partId === 'PRT-FG-1')!;

    assert.equal(row.grossDemand, 100, 'Only 2026-06-08 (day 29) falls inside 30-day inclusive horizon');
    assert.equal(row.undatedDemand, 100, 'Missing + invalid dueDate (75 + 25) must be tracked as undatedDemand');
    assert.equal(row.totalOpenDemand, 400, 'Total open demand = 100 in-horizon + 200 beyond-horizon + 100 undated');
    assert.equal(mrp.scope.undatedOrderLinesCount, 2);
    assert.equal(mrp.summary.totalUndatedDemandPieces, 100);
    assert.equal(mrp.summary.totalOpenDemandPieces, 400);
    assert.ok(
      row.missingInfo.some(w => w.includes('تاریخ سررسید معتبر')),
      'Part missingInfo must include explicit planning warning for undated demand'
    );
    assert.ok(
      mrp.notes.some(n => n.includes('فاقد تاریخ سررسید معتبر')),
      'MRP notes must highlight undated demand warning'
    );
  });

  await runCase('IN-MEMORY', 'D3: Asia/Tehran timezone boundary — 2026-05-09T21:00:00Z is 2026-05-10 in Tehran (30-day inclusive horizon ends 2026-06-08)', () => {
    const snapshot = makeBaseSnapshot({
      customerOrders: [
        makeOrder({
          id: 'ORD-TZ',
          orderNumber: 'CO-TZ',
          lines: [
            {
              id: 'LTZ-1',
              partId: 'PRT-FG-1',
              partCode: 'FG-BRK-01',
              partName: 'براکت',
              orderedQuantity: 50,
              deliveredQuantity: 0,
              remainingQuantity: 50,
              unit: 'PCS',
              dueDate: '2026-06-08',
            },
            {
              id: 'LTZ-2',
              partId: 'PRT-FG-1',
              partCode: 'FG-BRK-01',
              partName: 'براکت',
              orderedQuantity: 60,
              deliveredQuantity: 0,
              remainingQuantity: 60,
              unit: 'PCS',
              dueDate: '2026-06-09',
            },
          ],
        }),
      ],
    });
    // 2026-05-09T21:00:00Z = 2026-05-10 00:30:00 +03:30 (Asia/Tehran)
    const mrp = runFullMrp({
      referenceDate: '2026-05-09T21:00:00.000Z',
      horizonDays: 30,
      runtimeSnapshot: snapshot,
    });
    assert.equal(mrp.scope.todayDate, '2026-05-10');
    assert.equal(mrp.scope.horizonCutoffDate, '2026-06-08');
    const row = mrp.parts.find(r => r.partId === 'PRT-FG-1')!;
    assert.equal(row.grossDemand, 50);
    assert.equal(row.beyondHorizonDemand, 60);
  });

  await runCase('PG-READMODEL', 'A4: PG read-model reflects FG receipt -> customer delivery -> reversal immediately without reading stale in-memory store', async () => {
    let dbFgQty = 300;
    let dbDocs: any[] = [
      {
        id: 'DOC-PG-R1',
        documentNumber: 'RCV-PG-1',
        documentType: 'RECEIPT',
        documentDate: new Date('2026-05-10T08:00:00Z'),
        documentStatus: 'CONFIRMED',
        postingStatus: 'POSTED',
        warehouseId: 'WH-FIN-ID',
        warehouse: { id: 'WH-FIN-ID', code: 'WH-FINISHED', name: 'انبار محصول نهایی' },
        referenceType: 'MANUFACTURING_ORDER',
        referenceNumber: 'MO-PG-200',
        lines: [
          {
            id: 'L-PG-1',
            lineNumber: 1,
            partId: 'PRT-FG-1',
            part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت نهایی' },
            unit: { code: 'PCS' },
            quantity: 300,
            weightKg: 450,
            ownership: 'COMPANY_OWNED',
            qualityStatus: 'AVAILABLE',
          },
        ],
        transactions: [{ id: 'T1', documentLineId: 'L-PG-1', manufacturingOrderId: 'MO-PG-2' }],
      },
    ];

    const mapDoc = (d: any): InventoryDocument => ({
      id: d.id,
      documentNumber: d.documentNumber,
      documentType: d.documentType === 'REVERSAL' ? 'REVERSAL' : 'RECEIPT_FINISHED_GOODS',
      documentDate: d.documentDate.toISOString(),
      documentStatus: d.documentStatus,
      postingStatus: d.postingStatus,
      warehouseId: d.warehouse?.code || d.warehouseId,
      warehouseName: d.warehouse?.name || 'WH-FINISHED',
      ownership: 'COMPANY_OWNED',
      referenceType: d.referenceType,
      referenceNumber: d.referenceNumber,
      manufacturingOrderId: d.transactions?.[0]?.manufacturingOrderId,
      reversalOfDocumentId: d.reversalOfId,
      reversalDisposition: d.reversalDisposition,
      lines: (d.lines || []).map((l: any) => ({
        id: l.id,
        documentId: d.id,
        lineNumber: l.lineNumber,
        partId: l.partId,
        partCode: l.part?.partNumber || l.partId,
        partName: l.part?.name || l.partId,
        ownership: 'COMPANY_OWNED',
        quantity: l.quantity,
        unit: 'PCS',
        quantityKg: l.weightKg,
        qualityStatus: l.qualityStatus,
        manufacturingOrderId: d.transactions?.[0]?.manufacturingOrderId,
      })),
      totalQuantity: d.lines.reduce((s: number, l: any) => s + l.quantity, 0),
      totalWeightKg: d.lines.reduce((s: number, l: any) => s + l.weightKg, 0),
      createdByUid: 'U1',
      createdByName: 'تست',
      createdAt: d.documentDate.toISOString(),
      updatedAt: d.documentDate.toISOString(),
    });

    const buildMockClient = () => ({
      stockBalance: {
        findMany: async () => [
          {
            id: 'SB-PG-2',
            partId: 'PRT-FG-1',
            warehouseId: 'WH-FIN-ID',
            quantityOnHand: dbFgQty,
            weightKgOnHand: dbFgQty * 1.5,
            quantityReserved: 0,
            weightKgReserved: 0,
            quantityAvailable: dbFgQty,
            weightKgAvailable: dbFgQty * 1.5,
            qualityStatus: 'AVAILABLE',
            ownership: 'COMPANY_OWNED',
            part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت نهایی', unit: { code: 'PCS' } },
            warehouse: { id: 'WH-FIN-ID', code: 'WH-FINISHED', name: 'انبار محصول نهایی' },
          },
        ],
      },
      inventoryDocument: { findMany: async () => dbDocs, count: async () => dbDocs.length },
      inventoryReservation: { findMany: async () => [] },
      materialContract: { findMany: async () => [], count: async () => 0 },
      part: {
        findMany: async () => [
          {
            id: 'PRT-FG-1',
            partNumber: 'FG-BRK-01',
            name: 'براکت نهایی',
            category: 'FINISHED_GOOD',
            unit: { code: 'PCS' },
            material: { grade: 'DC01A' },
            thicknessMm: 2.0,
            weightGrossKg: 1.5,
            weightNetKg: 1.2,
          },
        ],
      },
      physicalCoil: { findMany: async () => [] },
      manufacturingOrder: {
        findMany: async () => [
          {
            id: 'MO-PG-2',
            moNumber: 'MO-PG-200',
            partId: 'PRT-FG-1',
            part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت نهایی', carModel: { name: 'پژو ۲۰۶' } },
            targetQty: 300,
            completedQty: 300,
            scrapQty: 0,
            status: 'COMPLETED',
            scheduledStartDate: new Date('2026-05-01T00:00:00Z'),
            scheduledEndDate: new Date('2026-05-10T00:00:00Z'),
            operations: [],
            transfers: [],
          },
        ],
      },
      productionTransfer: { findMany: async () => [] },
      customerOrder: {
        findMany: async () => [
          {
            id: 'CO-PG-2',
            orderNumber: 'ORD-PG-2',
            documentStatus: 'CONFIRMED',
            priority: 1,
            customer: { id: 'C1', name: 'ساپکو' },
            orderDate: new Date('2026-05-01T00:00:00Z'),
            requestedDeliveryDate: new Date('2026-05-20T00:00:00Z'),
            orderLines: [
              {
                id: 'COL-2',
                lineNumber: 1,
                partId: 'PRT-FG-1',
                orderedQty: 500,
                deliveredQty: 0,
                requestedDate: new Date('2026-05-20T00:00:00Z'),
                status: 'PENDING',
                part: { id: 'PRT-FG-1', partNumber: 'FG-BRK-01', name: 'براکت نهایی', unit: { code: 'PCS' } },
              },
            ],
          },
        ],
      },
      inventoryTransaction: { findMany: async () => [] },
    });

    // Step 1: After FG receipt of 300 pcs -> netReq = 500 - 300 = 200
    const snap1 = await loadMrpRuntimeSnapshotFromDb(buildMockClient(), {
      mapDbDocumentToInventoryDocument: mapDoc,
    });
    const mrp1 = runFullMrp({ referenceDate: '2026-05-10', horizonDays: 30, runtimeSnapshot: snap1 });
    assert.equal(mrp1.parts[0].coveredByFgStock, 300);
    assert.equal(mrp1.parts[0].completedAwaitingReceipt, 0);
    assert.equal(mrp1.parts[0].netRequirement, 200);

    // Step 2: After customer delivery/issue of 100 pcs in PG -> FG stock drops to 200, netReq rises to 300
    dbFgQty = 200;
    const snap2 = await loadMrpRuntimeSnapshotFromDb(buildMockClient(), {
      mapDbDocumentToInventoryDocument: mapDoc,
    });
    const mrp2 = runFullMrp({ referenceDate: '2026-05-10', horizonDays: 30, runtimeSnapshot: snap2 });
    assert.equal(mrp2.parts[0].coveredByFgStock, 200);
    assert.equal(mrp2.parts[0].netRequirement, 300);

    // Step 3: After reversal of FG receipt in PG -> FG stock 0, reversedBlocked = 300, no phantom awaiting, netReq = 500
    dbFgQty = 0;
    dbDocs = [
      { ...dbDocs[0], postingStatus: 'REVERSED' },
      {
        id: 'DOC-PG-REV1',
        documentNumber: 'REV-RCV-PG-1',
        documentType: 'REVERSAL',
        documentDate: new Date('2026-05-10T10:00:00Z'),
        documentStatus: 'CONFIRMED',
        postingStatus: 'POSTED',
        warehouseId: 'WH-FIN-ID',
        warehouse: { id: 'WH-FIN-ID', code: 'WH-FINISHED', name: 'انبار محصول نهایی' },
        referenceType: 'DOCUMENT_REVERSAL',
        referenceNumber: 'RCV-PG-1',
        reversalOfId: 'DOC-PG-R1',
        reversalDisposition: 'PHYSICAL_REVERSAL',
        lines: [{ ...dbDocs[0].lines[0], quantity: -300, weightKg: -450 }],
        transactions: [],
      },
    ];
    const snap3 = await loadMrpRuntimeSnapshotFromDb(buildMockClient(), {
      mapDbDocumentToInventoryDocument: mapDoc,
    });
    const mrp3 = runFullMrp({ referenceDate: '2026-05-10', horizonDays: 30, runtimeSnapshot: snap3 });
    assert.equal(mrp3.parts[0].coveredByFgStock, 0);
    assert.equal(mrp3.parts[0].completedAwaitingReceipt, 0);
    assert.equal(mrp3.parts[0].reversedFgReceiptsBlockedQty, 300);
    assert.equal(mrp3.parts[0].netRequirement, 500);
  });

  // =========================================================================
  // 5. ACTUAL HTTP EXPRESS ROUTE VALIDATION [HTTP-ROUTE]
  // =========================================================================
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await runCase('HTTP-ROUTE', 'H1: GET /api/mrp/run rejects invalid horizonDays, growth, referenceDate with 400 and accepts valid params with 200', async () => {
      const badUrls = [
        '/api/mrp/run?horizonDays=',
        '/api/mrp/run?horizonDays=0',
        '/api/mrp/run?horizonDays=-7',
        '/api/mrp/run?horizonDays=3.5',
        '/api/mrp/run?horizonDays=true',
        '/api/mrp/run?horizonDays=NaN',
        '/api/mrp/run?horizonDays=Infinity',
        '/api/mrp/run?horizonDays=10&horizonDays=20',
        '/api/mrp/run?growth=-5',
        '/api/mrp/run?growth=abc',
        '/api/mrp/run?referenceDate=2026-02-30',
        '/api/mrp/run?referenceDate=invalid-date',
      ];
      for (const path of badUrls) {
        const res = await fetch(`${baseUrl}${path}`);
        assert.equal(res.status, 400, `Expected HTTP 400 for GET ${path}, got ${res.status}`);
      }

      const okRes = await fetch(`${baseUrl}/api/mrp/run?horizonDays=30&growth=10&referenceDate=2026-05-10`);
      assert.equal(okRes.status, 200);
      const okJson = (await okRes.json()) as any;
      assert.equal(okJson.success, true);
      assert.equal(okJson.data.scope.horizonDays, 30);
    });

    await runCase('HTTP-ROUTE', 'H2: POST /api/mrp/run & POST /api/mrp/simulate reject booleans, arrays, objects, empty strings, decimals, zero, negative with HTTP 400', async () => {
      const badPayloads = [
        { horizonDays: true },
        { horizonDays: false },
        { horizonDays: [30] },
        { horizonDays: {} },
        { horizonDays: '' },
        { horizonDays: '   ' },
        { horizonDays: 0 },
        { horizonDays: -5 },
        { horizonDays: 3.5 },
        { horizonDays: 'NaN' },
        { horizonDays: 'Infinity' },
        { demandGrowthPercent: -10 },
        { demandGrowthPercent: true },
        { demandGrowthPercent: '' },
        { referenceDate: '2026-02-30' },
        { referenceDate: '' },
        { referenceDate: 12345 },
      ];

      for (const endpoint of ['/api/mrp/run', '/api/mrp/simulate']) {
        for (const payload of badPayloads) {
          const res = await fetch(`${baseUrl}${endpoint}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          assert.equal(
            res.status,
            400,
            `Expected HTTP 400 for POST ${endpoint} with ${JSON.stringify(payload)}, got ${res.status}`
          );
        }
      }

      const okSim = await fetch(`${baseUrl}/api/mrp/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ horizonDays: 30, demandGrowthPercent: 15, referenceDate: '2026-05-10' }),
      });
      assert.equal(okSim.status, 200);
    });

    await runCase('HTTP-ROUTE', 'H3: GET /api/consumables/forecast rejects invalid horizonDays/growth with HTTP 400 and accepts valid params with 200', async () => {
      const badUrls = [
        '/api/consumables/forecast?horizonDays=0',
        '/api/consumables/forecast?horizonDays=-10',
        '/api/consumables/forecast?horizonDays=3.5',
        '/api/consumables/forecast?horizonDays=true',
        '/api/consumables/forecast?horizonDays=',
        '/api/consumables/forecast?growth=-5',
        '/api/consumables/forecast?growth=abc',
      ];
      for (const path of badUrls) {
        const res = await fetch(`${baseUrl}${path}`);
        assert.equal(res.status, 400, `Expected HTTP 400 for GET ${path}, got ${res.status}`);
      }

      const okRes = await fetch(`${baseUrl}/api/consumables/forecast?horizonDays=45&growth=5`);
      assert.equal(okRes.status, 200);
      const okJson = (await okRes.json()) as any;
      assert.equal(okJson.success, true);
      assert.equal(okJson.data.horizonDays, 45);
    });

    await runCase('HTTP-ROUTE', 'H4: POST /api/production/boms rejects invalid gross < net BOM contract with HTTP 400', async () => {
      const res = await fetch(`${baseUrl}/api/production/boms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assemblyPartId: 'PRT-BAD-BOM',
          assemblyPartCode: 'BAD-BOM-01',
          assemblyPartName: 'BOM نامعتبر',
          components: [
            {
              id: 'CB1',
              bomId: 'B-BAD',
              componentPartId: 'P1',
              componentPartCode: 'C1',
              componentPartName: 'قطعه ۱',
              componentType: 'RAW_SHEET',
              quantityPerAssembly: 1,
              unit: 'PCS',
              grossWeightKg: 0.4,
              netWeightKg: 0.9,
              scrapAllowancePercent: 0,
              joiningProcess: 'NONE',
              subMoRequired: false,
              stageJoinedStepNumber: 10,
              supplierSource: 'INTERNAL_FABRICATED',
            },
          ],
        }),
      });
      assert.equal(res.status, 400);
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }

  console.log(`\n=== Summary: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal error running WP-MRP-1C verification suite:', err);
  process.exit(1);
});
