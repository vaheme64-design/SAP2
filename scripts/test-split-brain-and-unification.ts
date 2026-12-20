import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  __setShopFloorPrismaForTests,
  createFirstArticleInspection,
  listFirstArticleInspections,
  createDowntimeEvent,
  listDowntimeEvents,
  incrementDieStrokesFromProduction,
  recordDiePmService,
  getDiePmStatuses,
} from '../src/server/services/shopFloorKioskService';
import {
  __setFactoryOpsPrismaForTests,
  createSubcontractOrder,
  listSubcontractOrders,
  recordSubcontractReturn,
  createUsableOffcut,
  consumeOrUpdateOffcut,
  listUsableOffcuts,
  createShiftHandover,
  acknowledgeShiftHandover,
  createQualityNcr,
  listQualityNcrs,
  applyNcrDisposition,
} from '../src/server/services/factoryOperationsControlService';
import {
  __setMaintenancePrismaForTests,
  createMaintenanceSparePart,
  consumeMaintenanceSparePart,
  createMaintenanceRequest,
  createPmPlan,
  completePmPlan,
  computeTpmMetrics,
} from '../src/server/services/maintenanceService';
import {
  __setCuttingProgramPrismaForTests,
  upsertCuttingProgramInDb,
  listCuttingProgramsFromDb,
  deleteCuttingProgramInDb,
  upsertPartCuttingSpecInDb,
  listPartCuttingSpecsFromDb,
  deletePartCuttingSpecInDb,
} from '../src/server/services/cuttingProgramService';
import {
  __setOperationalStatePrismaForTests,
  appendEntityRevision,
  listEntityRevisions,
  upsertScheduleOverrides,
  listScheduleOverrides,
  saveProductStructuresToDb,
  listProductStructuresFromDb,
} from '../src/server/services/operationalStateService';
import { MrpService, __setMrpServicePrismaForTests } from '../src/server/services/MrpService';
import { WipService, __setWipServicePrismaForTests } from '../src/server/services/WipService';
import {
  CapacityPlanningService,
  __setCapacityPlanningPrismaForTests,
} from '../src/server/services/CapacityPlanningService';
import { sanitizeCsvValue } from '../src/utils/csvExport';
import { escapeCsvCell } from '../src/utils/tableViewPrefs';
import { createMaintenanceRouter } from '../src/server/routes/maintenanceRoutes';
import { createShopFloorRouter } from '../src/server/routes/shopFloorRoutes';
import { createFactoryOpsRouter } from '../src/server/routes/factoryOpsRoutes';
import { createCuttingProgramRouter } from '../src/server/routes/cuttingProgramRoutes';

