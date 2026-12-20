/**
 * Standalone verification test suite for:
 *  - PL-04: Real 6-Jalali-Month Demand Forecasting (CustomerOrderLine + FINISHED_GOOD outbound,
 *           insufficientHistory flag, zero synthetic formulas, pushForecastToMps -> DRAFT [FORECAST] ProductionPlan/Line)
 *  - PL-05: Relational SopCycle + SopCycleLine + real Shift.productiveHours * FactoryCalendarDay capacity
 *  - PL-07: Real SMED Greedy Nearest-Neighbor + 2-Opt Optimizer (beating alphabetical sorting on
 *           asymmetric changeover matrix) + applySmedOptimizedSequence atomic queue persistence
 *  - PL-06: Real Finite Scheduling operation move (rejecting incompatible MachineCapability /
 *           MachineDieCompatibility / non-working FactoryCalendarDay with HTTP 409, succeeding on
 *           compatible machine + shift and persisting ProductionOperation + MachineAssignment + AuditLog)
 *  - PL-15: Real 6-Jalali-Month Flow KPI Trends (strictly null for empty months, real values for months with data)
 *
 * Runs isolated in-memory via __setAdvancedPlanningPrismaForTests (aborts if DATABASE_URL is set).
 */

import assert from 'node:assert/strict';
import {
  __setAdvancedPlanningPrismaForTests,
  buildPastJalaliMonths,
  buildFutureJalaliMonths,
  getDemandForecastAndSop,
  pushForecastToMps,
  lockSopCycleDecision,
  solveSmedSequence2Opt,
  getCapacitySmedConwip,
  saveDieChangeoverRule,
  applySmedOptimizedSequence,
  moveFiniteScheduleOperation,
  getProcurementOtifAndFlowKpi,
  PlanningControlError,
} from '../src/server/services/advancedPlanningInventoryService';
import { computeExtendedFlowKpis } from '../src/server/services/planningControlExtensionService';

if (process.env.DATABASE_URL) {
  console.error('ABORT: Refusing to run isolated test script when DATABASE_URL is set.');
  process.exit(1);
}

interface MockState {
  parts: any[];
  warehouses: any[];
  balances: any[];
  transactions: any[];
  orders: any[];
  mos: any[];
  operations: any[];
  machines: any[];
  dies: any[];
  shifts: any[];
  calendarDays: any[];
  productionReports: any[];
  partRoutes: any[];
  plans: any[];
  sopCycles: any[];
  dieChangeoverMatrix: any[];
  machineAssignments: any[];
  auditLogs: any[];
  conwipLineConfigs: any[];
  procurementOrders: any[];
  cycleCounts: any[];
  forecastConfigs: any[];
}

