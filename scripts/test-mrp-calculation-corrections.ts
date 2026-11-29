/**
 * KPIMS — WP-MRP-1 & WP-MRP-1B Deterministic Verification Suite
 *
 * Verifies all corrected MRP calculation rules and edge cases across:
 * 1. Scope A — BOM Quantity and Weight Semantics:
 *    - 1,000 assemblies with 15 welding nuts (0.006 kg each) -> 15,000 PCS, 90 kg (NOT 1,350 kg)
 *    - 1,000 assemblies with 2 welding bolts (0.008 kg each) -> 2,000 PCS, 16 kg (NOT 32 kg)
 *    - Explicit gross weight (0.95 + 0.45 = 1.40 kg) not multiplied twice or compounded with scrapAllowancePercent
 *    - Fallback scrap formula: gross = net / (1 - scrapAllowancePercent / 100)
 *      reproducing 0.75 / (1 - 0.21) ≈ 0.9494 kg and 0.35 / (1 - 0.222) ≈ 0.4499 kg
 *    - Components with zero or invalid weight values resolve to 0 kg (never fabricated 0.1 kg)
 *    - Pre-Issue check (checkMoMaterialAvailability) consistency with BOM weight semantics
 * 2. Scope B — Completed Production Quantity and WIP Reconciliation:
 *    - Quantity moving between consecutive operations (physical conservation = 1,150)
 *    - Pending inter-operation transfer (PENDING_APPROVAL transfer of 50 units keeps WIP = 1,150)
 *    - Completed quantity awaiting warehouse receipt (final op completed before WH-FINISHED receipt posted -> included in coveredByWip / completedAwaitingReceipt)
 *    - Posted finished-goods receipt (AVAILABLE receipt into WH-FINISHED -> shifts from completedAwaitingReceipt to coveredByFgStock with zero double counting)
 *    - Quality-blocked or quarantined output (QUALITY_BLOCKED / QUARANTINE receipt or QC hold) is neither counted as unrestricted FG stock nor resurrected as completedAwaitingReceipt
 *    - Rework, scrap, and rejected quantities are excluded from available supply
 * 3. Scope C — Planning Horizon and Date Handling:
 *    - Due yesterday -> overdueDemand, included in grossDemand
 *    - Due today (Day 1 of 30) -> futureDemand (never overdue), included in grossDemand
 *    - Last included date of 30-day horizon (today + 29 days, Day 30 of 30) -> included in futureDemand and matches scope.horizonCutoffDate
 *    - First excluded date (today + 30 days, Day 31) -> excluded from grossDemand, tracked in beyondHorizonDemand
 *    - Undefined horizon -> includes all open orders regardless of future date
 *    - Invalid horizons (0, negative, NaN, Infinity, non-integer) -> rejected with explicit validation error
 *    - Timezone consistency across UTC, positive offset (+03:30), and negative offset (-08:00)
 *    - Demand growth multiplier applied consistently to overdueDemand, futureDemand, grossDemand, and beyondHorizonDemand
 */

import assert from 'node:assert/strict';
import {
  runFullMrp,
  checkMoMaterialAvailability,
  calculateBomComponentDemand,
  parseCalendarDayInFactoryTimezone,
  calendarDayNumberToIsoDate,
  activeReservationsStore,
  serverQcHoldStore,
} from '../src/server/mrpEngine';
import { customerOrdersStore } from '../src/server/productionPlanningEngine';
import {
  manufacturingOrdersStore,
  wipTransfersStore,
  initializeProductionWipSeed,
} from '../src/server/productionWipEngine';
import { INITIAL_INVENTORY_DOCUMENTS } from '../src/server/inventorySampleData';
import { INITIAL_PARTS } from '../src/server/sampleData';
import type { BomComponentItem } from '../src/types/bomAndParallelFlow';

// Ensure in-memory WIP seed is initialized for deterministic unit verification
initializeProductionWipSeed();

console.log('=== KPIMS WP-MRP-1 & WP-MRP-1B Verification Suite ===\n');

