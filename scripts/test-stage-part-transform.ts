import assert from 'node:assert/strict';
import {
  __setProductionWipPrismaForTests,
  applyTransformationRatio,
  computePartMovementWeightKg,
  createManufacturingOrderDb,
  postWipProductionDb,
} from '../src/server/services/productionWipService';

interface StockRow {
  id: string;
  partId: string;
  warehouseId: string;
  locationId: string | null;
  materialLotId: string | null;
  physicalCoilId: string | null;
  ownership: string;
  contractId: string | null;
  contractNumber: string | null;
  qualityStatus: string;
  quantityOnHand: number;
  quantityReserved: number;
  quantityAvailable: number;
  weightKgOnHand: number;
  weightKgReserved: number;
  weightKgAvailable: number;
  lastTransactionAt: Date | null;
}

function createInMemoryWipPrisma() {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  const units = [
    { id: 'U-PCS', code: 'PCS', name: 'عدد', active: true },
    { id: 'U-KG', code: 'KG', name: 'کیلوگرم', active: true },
    { id: 'U-TON', code: 'TON', name: 'تن', active: true },
  ];

  const parts = [
    {
      id: 'PART-BASE',
      partNumber: 'FG-BASE-01',
      name: 'قطعه اصلی سفارش',
      category: 'FINISHED_GOOD',
      unitId: 'U-PCS',
      unit: units[0],
      weightNetKg: 1.5,
      weightGrossKg: 1.8,
      active: true,
    },
    {
      id: 'PART-STRIP',
      partNumber: 'WIP-STRIP-01',
      name: 'نوار ورق برش‌خورده',
      category: 'SEMI_FINISHED',
      unitId: 'U-PCS',
      unit: units[0],
      weightNetKg: 4.0,
      weightGrossKg: 4.4,
      active: true,
    },
    {
      id: 'PART-BLANK',
      partNumber: 'WIP-BLANK-01',
      name: 'بلنک پرس‌شده',
      category: 'SEMI_FINISHED',
      unitId: 'U-PCS',
      unit: units[0],
      weightNetKg: 0.9,
      weightGrossKg: 1.0,
      active: true,
    },
    {
      id: 'PART-SUB',
      partNumber: 'WIP-SUB-01',
      name: 'قطعه نیمه‌ساخته جفتی',
      category: 'SEMI_FINISHED',
      unitId: 'U-PCS',
      unit: units[0],
      weightNetKg: 0.75,
      weightGrossKg: 0.85,
      active: true,
    },
    {
      id: 'PART-ASSY',
      partNumber: 'FG-ASSY-01',
      name: 'مجموعه مونتاژی نهایی',
      category: 'FINISHED_GOOD',
      unitId: 'U-PCS',
      unit: units[0],
      weightNetKg: 1.5,
      weightGrossKg: 1.6,
      active: true,
    },
  ];

  const warehouses = [
    { id: 'WH-WIP', code: 'WH-WIP', name: 'انبار پای کار تولید', type: 'PRODUCTION_WIP', active: true },
    { id: 'WH-FG', code: 'WH-FG', name: 'انبار محصول نهایی', type: 'FINISHED_GOODS', active: true },
    { id: 'WH-SCRAP', code: 'WH-SCRAP', name: 'انبار ضایعات', type: 'SCRAP', active: true },
  ];

  const locations = [
    { id: 'LOC-ST1', warehouseId: 'WH-WIP', code: 'WIP-ST1', name: 'ایستگاه ۱', active: true, warehouse: warehouses[0] },
    { id: 'LOC-ST2', warehouseId: 'WH-WIP', code: 'WIP-ST2', name: 'ایستگاه ۲', active: true, warehouse: warehouses[0] },
    { id: 'LOC-FG', warehouseId: 'WH-FG', code: 'FG-MAIN', name: 'اصلی محصول', active: true, warehouse: warehouses[1] },
    { id: 'LOC-SCRAP', warehouseId: 'WH-SCRAP', code: 'SCRAP-MAIN', name: 'ضایعات', active: true, warehouse: warehouses[2] },
  ];

  const opMaster = [
    { id: 'OPM-10', code: 'OP-BLANK', name: 'بلنک‌زنی', processType: 'BLANKING', active: true },
    { id: 'OPM-20', code: 'OP-FORM', name: 'فرم‌دهی', processType: 'FORMING', active: true },
  ];

  const shifts = [{ id: 'SH-1', code: 'SH-A', name: 'شیفت صبح', active: true }];
  const users = [{ id: 'USR-1', fullName: 'اپراتور تست', email: 'op@test.local', role: 'OPERATOR', active: true }];
  const machines = [{ id: 'MCH-1', code: 'PR-250', name: 'پرس ۲۵۰ تن', status: 'ACTIVE', active: true, capabilities: [] as any[] }];

  const routes: any[] = [
    {
      id: 'RT-TRANSFORM',
      partId: 'PART-BASE',
      version: 'V1.0',
      status: 'ACTIVE',
      isDefault: true,
      notes: null,
      operations: [
        {
          id: 'RTO-10',
          routeId: 'RT-TRANSFORM',
          operationId: 'OPM-10',
          operation: opMaster[0],
          stepNumber: 10,
          stepCode: 'OP10',
          stepName: 'برش نوار به بلنک',
          machineId: 'MCH-1',
          dieId: null,
          inputPartId: 'PART-STRIP',
          outputPartId: 'PART-BLANK',
          transformationRatio: 4,
          setupTimeMin: 10,
          standardCycleTimeSec: 5,
          scrapNormPercent: 2,
          transferBatchQty: 20,
          bufferLocationId: 'LOC-ST1',
          warehouseLocation: locations[0],
        },
        {
          id: 'RTO-20',
          routeId: 'RT-TRANSFORM',
          operationId: 'OPM-20',
          operation: opMaster[1],
          stepNumber: 20,
          stepCode: 'OP20',
          stepName: 'فرم‌دهی نهایی',
          machineId: 'MCH-1',
          dieId: null,
          inputPartId: null,
          outputPartId: null,
          transformationRatio: null,
          setupTimeMin: 15,
          standardCycleTimeSec: 8,
          scrapNormPercent: 1,
          transferBatchQty: 20,
          bufferLocationId: 'LOC-ST2',
          warehouseLocation: locations[1],
        },
      ],
    },
  ];

  const mos: any[] = [];
  const prodOps: any[] = [];
  const stockBalances: StockRow[] = [];
  const invTx: any[] = [];
  const reports: any[] = [];
  const transfers: any[] = [];
  const activities: any[] = [];
  const scraps: any[] = [];
  const audits: any[] = [];

  const getPart = (id: string) => parts.find(p => p.id === id) || null;
  const getLoc = (id: string | null | undefined) => locations.find(l => l.id === id) || null;

  const hydrateOp = (op: any) => ({
    ...op,
    operation: opMaster.find(o => o.id === op.operationId) || opMaster[0],
    machine: machines.find(m => m.id === op.machineId) || null,
    die: null,
    inputPart: op.inputPartId ? getPart(op.inputPartId) : null,
    outputPart: op.outputPartId ? getPart(op.outputPartId) : null,
    currentLocation: getLoc(op.locationId || op.currentLocationId),
  });

  const hydrateMo = (mo: any) => ({
    ...mo,
    part: getPart(mo.partId),
    route: routes.find(r => r.id === mo.routeId) || null,
    operations: prodOps
      .filter(op => op.manufacturingOrderId === mo.id)
      .sort((a, b) => a.stepNumber - b.stepNumber)
      .map(hydrateOp),
  });

  const matchesWhere = (row: any, where: any): boolean => {
    if (!where) return true;
    for (const [k, v] of Object.entries(where)) {
      if (v === undefined) continue;
      if (k === 'OR' && Array.isArray(v)) {
        if (!v.some(sub => matchesWhere(row, sub))) return false;
        continue;
      }
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        const cond = v as Record<string, any>;
        if ('in' in cond && Array.isArray(cond.in)) {
          if (!cond.in.includes(row[k])) return false;
          continue;
        }
        if ('notIn' in cond && Array.isArray(cond.notIn)) {
          if (cond.notIn.includes(row[k])) return false;
          continue;
        }
        if ('not' in cond) {
          if (row[k] === cond.not) return false;
          continue;
        }
        if ('gt' in cond) {
          if (!(Number(row[k]) > Number(cond.gt))) return false;
          continue;
        }
        if ('gte' in cond) {
          if (!(Number(row[k]) >= Number(cond.gte))) return false;
          continue;
        }
        if ('lt' in cond) {
          if (!(Number(row[k]) < Number(cond.lt))) return false;
          continue;
        }
        if ('lte' in cond) {
          if (!(Number(row[k]) <= Number(cond.lte))) return false;
          continue;
        }
      }
      if ((row[k] ?? null) !== (v ?? null)) return false;
    }
    return true;
  };

  const applyData = (row: any, data: any) => {
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        if ('increment' in (v as any)) {
          row[k] = Number(row[k] || 0) + Number((v as any).increment);
          continue;
        }
        if ('decrement' in (v as any)) {
          row[k] = Number(row[k] || 0) - Number((v as any).decrement);
          continue;
        }
      }
      row[k] = v;
    }
  };

  const db: any = {
    state: { mos, prodOps, stockBalances, invTx, reports, transfers, activities, scraps, audits },
    $transaction: async (fn: any) => fn(db),
    part: {
      findUnique: async ({ where }: any) => {
        const p = parts.find(x => (where.id ? x.id === where.id : x.partNumber === where.partNumber));
        return p ? { ...p } : null;
      },
      findFirst: async ({ where }: any) => parts.find(x => matchesWhere(x, where)) || null,
    },
    unitOfMeasure: {
      findUnique: async ({ where }: any) => units.find(u => u.id === where.id) || null,
      findFirst: async ({ where }: any) => units.find(u => matchesWhere(u, where)) || units[0],
    },
    partRoute: {
      findUnique: async ({ where }: any) => {
        const r = routes.find(x => x.id === where.id);
        return r ? { ...r, operations: [...r.operations] } : null;
      },
      findFirst: async ({ where }: any) => {
        const r = routes.find(x => (where.partId ? x.partId === where.partId : true));
        return r ? { ...r, operations: [...r.operations] } : null;
      },
    },
    warehouse: {
      findFirst: async ({ where }: any) => {
        const w = warehouses.find(x =>
          (!where?.type || x.type === where.type) &&
          (!where?.code || x.code === where.code) &&
          (where?.active == null || x.active === where.active),
        );
        if (!w) return null;
        return { ...w, locations: locations.filter(l => l.warehouseId === w.id) };
      },
      findMany: async ({ where }: any) =>
        warehouses
          .filter(x => (!where?.type || x.type === where.type) && (where?.active == null || x.active === where.active))
          .map(w => ({ ...w, locations: locations.filter(l => l.warehouseId === w.id) })),
      create: async ({ data }: any) => {
        const w = { id: nextId('WH'), ...data };
        warehouses.push(w);
        return { ...w, locations: [] };
      },
      update: async ({ where, data }: any) => {
        const w = warehouses.find(x => x.id === where.id);
        if (w) applyData(w, data);
        return w;
      },
    },
    warehouseLocation: {
      findUnique: async ({ where }: any) => getLoc(where.id),
      findFirst: async ({ where }: any) => locations.find(l => matchesWhere(l, where)) || null,
      findMany: async ({ where }: any) => locations.filter(l => matchesWhere(l, where)),
      create: async ({ data }: any) => {
        const wh = warehouses.find(w => w.id === data.warehouseId) || warehouses[0];
        const l = { id: nextId('LOC'), ...data, warehouse: wh };
        locations.push(l);
        return l;
      },
    },
    shift: {
      findUnique: async ({ where }: any) => shifts.find(s => s.id === where.id || s.code === where.code) || null,
      findFirst: async () => shifts[0],
    },
    user: {
      findUnique: async ({ where }: any) => users.find(u => u.id === where.id) || null,
      findFirst: async () => users[0],
    },
    machine: {
      findUnique: async ({ where }: any) => machines.find(m => m.id === where.id || m.code === where.code) || null,
      findMany: async () => machines,
    },
    machineCapability: {
      count: async () => 0,
      findMany: async () => [],
    },
    machineDieCompatibility: {
      count: async () => 0,
      findMany: async () => [],
    },
    manufacturingOrder: {
      findUnique: async ({ where }: any) => {
        const mo = mos.find(m => (where.id ? m.id === where.id : m.moNumber === where.moNumber));
        return mo ? hydrateMo(mo) : null;
      },
      findFirst: async ({ where }: any) => {
        const mo = mos.find(m => matchesWhere(m, where));
        return mo ? hydrateMo(mo) : null;
      },
      create: async ({ data }: any) => {
        const { operations, ...rest } = data;
        const mo = {
          id: rest.id || nextId('MO'),
          ...rest,
          version: rest.version ?? 1,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        mos.push(mo);
        if (operations?.create && Array.isArray(operations.create)) {
          for (const opData of operations.create) {
            prodOps.push({
              id: opData.id || nextId('POP'),
              manufacturingOrderId: mo.id,
              inputQuantity: 0,
              waitingInputQty: 0,
              outputGoodQty: 0,
              scrapQty: 0,
              reworkQty: 0,
              rejectedQty: 0,
              status: 'PENDING',
              version: 1,
              ...opData,
            });
          }
        }
        return hydrateMo(mo);
      },
      update: async ({ where, data }: any) => {
        const mo = mos.find(m => m.id === where.id);
        if (!mo) throw new Error('MO not found');
        applyData(mo, data);
        return hydrateMo(mo);
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const mo of mos) {
          if (matchesWhere(mo, where)) {
            applyData(mo, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    productionOperation: {
      findUnique: async ({ where }: any) => {
        const op = prodOps.find(o => o.id === where.id);
        return op ? hydrateOp(op) : null;
      },
      findMany: async ({ where }: any) => prodOps.filter(o => matchesWhere(o, where)).map(hydrateOp),
      update: async ({ where, data }: any) => {
        const op = prodOps.find(o => o.id === where.id);
        if (!op) throw new Error('OP not found');
        applyData(op, data);
        return hydrateOp(op);
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const op of prodOps) {
          if (matchesWhere(op, where)) {
            applyData(op, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    stockBalance: {
      findFirst: async ({ where }: any) => stockBalances.find(s => matchesWhere(s, where)) || null,
      findMany: async ({ where }: any) => stockBalances.filter(s => matchesWhere(s, where)),
      create: async ({ data }: any) => {
        const row: StockRow = {
          id: nextId('BAL'),
          materialLotId: null,
          physicalCoilId: null,
          contractId: null,
          contractNumber: null,
          locationId: null,
          lastTransactionAt: null,
          ...data,
          quantityOnHand: Number(data.quantityOnHand || 0),
          quantityReserved: Number(data.quantityReserved || 0),
          quantityAvailable: Number(data.quantityAvailable ?? data.quantityOnHand ?? 0),
          weightKgOnHand: Number(data.weightKgOnHand || 0),
          weightKgReserved: Number(data.weightKgReserved || 0),
          weightKgAvailable: Number(data.weightKgAvailable ?? data.weightKgOnHand ?? 0),
        };
        stockBalances.push(row);
        return { ...row };
      },
      update: async ({ where, data }: any) => {
        const row = stockBalances.find(s => s.id === where.id);
        if (!row) throw new Error('StockBalance not found');
        applyData(row, data);
        return { ...row };
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const row of stockBalances) {
          if (matchesWhere(row, where)) {
            applyData(row, data);
            count += 1;
          }
        }
        return { count };
      },
    },
    inventoryTransaction: {
      create: async ({ data }: any) => {
        const row = { id: nextId('TRX'), ...data };
        invTx.push(row);
        return row;
      },
      findMany: async ({ where }: any) => invTx.filter(t => matchesWhere(t, where)),
    },
    productionReport: {
      findUnique: async ({ where }: any) =>
        reports.find(r => (where.id ? r.id === where.id : r.wipIdempotencyKey === where.wipIdempotencyKey)) || null,
      create: async ({ data }: any) => {
        const row = { id: nextId('RPT'), ...data };
        reports.push(row);
        return row;
      },
      count: async () => reports.length,
    },
    productionTransfer: {
      create: async ({ data }: any) => {
        const row = { id: nextId('TRF'), ...data };
        transfers.push(row);
        return row;
      },
      count: async ({ where }: any = {}) => transfers.filter(t => matchesWhere(t, where)).length,
      findMany: async ({ where }: any = {}) => transfers.filter(t => matchesWhere(t, where)),
    },
    productionActivityLog: {
      create: async ({ data }: any) => {
        const row = { id: nextId('ACT'), ...data };
        activities.push(row);
        return row;
      },
      findMany: async ({ where }: any = {}) => activities.filter(a => matchesWhere(a, where)),
    },
    productionScrap: {
      create: async ({ data }: any) => {
        const row = { id: nextId('SCR'), ...data };
        scraps.push(row);
        return row;
      },
      count: async () => scraps.length,
    },
    auditLog: {
      findFirst: async ({ where }: any) => audits.find(a => matchesWhere(a, where)) || null,
      create: async ({ data }: any) => {
        const row = { id: nextId('AUD'), ...data };
        audits.push(row);
        return row;
      },
    },
    inventoryReservation: { findMany: async () => [] },
    coilIssueReturnRecord: { findFirst: async () => null, findMany: async () => [] },
    physicalCoil: { findUnique: async () => null, findMany: async () => [] },
    productionPlanLine: { findUnique: async () => null, updateMany: async () => ({ count: 0 }) },
    die: { findUnique: async () => null, findFirst: async () => null, update: async () => null },
    bom: { findUnique: async () => null, findFirst: async () => null, findMany: async () => [] },
    wipManufacturingOrderLink: { findUnique: async () => null, create: async ({ data }: any) => ({ id: nextId('MLK'), ...data }) },
    wipOperationLink: { findUnique: async () => null, create: async ({ data }: any) => ({ id: nextId('OLK'), ...data }) },
  };

  return db;
}

async function run() {
  console.log('--- Testing Stage Input/Output Part Transformation ---');

  // Test 1: Pure helpers
  assert.equal(applyTransformationRatio(10, 4), 40, '1 strip -> 4 blanks');
  assert.equal(applyTransformationRatio(20, 0.5), 10, '2 sub-parts -> 1 assembly');
  assert.equal(applyTransformationRatio(0.3, 3), 0.9, 'Exact BigInt math avoids float drift');
  assert.equal(applyTransformationRatio(1.234567, 2), 2.469134, '6-decimal precision preserved');

  assert.equal(computePartMovementWeightKg({ unit: { code: 'KG' }, weightNetKg: 99 }, 12.5), 12.5);
  assert.equal(computePartMovementWeightKg({ unit: { code: 'TON' }, weightNetKg: 99 }, 1.25), 1250);
  assert.equal(computePartMovementWeightKg({ unit: { code: 'PCS' }, weightNetKg: 0.9, weightGrossKg: 1.0 }, 40), 36);
  assert.equal(computePartMovementWeightKg({ unit: { code: 'PCS' }, weightNetKg: 0.9, weightGrossKg: 1.0 }, 40, true), 40);
  console.log('✅ Test 1 passed: pure transformation ratio & unit-aware weight helpers');

  // Test 2: Backward compatibility (null transformation fields)
  const dbCompat = createInMemoryWipPrisma();
  __setProductionWipPrismaForTests(dbCompat);
  dbCompat.state.mos.push({
    id: 'MO-COMPAT',
    moNumber: 'MO-2026-C1',
    partId: 'PART-BASE',
    routeId: null,
    plannedQty: 100,
    initialInputQty: 100,
    goodQty: 0,
    scrapQty: 0,
    status: 'IN_PROGRESS',
    version: 1,
  });
  dbCompat.state.prodOps.push({
    id: 'POP-COMPAT-10',
    manufacturingOrderId: 'MO-COMPAT',
    operationId: 'OPM-10',
    stepNumber: 10,
    stepCode: 'OP10',
    stepName: 'مرحله ۱۰ عادی',
    machineId: 'MCH-1',
    locationId: 'LOC-ST1',
    warehouseLocationCode: 'WIP-ST1',
    inputPartId: null,
    outputPartId: null,
    transformationRatio: null,
    inputQuantity: 100,
    waitingInputQty: 100,
    outputGoodQty: 0,
    scrapQty: 0,
    reworkQty: 0,
    rejectedQty: 0,
    scrapNormPercent: 2,
    status: 'READY',
    version: 1,
  });
  dbCompat.state.prodOps.push({
    id: 'POP-COMPAT-20',
    manufacturingOrderId: 'MO-COMPAT',
    operationId: 'OPM-20',
    stepNumber: 20,
    stepCode: 'OP20',
    stepName: 'مرحله ۲۰ عادی',
    machineId: 'MCH-1',
    locationId: 'LOC-ST2',
    warehouseLocationCode: 'WIP-ST2',
    inputPartId: null,
    outputPartId: null,
    transformationRatio: null,
    inputQuantity: 0,
    waitingInputQty: 0,
    outputGoodQty: 0,
    scrapQty: 0,
    reworkQty: 0,
    rejectedQty: 0,
    scrapNormPercent: 2,
    status: 'PENDING',
    version: 1,
  });
  dbCompat.state.stockBalances.push({
    id: 'BAL-C1',
    partId: 'PART-BASE',
    warehouseId: 'WH-WIP',
    locationId: 'LOC-ST1',
    materialLotId: null,
    physicalCoilId: null,
    ownership: 'COMPANY_OWNED',
    contractId: null,
    contractNumber: null,
    qualityStatus: 'AVAILABLE',
    quantityOnHand: 100,
    quantityReserved: 0,
    quantityAvailable: 100,
    weightKgOnHand: 150,
    weightKgReserved: 0,
    weightKgAvailable: 150,
    lastTransactionAt: null,
  });
  dbCompat.state.invTx.push({
    id: 'TRX-INIT-C1',
    transactionNumber: 'INIT-C1',
    partId: 'PART-BASE',
    warehouseId: 'WH-WIP',
    locationId: 'LOC-ST1',
    transactionType: 'INBOUND',
    quantity: 100,
    quantitySigned: 100,
    unitId: 'U-PCS',
    weightKg: 150,
    weightKgSigned: 150,
    ownership: 'COMPANY_OWNED',
    qualityStatus: 'AVAILABLE',
    postingStatus: 'POSTED',
    manufacturingOrderId: 'MO-COMPAT',
  });

  await postWipProductionDb({
    moId: 'MO-COMPAT',
    operationId: 'POP-COMPAT-10',
    idempotencyKey: 'TEST-COMPAT-KEY-0001',
    machineId: 'MCH-1',
    shiftId: 'SH-1',
    operatorUserId: 'USR-1',
    goodQty: 25,
    scrapQty: 0,
  });

  const compatOut = dbCompat.state.invTx.find((t: any) => t.transactionType === 'OUTBOUND');
  const compatIn = dbCompat.state.invTx.find((t: any) => t.transactionType === 'INBOUND' && t.id !== 'TRX-INIT-C1');
  assert.equal(compatOut.partId, 'PART-BASE');
  assert.equal(Number(compatOut.quantity), 25);
  assert.equal(compatIn.partId, 'PART-BASE');
  assert.equal(Number(compatIn.quantity), 25);
  assert.equal(dbCompat.state.prodOps.find((o: any) => o.id === 'POP-COMPAT-20').waitingInputQty, 25);
  console.log('✅ Test 2 passed: null fields preserve exact backward-compatible MO.partId behavior');

  // Test 3: Expansion 1 strip -> 4 blanks on SAME location (must NOT skip OUTBOUND/INBOUND!)
  const dbExp = createInMemoryWipPrisma();
  __setProductionWipPrismaForTests(dbExp);
  dbExp.state.mos.push({
    id: 'MO-EXP',
    moNumber: 'MO-2026-E1',
    partId: 'PART-BASE',
    routeId: null,
    plannedQty: 50,
    initialInputQty: 50,
    goodQty: 0,
    scrapQty: 0,
    status: 'IN_PROGRESS',
    version: 1,
  });
  dbExp.state.prodOps.push({
    id: 'POP-EXP-10',
    manufacturingOrderId: 'MO-EXP',
    operationId: 'OPM-10',
    stepNumber: 10,
    stepCode: 'OP10',
    stepName: 'برش نوار به بلنک',
    machineId: 'MCH-1',
    locationId: 'LOC-ST1',
    warehouseLocationCode: 'WIP-ST1',
    inputPartId: 'PART-STRIP',
    outputPartId: 'PART-BLANK',
    transformationRatio: 4,
    inputQuantity: 50,
    waitingInputQty: 50,
    outputGoodQty: 0,
    scrapQty: 0,
    reworkQty: 0,
    rejectedQty: 0,
    scrapNormPercent: 2,
    status: 'READY',
    version: 1,
  });
  dbExp.state.prodOps.push({
    id: 'POP-EXP-20',
    manufacturingOrderId: 'MO-EXP',
    operationId: 'OPM-20',
    stepNumber: 20,
    stepCode: 'OP20',
    stepName: 'فرم‌دهی در همان ایستگاه',
    machineId: 'MCH-1',
    // SAME location as op 10 to verify isSameLocationGoodTransfer bypass!
    locationId: 'LOC-ST1',
    warehouseLocationCode: 'WIP-ST1',
    inputPartId: 'PART-BLANK',
    outputPartId: null,
    transformationRatio: null,
    inputQuantity: 0,
    waitingInputQty: 0,
    outputGoodQty: 0,
    scrapQty: 0,
    reworkQty: 0,
    rejectedQty: 0,
    scrapNormPercent: 2,
    status: 'PENDING',
    version: 1,
  });
  dbExp.state.stockBalances.push({
    id: 'BAL-STRIP',
    partId: 'PART-STRIP',
    warehouseId: 'WH-WIP',
    locationId: 'LOC-ST1',
    materialLotId: null,
    physicalCoilId: null,
    ownership: 'COMPANY_OWNED',
    contractId: null,
    contractNumber: null,
    qualityStatus: 'AVAILABLE',
    quantityOnHand: 50,
    quantityReserved: 0,
    quantityAvailable: 50,
    weightKgOnHand: 200,
    weightKgReserved: 0,
    weightKgAvailable: 200,
    lastTransactionAt: null,
  });
  dbExp.state.invTx.push({
    id: 'TRX-INIT-E1',
    transactionNumber: 'INIT-E1',
    partId: 'PART-STRIP',
    warehouseId: 'WH-WIP',
    locationId: 'LOC-ST1',
    transactionType: 'INBOUND',
    quantity: 50,
    quantitySigned: 50,
    unitId: 'U-PCS',
    weightKg: 200,
    weightKgSigned: 200,
    ownership: 'COMPANY_OWNED',
    qualityStatus: 'AVAILABLE',
    postingStatus: 'POSTED',
    manufacturingOrderId: 'MO-EXP',
  });

  await postWipProductionDb({
    moId: 'MO-EXP',
    operationId: 'POP-EXP-10',
    idempotencyKey: 'TEST-EXP-KEY-00001',
    machineId: 'MCH-1',
    shiftId: 'SH-1',
    operatorUserId: 'USR-1',
    goodQty: 10,
    scrapQty: 0,
  });

  const expOut = dbExp.state.invTx.find((t: any) => t.transactionType === 'OUTBOUND');
  const expIn = dbExp.state.invTx.find((t: any) => t.transactionType === 'INBOUND' && t.id !== 'TRX-INIT-E1');
  assert.ok(expOut, 'OUTBOUND must NOT be skipped when part identity changes at same location');
  assert.ok(expIn, 'INBOUND must NOT be skipped when part identity changes at same location');
  assert.equal(expOut.partId, 'PART-STRIP');
  assert.equal(Number(expOut.quantity), 10);
  assert.equal(Number(expOut.weightKg), 40); // 10 * 4.0kg
  assert.equal(expIn.partId, 'PART-BLANK');
  assert.equal(Number(expIn.quantity), 40); // 10 * 4
  assert.equal(Number(expIn.weightKg), 36); // 40 * 0.9kg
  assert.equal(dbExp.state.prodOps.find((o: any) => o.id === 'POP-EXP-20').waitingInputQty, 40);
  assert.equal(dbExp.state.transfers[0].partId, 'PART-BLANK');
  assert.equal(Number(dbExp.state.transfers[0].quantity), 40);
  assert.match(dbExp.state.transfers[0].notes, /تبدیل هویت قطعه/);
  console.log('✅ Test 3 passed: 1 strip -> 4 blanks transformation bypasses same-location shortcut with exact identities & weights');

  // Test 4: Consolidation 2 sub-parts -> 1 assembly (ratio = 0.5)
  const dbCons = createInMemoryWipPrisma();
  __setProductionWipPrismaForTests(dbCons);
  dbCons.state.mos.push({
    id: 'MO-CONS',
    moNumber: 'MO-2026-K1',
    partId: 'PART-ASSY',
    routeId: null,
    plannedQty: 40,
    initialInputQty: 40,
    goodQty: 0,
    scrapQty: 0,
    status: 'IN_PROGRESS',
    version: 1,
  });
  dbCons.state.prodOps.push({
    id: 'POP-CONS-10',
    manufacturingOrderId: 'MO-CONS',
    operationId: 'OPM-20',
    stepNumber: 10,
    stepCode: 'OP10',
    stepName: 'مونتاژ جفتی',
    machineId: 'MCH-1',
    locationId: 'LOC-ST1',
    warehouseLocationCode: 'WIP-ST1',
    inputPartId: 'PART-SUB',
    outputPartId: 'PART-ASSY',
    transformationRatio: 0.5,
    inputQuantity: 40,
    waitingInputQty: 40,
    outputGoodQty: 0,
    scrapQty: 0,
    reworkQty: 0,
    rejectedQty: 0,
    scrapNormPercent: 2,
    status: 'READY',
    version: 1,
  });
  dbCons.state.stockBalances.push({
    id: 'BAL-SUB',
    partId: 'PART-SUB',
    warehouseId: 'WH-WIP',
    locationId: 'LOC-ST1',
    materialLotId: null,
    physicalCoilId: null,
    ownership: 'COMPANY_OWNED',
    contractId: null,
    contractNumber: null,
    qualityStatus: 'AVAILABLE',
    quantityOnHand: 40,
    quantityReserved: 0,
    quantityAvailable: 40,
    weightKgOnHand: 30,
    weightKgReserved: 0,
    weightKgAvailable: 30,
    lastTransactionAt: null,
  });
  dbCons.state.invTx.push({
    id: 'TRX-INIT-K1',
    transactionNumber: 'INIT-K1',
    partId: 'PART-SUB',
    warehouseId: 'WH-WIP',
    locationId: 'LOC-ST1',
    transactionType: 'INBOUND',
    quantity: 40,
    quantitySigned: 40,
    unitId: 'U-PCS',
    weightKg: 30,
    weightKgSigned: 30,
    ownership: 'COMPANY_OWNED',
    qualityStatus: 'AVAILABLE',
    postingStatus: 'POSTED',
    manufacturingOrderId: 'MO-CONS',
  });

  await postWipProductionDb({
    moId: 'MO-CONS',
    operationId: 'POP-CONS-10',
    idempotencyKey: 'TEST-CONS-KEY-0001',
    machineId: 'MCH-1',
    shiftId: 'SH-1',
    operatorUserId: 'USR-1',
    goodQty: 20,
    scrapQty: 0,
  });

  const consOut = dbCons.state.invTx.find((t: any) => t.transactionType === 'OUTBOUND');
  const consIn = dbCons.state.invTx.find((t: any) => t.transactionType === 'INBOUND' && t.id !== 'TRX-INIT-K1');
  assert.equal(consOut.partId, 'PART-SUB');
  assert.equal(Number(consOut.quantity), 20);
  assert.equal(consIn.partId, 'PART-ASSY');
  assert.equal(Number(consIn.quantity), 10); // 20 * 0.5
  console.log('✅ Test 4 passed: consolidation (2 sub-parts -> 1 assembly, ratio 0.5) deducts 20 and credits 10');

  // Test 5: Route-to-MO creation propagation
  const dbProp = createInMemoryWipPrisma();
  __setProductionWipPrismaForTests(dbProp);
  const created = await createManufacturingOrderDb({
    partId: 'PART-BASE',
    routingId: 'RT-TRANSFORM',
    targetQuantity: 30,
    createdByUserId: 'USR-1',
  });
  const createdOp10 = dbProp.state.prodOps.find((o: any) => o.stepNumber === 10);
  const createdOp20 = dbProp.state.prodOps.find((o: any) => o.stepNumber === 20);
  assert.ok(created && createdOp10 && createdOp20);
  assert.equal(createdOp10.inputPartId, 'PART-STRIP');
  assert.equal(createdOp10.outputPartId, 'PART-BLANK');
  assert.equal(Number(createdOp10.transformationRatio), 4);
  assert.equal(createdOp20.inputPartId, null);
  assert.equal(createdOp20.outputPartId, null);
  assert.equal(createdOp20.transformationRatio, null);
  console.log('✅ Test 5 passed: createManufacturingOrderDb propagates transformation fields from RouteOperation');

  __setProductionWipPrismaForTests(null);
  console.log('ALL STAGE PART TRANSFORMATION TESTS PASSED');
}

run().catch(err => {
  __setProductionWipPrismaForTests(null);
  console.error('❌ Test failed:', err);
  process.exit(1);
});