function createMockPrisma(state: MockState) {
  let seqId = 1;
  const nextId = (prefix: string) => `${prefix}-${seqId++}`;

  const hydrateMo = (mo: any) => ({
    ...mo,
    part: state.parts.find((p) => p.id === mo.partId) || null,
    plan: state.plans.find((p) => p.id === mo.planId) || null,
    planLine: null,
    operations: state.operations
      .filter((op) => op.manufacturingOrderId === mo.id)
      .sort((a, b) => a.sequence - b.sequence || a.stepNumber - b.stepNumber)
      .map((op) => ({
        ...op,
        plannedMachine: state.machines.find((m) => m.id === op.plannedMachineId) || null,
        plannedDie: state.dies.find((d) => d.id === op.plannedDieId) || null,
        operation: { id: op.operationId, code: op.operationId, name: op.stepName || op.operationId, defaultSetupTimeMin: 15 },
      })),
    transactions: [],
  });

  const client: any = {
    part: {
      findMany: async () => state.parts.filter((p) => p.active !== false),
      findFirst: async ({ where }: any) => {
        const ors = where?.OR || [where];
        return (
          state.parts.find((p) =>
            ors.some(
              (cond: any) =>
                (cond.id && p.id === cond.id) ||
                (cond.partNumber && p.partNumber === cond.partNumber),
            ),
          ) || null
        );
      },
      findUnique: async ({ where }: any) => state.parts.find((p) => p.id === where.id) || null,
    },
    warehouse: {
      findMany: async () => state.warehouses,
    },
    stockBalance: {
      findMany: async () =>
        state.balances.map((b) => ({
          ...b,
          warehouse: state.warehouses.find((w) => w.id === b.warehouseId) || null,
          location: null,
        })),
    },
    inventoryTransaction: {
      findMany: async ({ where }: any = {}) =>
        state.transactions.filter((t) =>
          where?.isReversal === false ? !t.isReversal : true,
        ),
    },
    customerOrder: {
      findMany: async () =>
        state.orders.map((ord) => ({
          ...ord,
          orderLines: (ord.orderLines || []).map((l: any) => ({
            ...l,
            part: state.parts.find((p) => p.id === l.partId) || null,
            productionPlanLines: [],
          })),
        })),
    },
    manufacturingOrder: {
      findMany: async ({ where }: any = {}) => {
        const list = where?.id?.in
          ? state.mos.filter((m) => where.id.in.includes(m.id))
          : state.mos;
        return list.map(hydrateMo);
      },
      update: async ({ where, data }: any) => {
        const idx = state.mos.findIndex((m) => m.id === where.id);
        assert.ok(idx >= 0, `MO ${where.id} not found`);
        const cur = state.mos[idx];
        const nextVersion =
          data.version?.increment ? (cur.version || 1) + data.version.increment : cur.version || 1;
        state.mos[idx] = { ...cur, ...data, version: nextVersion };
        return hydrateMo(state.mos[idx]);
      },
    },
    productionOperation: {
      findUnique: async ({ where }: any) => {
        const op = state.operations.find((o) => o.id === where.id);
        if (!op) return null;
        const mo = state.mos.find((m) => m.id === op.manufacturingOrderId);
        return {
          ...op,
          manufacturingOrder: mo
            ? { ...mo, part: state.parts.find((p) => p.id === mo.partId) || null }
            : null,
          plannedMachine: state.machines.find((m) => m.id === op.plannedMachineId) || null,
          plannedDie: state.dies.find((d) => d.id === op.plannedDieId) || null,
          operation: { id: op.operationId, code: op.operationId, name: op.stepName || op.operationId, defaultSetupTimeMin: 15 },
        };
      },
      update: async ({ where, data }: any) => {
        const idx = state.operations.findIndex((o) => o.id === where.id);
        assert.ok(idx >= 0, `ProductionOperation ${where.id} not found`);
        const cur = state.operations[idx];
        const nextVersion =
          data.version?.increment ? (cur.version || 1) + data.version.increment : cur.version || 1;
        state.operations[idx] = { ...cur, ...data, version: nextVersion };
        return state.operations[idx];
      },
    },
    machine: {
      findMany: async () => state.machines.filter((m) => m.active !== false),
      findUnique: async ({ where }: any) => state.machines.find((m) => m.id === where.id) || null,
    },
    shift: {
      findMany: async () => state.shifts.filter((s) => s.active !== false),
      findUnique: async ({ where }: any) => state.shifts.find((s) => s.id === where.id) || null,
    },
    factoryCalendarDay: {
      findMany: async () => state.calendarDays,
    },
    productionReport: {
      findMany: async () => state.productionReports.filter((r) => r.postingStatus === 'POSTED'),
    },
    partRoute: {
      findMany: async () => state.partRoutes,
    },
    materialContract: { findMany: async () => [] },
    purchaseRequisition: { findMany: async () => [] },
    productionScrap: { findMany: async () => [] },
    inventoryDocumentLine: { findMany: async () => [] },
    procurementOrderRecord: { findMany: async () => state.procurementOrders },
    cycleCountEntry: { findMany: async () => state.cycleCounts },
    conwipLineConfig: { findMany: async () => state.conwipLineConfigs },
    forecastConfigRecord: {
      findUnique: async () => state.forecastConfigs[0] || null,
    },
    productionPlan: {
      findMany: async () => state.plans,
      create: async ({ data }: any) => {
        const planId = nextId('plan');
        const createdLines = (data.planLines?.create || []).map((ln: any) => ({
          id: nextId('plnline'),
          planId,
          ...ln,
          part: state.parts.find((p) => p.id === ln.partId) || null,
        }));
        const plan = {
          id: planId,
          ...data,
          createdAt: new Date(),
          planLines: createdLines,
        };
        state.plans.unshift(plan);
        return plan;
      },
    },
    sopCycle: {
      findMany: async () => state.sopCycles,
      count: async () => state.sopCycles.length,
      create: async ({ data }: any) => {
        const id = nextId('sop');
        const lines = (data.lines?.create || []).map((l: any) => ({
          id: nextId('sopln'),
          cycleId: id,
          ...l,
        }));
        const rec = {
          id,
          ...data,
          createdAt: new Date(),
          lines,
        };
        state.sopCycles.unshift(rec);
        return rec;
      },
    },
    dieChangeoverMatrix: {
      findMany: async () => state.dieChangeoverMatrix,
      upsert: async ({ where, create, update }: any) => {
        const { fromFamily, toFamily } = where.fromFamily_toFamily;
        const idx = state.dieChangeoverMatrix.findIndex(
          (r) => r.fromFamily === fromFamily && r.toFamily === toFamily,
        );
        if (idx >= 0) {
          state.dieChangeoverMatrix[idx] = { ...state.dieChangeoverMatrix[idx], ...update };
          return state.dieChangeoverMatrix[idx];
        }
        const rec = { id: nextId('chg'), ...create };
        state.dieChangeoverMatrix.push(rec);
        return rec;
      },
    },
    machineAssignment: {
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const a of state.machineAssignments) {
          if (
            a.productionOperationId === where.productionOperationId &&
            (!where.status || a.status === where.status)
          ) {
            Object.assign(a, data);
            count += 1;
          }
        }
        return { count };
      },
      create: async ({ data }: any) => {
        const rec = { id: nextId('asgn'), ...data, createdAt: new Date() };
        state.machineAssignments.push(rec);
        return rec;
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        const rec = { id: nextId('aud'), ...data, timestamp: new Date() };
        state.auditLogs.push(rec);
        return rec;
      },
    },
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(client),
  };

  return client;
}