// ============================================================================
// 1. SCOPE A — BOM QUANTITY AND WEIGHT SEMANTICS
// ============================================================================
console.log('--- Scope A: BOM Quantity and Weight Semantics ---');
{
  // Baseline seed has:
  // - Open demand for PRT-FGD-ECU-BRK (SAPCO-ASY-ECU-BRK-01): 1,500 + 1,200 = 2,700 PCS
  // - WH-FINISHED unrestricted stock (DOC-REC-ECU-FIN): 350 PCS
  // - Active FG reservation (RES-ECU-003): 200 PCS -> coveredByFgStock = 350 - 200 = 150 PCS
  // - Active WIP on MO-ECU-ASY-01:
  //     OP10: 420 + 150 + 100 = 670
  //     OP20: 120 + 80 + 80 = 280
  //     OP30: 90 + 60 + 50 = 200
  //     OP40: 0 + 0 + 0 = 0
  //     Total station WIP = 1,150 PCS
  //     completedQuantity = 350 PCS, posted WH-FINISHED receipt = 350 PCS -> completedAwaitingReceipt = 0 PCS
  // - Net requirement in baseline = 2,700 - 150 - 200 - 1,150 = 1,200 PCS.
  //
  // We also test the exact 1,000-assembly scenario by setting ORD-ECU-002 remainingQuantity = 1,000 (so grossDemand = 2,500, netRequirement = 1,000).
  const ord2Line = customerOrdersStore[1].lines[0];
  const origOrd2Rem = ord2Line.remainingQuantity;
  ord2Line.remainingQuantity = 1000; // Total gross demand = 1,500 + 1,000 = 2,500 -> Net requirement = 1,000 assemblies

  try {
    const run1000 = runFullMrp({
      includeWip: true,
      includeConsignment: true,
    });

    // 1.1 Verify PRT-FGD-ECU-BRK net requirement = 1,000 PCS
    const ecuRow = run1000.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK');
    assert.ok(ecuRow, 'PRT-FGD-ECU-BRK (ECU Bracket) row must exist');
    assert.equal(ecuRow.grossDemand, 2500, 'grossDemand must be 2,500 PCS');
    assert.equal(ecuRow.coveredByFgStock, 350, 'unrestricted WH-FINISHED free stock must be 350 PCS');
    assert.equal(ecuRow.coveredByFgReservations, 0, 'active WH-FINISHED reservation in baseline must be 0 PCS');
    assert.equal(ecuRow.coveredByWip, 1150, 'physical WIP must be 1,150 PCS');
    assert.equal(ecuRow.completedAwaitingReceipt, 0, 'baseline completedAwaitingReceipt must be 0 (350 completed == 350 receipted)');
    assert.equal(ecuRow.netRequirement, 1000, 'netRequirement must be 2,500 - 350 - 1,150 = 1,000 PCS');

    // 1.2 1,000 assemblies with 15 welding nuts (0.006 kg each, cmp.grossWeightKg = 0.09 kg per assembly)
    const nutMat = run1000.materials.find(m => m.materialCode === 'FST-NUT-WELD-M6');
    assert.ok(nutMat, 'FST-NUT-WELD-M6 material row must exist');
    assert.equal(nutMat.requiredQuantity, 15000, '1,000 assemblies * 15 nuts/assembly = 15,000 PCS');
    assert.equal(nutMat.requiredWeightKg, 90, '1,000 assemblies * 0.09 kg/assembly = 90 kg (NOT 1,350 kg)');

    // 1.3 1,000 assemblies with 2 welding bolts (0.008 kg each, cmp.grossWeightKg = 0.016 kg per assembly)
    const boltMat = run1000.materials.find(m => m.materialCode === 'FST-BOLT-WELD-M6-20');
    assert.ok(boltMat, 'FST-BOLT-WELD-M6-20 material row must exist');
    assert.equal(boltMat.requiredQuantity, 2000, '1,000 assemblies * 2 bolts/assembly = 2,000 PCS');
    assert.equal(boltMat.requiredWeightKg, 16, '1,000 assemblies * 0.016 kg/assembly = 16 kg (NOT 32 kg)');

    // 1.4 Explicit gross weight (0.95 kg main + 0.45 kg complement = 1.40 kg/assembly) not multiplied twice or compounded with scrapAllowancePercent
    const rawMat = run1000.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140');
    assert.ok(rawMat, 'RM-COIL-DC01A-2.0-1140 material row must exist');
    assert.equal(rawMat.requiredWeightKg, 1400, '1,000 assemblies * (0.95 + 0.45) = 1,400 kg');
    assert.equal(rawMat.requiredQuantity, 1400, 'RM-COIL-DC01A-2.0-1140 unit is KG -> requiredQuantity = 1,400');

    // Total gross weight across all 4 BOM components for 1,000 net ECU assemblies: 1400 + 90 + 16 = 1506 kg
    assert.equal(run1000.summary.totalGrossWeightKg, 1506, 'Total gross weight for 1,000 assemblies must be 1,400 + 90 + 16 = 1,506 kg');
  } finally {
    ord2Line.remainingQuantity = origOrd2Rem;
  }

  // 1.5 Fallback scrap formula when grossWeightKg is absent/zero:
  //     gross = net / (1 - scrapAllowancePercent / 100)
  const fallbackMainSheet: BomComponentItem = {
    id: 'test-cmp-main',
    bomId: 'BOM-TEST',
    componentPartId: 'PRT-WIP-ECU-MAIN',
    componentPartCode: 'WIP-ECU-MAIN-BRK',
    componentPartName: 'صفحه براکت اصلی ضدسرقت رایانه موتور',
    componentType: 'RAW_SHEET',
    quantityPerAssembly: 1,
    unit: 'PCS',
    grossWeightKg: 0, // absent/zero -> must derive from netWeightKg and scrapAllowancePercent
    netWeightKg: 0.75,
    scrapAllowancePercent: 21.0,
    stageJoinedStepNumber: 10,
    subMoRequired: false,
    supplierSource: 'SAPCO_CONSIGNMENT',
  };
  const calcMain = calculateBomComponentDemand(fallbackMainSheet, 1000);
  // 0.75 / (1 - 0.21) = 0.75 / 0.79 = 0.949367... -> * 1000 = 949.367 kg (vs old 0.75 * 1.21 * 1000 = 907.5 kg)
  assert.ok(
    Math.abs(calcMain.perAssemblyGrossWeightKg - 0.949367) < 0.001,
    `Fallback scrap formula for (net=0.75, scrap=21%) must yield ~0.9494 kg/assembly, got ${calcMain.perAssemblyGrossWeightKg}`
  );
  assert.equal(calcMain.requiredWeightKg, 949.367, '1,000 assemblies fallback main sheet weight must be 949.367 kg');

  const fallbackBracketSheet: BomComponentItem = {
    ...fallbackMainSheet,
    id: 'test-cmp-brkt',
    netWeightKg: 0.35,
    scrapAllowancePercent: 22.2,
  };
  const calcBrkt = calculateBomComponentDemand(fallbackBracketSheet, 1000);
  // 0.35 / (1 - 0.222) = 0.35 / 0.778 = 0.449871... -> * 1000 = 449.871 kg
  assert.ok(
    Math.abs(calcBrkt.perAssemblyGrossWeightKg - 0.449871) < 0.001,
    `Fallback scrap formula for (net=0.35, scrap=22.2%) must yield ~0.4499 kg/assembly, got ${calcBrkt.perAssemblyGrossWeightKg}`
  );
  assert.equal(calcBrkt.requiredWeightKg, 449.871, '1,000 assemblies fallback bracket sheet weight must be 449.871 kg');

  // Fallback for multi-piece fastener when both grossWeightKg and netWeightKg are zero, using catalogPart.weightPerUnitKg
  const nutCatalogPart = INITIAL_PARTS.find(p => p.code === 'FST-NUT-WELD-M6');
  const fallbackFastener: BomComponentItem = {
    ...fallbackMainSheet,
    id: 'test-cmp-nut-fallback',
    componentType: 'FASTENER_HARDWARE',
    quantityPerAssembly: 15,
    grossWeightKg: 0,
    netWeightKg: 0,
    scrapAllowancePercent: 0,
  };
  const calcNutFallback = calculateBomComponentDemand(fallbackFastener, 1000, nutCatalogPart);
  assert.equal(calcNutFallback.requiredQuantity, 15000, 'Fallback fastener quantity must be 15,000 PCS');
  assert.equal(calcNutFallback.requiredWeightKg, 90, 'Fallback fastener weight from 15 * 0.006 kg * 1,000 = 90 kg');

  // 1.6 Zero or invalid weight values -> resolve to 0 kg (never fabricated 0.1 kg)
  const zeroWeightFastenerCmp: BomComponentItem = {
    ...fallbackMainSheet,
    id: 'test-cmp-zero-fastener',
    componentType: 'FASTENER_HARDWARE',
    quantityPerAssembly: 4,
    grossWeightKg: 0,
    netWeightKg: 0,
    scrapAllowancePercent: 15,
  };
  const calcZeroFastener = calculateBomComponentDemand(zeroWeightFastenerCmp, 1000, undefined);
  assert.equal(calcZeroFastener.requiredQuantity, 4000, 'Zero-weight PCS component piece count is still 4,000 PCS');
  assert.equal(calcZeroFastener.requiredWeightKg, 0, 'Zero-weight PCS component must resolve to 0 kg (never fabricated 0.1 kg)');

  const zeroWeightSheetCmp: BomComponentItem = {
    ...fallbackMainSheet,
    id: 'test-cmp-zero-sheet',
    componentType: 'RAW_SHEET',
    quantityPerAssembly: 1,
    grossWeightKg: 0,
    netWeightKg: 0,
    scrapAllowancePercent: 15,
  };
  const calcZeroSheet = calculateBomComponentDemand(zeroWeightSheetCmp, 1000, undefined);
  assert.equal(calcZeroSheet.requiredQuantity, 0, 'Zero-weight RAW_SHEET (unit=KG) must resolve requiredQuantity to 0 kg');
  assert.equal(calcZeroSheet.requiredWeightKg, 0, 'Zero-weight RAW_SHEET must resolve requiredWeightKg to 0 kg (never fabricated 0.1 kg)');

  const invalidNegativeWeightCmp: BomComponentItem = {
    ...zeroWeightFastenerCmp,
    grossWeightKg: -5,
    netWeightKg: Number.NaN,
    scrapAllowancePercent: 150, // invalid >= 100% scrap must also safely clamp to 0%
  };
  const calcInvalid = calculateBomComponentDemand(invalidNegativeWeightCmp, 1000, {
    id: 'bad-part',
    code: 'BAD',
    name: 'Bad Part',
    category: 'RAW_MATERIAL',
    unit: 'PCS',
    weightPerUnitKg: -0.5,
    minStock: 0,
  });
  assert.equal(calcInvalid.requiredWeightKg, 0, 'Negative/NaN weight values must resolve to 0 kg');

  // 1.7 Pre-issue check (checkMoMaterialAvailability) for MO-ECU-ASY-01 (targetQuantity = 1,500)
  const moCheck = checkMoMaterialAvailability('MO-ECU-ASY-01');
  assert.ok(moCheck, 'checkMoMaterialAvailability(MO-ECU-ASY-01) must return result');
  const nutCheckLine = moCheck.lines.find(l => l.materialCode === 'FST-NUT-WELD-M6');
  const boltCheckLine = moCheck.lines.find(l => l.materialCode === 'FST-BOLT-WELD-M6-20');
  const sheetLines = moCheck.lines.filter(l => l.materialCode === 'RM-COIL-DC01A-2.0-1140');
  assert.ok(nutCheckLine && boltCheckLine && sheetLines.length === 2, 'MO-ECU-ASY-01 check lines must exist');
  assert.equal(nutCheckLine.requiredQuantity, 22500, '1,500 assemblies * 15 nuts = 22,500 PCS');
  assert.equal(nutCheckLine.requiredWeightKg, 135, '1,500 assemblies * 0.09 kg = 135 kg (NOT 2,025 kg)');
  assert.equal(boltCheckLine.requiredQuantity, 3000, '1,500 assemblies * 2 bolts = 3,000 PCS');
  assert.equal(boltCheckLine.requiredWeightKg, 24, '1,500 assemblies * 0.016 kg = 24 kg (NOT 48 kg)');
  const totalSheetWeight = sheetLines.reduce((sum, l) => sum + (l.requiredWeightKg ?? 0), 0);
  assert.equal(totalSheetWeight, 2100, '1,500 * (0.95 + 0.45) = 2,100 kg');

  console.log('✓ Scope A verified: Fastener weights (90 kg / 16 kg), explicit gross weights (1,400 kg), fallback scrap formula (gross = net / (1 - scrap%)), and zero-weight safety all pass.\n');
}