function createInMemoryMockPrisma() {
  const faiRows: any[] = [];
  const downtimeRows: any[] = [];
  const diePmLogRows: any[] = [];
  const dieRows: any[] = [
    {
      id: 'DIE-TEST-1',
      code: 'D-206-DRAW',
      name: 'قالب کشش ۲۰۶',
      status: 'ACTIVE',
      currentStrokes: 1000,
      maxStrokes: 100000,
      pmIntervalStrokes: 50000,
      lastPmStrokes: 0,
      lastPmDate: null,
    },
  ];
  const subcontractRows: any[] = [];
  const subcontractReturnRows: any[] = [];
  const offcutRows: any[] = [];
  const handoverRows: any[] = [];
  const invDocs: any[] = [];
  const invTxns: any[] = [];
  const auditLogs: any[] = [];
  const maintReqRows: any[] = [];
  const pmPlanRows: any[] = [];
  const sparePartRows: any[] = [];
  const cuttingProgRows: any[] = [];
  const cuttingSpecRows: any[] = [];
  const revisionRows: any[] = [];
  const scheduleOverrideRows: any[] = [];
  const productStructureRows: any[] = [];
  const ncrRows: any[] = [];

  const mock: any = {
    _state: {
      faiRows,
      downtimeRows,
      diePmLogRows,
      dieRows,
      subcontractRows,
      subcontractReturnRows,
      offcutRows,
      handoverRows,
      invDocs,
      invTxns,
      auditLogs,
      maintReqRows,
      pmPlanRows,
      sparePartRows,
      cuttingProgRows,
      cuttingSpecRows,
      revisionRows,
      scheduleOverrideRows,
      productStructureRows,
    },
    $transaction: async (fn: any) => fn(mock),
    part: {
      findFirst: async () => ({ id: 'PART-1', partNumber: 'P-206-BRK', name: 'براکت ۲۰۶' }),
      findUnique: async ({ where }: any) => (where.id === 'PART-1' ? { id: 'PART-1' } : null),
      findMany: async () => [{ id: 'PART-1' }],
    },
    warehouse: {
      findFirst: async () => ({ id: 'WH-1', code: 'WH-WIP', name: 'انبار نیمه‌ساخته' }),
    },
    unit: {
      findFirst: async () => ({ id: 'UNIT-PCS', code: 'PCS' }),
    },
    user: {
      findFirst: async () => ({ id: 'USR-1', fullName: 'اپراتور تست' }),
    },
    inventoryDocument: {
      create: async ({ data }: any) => {
        const doc = { id: `DOC-${invDocs.length + 1}`, ...data };
        invDocs.push(doc);
        return doc;
      },
    },
    inventoryTransaction: {
      create: async ({ data }: any) => {
        const tx = { id: `TXN-${invTxns.length + 1}`, ...data };
        invTxns.push(tx);
        return tx;
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        const row = { id: `AUD-${auditLogs.length + 1}`, ...data };
        auditLogs.push(row);
        return row;
      },
    },
    firstArticleInspection: {
      findMany: async ({ where }: any = {}) =>
        faiRows.filter(
          r =>
            (!where?.moNumber || r.moNumber === where.moNumber) &&
            (!where?.manufacturingOrderId || r.manufacturingOrderId === where.manufacturingOrderId) &&
            (!where?.productionOperationId || r.productionOperationId === where.productionOperationId),
        ),
      create: async ({ data }: any) => {
        const row = { id: `FAI-${faiRows.length + 1}`, inspectedAt: new Date(), ...data };
        faiRows.unshift(row);
        return row;
      },
    },
    machineDowntimeEvent: {
      findMany: async () => [...downtimeRows],
      create: async ({ data }: any) => {
        const row = { id: `DT-${downtimeRows.length + 1}`, createdAt: new Date(), ...data };
        downtimeRows.unshift(row);
        return row;
      },
    },
    die: {
      findMany: async () => dieRows.map(d => ({ ...d })),
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        return (
          dieRows.find(d =>
            ors.some((c: any) => (c.id && d.id === c.id) || (c.code && d.code === c.code)),
          ) || null
        );
      },
      update: async ({ where, data }: any) => {
        const idx = dieRows.findIndex(d => d.id === where.id);
        if (idx < 0) throw new Error('Die not found');
        const next: any = { ...dieRows[idx] };
        for (const [k, v] of Object.entries(data || {})) {
          if (v && typeof v === 'object' && 'increment' in (v as any)) {
            next[k] = Number(next[k] || 0) + Number((v as any).increment || 0);
          } else {
            next[k] = v;
          }
        }
        dieRows[idx] = next;
        return dieRows[idx];
      },
    },
    diePmServiceLog: {
      findMany: async () => [...diePmLogRows],
      create: async ({ data }: any) => {
        const row = { id: `DIEPM-${diePmLogRows.length + 1}`, serviceDate: new Date(), ...data };
        diePmLogRows.unshift(row);
        return row;
      },
    },
    subcontractOrder: {
      findMany: async () =>
        subcontractRows.map(o => ({
          ...o,
          returns: subcontractReturnRows.filter(r => r.subcontractOrderId === o.id),
        })),
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        const found = subcontractRows.find(o =>
          ors.some((c: any) => (c.id && o.id === c.id) || (c.dispatchNumber && o.dispatchNumber === c.dispatchNumber)),
        );
        if (!found) return null;
        return { ...found, returns: subcontractReturnRows.filter(r => r.subcontractOrderId === found.id) };
      },
      create: async ({ data }: any) => {
        const row = { id: `SUB-${subcontractRows.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data, returns: [] };
        subcontractRows.unshift(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = subcontractRows.findIndex(o => o.id === where.id);
        subcontractRows[idx] = { ...subcontractRows[idx], ...data, updatedAt: new Date() };
        return {
          ...subcontractRows[idx],
          returns: subcontractReturnRows.filter(r => r.subcontractOrderId === subcontractRows[idx].id),
        };
      },
    },
    subcontractReturnReceipt: {
      create: async ({ data }: any) => {
        const row = { id: `SUBRET-${subcontractReturnRows.length + 1}`, receivedAt: new Date(), ...data };
        subcontractReturnRows.push(row);
        return row;
      },
    },
    usableOffcut: {
      findMany: async () => [...offcutRows],
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        return (
          offcutRows.find(o =>
            ors.some((c: any) => (c.id && o.id === c.id) || (c.offcutCode && o.offcutCode === c.offcutCode)),
          ) || null
        );
      },
      create: async ({ data }: any) => {
        const row = { id: `OFF-${offcutRows.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data };
        offcutRows.unshift(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = offcutRows.findIndex(o => o.id === where.id);
        offcutRows[idx] = { ...offcutRows[idx], ...data, updatedAt: new Date() };
        return offcutRows[idx];
      },
    },
    shiftHandoverLog: {
      findMany: async () => [...handoverRows],
      findUnique: async ({ where }: any) => handoverRows.find(h => h.id === where.id) || null,
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        return handoverRows.find(h => ors.some((c: any) => (c.id && h.id === c.id) || (c.handoverCode && h.handoverCode === c.handoverCode))) || null;
      },
      create: async ({ data }: any) => {
        const row = { id: `HND-${handoverRows.length + 1}`, createdAt: new Date(), ...data };
        handoverRows.unshift(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = handoverRows.findIndex(h => h.id === where.id);
        handoverRows[idx] = { ...handoverRows[idx], ...data };
        return handoverRows[idx];
      },
    },
    qualityNonconformance: {
      findMany: async () => [...ncrRows],
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        return ncrRows.find(n => ors.some((c: any) => (c.id && n.id === c.id) || (c.ncrNumber && n.ncrNumber === c.ncrNumber))) || null;
      },
      create: async ({ data }: any) => {
        const row = { id: `NCR-${ncrRows.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data };
        ncrRows.unshift(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = ncrRows.findIndex(n => n.id === where.id);
        ncrRows[idx] = { ...ncrRows[idx], ...data, updatedAt: new Date() };
        return ncrRows[idx];
      },
    },
    maintenanceRequest: {
      findMany: async () => [...maintReqRows],
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        return (
          maintReqRows.find(r =>
            ors.some((c: any) => (c.id && r.id === c.id) || (c.requestCode && r.requestCode === c.requestCode)),
          ) || null
        );
      },
      create: async ({ data }: any) => {
        const row = { id: `MR-${maintReqRows.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data };
        maintReqRows.unshift(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = maintReqRows.findIndex(r => r.id === where.id);
        maintReqRows[idx] = { ...maintReqRows[idx], ...data, updatedAt: new Date() };
        return maintReqRows[idx];
      },
    },
    preventiveMaintenancePlan: {
      findMany: async () => [...pmPlanRows],
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        return (
          pmPlanRows.find(p =>
            ors.some((c: any) => (c.id && p.id === c.id) || (c.planCode && p.planCode === c.planCode)),
          ) || null
        );
      },
      create: async ({ data }: any) => {
        const row = { id: `PM-${pmPlanRows.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data };
        pmPlanRows.unshift(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = pmPlanRows.findIndex(p => p.id === where.id);
        pmPlanRows[idx] = { ...pmPlanRows[idx], ...data, updatedAt: new Date() };
        return pmPlanRows[idx];
      },
    },
    maintenanceSparePart: {
      findMany: async () => [...sparePartRows],
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        return (
          sparePartRows.find(s =>
            ors.some((c: any) => (c.id && s.id === c.id) || (c.code && s.code === c.code) || (c.sku && s.sku === c.sku)),
          ) || null
        );
      },
      create: async ({ data }: any) => {
        const row = { id: `SP-${sparePartRows.length + 1}`, createdAt: new Date(), updatedAt: new Date(), ...data };
        sparePartRows.unshift(row);
        return row;
      },
      update: async ({ where, data }: any) => {
        const idx = sparePartRows.findIndex(s => s.id === where.id);
        const next: any = { ...sparePartRows[idx], updatedAt: new Date() };
        for (const [k, v] of Object.entries(data || {})) {
          if (v && typeof v === 'object' && 'decrement' in (v as any)) {
            next[k] = Number(next[k] || 0) - Number((v as any).decrement || 0);
          } else if (v && typeof v === 'object' && 'increment' in (v as any)) {
            next[k] = Number(next[k] || 0) + Number((v as any).increment || 0);
          } else {
            next[k] = v;
          }
        }
        sparePartRows[idx] = next;
        return sparePartRows[idx];
      },
    },
    productionReport: {
      findMany: async () => [
        { goodQuantity: 900, scrapQuantity: 100, runTimeMinutes: 420, downtimeMinutes: 60 },
      ],
    },
    cuttingProgram: {
      findMany: async () => [...cuttingProgRows],
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        return (
          cuttingProgRows.find(p =>
            ors.some((c: any) => (c.id && p.id === c.id) || (c.programNumber && p.programNumber === c.programNumber)),
          ) || null
        );
      },
      create: async ({ data }: any) => {
        const rows = (data.rows?.create || []).map((r: any, idx: number) => ({ id: `CR-${idx + 1}`, ...r }));
        const prog = { id: `CP-${cuttingProgRows.length + 1}`, ...data, rows, createdAt: new Date(), updatedAt: new Date() };
        cuttingProgRows.unshift(prog);
        return prog;
      },
      update: async ({ where, data }: any) => {
        const idx = cuttingProgRows.findIndex(p => p.id === where.id);
        const rows = (data.rows?.create || []).map((r: any, i: number) => ({ id: `CR-U-${i + 1}`, ...r }));
        cuttingProgRows[idx] = { ...cuttingProgRows[idx], ...data, rows, updatedAt: new Date() };
        return cuttingProgRows[idx];
      },
      delete: async ({ where }: any) => {
        const idx = cuttingProgRows.findIndex(p => p.id === where.id);
        if (idx >= 0) cuttingProgRows.splice(idx, 1);
      },
    },
    cuttingProgramRow: {
      deleteMany: async () => ({ count: 0 }),
    },
    partCuttingSpec: {
      findMany: async () => [...cuttingSpecRows],
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        return (
          cuttingSpecRows.find(s =>
            ors.some(
              (c: any) =>
                (c.id && s.id === c.id) ||
                (c.partId && s.partId === c.partId) ||
                (c.partNumber && s.partNumber === c.partNumber),
            ),
          ) || null
        );
      },
      upsert: async ({ where, update, create }: any) => {
        const idx = cuttingSpecRows.findIndex(s => s.partNumber === where.partNumber);
        if (idx >= 0) {
          cuttingSpecRows[idx] = { ...cuttingSpecRows[idx], ...update, updatedAt: new Date() };
          return cuttingSpecRows[idx];
        }
        const row = { id: `CS-${cuttingSpecRows.length + 1}`, ...create, updatedAt: new Date() };
        cuttingSpecRows.push(row);
        return row;
      },
      delete: async ({ where }: any) => {
        const idx = cuttingSpecRows.findIndex(s => s.id === where.id);
        if (idx >= 0) cuttingSpecRows.splice(idx, 1);
      },
    },
    entityRevisionLog: {
      findMany: async ({ where }: any) =>
        revisionRows.filter(
          r => r.entityType === where.entityType && (!where.entityId || r.entityId === where.entityId),
        ),
      count: async ({ where }: any) =>
        revisionRows.filter(r => r.entityType === where.entityType && r.entityId === where.entityId).length,
      create: async ({ data }: any) => {
        const row = { id: `EREV-${revisionRows.length + 1}`, createdAt: new Date(), ...data };
        revisionRows.unshift(row);
        return row;
      },
    },
    operationScheduleOverride: {
      findMany: async () => [...scheduleOverrideRows],
      upsert: async ({ where, update, create }: any) => {
        const key = where.moNumber_operationKey;
        const idx = scheduleOverrideRows.findIndex(
          r => r.moNumber === key.moNumber && r.operationKey === key.operationKey,
        );
        if (idx >= 0) {
          scheduleOverrideRows[idx] = { ...scheduleOverrideRows[idx], ...update };
          return scheduleOverrideRows[idx];
        }
        const row = { id: `OV-${scheduleOverrideRows.length + 1}`, ...create };
        scheduleOverrideRows.push(row);
        return row;
      },
    },
    productStructureRecord: {
      findMany: async () => [...productStructureRows],
      upsert: async ({ where, update, create }: any) => {
        const idx = productStructureRows.findIndex(r => r.code === where.code);
        if (idx >= 0) {
          productStructureRows[idx] = { ...productStructureRows[idx], ...update, updatedAt: new Date() };
          return productStructureRows[idx];
        }
        const row = { id: `PS-${productStructureRows.length + 1}`, ...create, updatedAt: new Date() };
        productStructureRows.push(row);
        return row;
      },
    },
  };

  return mock;
}

async function runTests() {
  console.log('Running Split-Brain Elimination & Unified Model Verification Suite...');
  const prisma = createInMemoryMockPrisma();

  // 1. Shop Floor Kiosk Service (PostgreSQL CRUD, zero disk JSON)
  __setShopFloorPrismaForTests(prisma);
  const fai = await createFirstArticleInspection({
    moId: 'MO-100',
    moNumber: 'MO-1404-100',
    operationId: 'OP-10',
    stepNumber: 10,
    stepName: 'کشش اول',
    partId: 'PART-1',
    partCode: 'P-206-BRK',
    partName: 'براکت ۲۰۶',
    shiftId: 'SHIFT-M',
    shiftName: 'شیفت صبح',
    inspectorName: 'بازرس تست',
    status: 'APPROVED',
    checklist: { dimensionsOk: true, surfaceOk: true, punchingOk: true, thicknessOk: true },
  });
  assert.ok(fai.id);
  const fais = await listFirstArticleInspections({ moId: 'MO-100' });
  assert.equal(fais.length, 1);

  const dt = await createDowntimeEvent({
    moId: 'MO-100',
    machineName: 'پرس ۴۰۰ تن',
    shiftId: 'SHIFT-M',
    shiftName: 'شیفت صبح',
    operatorName: 'اپراتور ۱',
    reasonCode: 'DIE_CHANGEOVER',
    durationMinutes: 25,
    startedAt: new Date(Date.now() - 25 * 60_000).toISOString(),
    endedAt: new Date().toISOString(),
  });
  assert.equal(dt.durationMinutes, 25);
  assert.equal((await listDowntimeEvents()).length, 1);

  await incrementDieStrokesFromProduction({ dieId: 'DIE-TEST-1', strokesDelta: 2500, diesStoreRef: [] });
  const dieStatusBeforePm = await getDiePmStatuses([]);
  assert.equal(dieStatusBeforePm.dies[0].currentStrokes, 3500);
  await recordDiePmService({ dieId: 'DIE-TEST-1', serviceType: 'SHARPENING', performedBy: 'قالب‌ساز', diesStoreRef: [] });
  const dieStatusAfterPm = await getDiePmStatuses([]);
  assert.equal(dieStatusAfterPm.dies[0].strokesSinceLastPm, 0);
  assert.equal(
    fs.existsSync(path.resolve(process.cwd(), 'data', 'shopfloor-kiosk-state.json')),
    false,
    'shopfloor-kiosk-state.json must NOT be created',
  );
  console.log('✓ 1. shopFloorKioskService PostgreSQL CRUD + zero disk JSON passed');

  // 2. Factory Ops Control Service (Subcontracting + Real InventoryDocument + Official NCR Delegation + Offcut + Handover)
  __setFactoryOpsPrismaForTests(prisma);
  const sub = await createSubcontractOrder({
    vendorName: 'آبکاری پارس',
    processType: 'ZINC_PLATING',
    partId: 'PART-1',
    partCode: 'P-206-BRK',
    partName: 'براکت ۲۰۶',
    sentQty: 500,
    expectedReturnDate: '2026-12-30',
    createdBy: 'انباردار',
  });
  assert.equal(sub.sentQty, 500);
  assert.ok(sub.dispatchInventoryDocNumber, 'Subcontract dispatch must create a real InventoryDocument');
  assert.equal(prisma._state.invDocs.length, 1);
  assert.equal(prisma._state.invTxns.length, 1);

  const subAfterRet = await recordSubcontractReturn(sub.id, {
    receivedGoodQty: 480,
    vendorScrapQty: 15,
    reworkQty: 0,
    missingQty: 5,
    receivedBy: 'بازرس ورودی',
  });
  assert.equal(subAfterRet.status, 'DISCREPANCY');
  assert.equal(prisma._state.invDocs.length, 3, 'Return receipt + scrap discrepancy InventoryDocuments created');
  assert.equal((await listSubcontractOrders()).orders.length, 1);

  // Offcut lifecycle
  const offcut = await createUsableOffcut({
    materialGrade: 'DC04',
    thicknessMm: 1.2,
    widthMm: 180,
    lengthMm: 1200,
    weightKg: 85,
    createdBy: 'برشکار',
  });
  const afterOffcut = await consumeOrUpdateOffcut(offcut.id, { action: 'CONSUME', consumeWeightKg: 35 });
  assert.equal(afterOffcut.remainingWeightKg, 50);
  assert.equal((await listUsableOffcuts([])).offcuts.length, 1);

  // Shift handover
  const handover = await createShiftHandover({
    fromShift: 'شیفت صبح',
    toShift: 'شیفت عصر',
    outgoingSupervisor: 'سرپرست صبح',
    generalNotes: 'خط پرس ۴۰۰ تن آماده تولید است',
  });
  const acked = await acknowledgeShiftHandover(handover.id, 'سرپرست عصر');
  assert.equal(acked.incomingSupervisor, 'سرپرست عصر');

  // Official NCR delegation (routes through qualityManagementService, zero duplicate NCR store)
  const ncr = await createQualityNcr({
    sourceType: 'PRODUCTION_LINE',
    severity: 'MAJOR',
    defectCode: 'BURR_EXCESSIVE',
    partId: 'PART-1',
    partCode: 'P-206-BRK',
    partName: 'براکت ۲۰۶',
    quarantinedQty: 40,
    reportedBy: 'بازرس کیفی',
  });
  assert.ok(ncr.ncrNumber);
  const ncrList = await listQualityNcrs();
  assert.ok(ncrList.ncrs.some(n => n.id === ncr.id || n.ncrNumber === ncr.ncrNumber));
  const ncrAfterDisp = await applyNcrDisposition(ncr.id, {
    action: 'RELEASE_TO_STOCK',
    quantity: 40,
    decidedBy: 'کمیته QC',
  });
  assert.equal(ncrAfterDisp.status, 'CLOSED');
  assert.equal(
    fs.existsSync(path.resolve(process.cwd(), 'data', 'factory-operations-control.json')),
    false,
    'factory-operations-control.json must NOT be created',
  );
  console.log('✓ 2. factoryOperationsControlService PostgreSQL + InventoryDocument + Official NCR delegation passed');

  // 3. Maintenance Service (Real Spare Part Stock Deduction + Computed TPM Metrics without hardcoded 78.4)
  __setMaintenancePrismaForTests(prisma);
  const spare = await createMaintenanceSparePart({
    code: 'SEAL-TEST-01',
    name: 'کیت پکینگ تست',
    currentStock: 5,
    minStockAlert: 2,
    unit: 'دست',
    unitPrice: 10_000_000,
  });
  assert.equal(spare.currentStock, 5);

  const consumed = await consumeMaintenanceSparePart(spare.id, {
    quantity: 2,
    consumedBy: 'تکنسین هیدرولیک',
  });
  assert.equal(consumed.currentStock, 3);

  await assert.rejects(
    () => consumeMaintenanceSparePart(spare.id, { quantity: 10, consumedBy: 'تکنسین' }),
    /کافی نیست/,
    'Overdraft spare part consumption must be rejected',
  );

  await createMaintenanceRequest({
    title: 'تست نشتی هیدرولیک',
    machineCode: 'PRS-800',
    machineName: 'پرس ۸۰۰ تن',
    type: 'CORRECTIVE',
    downtimeMinutes: 60,
    sparePartsUsed: [{ partId: spare.id, partCode: spare.code, quantity: 1 }],
  });
  assert.equal(prisma._state.sparePartRows[0].currentStock, 2, 'Creating MR with sparePartsUsed deducts stock transactionally');

  const pm = await createPmPlan({
    machineCode: 'PRS-800',
    machineName: 'پرس ۸۰۰ تن',
    title: 'سرویس هفتگی پرس',
    frequency: 'WEEKLY',
  });
  await completePmPlan(pm.id, { technician: 'مهندس نت' });

  const tpm = await computeTpmMetrics();
  assert.notEqual(tpm.overallOeePercent, 78.4, 'OEE must be computed from real ProductionReports, never hardcoded 78.4');
  assert.equal(tpm.preventiveComplianceRate, 100);
  console.log('✓ 3. maintenanceService transactional spare deduction + real computed TPM metrics passed');

  // 4. Cutting Program Service (PostgreSQL CuttingProgram, CuttingProgramRow, PartCuttingSpec)
  __setCuttingProgramPrismaForTests(prisma);
  const savedProg = await upsertCuttingProgramInDb({
    cuttingNumber: '405999',
    issueDateJalali: '1404/09/15',
    issuerName: 'برنامه‌ریزی',
    status: 'ISSUED',
    totalWeightKg: 420,
    rows: [
      {
        rowNo: 1,
        partId: 'PART-1',
        partCode: 'P-206-BRK',
        partName: 'براکت ۲۰۶',
        thicknessMm: 1.5,
        coilWidthMm: 220,
        cutDimensionMm: 1200,
        sheetCount: 150,
        cutWeightKg: 420,
      },
    ],
  });
  assert.equal(savedProg.cuttingNumber, '405999');
  assert.equal((await listCuttingProgramsFromDb())?.length, 1);
  await upsertPartCuttingSpecInDb({
    partId: 'PART-1',
    partCode: 'P-206-BRK',
    partName: 'براکت ۲۰۶',
    defaultCutDimensionMm: 1200,
    piecesPerStrip: 4,
  });
  const specs = await listPartCuttingSpecsFromDb();
  assert.ok(specs && specs['PART-1']?.defaultCutDimensionMm === 1200);
  assert.equal(await deletePartCuttingSpecInDb('PART-1'), true);
  assert.equal(await deleteCuttingProgramInDb(savedProg.id), true);
  console.log('✓ 4. cuttingProgramService PostgreSQL CRUD passed');

  // 5. Operational State Service (EntityRevisionLog, OperationScheduleOverride, ProductStructureRecord)
  __setOperationalStatePrismaForTests(prisma);
  await appendEntityRevision({
    entityType: 'CUSTOMER_ORDER',
    entityId: 'ORD-1',
    summary: 'اصلاح تیراژ سفارش',
    changedBy: 'مدیر فروش',
    changes: [{ field: 'تیراژ', oldVal: '1000', newVal: '1500' }],
  });
  const revs = await listEntityRevisions('CUSTOMER_ORDER');
  assert.equal(revs['ORD-1']?.length, 1);

  await upsertScheduleOverrides({ 'MO-100::10': { day: '2026-12-22', shift: 'شیفت صبح' } }, 'برنامه‌ریز');
  const overrides = await listScheduleOverrides();
  assert.equal(overrides['MO-100::10']?.day, '2026-12-22');

  await saveProductStructuresToDb([{ id: 'PS-206', partCode: 'P-206-BRK', rootPartName: 'براکت ۲۰۶' }], 'مهندس');
  const psList = await listProductStructuresFromDb();
  assert.equal(psList?.length, 1);
  console.log('✓ 5. operationalStateService PostgreSQL CRUD passed');

  // 6. Unified Official Models in MrpService, WipService, CapacityPlanningService
  const unifiedMock: any = {
    manufacturingOrder: {
      findFirst: async () => ({
        id: 'MO-OFFICIAL-1',
        moNumber: 'MO-1404-900',
        partId: 'FG-1',
        targetQty: 100,
        completedQty: 40,
        scrapQty: 2,
        status: 'IN_PROGRESS',
        scheduledStartDate: new Date('2026-12-20T08:00:00Z'),
        scheduledEndDate: new Date('2026-12-20T16:00:00Z'),
        part: {
          id: 'FG-1',
          partNumber: 'FG-206',
          name: 'مجموعه براکت ۲۰۶',
          category: 'FINISHED_GOOD',
          unit: { code: 'PCS' },
        },
        operations: [
          {
            id: 'POP-1',
            stepNumber: 10,
            sequence: 10,
            stepCode: 'OP10',
            stepName: 'پرس کشش',
            status: 'IN_PROGRESS',
            outputGoodQty: 40,
            outputScrapQty: 2,
            startDate: new Date('2026-12-20T08:00:00Z'),
            endDate: new Date('2026-12-20T12:00:00Z'),
            standardCycleTimeSec: 12,
            plannedMachine: { id: 'M-1', code: 'PRS-400', name: 'پرس ۴۰۰ تن', hallLocation: 'سالن پرس' },
            routeOperation: { stepNumber: 10, name: 'پرس کشش', setupTimeMin: 15, standardCycleTimeSec: 12 },
          },
        ],
      }),
      findMany: async () => [
        {
          id: 'MO-OFFICIAL-1',
          moNumber: 'MO-1404-900',
          status: 'IN_PROGRESS',
          targetQty: 100,
          scheduledStartDate: new Date('2026-12-20T08:00:00Z'),
          scheduledEndDate: new Date('2026-12-20T12:00:00Z'),
          part: { partNumber: 'FG-206', name: 'مجموعه براکت ۲۰۶' },
          operations: [
            {
              id: 'POP-1',
              stepNumber: 10,
              sequence: 10,
              stepCode: 'OP10',
              stepName: 'پرس کشش',
              status: 'IN_PROGRESS',
              startDate: new Date('2026-12-20T08:00:00Z'),
              endDate: new Date('2026-12-20T12:00:00Z'),
              plannedMachineId: 'M-1',
              plannedMachine: { id: 'M-1', code: 'PRS-400', name: 'پرس ۴۰۰ تن', hallLocation: 'سالن پرس' },
            },
          ],
        },
        {
          id: 'MO-OFFICIAL-2',
          moNumber: 'MO-1404-901',
          status: 'RELEASED',
          targetQty: 120,
          scheduledStartDate: new Date('2026-12-20T10:00:00Z'),
          scheduledEndDate: new Date('2026-12-20T14:00:00Z'),
          part: { partNumber: 'FG-405', name: 'رام ۴۰۵' },
          operations: [
            {
              id: 'POP-2',
              stepNumber: 10,
              sequence: 10,
              stepCode: 'OP10',
              stepName: 'پرس کشش',
              status: 'READY',
              startDate: new Date('2026-12-20T10:00:00Z'),
              endDate: new Date('2026-12-20T14:00:00Z'),
              plannedMachineId: 'M-1',
              plannedMachine: { id: 'M-1', code: 'PRS-400', name: 'پرس ۴۰۰ تن', hallLocation: 'سالن پرس' },
            },
          ],
        },
      ],
    },
    bom: {
      findFirst: async ({ where }: any) => {
        if (where.assemblyPartId !== 'FG-1') return null;
        return {
          id: 'BOM-OFFICIAL-1',
          assemblyPartId: 'FG-1',
          isActive: true,
          items: [
            {
              componentPartId: 'RM-1',
              quantityPerAssembly: 1.5,
              scrapAllowancePercent: 10,
              componentPart: {
                id: 'RM-1',
                partNumber: 'RM-DC04-1.2',
                name: 'ورق DC04 ضخامت ۱.۲',
                category: 'RAW_MATERIAL',
                unit: { code: 'KG' },
              },
            },
          ],
        };
      },
    },
    productionReport: {
      findMany: async () => [],
    },
  };

  __setMrpServicePrismaForTests(unifiedMock);
  const mrpResult = await MrpService.calculateMaterialRequirements('MO-OFFICIAL-1');
  assert.equal(mrpResult.success, true);
  assert.equal(mrpResult.workOrder.orderNumber, 'MO-1404-900');
  assert.equal(mrpResult.requirements.length, 1);
  assert.equal(mrpResult.requirements[0].itemCode, 'RM-DC04-1.2');
  assert.equal(mrpResult.requirements[0].grossRequirement, 150); // 100 * 1.5
  assert.equal(mrpResult.requirements[0].effectiveGrossRequirement, 165); // 150 * 1.10

  __setWipServicePrismaForTests(unifiedMock);
  const wipResult = await WipService.getWorkOrderMaterialFlow('MO-OFFICIAL-1');
  assert.equal(wipResult.success, true);
  assert.equal(wipResult.operationsFlow.length, 1);
  assert.equal(wipResult.operationsFlow[0].currentOpGoodQuantity, 40);

  __setCapacityPlanningPrismaForTests(unifiedMock);
  const capResult = await CapacityPlanningService.detectMachineOverlaps(new Date('2026-12-20T00:00:00Z'));
  assert.equal(capResult.success, true);
  assert.equal(capResult.overlapsCount, 1, 'Overlapping operations on PRS-400 must be detected');
  console.log('✓ 6. Unified official models (MrpService, WipService, CapacityPlanningService) passed');

  // 7. CSV Formula Injection Protection
  assert.equal(sanitizeCsvValue('=CMD()'), "'=CMD()");
  assert.equal(sanitizeCsvValue('+1+1'), "'+1+1");
  assert.equal(sanitizeCsvValue('-2+3'), "'-2+3");
  assert.equal(sanitizeCsvValue('@SUM(1,2)'), "'@SUM(1,2)");
  assert.equal(sanitizeCsvValue('\t=1+1'), "'\t=1+1");
  assert.equal(sanitizeCsvValue('\r=HYPERLINK("http://evil")'), "'\r=HYPERLINK(\"http://evil\")");
  assert.equal(sanitizeCsvValue('قطعه سالم ۲۰۶'), 'قطعه سالم ۲۰۶');
  assert.equal(sanitizeCsvValue(12345), '12345');
  assert.equal(escapeCsvCell('=1+1'), "'=1+1");
  assert.equal(escapeCsvCell('=SUM(A1,B1)'), "\"'=SUM(A1,B1)\"");
  console.log('✓ 7. CSV Formula Injection sanitization (csvExport & tableViewPrefs) passed');

  // 8. Modular Router Mount Path Verification
  const listRouterPaths = (r: any) =>
    (r.stack || [])
      .filter((l: any) => l.route)
      .map((l: any) => `${Object.keys(l.route.methods)[0]?.toUpperCase()} ${l.route.path}`);

  const maintRoutes = listRouterPaths(
    createMaintenanceRouter({ assertAuthorizedRole: () => true, invalidateAllApiReadCache: () => {} }),
  );
  assert.ok(maintRoutes.includes('GET /requests'));
  assert.ok(maintRoutes.includes('POST /spare-parts/:id/consume'));
  assert.ok(maintRoutes.includes('GET /tpm-metrics'));

  const sfRoutes = listRouterPaths(
    createShopFloorRouter({ getDiesStore: () => [], getProductionLogsStore: () => [], invalidateAllApiReadCache: () => {} }),
  );
  assert.ok(sfRoutes.includes('GET /first-article'));
  assert.ok(sfRoutes.includes('POST /downtime'));
  assert.ok(sfRoutes.includes('GET /die-pm-status'));

  const foRoutes = listRouterPaths(
    createFactoryOpsRouter({
      getPartsStore: () => [],
      getDiesStore: () => [],
      getManufacturingOrdersStore: () => [],
      buildQualityBridge: () => ({} as any),
      postFactoryOpsInventoryDocument: async () => 'DOC-1',
      invalidateAllApiReadCache: () => {},
    }),
  );
  assert.ok(foRoutes.includes('GET /subcontracts'));
  assert.ok(foRoutes.includes('POST /ncrs/:id/disposition'));
  assert.ok(foRoutes.includes('GET /offcuts'));
  assert.ok(foRoutes.includes('GET /morning-brief'));

  const cutRoutes = listRouterPaths(
    createCuttingProgramRouter({
      getCuttingProgramsStore: () => [],
      setCuttingProgramsStore: () => {},
      getPartCuttingSpecsStore: () => ({}),
      setPartCuttingSpecsStore: () => {},
      getPartsStore: () => [],
      getPhysicalCoilsStore: () => [],
      getManufacturingOrdersStore: () => [],
      getCuttingSequenceMeta: () => ({ lastCuttingNumber: 405191, updatedAt: '' }),
      generateNextCuttingNumber: () => '405192',
      recordCuttingSequenceNumber: () => {},
      normalizeCuttingProgramRows: () => ({ rows: [], totalWeightKg: 0 }),
      hydratePartAliasesFromSystemSetting: async () => {},
      buildLiveMoMaterialLoadsOverview: async () => [],
      resolveStoredPartAlias: () => undefined,
      invalidateAllApiReadCache: () => {},
      persistInventoryAppState: async () => {},
      handleStartProduction: async () => {},
      handleIssueWarehouse: async () => {},
    }),
  );
  assert.ok(cutRoutes.includes('GET /cutting-programs'));
  assert.ok(cutRoutes.includes('PUT /cutting-specs/:partId'));
  assert.ok(cutRoutes.includes('GET /cutting-programs/warehouse-report'));
  console.log('✓ 8. Modular routers mounted with exact preserved URL paths passed');

  // Cleanup test overrides
  __setShopFloorPrismaForTests(null);
  __setFactoryOpsPrismaForTests(null);
  __setMaintenancePrismaForTests(null);
  __setCuttingProgramPrismaForTests(null);
  __setOperationalStatePrismaForTests(null);
  __setMrpServicePrismaForTests(null);
  __setWipServicePrismaForTests(null);
  __setCapacityPlanningPrismaForTests(null);

  console.log('\nALL SPLIT-BRAIN ELIMINATION & UNIFICATION TESTS PASSED!');
}

runTests().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