async function runTests() {
  const now = new Date();
  const past6 = buildPastJalaliMonths(now, 6);
  const future6 = buildFutureJalaliMonths(now, 6);

  // Pick a guaranteed working day (Monday) for finite scheduling tests
  const workingDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 8, 0, 0));
  while (workingDay.getUTCDay() === 5) workingDay.setUTCDate(workingDay.getUTCDate() + 1); // avoid Friday
  const holidayDay = new Date(workingDay.getTime() + 86400_000);

  const state: MockState = {
    warehouses: [
      { id: 'wh-fg', code: 'WH-FIN', name: 'انبار محصول نهایی', type: 'FINISHED_GOODS', active: true },
    ],
    parts: [
      {
        id: 'part-fg-1',
        partNumber: 'FG-ECU-01',
        name: 'براکت ECU تارا',
        category: 'FINISHED_GOOD',
        carModel: 'TARA',
        thicknessMm: 2.0,
        active: true,
        inventoryPolicy: { stdUnitCostToman: 120_000 },
      },
      {
        id: 'part-fg-sparse',
        partNumber: 'FG-SPARSE-02',
        name: 'قطعه با سابقه ناکافی',
        category: 'FINISHED_GOOD',
        carModel: '207',
        thicknessMm: 1.5,
        active: true,
        inventoryPolicy: { stdUnitCostToman: 108_000 },
      },
      {
        id: 'part-fg-empty',
        partNumber: 'FG-NEW-03',
        name: 'قطعه جدید بدون سابقه',
        category: 'FINISHED_GOOD',
        carModel: 'DENA',
        thicknessMm: 1.2,
        active: true,
        inventoryPolicy: null,
      },
    ],
    balances: [
      { id: 'bal-1', partId: 'part-fg-1', warehouseId: 'wh-fg', quantityOnHand: 600, quantityReserved: 0, quantityAvailable: 600 },
    ],
    // Past 6 Jalali months: part-fg-1 has 4 months of real demand; part-fg-sparse has 2 months; part-fg-empty has 0
    transactions: [
      { id: 'tx-1', partId: 'part-fg-1', warehouseId: 'wh-fg', movementType: 'OUTBOUND', isReversal: false, quantity: 300, createdAt: past6[2].startUtc },
      { id: 'tx-2', partId: 'part-fg-1', warehouseId: 'wh-fg', movementType: 'OUTBOUND', isReversal: false, quantity: 420, createdAt: past6[3].startUtc },
      { id: 'tx-3', partId: 'part-fg-1', warehouseId: 'wh-fg', movementType: 'OUTBOUND', isReversal: false, quantity: 390, createdAt: past6[4].startUtc },
      { id: 'tx-4', partId: 'part-fg-1', warehouseId: 'wh-fg', movementType: 'OUTBOUND', isReversal: false, quantity: 450, createdAt: past6[5].startUtc },
      { id: 'tx-5', partId: 'part-fg-sparse', warehouseId: 'wh-fg', movementType: 'OUTBOUND', isReversal: false, quantity: 100, createdAt: past6[4].startUtc },
    ],
    orders: [
      {
        id: 'ord-1',
        orderNumber: 'ORD-1001',
        orderDate: past6[3].startUtc,
        requestedDeliveryDate: past6[3].startUtc,
        documentStatus: 'POSTED',
        orderLines: [
          { id: 'ol-1', partId: 'part-fg-1', orderedQty: 400, deliveredQty: 400, unitPrice: 200_000, requestedDate: past6[3].startUtc, status: 'DELIVERED' },
          { id: 'ol-2', partId: 'part-fg-sparse', orderedQty: 150, deliveredQty: 0, unitPrice: 180_000, requestedDate: past6[5].startUtc, status: 'LATE' },
        ],
      },
    ],
    partRoutes: [
      {
        id: 'rt-1',
        partId: 'part-fg-1',
        isDefault: true,
        operations: [{ id: 'ro-1', stepNumber: 10, setupTimeMin: 30, standardCycleTimeSec: 180 }], // 0.05h/unit + 0.5h setup
      },
    ],
    shifts: [
      { id: 'sh-morning', code: 'SH-A', name: 'شیفت صبح', startTime: '06:00', endTime: '14:00', breakDurationMin: 30, productiveHours: 7.5, active: true },
      { id: 'sh-evening', code: 'SH-B', name: 'شیفت عصر', startTime: '14:00', endTime: '22:00', breakDurationMin: 30, productiveHours: 7.5, active: true },
    ],
    calendarDays: [
      {
        id: 'cal-holiday',
        calendarDate: holidayDay,
        isWorkingDay: false,
        isHoliday: true,
        holidayName: 'تعطیل رسمی تست',
        availableShiftMultiplier: 0,
      },
    ],
    dies: [
      { id: 'die-A', code: 'DIE-A', name: 'قالب خانواده A', dieType: 'BLANKING', dieFamily: 'FAM_A', tonnageRequired: 400 },
      { id: 'die-B', code: 'DIE-B', name: 'قالب خانواده B', dieType: 'FORMING', dieFamily: 'FAM_B', tonnageRequired: 400 },
      { id: 'die-C', code: 'DIE-C', name: 'قالب خانواده C', dieType: 'PIERCING', dieFamily: 'FAM_C', tonnageRequired: 400 },
      { id: 'die-D', code: 'DIE-D', name: 'قالب خانواده D', dieType: 'TRIMMING', dieFamily: 'FAM_D', tonnageRequired: 400 },
    ],
    machines: [
      {
        id: 'm-press-1',
        code: 'PRS-600-1',
        name: 'پرس ۶۰۰ تن ۱',
        hallLocation: 'سالن پرس سنگین',
        tonnageCapacity: 600,
        status: 'ACTIVE',
        active: true,
        capabilities: [{ id: 'cap-1', operationId: 'op-stamp', maxTonnage: 600, minThicknessMm: 0.8, maxThicknessMm: 4.0 }],
        dieCompatibilities: [
          { id: 'dc-1a', dieId: 'die-A', isOptimal: true },
          { id: 'dc-1b', dieId: 'die-B', isOptimal: true },
        ],
      },
      {
        id: 'm-press-2-compat',
        code: 'PRS-600-2',
        name: 'پرس ۶۰۰ تن ۲ (سازگار)',
        hallLocation: 'سالن پرس سنگین',
        tonnageCapacity: 600,
        status: 'ACTIVE',
        active: true,
        capabilities: [{ id: 'cap-2', operationId: 'op-stamp', maxTonnage: 600, minThicknessMm: 0.8, maxThicknessMm: 4.0 }],
        dieCompatibilities: [{ id: 'dc-2a', dieId: 'die-A', isOptimal: true }],
      },
      {
        id: 'm-press-3-nocap',
        code: 'WLD-100',
        name: 'دستگاه جوش (ناسازگار عملیاتی)',
        hallLocation: 'سالن جوش',
        tonnageCapacity: 100,
        status: 'ACTIVE',
        active: true,
        capabilities: [{ id: 'cap-3', operationId: 'op-weld', maxTonnage: 100, minThicknessMm: 0.5, maxThicknessMm: 3.0 }],
        dieCompatibilities: [],
      },
      {
        id: 'm-press-4-nodie',
        code: 'PRS-250',
        name: 'پرس ۲۵۰ تن (ناسازگار قالبی)',
        hallLocation: 'سالن پرس سبک',
        tonnageCapacity: 250,
        status: 'ACTIVE',
        active: true,
        capabilities: [{ id: 'cap-4', operationId: 'op-stamp', maxTonnage: 250, minThicknessMm: 0.8, maxThicknessMm: 4.0 }],
        dieCompatibilities: [], // missing die-A compatibility!
      },
    ],
    mos: [
      { id: 'mo-1', moNumber: 'MO-001', partId: 'part-fg-1', targetQty: 1000, completedQty: 0, status: 'RELEASED', priority: 1, scheduledStartDate: future6[0].startUtc, scheduledEndDate: future6[0].endUtc, version: 1 },
      { id: 'mo-2', moNumber: 'MO-002', partId: 'part-fg-1', targetQty: 800, completedQty: 0, status: 'RELEASED', priority: 2, scheduledStartDate: future6[0].startUtc, scheduledEndDate: future6[0].endUtc, version: 1 },
      { id: 'mo-3', moNumber: 'MO-003', partId: 'part-fg-1', targetQty: 600, completedQty: 0, status: 'RELEASED', priority: 3, scheduledStartDate: future6[0].startUtc, scheduledEndDate: future6[0].endUtc, version: 1 },
      { id: 'mo-4', moNumber: 'MO-004', partId: 'part-fg-1', targetQty: 500, completedQty: 0, status: 'RELEASED', priority: 4, scheduledStartDate: future6[0].startUtc, scheduledEndDate: future6[0].endUtc, version: 1 },
      // Completed MO in past6[4] for Flow KPI Schedule Adherence verification
      {
        id: 'mo-done-1',
        moNumber: 'MO-DONE-1',
        partId: 'part-fg-1',
        targetQty: 400,
        completedQty: 400,
        status: 'COMPLETED',
        priority: 1,
        scheduledStartDate: past6[4].startUtc,
        scheduledEndDate: new Date(past6[4].startUtc.getTime() + 5 * 86400_000),
        actualEndDate: new Date(past6[4].startUtc.getTime() + 4 * 86400_000),
        version: 1,
      },
    ],
    operations: [
      { id: 'pop-1', manufacturingOrderId: 'mo-1', operationId: 'op-stamp', stepNumber: 10, sequence: 1, stepName: 'پرسکاری ۱', plannedMachineId: 'm-press-1', plannedDieId: 'die-A', plannedQty: 1000, outputGoodQty: 0, standardCycleTimeSec: 1200, status: 'PENDING', version: 1 },
      { id: 'pop-2', manufacturingOrderId: 'mo-2', operationId: 'op-stamp', stepNumber: 10, sequence: 2, stepName: 'پرسکاری ۲', plannedMachineId: 'm-press-1', plannedDieId: 'die-C', plannedQty: 800, outputGoodQty: 0, standardCycleTimeSec: 300, status: 'PENDING', version: 1 },
      { id: 'pop-3', manufacturingOrderId: 'mo-3', operationId: 'op-stamp', stepNumber: 10, sequence: 3, stepName: 'پرسکاری ۳', plannedMachineId: 'm-press-1', plannedDieId: 'die-B', plannedQty: 600, outputGoodQty: 0, standardCycleTimeSec: 300, status: 'PENDING', version: 1 },
      { id: 'pop-4', manufacturingOrderId: 'mo-4', operationId: 'op-stamp', stepNumber: 10, sequence: 4, stepName: 'پرسکاری ۴', plannedMachineId: 'm-press-1', plannedDieId: 'die-D', plannedQty: 500, outputGoodQty: 0, standardCycleTimeSec: 300, status: 'PENDING', version: 1 },
    ],
    // ProductionReports only in past6[3] and past6[5] -> other 4 months MUST be null!
    productionReports: [
      { id: 'rep-1', manufacturingOrderId: 'mo-done-1', productionOperationId: 'pop-1', machineId: 'm-press-1', shiftId: 'sh-morning', reportDate: past6[3].startUtc, goodQuantity: 95, scrapQuantity: 3, reworkQuantity: 2, rejectedQuantity: 0, postingStatus: 'POSTED' },
      { id: 'rep-2', manufacturingOrderId: 'mo-done-1', productionOperationId: 'pop-1', machineId: 'm-press-1', shiftId: 'sh-morning', reportDate: past6[5].startUtc, goodQuantity: 196, scrapQuantity: 4, reworkQuantity: 0, rejectedQuantity: 0, postingStatus: 'POSTED' },
    ],
    plans: [],
    sopCycles: [],
    // Asymmetric changeover matrix where optimal tour is D -> B -> C -> A (10+10+10 = 30 min),
    // whereas alphabetical A -> B -> C -> D costs 120+10+120 = 250 min!
    dieChangeoverMatrix: [
      { id: 'cm-1', fromFamily: 'FAM_D', toFamily: 'FAM_B', changeoverMinutes: 10, costPerMinuteToman: 50_000 },
      { id: 'cm-2', fromFamily: 'FAM_B', toFamily: 'FAM_C', changeoverMinutes: 10, costPerMinuteToman: 50_000 },
      { id: 'cm-3', fromFamily: 'FAM_C', toFamily: 'FAM_A', changeoverMinutes: 10, costPerMinuteToman: 50_000 },
      { id: 'cm-4', fromFamily: 'FAM_A', toFamily: 'FAM_B', changeoverMinutes: 120, costPerMinuteToman: 50_000 },
      { id: 'cm-5', fromFamily: 'FAM_C', toFamily: 'FAM_D', changeoverMinutes: 120, costPerMinuteToman: 50_000 },
      { id: 'cm-6', fromFamily: 'FAM_A', toFamily: 'FAM_C', changeoverMinutes: 90, costPerMinuteToman: 50_000 },
      { id: 'cm-7', fromFamily: 'FAM_B', toFamily: 'FAM_D', changeoverMinutes: 90, costPerMinuteToman: 50_000 },
      { id: 'cm-8', fromFamily: 'FAM_D', toFamily: 'FAM_A', changeoverMinutes: 90, costPerMinuteToman: 50_000 },
    ],
    machineAssignments: [],
    auditLogs: [],
    conwipLineConfigs: [],
    procurementOrders: [],
    cycleCounts: [],
    forecastConfigs: [],
  };

  __setAdvancedPlanningPrismaForTests(createMockPrisma(state));

  // =========================================================================
  // TEST 1: PL-04 Real 6-Jalali-Month Demand Forecasting + pushForecastToMps
  // =========================================================================
  const fs1 = await getDemandForecastAndSop();
  assert.equal(fs1.historyWindowMonths.length, 6, 'History window must be exactly 6 Jalali months');

  const fcFull = fs1.forecasts.find((f) => f.partId === 'part-fg-1')!;
  const fcSparse = fs1.forecasts.find((f) => f.partId === 'part-fg-sparse')!;
  const fcEmpty = fs1.forecasts.find((f) => f.partId === 'part-fg-empty')!;

  assert.equal(fcFull.observedHistoryMonths, 4, 'FG-ECU-01 must report exactly 4 real historical months');
  assert.equal(fcFull.insufficientHistory, false, 'FG-ECU-01 has >= 3 months -> sufficient history');
  assert.equal(fcFull.hasHistory, true);
  assert.equal(fcFull.nextMonthQty, 420, '3-month moving avg of [420, 390, 450] must equal 420');

  assert.equal(fcSparse.observedHistoryMonths, 2, 'FG-SPARSE-02 has 2 real months (1 outbound + 1 order)');
  assert.equal(fcSparse.insufficientHistory, true, 'FG-SPARSE-02 must set insufficientHistory=true');

  assert.equal(fcEmpty.observedHistoryMonths, 0, 'FG-NEW-03 must have 0 observed months');
  assert.equal(fcEmpty.insufficientHistory, true, 'FG-NEW-03 must set insufficientHistory=true');
  assert.equal(fcEmpty.nextMonthQty, 0, 'No fake formula for parts without history');
  assert.equal(fcEmpty.mapePct, null, 'MAPE must be null when there is no history');

  const pushed = await pushForecastToMps({
    partId: 'part-fg-1',
    partNumber: 'FG-ECU-01',
    nextMonthQty: fcFull.nextMonthQty,
    pushedBy: 'کارشناس برنامه‌ریزی',
  });
  assert.equal(pushed.status, 'DRAFT', 'pushForecastToMps must create DRAFT ProductionPlan');
  assert.equal(pushed.tag, '[FORECAST]');
  assert.equal(state.plans.length, 1, 'Real ProductionPlan must be persisted');
  assert.ok(state.plans[0].title.includes('[FORECAST]'), 'Plan title must include [FORECAST] tag');
  assert.equal(state.plans[0].planLines.length, 1, 'ProductionPlanLine must be created');
  assert.equal(state.plans[0].planLines[0].plannedQty, 420);
  assert.equal(state.plans[0].planLines[0].status, 'PLANNED');
  assert.ok(state.auditLogs.some((a) => a.action === 'FORECAST_PUSHED_TO_MPS'));
  console.log('✓ TEST 1 PASSED: PL-04 Jalali 6-month forecast, insufficientHistory & DRAFT [FORECAST] MPS push');

  // =========================================================================
  // TEST 2: PL-05 Relational SopCycle/SopCycleLine + Real Shift/Calendar Capacity
  // =========================================================================
  const firstMonthAvailBefore = fs1.sopSixMonthPlan[0].availableHours;
  assert.equal(fs1.summary.dailyShiftHoursPerMachine, 15, '2 shifts * 7.5h = 15h/day');
  assert.ok(firstMonthAvailBefore > 0, 'Available hours must derive from active machines * shifts * calendar');
  // Add an explicit holiday inside future6[0] and verify availableHours drops by exactly activeMachines * 15h
  const extraHolidayDate = new Date(future6[0].startUtc.getTime() + 2 * 86400_000);
  while (extraHolidayDate.getUTCDay() === 5) extraHolidayDate.setUTCDate(extraHolidayDate.getUTCDate() + 1);
  state.calendarDays.push({
    id: 'cal-future-holiday',
    calendarDate: extraHolidayDate,
    isWorkingDay: false,
    isHoliday: true,
    holidayName: 'تعطیل آزمون S&OP',
    availableShiftMultiplier: 0,
  });
  const fs2 = await getDemandForecastAndSop();
  const expectedDrop = 4 * 15; // 4 active machines * 15h/day
  assert.equal(
    Math.round(firstMonthAvailBefore - fs2.sopSixMonthPlan[0].availableHours),
    expectedDrop,
    `Adding 1 FactoryCalendarDay holiday must reduce availableHours by exactly ${expectedDrop}h`,
  );

  // Real margin check: revenue = 420 * 200k = 84M, cost = 420 * 120k = 50.4M -> margin = 40%
  assert.equal(fs2.sopSixMonthPlan[0].marginPct, 40, 'S&OP financial margin must reflect real order price vs std cost');

  const lockedCycle = await lockSopCycleDecision({
    monthLabel: fs2.sopSixMonthPlan[0].month,
    scenario: 'OVERTIME',
    decisionText: 'تصویب اضافه‌کاری شیفت عصر در پرس سنگین',
    ownerName: 'مدیر برنامه‌ریزی',
    totalDemandUnits: 0,
    totalCapacityHours: 0,
    projectedMarginPct: null,
  });
  assert.equal(lockedCycle.version, 'V1.0');
  assert.equal(lockedCycle.status, 'LOCKED');
  assert.equal(lockedCycle.lines?.length, 6, 'SopCycle must persist 6 relational SopCycleLine rows');
  assert.equal(state.sopCycles.length, 1);
  assert.ok(state.auditLogs.some((a) => a.action === 'SOP_CYCLE_LOCKED'));
  console.log('✓ TEST 2 PASSED: PL-05 Relational SopCycle/SopCycleLine + Shift/FactoryCalendarDay capacity');

  // =========================================================================
  // TEST 3: PL-07 SMED Greedy NN + 2-Opt Optimizer & Queue Persistence
  // =========================================================================
  const capRes = await getCapacitySmedConwip();
  assert.equal(capRes.smed.algorithm, 'GREEDY_NN_2OPT');
  // Original MO order is FAM_A -> FAM_C -> FAM_B -> FAM_D (90 + 45 + 90 = 225 min)
  // Alphabetical order FAM_A -> FAM_B -> FAM_C -> FAM_D would be (120 + 10 + 120 = 250 min!)
  // Real 2-Opt solver must find FAM_D -> FAM_B -> FAM_C -> FAM_A (10 + 10 + 10 = 30 min!)
  assert.equal(capRes.smed.optimizedMinutes, 30, 'SMED 2-Opt must find optimal 30-min tour D->B->C->A');
  assert.deepEqual(
    capRes.smed.optimizedSequence.map((s) => s.family),
    ['FAM_D', 'FAM_B', 'FAM_C', 'FAM_A'],
    'Optimized sequence must follow minimum changeover path rather than alphabetical order',
  );
  assert.ok(capRes.smed.savedMinutes > 0);

  // Verify standalone solveSmedSequence2Opt guarantee
  const direct = solveSmedSequence2Opt(
    [{ family: 'FAM_A' }, { family: 'FAM_B' }, { family: 'FAM_C' }, { family: 'FAM_D' }],
    (f, t) => {
      const r = state.dieChangeoverMatrix.find((x) => x.fromFamily === f && x.toFamily === t);
      return { mins: r ? r.changeoverMinutes : f === t ? 10 : 45, costPerMin: 50_000 };
    },
  );
  assert.equal(direct.totalMinutes, 30);

  // Persist a new rule to DieChangeoverMatrix
  const savedRule = await saveDieChangeoverRule({
    id: 'new',
    fromFamily: 'FAM_B',
    toFamily: 'FAM_A',
    changeoverMinutes: 25,
    costPerMinuteToman: 55_000,
  });
  assert.equal(savedRule.changeoverMinutes, 25);

  // Apply optimized sequence directly to live ManufacturingOrder + ProductionOperation queue
  const applied = await applySmedOptimizedSequence({
    orderedMoIds: capRes.smed.optimizedSequence.map((s) => s.moId),
    startDateIso: workingDay.toISOString(),
    actorName: 'برنامه‌ریز تست',
  });
  assert.equal(applied.updatedMoCount, 4);
  assert.equal(applied.updatedOpCount, 4);
  assert.equal(applied.totalChangeoverMinutes, 30);
  const mo4After = state.mos.find((m) => m.id === 'mo-4')!;
  const mo1After = state.mos.find((m) => m.id === 'mo-1')!;
  assert.equal(mo4After.priority, 1, 'First MO in SMED tour (FAM_D / mo-4) must get priority 1');
  assert.equal(mo1After.priority, 4, 'Last MO in SMED tour (FAM_A / mo-1) must get priority 4');
  assert.ok(state.auditLogs.some((a) => a.action === 'SMED_SEQUENCE_APPLIED'));
  console.log('✓ TEST 3 PASSED: PL-07 SMED 2-Opt beats alphabetical order & applies to live MO/Op queue');

  // =========================================================================
  // TEST 4: PL-06 Real Finite Scheduling Move + Capability/Die/Calendar Guards
  // =========================================================================
  // 4a. Reject machine without MachineCapability for op-stamp
  await assert.rejects(
    () =>
      moveFiniteScheduleOperation({
        productionOperationId: 'pop-1',
        targetMachineId: 'm-press-3-nocap',
        targetShiftId: 'sh-evening',
        assignedDate: workingDay.toISOString(),
      }),
    (err: any) => err instanceof PlanningControlError && err.statusCode === 409 && err.code === 'MACHINE_CAPABILITY_MISMATCH',
    'Must reject machine lacking MachineCapability with HTTP 409',
  );

  // 4b. Reject machine without MachineDieCompatibility for die-A
  await assert.rejects(
    () =>
      moveFiniteScheduleOperation({
        productionOperationId: 'pop-1',
        targetMachineId: 'm-press-4-nodie',
        targetShiftId: 'sh-evening',
        assignedDate: workingDay.toISOString(),
      }),
    (err: any) => err instanceof PlanningControlError && err.statusCode === 409 && err.code === 'MACHINE_DIE_INCOMPATIBLE',
    'Must reject machine lacking MachineDieCompatibility with HTTP 409',
  );

  // 4c. Reject holiday date per FactoryCalendarDay
  await assert.rejects(
    () =>
      moveFiniteScheduleOperation({
        productionOperationId: 'pop-1',
        targetMachineId: 'm-press-2-compat',
        targetShiftId: 'sh-evening',
        assignedDate: holidayDay.toISOString(),
      }),
    (err: any) => err instanceof PlanningControlError && err.statusCode === 409 && err.code === 'NON_WORKING_DAY',
    'Must reject non-working FactoryCalendarDay with HTTP 409',
  );

  // 4d. Succeed on compatible machine + active shift + working day
  const moved = await moveFiniteScheduleOperation({
    productionOperationId: 'pop-1',
    targetMachineId: 'm-press-2-compat',
    targetShiftId: 'sh-evening',
    assignedDate: workingDay.toISOString(),
    reason: 'انتقال برای رفع گلوگاه پرس ۱',
  });
  assert.equal(moved.targetMachineCode, 'PRS-600-2');
  assert.equal(moved.targetShiftId, 'sh-evening');
  assert.equal(state.operations.find((o) => o.id === 'pop-1')?.plannedMachineId, 'm-press-2-compat');
  assert.equal(state.machineAssignments.length, 1);
  assert.equal(state.machineAssignments[0].machineId, 'm-press-2-compat');
  assert.equal(state.machineAssignments[0].shiftId, 'sh-evening');
  assert.ok(state.auditLogs.some((a) => a.action === 'FINITE_SCHEDULE_OPERATION_MOVED'));
  console.log('✓ TEST 4 PASSED: PL-06 Finite Scheduling move enforces Capability/Die/Calendar & persists MachineAssignment');

  // =========================================================================
  // TEST 5: PL-15 Real 6-Jalali-Month Flow KPI Trends (strictly null if empty)
  // =========================================================================
  const kpiRes = await getProcurementOtifAndFlowKpi();
  assert.equal(kpiRes.flowKpis.inventoryTurnover.labels.length, 6);
  assert.equal(kpiRes.flowKpis.inventoryTurnover.trend.length, 6);

  // Inventory turnover: outbound only in past6[2..5] -> indices 0 and 1 MUST be null
  assert.equal(kpiRes.flowKpis.inventoryTurnover.trend[0], null, 'Month 0 has no outbound -> must be null');
  assert.equal(kpiRes.flowKpis.inventoryTurnover.trend[1], null, 'Month 1 has no outbound -> must be null');
  assert.ok(kpiRes.flowKpis.inventoryTurnover.trend[5] !== null && kpiRes.flowKpis.inventoryTurnover.trend[5]! > 0);

  // FPY: ProductionReports only in past6[3] (95/100 = 95%) and past6[5] (196/200 = 98%) -> others MUST be null
  assert.equal(kpiRes.flowKpis.firstPassYield.trend[0], null);
  assert.equal(kpiRes.flowKpis.firstPassYield.trend[1], null);
  assert.equal(kpiRes.flowKpis.firstPassYield.trend[2], null);
  assert.equal(kpiRes.flowKpis.firstPassYield.trend[3], 95);
  assert.equal(kpiRes.flowKpis.firstPassYield.trend[4], null);
  assert.equal(kpiRes.flowKpis.firstPassYield.trend[5], 98);

  // Schedule Adherence: MO-DONE-1 on time in past6[4] -> index 4 = 100%, indices 0..3 = null
  assert.equal(kpiRes.flowKpis.scheduleAdherence.trend[0], null);
  assert.equal(kpiRes.flowKpis.scheduleAdherence.trend[4], 100);

  // Late Order Ratio: ol-1 delivered in past6[3] (0% late), ol-2 late in past6[5] (100% late), others null
  assert.equal(kpiRes.flowKpis.lateOrderRatio.trend[0], null);
  assert.equal(kpiRes.flowKpis.lateOrderRatio.trend[3], 0);
  assert.equal(kpiRes.flowKpis.lateOrderRatio.trend[5], 100);

  // Extended Flow KPIs: zero hardcoded fallback arrays
  const extEmpty = await computeExtendedFlowKpis({ mos: [] });
  assert.equal(extEmpty.dailyExactScheduleAdherence.valuePct, null, 'Empty MOs must produce null exact-day adherence');
  assert.deepEqual(extEmpty.dailyExactScheduleAdherence.trend, [null, null, null, null, null, null]);
  assert.equal(extEmpty.sapcoChangeResponseTime.valueHours, null, 'Empty response log must produce null');
  assert.deepEqual(extEmpty.sapcoChangeResponseTime.trend, [null, null, null, null, null, null]);
  console.log('✓ TEST 5 PASSED: PL-15 Flow KPI 6-Jalali-month trends return real metrics & null for empty months');

  console.log('\nALL 5 REAL PLANNING / SMED / FINITE / FLOW-KPI TEST SUITES PASSED.');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