// ============================================================================
// 2. SCOPE B — COMPLETED PRODUCTION QUANTITY AND WIP RECONCILIATION
// ============================================================================
console.log('--- Scope B: Completed Production Quantity and WIP Reconciliation ---');
{
  const mo = manufacturingOrdersStore.find(m => m.id === 'MO-ECU-ASY-01')!;
  const op10 = mo.operations[0]!; // step 10: waiting 420, inProgress 150, readyForTransfer 100
  const op20 = mo.operations[1]!; // step 20: waiting 120, inProgress 80, readyForTransfer 80
  const op30 = mo.operations[2]!; // step 30: waiting 90, inProgress 60, readyForTransfer 50
  const op40 = mo.operations[3]!; // step 40: waiting 0, inProgress 0, goodOutput 350, readyForTransfer 0

  const origMoCompleted = mo.completedQuantity;
  const origMoScrap = mo.totalScrapQuantity;
  const origOp20Ready = op20.readyForTransferQty;
  const origOp30Waiting = op30.waitingInputQty;
  const origOp30Ready = op30.readyForTransferQty;
  const origOp40Good = op40.goodOutputQty;
  const origOp40Rework = op40.reworkQty;
  const origOp40Scrap = op40.scrapQty;
  const origOp40Rejected = op40.rejectedQty;

  try {
    // 2.1 Quantity moving between consecutive operations (OP20 -> OP30)
    //     Create PENDING_APPROVAL transfer of 50 units from OP20 to OP30:
    //     OP20 readyForTransferQty drops by 50 (80 -> 30), transfer holds 50. Total WIP stays 1,150.
    op20.readyForTransferQty = origOp20Ready - 50;
    wipTransfersStore.push({
      id: 'TEST-TRF-WP1B',
      transferNumber: 'TRF-TEST-WP1B',
      moId: 'MO-ECU-ASY-01',
      moNumber: 'MO-ECU-ASY-01',
      partId: 'PRT-FGD-ECU-BRK',
      partCode: 'SAPCO-ASY-ECU-BRK-01',
      partName: 'مجموعه براکت ضدسرقت رایانه موتور با پوشش رنگ کاتافورز ED',
      fromOperationId: op20.id,
      fromStepNumber: op20.stepNumber,
      fromStepName: op20.stepName,
      fromLocation: op20.warehouseLocation,
      toOperationId: op30.id,
      toStepNumber: op30.stepNumber,
      toStepName: op30.stepName,
      toLocation: op30.warehouseLocation,
      quantity: 50,
      status: 'PENDING_APPROVAL',
      dispatchedBy: 'اپراتور تست',
      dispatchedAt: new Date().toISOString(),
    });

    const pendingTrfRun = runFullMrp({ includeWip: true });
    const ecuPending = pendingTrfRun.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
    assert.equal(ecuPending.coveredByWip, 1150, 'During PENDING_APPROVAL transfer of 50 PCS, physical WIP must remain 1,150 PCS');

    // Accept the transfer at OP30: status -> APPROVED, OP30 waitingInputQty increases by 50 (90 -> 140)
    wipTransfersStore[wipTransfersStore.length - 1]!.status = 'APPROVED';
    op30.waitingInputQty = origOp30Waiting + 50;

    const acceptedTrfRun = runFullMrp({ includeWip: true });
    const ecuAccepted = acceptedTrfRun.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
    assert.equal(ecuAccepted.coveredByWip, 1150, 'After transfer is ACCEPTED into OP30, physical WIP must remain 1,150 PCS');

    // Restore OP20/OP30
    wipTransfersStore.pop();
    op20.readyForTransferQty = origOp20Ready;
    op30.waitingInputQty = origOp30Waiting;

    // 2.2 Completed quantity awaiting warehouse receipt:
    //     Suppose 50 units from OP30 (readyForTransferQty: 50 -> 0) move through OP40 and complete final operation:
    //     - op30.readyForTransferQty drops from 50 to 0 (so station WIP drops from 1,150 to 1,100)
    //     - op40.goodOutputQty increases from 350 to 400
    //     - mo.completedQuantity increases from 350 to 400
    //     - NO new RECEIPT_FINISHED_GOODS document has been posted to WH-FINISHED yet!
    op30.readyForTransferQty = 0;
    op40.goodOutputQty = origOp40Good + 50;
    mo.completedQuantity = origMoCompleted + 50;

    const awaitingReceiptRun = runFullMrp({ includeWip: true });
    const ecuAwaiting = awaitingReceiptRun.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
    assert.equal(ecuAwaiting.completedAwaitingReceipt, 50, '50 completed units not yet receipted into WH-FINISHED must be tracked in completedAwaitingReceipt');
    assert.equal(ecuAwaiting.coveredByFgStock, 350, 'WH-FINISHED free stock is still 350 before receipt document is posted');
    assert.equal(ecuAwaiting.coveredByWip, 1150, 'coveredByWip must equal 1,100 (station WIP) + 50 (completedAwaitingReceipt) = 1,150 (zero supply loss!)');
    assert.equal(ecuAwaiting.netRequirement, 1200, 'netRequirement must remain 1,200 when 50 units complete final operation and await warehouse receipt');

    // 2.3 Posted finished-goods receipt (AVAILABLE):
    //     Now post RECEIPT_FINISHED_GOODS for those 50 units into WH-FINISHED.
    //     - completedAwaitingReceipt must drop from 50 to 0
    //     - coveredByWip must drop from 1,150 to 1,100
    //     - coveredByFgStock must increase from 350 to 400
    //     - Total supply and netRequirement (1,200) remain identical (zero double counting!)
    INITIAL_INVENTORY_DOCUMENTS.push({
      id: 'TEST-DOC-REC-ECU-50',
      documentNumber: 'INV-TEST-REC-50',
      documentType: 'RECEIPT_FINISHED_GOODS',
      movementType: '101',
      documentStatus: 'CONFIRMED',
      postingStatus: 'POSTED',
      documentDate: '2026-03-30',
      createdAt: '2026-03-30T10:00:00Z',
      updatedAt: '2026-03-30T10:00:00Z',
      createdByUid: 'usr-test',
      createdByName: 'اپراتور انبار محصول',
      ownership: 'COMPANY_OWNED',
      referenceType: 'MANUFACTURING_ORDER',
      referenceNumber: 'MO-ECU-ASY-01',
      warehouseId: 'WH-FINISHED',
      warehouseName: 'انبار محصول نهایی آماده ارسال',
      targetWarehouseId: 'WH-FINISHED',
      targetWarehouseName: 'انبار محصول نهایی آماده ارسال',
      totalQuantity: 50,
      totalWeightKg: 62.5,
      lines: [
        {
          id: 'TEST-LINE-REC-50',
          documentId: 'TEST-DOC-REC-ECU-50',
          lineNumber: 1,
          partId: 'PRT-FGD-ECU-BRK',
          partCode: 'SAPCO-ASY-ECU-BRK-01',
          partName: 'مجموعه براکت ضدسرقت رایانه موتور با پوشش رنگ کاتافورز ED',
          ownership: 'COMPANY_OWNED',
          unit: 'PCS',
          quantity: 50,
          quantityKg: 62.5,
          lotNumber: 'LOT-ECU-TEST-50',
          qualityStatus: 'AVAILABLE',
        },
      ],
    });

    const postedReceiptRun = runFullMrp({ includeWip: true });
    const ecuPosted = postedReceiptRun.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
    assert.equal(ecuPosted.completedAwaitingReceipt, 0, 'Once RECEIPT_FINISHED_GOODS is posted, completedAwaitingReceipt must drop to 0');
    assert.equal(ecuPosted.coveredByWip, 1100, 'coveredByWip must be 1,100 after 50 completed units are receipted to WH-FINISHED');
    assert.equal(ecuPosted.coveredByFgStock, 400, 'coveredByFgStock must increase from 350 to 400');
    assert.equal(ecuPosted.netRequirement, 1200, 'netRequirement must remain 1,200 (zero double counting between mo.completedQuantity and WH-FINISHED)');

    // 2.4 Quality-blocked or quarantined finished-goods output:
    //     If the posted RECEIPT_FINISHED_GOODS of 50 units has qualityStatus = 'QUALITY_BLOCKED' (or 'QUARANTINE'),
    //     it has left the production floor into warehouse quarantine/block:
    //     - It must NOT be counted in coveredByFgStock (remains 350 unrestricted)
    //     - It must NOT be resurrected in completedAwaitingReceipt (remains 0, because it was already receipted into WH-FINISHED as blocked/quarantine)
    //     - Net requirement increases from 1,200 to 1,250 because 50 units failed/await QC!
    INITIAL_INVENTORY_DOCUMENTS[INITIAL_INVENTORY_DOCUMENTS.length - 1].lines[0].qualityStatus = 'QUALITY_BLOCKED';
    const blockedReceiptRun = runFullMrp({ includeWip: true });
    const ecuBlocked = blockedReceiptRun.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
    assert.equal(ecuBlocked.coveredByFgStock, 350, 'QUALITY_BLOCKED receipt must NOT count as unrestricted FG stock');
    assert.equal(ecuBlocked.completedAwaitingReceipt, 0, 'QUALITY_BLOCKED receipt must NOT be resurrected as completedAwaitingReceipt');
    assert.equal(ecuBlocked.coveredByWip, 1100, 'coveredByWip must be 1,100');
    assert.equal(ecuBlocked.netRequirement, 1250, 'When 50 completed units are QUALITY_BLOCKED, netRequirement must increase to 1,250');

    INITIAL_INVENTORY_DOCUMENTS[INITIAL_INVENTORY_DOCUMENTS.length - 1].lines[0].qualityStatus = 'QUARANTINE';
    const quarantineReceiptRun = runFullMrp({ includeWip: true });
    const ecuQuarantine = quarantineReceiptRun.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
    assert.equal(ecuQuarantine.coveredByFgStock, 350, 'QUARANTINE receipt must NOT count as unrestricted FG stock');
    assert.equal(ecuQuarantine.completedAwaitingReceipt, 0, 'QUARANTINE receipt must NOT be resurrected as completedAwaitingReceipt');
    assert.equal(ecuQuarantine.netRequirement, 1250, 'When 50 completed units are in QUARANTINE, netRequirement must be 1,250');

    // Clean up test receipt doc
    INITIAL_INVENTORY_DOCUMENTS.pop();

    // 2.5 Rework, scrap, and rejected exclusion:
    //     Restore op30.readyForTransferQty = 50, mo.completedQuantity = 350, and add reworkQty = 80, scrapQty = 40, rejectedQty = 25 on OP40.
    //     None of reworkQty, scrapQty, or rejectedQty may increase coveredByWip!
    op30.readyForTransferQty = origOp30Ready;
    op40.goodOutputQty = origOp40Good;
    mo.completedQuantity = origMoCompleted;
    op40.reworkQty = 80;
    op40.scrapQty = 40;
    op40.rejectedQty = 25;
    mo.totalScrapQuantity = origMoScrap + 40;

    const reworkScrapRun = runFullMrp({ includeWip: true });
    const ecuReworkScrap = reworkScrapRun.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
    assert.equal(ecuReworkScrap.coveredByWip, 1150, 'reworkQty (80), scrapQty (40), and rejectedQty (25) must NOT be counted as usable WIP supply');
  } finally {
    mo.completedQuantity = origMoCompleted;
    mo.totalScrapQuantity = origMoScrap;
    op20.readyForTransferQty = origOp20Ready;
    op30.waitingInputQty = origOp30Waiting;
    op30.readyForTransferQty = origOp30Ready;
    op40.goodOutputQty = origOp40Good;
    op40.reworkQty = origOp40Rework;
    op40.scrapQty = origOp40Scrap;
    op40.rejectedQty = origOp40Rejected;
  }

  console.log('✓ Scope B verified: Inter-op transfers, completedAwaitingReceipt, posted FG receipts, quality-blocked/quarantined exclusions, and rework/scrap/rejected exclusions all pass.\n');
}

// ============================================================================
// 3. SCOPE C — PLANNING HORIZON AND DATE HANDLING
// ============================================================================
console.log('--- Scope C: Planning Horizon and Date Handling ---');
{
  // Use a fixed referenceDate = '2026-05-01' (Day 1 of horizon)
  // Temporarily replace customerOrdersStore with 4 deterministic lines for PRT-FGD-ECU-BRK:
  // - Yesterday: '2026-04-30' (qty 100) -> overdueDemand (included in grossDemand)
  // - Today (Day 1): '2026-05-01' (qty 200) -> futureDemand (NOT overdue, included in grossDemand)
  // - Day 30 (last included date of 30-day horizon): '2026-05-30' (qty 300) -> futureDemand (included in grossDemand), matches scope.horizonCutoffDate
  // - Day 31 (first excluded date): '2026-05-31' (qty 400) -> beyondHorizonDemand (excluded from grossDemand)
  const savedOrders = customerOrdersStore.splice(0, customerOrdersStore.length);

  customerOrdersStore.push({
    id: 'ORD-TEST-HORIZON-WP1B',
    orderNumber: 'SO-TEST-HORIZON-WP1B',
    customerName: 'مشتری تست افق زمانی',
    contractNumber: 'CNT-TEST-WP1B',
    orderDate: '2026-04-20',
    dueDate: '2026-05-31',
    priority: 1,
    status: 'OPEN',
    createdAt: '2026-04-20T08:00:00Z',
    lines: [
      {
        id: 'LINE-YESTERDAY',
        orderId: 'ORD-TEST-HORIZON-WP1B',
        partId: 'PRT-FGD-ECU-BRK',
        partCode: 'SAPCO-ASY-ECU-BRK-01',
        partName: 'مجموعه براکت ضدسرقت رایانه موتور با پوشش رنگ کاتافورز ED',
        orderedQuantity: 100,
        deliveredQuantity: 0,
        remainingQuantity: 100,
        dueDate: '2026-04-30', // Yesterday -> Overdue
      },
      {
        id: 'LINE-TODAY',
        orderId: 'ORD-TEST-HORIZON-WP1B',
        partId: 'PRT-FGD-ECU-BRK',
        partCode: 'SAPCO-ASY-ECU-BRK-01',
        partName: 'مجموعه براکت ضدسرقت رایانه موتور با پوشش رنگ کاتافورز ED',
        orderedQuantity: 200,
        deliveredQuantity: 0,
        remainingQuantity: 200,
        dueDate: '2026-05-01', // Today (Day 1 of 30) -> Future (In-Horizon)
      },
      {
        id: 'LINE-DAY-30',
        orderId: 'ORD-TEST-HORIZON-WP1B',
        partId: 'PRT-FGD-ECU-BRK',
        partCode: 'SAPCO-ASY-ECU-BRK-01',
        partName: 'مجموعه براکت ضدسرقت رایانه موتور با پوشش رنگ کاتافورز ED',
        orderedQuantity: 300,
        deliveredQuantity: 0,
        remainingQuantity: 300,
        dueDate: '2026-05-30', // Today + 29 days (Day 30 of 30) -> Last included date
      },
      {
        id: 'LINE-DAY-31',
        orderId: 'ORD-TEST-HORIZON-WP1B',
        partId: 'PRT-FGD-ECU-BRK',
        partCode: 'SAPCO-ASY-ECU-BRK-01',
        partName: 'مجموعه براکت ضدسرقت رایانه موتور با پوشش رنگ کاتافورز ED',
        orderedQuantity: 400,
        deliveredQuantity: 0,
        remainingQuantity: 400,
        dueDate: '2026-05-31', // Today + 30 days (Day 31) -> First excluded date
      },
    ],
  });

  try {
    // 3.1 Verify 30-day inclusive horizon boundaries on '2026-05-01'
    const res30 = runFullMrp({
      horizonDays: 30,
      referenceDate: '2026-05-01',
    });

    assert.equal(res30.scope.todayDate, '2026-05-01', 'scope.todayDate must be 2026-05-01');
    assert.equal(res30.scope.horizonCutoffDate, '2026-05-30', '30-day inclusive horizon starting 2026-05-01 must end on 2026-05-30');
    assert.equal(res30.scope.businessTimezone, 'Asia/Tehran', 'scope.businessTimezone must be Asia/Tehran');
    assert.equal(res30.scope.overdueOrderLinesCount, 1, 'Exactly 1 overdue line (yesterday)');
    assert.equal(res30.scope.futureOrderLinesCount, 2, 'Exactly 2 future lines in horizon (today + Day 30)');
    assert.equal(res30.scope.beyondHorizonOrderLinesCount, 1, 'Exactly 1 beyond-horizon line (Day 31)');

    const ecu = res30.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
    assert.equal(ecu.overdueDemand, 100, 'Due yesterday (100) must be classified as overdueDemand');
    assert.equal(ecu.futureDemand, 500, 'Due today (200) + due on Day 30 (300) must be classified as futureDemand (500)');
    assert.equal(ecu.grossDemand, 600, 'grossDemand must equal overdueDemand (100) + futureDemand (500) = 600');
    assert.equal(ecu.beyondHorizonDemand, 400, 'Day 31 (2026-05-31, qty 400) must be excluded from grossDemand and tracked in beyondHorizonDemand');

    // 3.2 Undefined horizon includes all open orders
    const resUnlimited = runFullMrp({
      horizonDays: undefined,
      referenceDate: '2026-05-01',
    });
    const ecuUnlimited = resUnlimited.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
    assert.equal(resUnlimited.scope.horizonCutoffDate, undefined, 'Undefined horizon must have undefined horizonCutoffDate');
    assert.equal(ecuUnlimited.overdueDemand, 100, 'Overdue demand remains 100 when horizon is undefined');
    assert.equal(ecuUnlimited.futureDemand, 900, 'Undefined horizon must include Day 1 (200) + Day 30 (300) + Day 31 (400) = 900');
    assert.equal(ecuUnlimited.grossDemand, 1000, 'Undefined horizon grossDemand must be 1,000');
    assert.equal(ecuUnlimited.beyondHorizonDemand, 0, 'Undefined horizon beyondHorizonDemand must be 0');

    // 3.3 Demand growth multiplier applied consistently across overdueDemand, futureDemand, grossDemand, and beyondHorizonDemand
    const resGrowth = runFullMrp({
      horizonDays: 30,
      demandGrowthPercent: 20, // +20% (1.2x)
      referenceDate: '2026-05-01',
    });
    const ecuGrowth = resGrowth.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
    assert.equal(ecuGrowth.overdueDemand, 120, 'overdueDemand must scale by 1.2x (100 -> 120)');
    assert.equal(ecuGrowth.futureDemand, 600, 'futureDemand must scale by 1.2x (500 -> 600)');
    assert.equal(ecuGrowth.grossDemand, 720, 'grossDemand must scale by 1.2x (600 -> 720)');
    assert.equal(ecuGrowth.beyondHorizonDemand, 480, 'beyondHorizonDemand must also scale by 1.2x (400 -> 480)');

    // 3.4 Timezone consistency across UTC, positive offset (+03:30), and negative offset (-08:00)
    //     All three timestamps represent instants during 2026-05-01 in Asia/Tehran (+03:30):
    //     - '2026-05-01T00:15:00+03:30' (= 2026-04-30T20:45:00Z — late evening UTC, but already May 1 in Tehran!)
    //     - '2026-05-01T12:00:00Z'      (= 2026-05-01T15:30:00+03:30)
    //     - '2026-05-01T05:00:00-08:00' (= 2026-05-01T13:00:00Z = 2026-05-01T16:30:00+03:30)
    const tzInstants = [
      '2026-05-01T00:15:00+03:30',
      '2026-05-01T12:00:00Z',
      '2026-05-01T05:00:00-08:00',
    ];
    for (const instant of tzInstants) {
      const dayNum = parseCalendarDayInFactoryTimezone(instant);
      assert.equal(
        calendarDayNumberToIsoDate(dayNum),
        '2026-05-01',
        `Instant ${instant} must resolve to factory calendar date 2026-05-01 in Asia/Tehran`
      );
      const runTz = runFullMrp({
        horizonDays: 30,
        referenceDate: new Date(instant),
      });
      const ecuTz = runTz.parts.find(p => p.partId === 'PRT-FGD-ECU-BRK')!;
      assert.equal(runTz.scope.todayDate, '2026-05-01', `todayDate for ${instant} must be 2026-05-01`);
      assert.equal(runTz.scope.horizonCutoffDate, '2026-05-30', `horizonCutoffDate for ${instant} must be 2026-05-30`);
      assert.equal(ecuTz.overdueDemand, 100, `overdueDemand for ${instant} must be 100`);
      assert.equal(ecuTz.futureDemand, 500, `futureDemand for ${instant} must be 500`);
      assert.equal(ecuTz.beyondHorizonDemand, 400, `beyondHorizonDemand for ${instant} must be 400`);
    }

    // 3.5 Invalid horizon values (0, negative, NaN, Infinity, non-integer) must throw an explicit validation error
    const invalidHorizons = [0, -1, -30, Number.NaN, Number.POSITIVE_INFINITY, 15.5];
    for (const badHorizon of invalidHorizons) {
      assert.throws(
        () => runFullMrp({ horizonDays: badHorizon, referenceDate: '2026-05-01' }),
        /افق زمانی/,
        `Invalid horizonDays (${String(badHorizon)}) must be rejected with a validation error`
      );
    }
  } finally {
    customerOrdersStore.splice(0, customerOrdersStore.length, ...savedOrders);
  }

  console.log('✓ Scope C verified: Yesterday/Today/Day-30/Day-31 boundaries, undefined horizon, invalid horizon rejection, Asia/Tehran timezone consistency, and growth scaling all pass.\n');
}

// ============================================================================
// 4. ADDITIONAL REGRESSION CHECKS FROM WP-MRP-1 (Reservations & QC Hold Dedup)
// ============================================================================
console.log('--- Additional WP-MRP-1 Regression Checks (Reservation Isolation & QC Hold Dedup) ---');
{
  const origLength = activeReservationsStore.length;
  activeReservationsStore.push({
    id: 'TEST-RES-OTHER-PART',
    reservationNumber: 'RES-TEST-999',
    partId: 'PRT-OTHER-999',
    partCode: 'RAW-OTHER-COIL-99',
    partName: 'ورق غیرمرتبط تست',
    warehouseId: 'WH-RAW',
    warehouseName: 'انبار مواد اولیه',
    ownership: 'COMPANY_OWNED',
    quantity: 500,
    quantityKg: 500,
    unit: 'KG',
    reservedFor: 'MO-ECU-ASY-01',
    createdAt: '2026-03-25',
    validUntil: '2026-04-25',
    status: 'ACTIVE',
  });

  try {
    const check = checkMoMaterialAvailability('MO-ECU-ASY-01')!;
    const nutLine = check.lines.find(l => l.materialCode === 'FST-NUT-WELD-M6')!;
    assert.equal(nutLine.reservedForThisMo, 0, 'FST-NUT-WELD-M6 must have 0 reserved quantity (not polluted by other part reservation)');
  } finally {
    activeReservationsStore.length = origLength;
  }

  // Test QC Hold deduplication against document-backed QUARANTINE entry
  const baselineRun = runFullMrp();
  const rawRowBefore = baselineRun.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
  serverQcHoldStore['TEST-QC-DUP-HOLD'] = {
    key: 'TEST-QC-DUP-HOLD',
    isHeld: true,
    heldQty: 950,
    heldWeightKg: 950,
    reasonFa: 'تست عدم کسر مضاعف قرنطینه دارای سند رسمی',
    updatedAt: new Date().toISOString(),
    partId: 'PRT-RAW-ECU-COIL',
    partCode: 'RM-COIL-DC01A-2.0-1140',
    warehouseId: 'WH-RAW',
    backedByDocumentNumber: 'INV-1405-0005', // Already backed by document -> must not be deducted twice!
  };
  try {
    const afterDupRun = runFullMrp();
    const rawRowAfter = afterDupRun.materials.find(m => m.materialCode === 'RM-COIL-DC01A-2.0-1140')!;
    assert.equal(rawRowAfter.onHandConsignment, rawRowBefore.onHandConsignment, 'Document-backed QC hold must not be deducted a second time');
    assert.equal(rawRowAfter.onHandQuarantined, rawRowBefore.onHandQuarantined, 'Document-backed QC hold must not double-count onHandQuarantined');
  } finally {
    delete serverQcHoldStore['TEST-QC-DUP-HOLD'];
  }

  console.log('✓ Additional WP-MRP-1 regressions verified.\n');
}

console.log('=== ALL WP-MRP-1 & WP-MRP-1B VERIFICATION TESTS PASSED SUCCESSFULLY ===');
