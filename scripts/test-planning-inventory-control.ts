/**
 * =========================================================================
 * KPIMS — Planning & Inventory Control Realization Verification Suite
 * =========================================================================
 * Standalone in-memory relational verification covering:
 *  1. Zero synthetic data (hasConsumptionHistory: false, cv: null, xyzClass: 'N/A',
 *     lastReviewedAt: null) & 1-to-1 PartInventoryPolicy persistence (no SystemSetting)
 *  2. PL-10: Three-state Stock Status via inventoryLedgerService (STOCK_STATUS_TRANSFER)
 *     + strict HTTP 409 ISSUE blocking on QUARANTINE / QUALITY_INSPECTION / QUALITY_BLOCKED / REJECTED
 *  3. PL-11: Real Cycle Count inside Serializable tx (COUNT_ADJUSTMENT + InventoryTransaction
 *     + StockBalance update + linked SCRAP doc on QUALITY_DEFECT; avgInventoryAccuracyPct: null when empty)
 *  4. PL-08: CONWIP HOLD gate enforcement (HTTP 409) in createManufacturingOrderDb &
 *     releaseRelationalPlanProposal + overrideConwipHold AuditLog
 *  5. PL-09: Real relational FK pegging (CustomerOrderLine -> ProductionPlanLine -> ManufacturingOrder
 *     and PurchaseRequisitionLine -> PurchaseRequisitionReceiptLink) with zero loose partId matching
 *
 * SAFETY GUARD: Refuses to execute if DATABASE_URL is configured.
 * =========================================================================
 */

import assert from 'node:assert/strict';
import {
  __setAdvancedPlanningPrismaForTests,
  getInventoryPoliciesAndAbcXyz,
  savePartPolicyOverride,
  getStockStatusCycleCountCosting,
  transitionStockStatus,
  submitCycleCount,
  saveConwipCap,
  getCapacitySmedConwip,
  getMrpExceptionsAndPegging,
  PlanningControlError,
} from '../src/server/services/advancedPlanningInventoryService';
import {
  postInventoryDocumentInTransaction,
  isIssueBlockedQualityStatus,
} from '../src/server/services/inventoryLedgerService';
import {
  __setProductionWipPrismaForTests,
  createManufacturingOrderDb,
  WipServiceError,
} from '../src/server/services/productionWipService';
import {
  __setRelationalPlanProposalPrismaForTests,
  releaseRelationalPlanProposal,
} from '../src/server/relationalPlanProposalService';
import type { InventoryDocument, StockQualityStatus } from '../src/types/inventory';

if (process.env.DATABASE_URL && process.env.DATABASE_URL.trim() !== '') {
  console.error(
    'ABORT: scripts/test-planning-inventory-control.ts is strictly isolated and MUST NOT run when DATABASE_URL is set.',
  );
  process.exit(1);
}

// ============================================================================
// In-Memory Relational Prisma Mock (Transactional + FK-Aware)
// ============================================================================

interface MockState {
  seq: number;
  users: any[];
  roles: any[];
  units: any[];
  warehouses: any[];
  warehouseLocations: any[];
  parts: any[];
  partInventoryPolicies: any[];
  materials: any[];
  materialContracts: any[];
  materialLots: any[];
  physicalCoils: any[];
  contractCoilAllocations: any[];
  materialContractTransactions: any[];
  stockBalances: any[];
  inventoryDocuments: any[];
  inventoryDocumentLines: any[];
  inventoryTransactions: any[];
  inventoryReservations: any[];
  cycleCountEntries: any[];
  conwipLineConfigs: any[];
  sopCycleDecisions: any[];
  dieChangeoverRules: any[];
  forecastConfigRecords: any[];
  procurementOrderRecords: any[];
  machines: any[];
  operations: any[];
  dies: any[];
  shifts: any[];
  partRoutes: any[];
  partRouteOperations: any[];
  customerOrders: any[];
  customerOrderLines: any[];
  productionPlanProposals: any[];
  productionPlanProposalLines: any[];
  productionPlans: any[];
  productionPlanLines: any[];
  manufacturingOrders: any[];
  productionOperations: any[];
  productionScraps: any[];
  purchaseRequisitions: any[];
  purchaseRequisitionLines: any[];
  purchaseRequisitionReceiptLinks: any[];
  auditLogs: any[];
  systemSettings: any[];
}

function clone<T>(v: T): T {
  return structuredClone(v);
}

function matchCond(val: any, cond: any): boolean {
  if (cond === undefined) return true;
  if (cond === null) return val === null || val === undefined;
  if (typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
    if ('equals' in cond && val !== cond.equals) return false;
    if ('in' in cond && !cond.in.includes(val)) return false;
    if ('notIn' in cond && cond.notIn.includes(val)) return false;
    if ('not' in cond) {
      if (cond.not === null) {
        if (val === null || val === undefined) return false;
      } else if (val === cond.not) {
        return false;
      }
    }
    if ('gte' in cond && !(Number(val) >= Number(cond.gte) - 1e-9)) return false;
    if ('gt' in cond && !(Number(val) > Number(cond.gt) + 1e-9)) return false;
    if ('lte' in cond && !(Number(val) <= Number(cond.lte) + 1e-9)) return false;
    if ('lt' in cond && !(Number(val) < Number(cond.lt) - 1e-9)) return false;
    return true;
  }
  return val === cond;
}

function matchesWhere(row: any, where: any): boolean {
  if (!where) return true;
  for (const [k, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (k === 'AND') {
      const list = Array.isArray(cond) ? cond : [cond];
      if (!list.every((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (k === 'OR') {
      const list = Array.isArray(cond) ? cond : [cond];
      if (!list.some((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (k === 'NOT') {
      const list = Array.isArray(cond) ? cond : [cond];
      if (list.some((sub) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (!matchCond(row[k], cond)) return false;
  }
  return true;
}

function sortRows(rows: any[], orderBy: any): any[] {
  if (!orderBy) return rows;
  const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const spec of specs) {
      const [field, dir] = Object.entries(spec)[0] || [];
      if (!field) continue;
      const va = a[field];
      const vb = b[field];
      if (va === vb) continue;
      if (va == null) return dir === 'desc' ? 1 : -1;
      if (vb == null) return dir === 'desc' ? -1 : 1;
      const cmp =
        va instanceof Date && vb instanceof Date
          ? va.getTime() - vb.getTime()
          : typeof va === 'number' && typeof vb === 'number'
            ? va - vb
            : String(va).localeCompare(String(vb));
      if (cmp !== 0) return dir === 'desc' ? -cmp : cmp;
    }
    return 0;
  });
}

function applyMutationData(target: any, data: any): any {
  const out = { ...target };
  for (const [k, v] of Object.entries(data || {})) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
      if ('increment' in v) {
        out[k] = Number(out[k] ?? 0) + Number((v as any).increment);
        continue;
      }
      if ('decrement' in v) {
        out[k] = Number(out[k] ?? 0) - Number((v as any).decrement);
        continue;
      }
      if ('set' in v) {
        out[k] = (v as any).set;
        continue;
      }
      if ('connect' in v) {
        continue;
      }
    }
    out[k] = v;
  }
  out.updatedAt = new Date();
  return out;
}

function createMockPrisma(initialState?: Partial<MockState>) {
  let state: MockState = {
    seq: 1,
    users: [],
    roles: [],
    units: [],
    warehouses: [],
    warehouseLocations: [],
    parts: [],
    partInventoryPolicies: [],
    materials: [],
    materialContracts: [],
    materialLots: [],
    physicalCoils: [],
    contractCoilAllocations: [],
    materialContractTransactions: [],
    stockBalances: [],
    inventoryDocuments: [],
    inventoryDocumentLines: [],
    inventoryTransactions: [],
    inventoryReservations: [],
    cycleCountEntries: [],
    conwipLineConfigs: [],
    sopCycleDecisions: [],
    dieChangeoverRules: [],
    forecastConfigRecords: [],
    procurementOrderRecords: [],
    machines: [],
    operations: [],
    dies: [],
    shifts: [],
    partRoutes: [],
    partRouteOperations: [],
    customerOrders: [],
    customerOrderLines: [],
    productionPlanProposals: [],
    productionPlanProposalLines: [],
    productionPlans: [],
    productionPlanLines: [],
    manufacturingOrders: [],
    productionOperations: [],
    productionScraps: [],
    purchaseRequisitions: [],
    purchaseRequisitionLines: [],
    purchaseRequisitionReceiptLinks: [],
    auditLogs: [],
    systemSettings: [],
    ...initialState,
  };

  const nextId = (prefix: string) => `${prefix}-${state.seq++}`;

  function hydrate(model: string, row: any, include?: any, select?: any): any {
    if (!row) return null;
    const res = { ...row };
    const inc = include || select || {};

    if (model === 'part') {
      if (inc.unit) res.unit = state.units.find((u) => u.id === row.unitId) || null;
      if (inc.inventoryPolicy) {
        res.inventoryPolicy = state.partInventoryPolicies.find((p) => p.partId === row.id) || null;
      }
    }

    if (model === 'stockBalance') {
      if (inc.part) res.part = hydrate('part', state.parts.find((p) => p.id === row.partId), { unit: true });
      if (inc.warehouse) res.warehouse = state.warehouses.find((w) => w.id === row.warehouseId) || null;
      if (inc.location) res.location = state.warehouseLocations.find((l) => l.id === row.locationId) || null;
      if (inc.materialLot) res.materialLot = state.materialLots.find((l) => l.id === row.materialLotId) || null;
      if (inc.physicalCoil) res.physicalCoil = state.physicalCoils.find((c) => c.id === row.physicalCoilId) || null;
      if (inc.contract) res.contract = state.materialContracts.find((c) => c.id === row.contractId) || null;
    }

    if (model === 'warehouseLocation') {
      if (inc.warehouse) res.warehouse = state.warehouses.find((w) => w.id === row.warehouseId) || null;
    }

    if (model === 'inventoryDocument') {
      if (inc.warehouse) res.warehouse = state.warehouses.find((w) => w.id === row.warehouseId) || null;
      if (inc.lines) {
        res.lines = state.inventoryDocumentLines
          .filter((l) => l.documentId === row.id)
          .map((l) => hydrate('inventoryDocumentLine', l, typeof inc.lines === 'object' ? inc.lines.include : {}));
      }
      if (inc.transactions) {
        res.transactions = state.inventoryTransactions.filter((t) => t.documentId === row.id);
      }
    }

    if (model === 'inventoryDocumentLine') {
      if (inc.part) res.part = hydrate('part', state.parts.find((p) => p.id === row.partId), { unit: true });
      if (inc.unit) res.unit = state.units.find((u) => u.id === row.unitId) || null;
      if (inc.location) res.location = state.warehouseLocations.find((l) => l.id === row.locationId) || null;
      if (inc.materialLot) res.materialLot = state.materialLots.find((l) => l.id === row.materialLotId) || null;
    }

    if (model === 'inventoryTransaction') {
      if (inc.part) res.part = hydrate('part', state.parts.find((p) => p.id === row.partId), { unit: true });
      if (inc.document) res.document = state.inventoryDocuments.find((d) => d.id === row.documentId) || null;
    }

    if (model === 'cycleCountEntry') {
      if (inc.part) res.part = hydrate('part', state.parts.find((p) => p.id === row.partId), { unit: true });
      if (inc.warehouse) res.warehouse = state.warehouses.find((w) => w.id === row.warehouseId) || null;
      if (inc.adjustmentDocument) {
        res.adjustmentDocument = state.inventoryDocuments.find((d) => d.id === row.adjustmentDocId) || null;
      }
      if (inc.scrapDocument) {
        res.scrapDocument = state.inventoryDocuments.find((d) => d.id === row.scrapDocId) || null;
      }
    }

    if (model === 'manufacturingOrder') {
      if (inc.part) res.part = hydrate('part', state.parts.find((p) => p.id === row.partId), { unit: true });
      if (inc.planLine) {
        const pl = state.productionPlanLines.find((x) => x.id === row.planLineId) || null;
        res.planLine = pl ? hydrate('productionPlanLine', pl, inc.planLine.include || inc.planLine.select) : null;
      }
      if (inc.operations) {
        res.operations = sortRows(
          state.productionOperations.filter((op) => op.manufacturingOrderId === row.id),
          { stepNumber: 'asc' },
        ).map((op) => hydrate('productionOperation', op, inc.operations.include || inc.operations.select));
      }
      if (inc.inventoryDocuments) {
        res.inventoryDocuments = state.inventoryDocuments.filter((d) => d.manufacturingOrderId === row.id);
      }
      if (inc.transactions) {
        res.transactions = state.inventoryTransactions
          .filter((t) => t.manufacturingOrderId === row.id && t.isReversal === false)
          .map((t) => hydrate('inventoryTransaction', t, inc.transactions.include || inc.transactions.select));
      }
      if (inc.scrapLogs) {
        res.scrapLogs = state.productionScraps.filter((s) => s.manufacturingOrderId === row.id);
      }
    }

    if (model === 'productionOperation') {
      if (inc.plannedMachine) {
        res.plannedMachine = state.machines.find((m) => m.id === row.plannedMachineId) || null;
      }
      if (inc.operation) res.operation = state.operations.find((o) => o.id === row.operationId) || null;
      if (inc.die) res.die = state.dies.find((d) => d.id === row.dieId) || null;
    }

    if (model === 'partRoute') {
      if (inc.operations) {
        res.operations = sortRows(
          state.partRouteOperations.filter((op) => op.routeId === row.id),
          { stepNumber: 'asc' },
        ).map((op) => hydrate('partRouteOperation', op, inc.operations.include || inc.operations.select));
      }
    }

    if (model === 'partRouteOperation') {
      if (inc.operation) res.operation = state.operations.find((o) => o.id === row.operationId) || null;
      if (inc.machine) res.machine = state.machines.find((m) => m.id === row.machineId) || null;
      if (inc.die) res.die = state.dies.find((d) => d.id === row.dieId) || null;
    }

    if (model === 'customerOrder') {
      if (inc.lines || inc.orderLines) {
        const sub = inc.orderLines || inc.lines;
        const hydrated = state.customerOrderLines
          .filter((l) => l.orderId === row.id)
          .map((l) => hydrate('customerOrderLine', l, sub.include || sub.select));
        if (inc.lines) res.lines = hydrated;
        if (inc.orderLines) res.orderLines = hydrated;
      }
    }

    if (model === 'customerOrderLine') {
      if (inc.order) res.order = state.customerOrders.find((o) => o.id === row.orderId) || null;
      if (inc.part) res.part = hydrate('part', state.parts.find((p) => p.id === row.partId), { unit: true });
      if (inc.planLines || inc.productionPlanLines) {
        const sub = inc.productionPlanLines || inc.planLines;
        const hydrated = state.productionPlanLines
          .filter((pl) => pl.customerOrderLineId === row.id)
          .map((pl) => hydrate('productionPlanLine', pl, sub.include || sub.select));
        if (inc.planLines) res.planLines = hydrated;
        if (inc.productionPlanLines) res.productionPlanLines = hydrated;
      }
    }

    if (model === 'productionPlanLine') {
      if (inc.plan) res.plan = state.productionPlans.find((p) => p.id === row.planId) || null;
      if (inc.customerOrderLine) {
        const col = state.customerOrderLines.find((c) => c.id === row.customerOrderLineId) || null;
        res.customerOrderLine = col
          ? hydrate('customerOrderLine', col, inc.customerOrderLine.include || inc.customerOrderLine.select)
          : null;
      }
      if (inc.manufacturingOrders) {
        res.manufacturingOrders = state.manufacturingOrders
          .filter((m) => m.planLineId === row.id)
          .map((m) =>
            hydrate('manufacturingOrder', m, inc.manufacturingOrders.include || inc.manufacturingOrders.select),
          );
      }
    }

    if (model === 'productionPlanProposal') {
      if (inc.lines) {
        res.lines = state.productionPlanProposalLines
          .filter((l) => l.proposalId === row.id)
          .map((l) => hydrate('productionPlanProposalLine', l, inc.lines.include || inc.lines.select));
      }
      if (inc.productionPlan) {
        res.productionPlan = state.productionPlans.find((p) => p.proposalId === row.id) || null;
      }
    }

    if (model === 'productionPlanProposalLine') {
      if (inc.customerOrderLine) {
        const col = state.customerOrderLines.find((c) => c.id === row.customerOrderLineId) || null;
        res.customerOrderLine = col
          ? hydrate('customerOrderLine', col, inc.customerOrderLine.include || inc.customerOrderLine.select)
          : null;
      }
      if (inc.route) {
        const r = state.partRoutes.find((x) => x.id === row.routeId) || null;
        res.route = r ? hydrate('partRoute', r, inc.route.include || inc.route.select) : null;
      }
      if (inc.part) {
        res.part = hydrate('part', state.parts.find((p) => p.id === row.partId), { unit: true });
      }
    }

    if (model === 'purchaseRequisition') {
      if (inc.lines) {
        res.lines = state.purchaseRequisitionLines
          .filter((l) => l.requisitionId === row.id)
          .map((l) => hydrate('purchaseRequisitionLine', l, inc.lines.include || inc.lines.select));
      }
    }

    if (model === 'purchaseRequisitionLine') {
      if (inc.part) res.part = hydrate('part', state.parts.find((p) => p.id === row.partId), { unit: true });
      if (inc.receiptLinks) {
        res.receiptLinks = state.purchaseRequisitionReceiptLinks
          .filter((rl) => rl.prLineId === row.id)
          .map((rl) => hydrate('purchaseRequisitionReceiptLink', rl, inc.receiptLinks.include || inc.receiptLinks.select));
      }
    }

    if (model === 'purchaseRequisitionReceiptLink') {
      if (inc.inventoryDocument) {
        res.inventoryDocument = state.inventoryDocuments.find((d) => d.id === row.inventoryDocumentId) || null;
      }
    }

    return res;
  }

  function makeDelegate(model: string, tableKey: keyof MockState) {
    const getTable = () => state[tableKey] as any[];
    const setTable = (rows: any[]) => {
      (state as any)[tableKey] = rows;
    };

    const resolveWhere = (where: any) => {
      if (!where) return where;
      // Handle composite unique keys used by Prisma
      if (where.partId_warehouseId_locationId_materialLotId_physicalCoilId_ownership_contractId_qualityStatus) {
        return where.partId_warehouseId_locationId_materialLotId_physicalCoilId_ownership_contractId_qualityStatus;
      }
      if (where.fromGroup_toGroup) {
        return where.fromGroup_toGroup;
      }
      return where;
    };

    return {
      async findMany(args: any = {}) {
        let rows = getTable().filter((r) => matchesWhere(r, resolveWhere(args.where)));
        rows = sortRows(rows, args.orderBy);
        if (typeof args.take === 'number') rows = rows.slice(0, args.take);
        return rows.map((r) => hydrate(model, r, args.include, args.select));
      },
      async findFirst(args: any = {}) {
        let rows = getTable().filter((r) => matchesWhere(r, resolveWhere(args.where)));
        rows = sortRows(rows, args.orderBy);
        return rows[0] ? hydrate(model, rows[0], args.include, args.select) : null;
      },
      async findUnique(args: any = {}) {
        const w = resolveWhere(args.where);
        const found = getTable().find((r) => matchesWhere(r, w));
        return found ? hydrate(model, found, args.include, args.select) : null;
      },
      async count(args: any = {}) {
        return getTable().filter((r) => matchesWhere(r, resolveWhere(args.where))).length;
      },
      async create(args: any) {
        const raw = args.data || {};
        const nestedCreates: Array<{ key: string; items: any[] }> = [];
        const flat: any = {
          id: raw.id || nextId(model),
          createdAt: raw.createdAt || new Date(),
          updatedAt: new Date(),
        };
        for (const [k, v] of Object.entries(raw)) {
          if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
            if ('connect' in v && (v as any).connect?.id) {
              if (k === 'proposal') flat.proposalId = (v as any).connect.id;
              else if (k === 'plan') flat.planId = (v as any).connect.id;
              else if (k === 'part') flat.partId = (v as any).connect.id;
              else flat[`${k}Id`] = (v as any).connect.id;
              continue;
            }
            if ('create' in v) {
              const items = Array.isArray((v as any).create) ? (v as any).create : [(v as any).create];
              nestedCreates.push({ key: k, items });
              continue;
            }
          }
          flat[k] = v;
        }
        if (model === 'inventoryTransaction') {
          flat.isReversal = flat.isReversal ?? false;
        }
        if (model === 'stockBalance') {
          flat.version = flat.version ?? 1;
          flat.locationId = flat.locationId ?? null;
          flat.materialLotId = flat.materialLotId ?? null;
          flat.physicalCoilId = flat.physicalCoilId ?? null;
          flat.contractId = flat.contractId ?? null;
          flat.quantityReserved = flat.quantityReserved ?? 0;
          flat.weightKgReserved = flat.weightKgReserved ?? 0;
        }
        getTable().push(flat);

        for (const nc of nestedCreates) {
          if (model === 'manufacturingOrder' && nc.key === 'operations') {
            for (const item of nc.items) {
              state.productionOperations.push({
                id: item.id || nextId('prodOp'),
                manufacturingOrderId: flat.id,
                createdAt: new Date(),
                updatedAt: new Date(),
                ...item,
              });
            }
          }
        }

        return hydrate(model, flat, args.include, args.select);
      },
      async update(args: any) {
        const w = resolveWhere(args.where);
        const rows = getTable();
        const idx = rows.findIndex((r) => matchesWhere(r, w));
        if (idx === -1) throw new Error(`MockPrisma ${model}.update: record not found`);
        const updated = applyMutationData(rows[idx], args.data);
        rows[idx] = updated;
        return hydrate(model, updated, args.include, args.select);
      },
      async updateMany(args: any) {
        const w = resolveWhere(args.where);
        const rows = getTable();
        let count = 0;
        for (let i = 0; i < rows.length; i++) {
          if (matchesWhere(rows[i], w)) {
            rows[i] = applyMutationData(rows[i], args.data);
            count++;
          }
        }
        return { count };
      },
      async upsert(args: any) {
        const w = resolveWhere(args.where);
        const rows = getTable();
        const idx = rows.findIndex((r) => matchesWhere(r, w));
        if (idx >= 0) {
          const updated = applyMutationData(rows[idx], args.update);
          rows[idx] = updated;
          return hydrate(model, updated, args.include, args.select);
        }
        return this.create({ data: args.create, include: args.include, select: args.select });
      },
      async deleteMany(args: any = {}) {
        const before = getTable().length;
        setTable(getTable().filter((r) => !matchesWhere(r, resolveWhere(args.where))));
        return { count: before - getTable().length };
      },
    };
  }

  const client: any = {
    get __state() {
      return state;
    },
    user: makeDelegate('user', 'users'),
    role: makeDelegate('role', 'roles'),
    unitOfMeasure: makeDelegate('unitOfMeasure', 'units'),
    warehouse: makeDelegate('warehouse', 'warehouses'),
    warehouseLocation: makeDelegate('warehouseLocation', 'warehouseLocations'),
    part: makeDelegate('part', 'parts'),
    partInventoryPolicy: makeDelegate('partInventoryPolicy', 'partInventoryPolicies'),
    material: makeDelegate('material', 'materials'),
    materialContract: makeDelegate('materialContract', 'materialContracts'),
    materialLot: makeDelegate('materialLot', 'materialLots'),
    physicalCoil: makeDelegate('physicalCoil', 'physicalCoils'),
    contractCoilAllocation: makeDelegate('contractCoilAllocation', 'contractCoilAllocations'),
    materialContractTransaction: makeDelegate('materialContractTransaction', 'materialContractTransactions'),
    stockBalance: makeDelegate('stockBalance', 'stockBalances'),
    inventoryDocument: makeDelegate('inventoryDocument', 'inventoryDocuments'),
    inventoryDocumentLine: makeDelegate('inventoryDocumentLine', 'inventoryDocumentLines'),
    inventoryTransaction: makeDelegate('inventoryTransaction', 'inventoryTransactions'),
    inventoryReservation: makeDelegate('inventoryReservation', 'inventoryReservations'),
    cycleCountEntry: makeDelegate('cycleCountEntry', 'cycleCountEntries'),
    conwipLineConfig: makeDelegate('conwipLineConfig', 'conwipLineConfigs'),
    sopCycleDecision: makeDelegate('sopCycleDecision', 'sopCycleDecisions'),
    dieChangeoverRule: makeDelegate('dieChangeoverRule', 'dieChangeoverRules'),
    forecastConfigRecord: makeDelegate('forecastConfigRecord', 'forecastConfigRecords'),
    procurementOrderRecord: makeDelegate('procurementOrderRecord', 'procurementOrderRecords'),
    machine: makeDelegate('machine', 'machines'),
    operation: makeDelegate('operation', 'operations'),
    die: makeDelegate('die', 'dies'),
    shift: makeDelegate('shift', 'shifts'),
    partRoute: makeDelegate('partRoute', 'partRoutes'),
    partRouteOperation: makeDelegate('partRouteOperation', 'partRouteOperations'),
    customerOrder: makeDelegate('customerOrder', 'customerOrders'),
    customerOrderLine: makeDelegate('customerOrderLine', 'customerOrderLines'),
    productionPlanProposal: makeDelegate('productionPlanProposal', 'productionPlanProposals'),
    productionPlanProposalLine: makeDelegate('productionPlanProposalLine', 'productionPlanProposalLines'),
    productionPlan: makeDelegate('productionPlan', 'productionPlans'),
    productionPlanLine: makeDelegate('productionPlanLine', 'productionPlanLines'),
    manufacturingOrder: makeDelegate('manufacturingOrder', 'manufacturingOrders'),
    productionOperation: makeDelegate('productionOperation', 'productionOperations'),
    productionScrap: makeDelegate('productionScrap', 'productionScraps'),
    purchaseRequisition: makeDelegate('purchaseRequisition', 'purchaseRequisitions'),
    purchaseRequisitionLine: makeDelegate('purchaseRequisitionLine', 'purchaseRequisitionLines'),
    purchaseRequisitionReceiptLink: makeDelegate('purchaseRequisitionReceiptLink', 'purchaseRequisitionReceiptLinks'),
    auditLog: makeDelegate('auditLog', 'auditLogs'),
    systemSetting: makeDelegate('systemSetting', 'systemSettings'),
    async $transaction(fn: (tx: any) => Promise<any>) {
      const snapshot = clone(state);
      try {
        return await fn(client);
      } catch (err) {
        state = snapshot;
        throw err;
      }
    },
  };

  return client;
}

// ============================================================================
// Seed Base Fixture
// ============================================================================

function buildFixture() {
  const now = new Date();
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86400_000);
  const daysFromNow = (d: number) => new Date(now.getTime() + d * 86400_000);

  return createMockPrisma({
    users: [
      {
        id: 'USR-ADMIN',
        username: 'admin',
        email: 'admin@kpims.local',
        passwordHash: 'HASH',
        fullName: 'مدیر تولید آزمایشی',
        active: true,
        createdAt: daysAgo(60),
      },
    ],
    units: [
      { id: 'UNIT-PCS', code: 'PCS', name: 'عدد', active: true },
      { id: 'UNIT-KG', code: 'KG', name: 'کیلوگرم', active: true },
    ],
    warehouses: [
      { id: 'WH-MAIN', code: 'WH-MAIN', name: 'انبار مرکزی', type: 'RAW_MATERIAL', active: true },
      { id: 'WH-WIP', code: 'WH-WIP', name: 'انبار بین‌خطی', type: 'WIP', active: true },
      { id: 'WH-FG', code: 'WH-FG', name: 'انبار محصول', type: 'FINISHED_GOOD', active: true },
    ],
    warehouseLocations: [
      { id: 'LOC-MAIN-01', warehouseId: 'WH-MAIN', code: 'MAIN-A1', name: 'قفسه اصلی A1', locationType: 'STORAGE', active: true },
      { id: 'LOC-WIP-01', warehouseId: 'WH-WIP', code: 'WIP-PRESS-01', name: 'ایستگاه پرس', locationType: 'PRESS_BUFFER', active: true },
      { id: 'LOC-FG-01', warehouseId: 'WH-FG', code: 'FG-01', name: 'محصول نهایی', locationType: 'STORAGE', active: true },
    ],
    parts: [
      {
        id: 'PART-NO-HIST',
        partNumber: 'PN-1001',
        name: 'براکت بدون سابقه مصرف',
        category: 'FINISHED_GOOD',
        unitId: 'UNIT-PCS',
        weightNetKg: 1.5,
        weightGrossKg: 1.8,
        leadTimeDays: 7,
        safetyStock: 10,
        minStockLevel: 10,
        targetWarehouseId: 'WH-MAIN',
        targetLocationId: 'LOC-MAIN-01',
        active: true,
      },
      {
        id: 'PART-WITH-HIST',
        partNumber: 'PN-2002',
        name: 'سینی زیر موتور با سابقه واقعی',
        category: 'FINISHED_GOOD',
        unitId: 'UNIT-PCS',
        weightNetKg: 2.0,
        weightGrossKg: 2.4,
        leadTimeDays: 5,
        safetyStock: 15,
        minStockLevel: 15,
        targetWarehouseId: 'WH-MAIN',
        targetLocationId: 'LOC-MAIN-01',
        active: true,
      },
    ],
    stockBalances: [
      {
        id: 'SB-1',
        partId: 'PART-NO-HIST',
        warehouseId: 'WH-MAIN',
        locationId: 'LOC-MAIN-01',
        materialLotId: null,
        physicalCoilId: null,
        ownership: 'COMPANY_OWNED',
        contractId: null,
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 100,
        quantityReserved: 0,
        quantityAvailable: 100,
        weightKgOnHand: 150,
        weightKgReserved: 0,
        weightKgAvailable: 150,
        version: 1,
      },
      {
        id: 'SB-2',
        partId: 'PART-WITH-HIST',
        warehouseId: 'WH-MAIN',
        locationId: 'LOC-MAIN-01',
        materialLotId: null,
        physicalCoilId: null,
        ownership: 'COMPANY_OWNED',
        contractId: null,
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 50,
        quantityReserved: 0,
        quantityAvailable: 50,
        weightKgOnHand: 100,
        weightKgReserved: 0,
        weightKgAvailable: 100,
        version: 1,
      },
    ],
    inventoryTransactions: [
      // Real outbound history ONLY for PART-WITH-HIST (zero outbound for PART-NO-HIST)
      {
        id: 'TX-OUT-1',
        partId: 'PART-WITH-HIST',
        warehouseId: 'WH-MAIN',
        movementType: 'OUTBOUND',
        isReversal: false,
        quantity: 60,
        weightKg: 120,
        createdAt: daysAgo(10),
      },
      {
        id: 'TX-OUT-2',
        partId: 'PART-WITH-HIST',
        warehouseId: 'WH-MAIN',
        movementType: 'OUTBOUND',
        isReversal: false,
        quantity: 90,
        weightKg: 180,
        createdAt: daysAgo(25),
      },
      {
        id: 'TX-OUT-3',
        partId: 'PART-WITH-HIST',
        warehouseId: 'WH-MAIN',
        movementType: 'OUTBOUND',
        isReversal: false,
        quantity: 120,
        weightKg: 240,
        createdAt: daysAgo(45),
      },
      {
        id: 'TX-MO-RCPT-1',
        partId: 'PART-NO-HIST',
        warehouseId: 'WH-FG',
        documentId: 'DOC-MO-RCPT-1',
        manufacturingOrderId: 'MO-LINKED-1',
        movementType: 'INBOUND',
        isReversal: false,
        quantity: 50,
        weightKg: 75,
        createdAt: daysAgo(1),
      },
    ],
    machines: [
      {
        id: 'MCH-PRESS-1',
        code: 'P-400-1',
        name: 'پرس ۴۰۰ تن خط ۱',
        machineType: 'HYDRAULIC_PRESS',
        hallLocation: 'سالن پرس سنگین',
        tonnage: 400,
        tonnageCapacity: 400,
        status: 'ACTIVE',
        active: true,
        efficiencyFactor: 1,
        availableHoursPerDay: 16,
      },
    ],
    operations: [
      {
        id: 'OP-STAMP',
        code: 'OP-10',
        name: 'پرسکاری مرحله اول',
        processType: 'PRESSING',
        active: true,
      },
    ],
    dies: [
      {
        id: 'DIE-101',
        code: 'D-101',
        name: 'قالب براکت',
        active: true,
      },
    ],
    shifts: [
      {
        id: 'SH-A',
        code: 'SHIFT-A',
        name: 'شیفت صبح',
        startTime: '07:00',
        endTime: '15:00',
        active: true,
      },
    ],
    partRoutes: [
      {
        id: 'ROUTE-1',
        partId: 'PART-NO-HIST',
        version: 1,
        isActive: true,
      },
    ],
    partRouteOperations: [
      {
        id: 'ROP-1',
        routeId: 'ROUTE-1',
        operationId: 'OP-STAMP',
        stepNumber: 1,
        machineId: 'MCH-PRESS-1',
        dieId: 'DIE-101',
        setupTimeMin: 30,
        standardCycleTimeSec: 12,
        requiredTonnage: 250,
      },
    ],
    customerOrders: [
      {
        id: 'CO-1',
        orderNumber: 'ORD-1405-001',
        customerName: 'ساپکو',
        orderDate: daysAgo(5),
        status: 'CONFIRMED',
      },
      {
        id: 'CO-2',
        orderNumber: 'ORD-1405-002',
        customerName: 'سازه‌گستر',
        orderDate: daysAgo(3),
        status: 'CONFIRMED',
      },
    ],
    customerOrderLines: [
      {
        id: 'COL-1',
        orderId: 'CO-1',
        partId: 'PART-NO-HIST',
        quantity: 200,
        deliveredQty: 0,
        dueDate: daysFromNow(10),
        priority: 1,
      },
      {
        id: 'COL-2',
        orderId: 'CO-2',
        partId: 'PART-NO-HIST',
        quantity: 150,
        deliveredQty: 0,
        dueDate: daysFromNow(14),
        priority: 2,
      },
    ],
    productionPlans: [
      {
        id: 'PLAN-1',
        planNumber: 'PLN-1405-01',
        title: 'برنامه تولید اصلی',
        startDate: daysAgo(2),
        endDate: daysFromNow(12),
        status: 'IN_PROGRESS',
      },
    ],
    productionPlanLines: [
      {
        id: 'PLINE-1',
        planId: 'PLAN-1',
        customerOrderLineId: 'COL-1',
        partId: 'PART-NO-HIST',
        plannedQty: 200,
        plannedStartDate: daysAgo(1),
        plannedEndDate: daysFromNow(8),
      },
    ],
    manufacturingOrders: [
      {
        id: 'MO-LINKED-1',
        moNumber: 'MO-LINKED-1',
        partId: 'PART-NO-HIST',
        planId: 'PLAN-1',
        planLineId: 'PLINE-1',
        targetQty: 200,
        completedQty: 0,
        scrapQty: 0,
        status: 'RELEASED',
        scheduledStartDate: daysAgo(1),
        scheduledEndDate: daysFromNow(8),
        createdAt: daysAgo(1),
      },
      {
        id: 'MO-UNRELATED-2',
        moNumber: 'MO-UNRELATED-2',
        partId: 'PART-NO-HIST',
        planId: null,
        planLineId: null,
        targetQty: 80,
        completedQty: 0,
        scrapQty: 0,
        status: 'PLANNED',
        scheduledStartDate: daysAgo(1),
        scheduledEndDate: daysFromNow(15),
        createdAt: daysAgo(1),
      },
    ],
    productionOperations: [
      {
        id: 'POP-1',
        manufacturingOrderId: 'MO-LINKED-1',
        operationId: 'OP-STAMP',
        stepNumber: 1,
        plannedMachineId: 'MCH-PRESS-1',
        status: 'IN_PROGRESS',
        plannedQty: 200,
        completedQty: 0,
        scrapQty: 0,
      },
    ],
    inventoryDocuments: [
      {
        id: 'DOC-MO-RCPT-1',
        documentNumber: 'RCPT-MO-001',
        documentType: 'PRODUCTION_RECEIPT',
        documentDate: daysAgo(1),
        warehouseId: 'WH-FG',
        manufacturingOrderId: 'MO-LINKED-1',
        status: 'CONFIRMED',
        postingStatus: 'POSTED',
        createdAt: daysAgo(1),
      },
      {
        id: 'DOC-PR-GRN-1',
        documentNumber: 'GRN-PR-001',
        documentType: 'RECEIPT_RAW_MATERIAL',
        documentDate: daysAgo(2),
        warehouseId: 'WH-MAIN',
        status: 'CONFIRMED',
        postingStatus: 'POSTED',
        createdAt: daysAgo(2),
      },
    ],
    purchaseRequisitions: [
      {
        id: 'PR-1',
        prNumber: 'PR-1405-001',
        status: 'APPROVED',
        createdAt: daysAgo(4),
      },
    ],
    purchaseRequisitionLines: [
      {
        id: 'PRL-1',
        requisitionId: 'PR-1',
        partId: 'PART-WITH-HIST',
        requestedQty: 300,
        receivedQty: 120,
        requiredDate: daysFromNow(6),
        status: 'PARTIALLY_RECEIVED',
      },
    ],
    purchaseRequisitionReceiptLinks: [
      {
        id: 'PRRL-1',
        prLineId: 'PRL-1',
        inventoryDocumentId: 'DOC-PR-GRN-1',
        receivedQty: 120,
        isReversed: false,
      },
    ],
    productionPlanProposals: [
      {
        id: 'PROP-1',
        proposalNumber: 'PP-1405-001',
        version: 1,
        status: 'APPROVED',
        approvedByUserId: 'USR-ADMIN',
        approvedAt: daysAgo(1),
        notes: 'پیشنهاد تست CONWIP',
        inputSnapshot: {},
      },
    ],
    productionPlanProposalLines: [
      {
        id: 'PROPL-1',
        proposalId: 'PROP-1',
        customerOrderLineId: 'COL-2',
        partId: 'PART-NO-HIST',
        routeId: 'ROUTE-1',
        plannedQty: 150,
        plannedStartDate: daysFromNow(1),
        plannedEndDate: daysFromNow(6),
        priority: 1,
        operationAssignments: [
          {
            routeOperationId: 'ROP-1',
            operationId: 'OP-STAMP',
            stepNumber: 1,
            stepCode: 'OP-10',
            stepName: 'پرسکاری مرحله اول',
            processType: 'PRESSING',
            requiredTonnage: 250,
            setupTimeMin: 30,
            standardCycleTimeSec: 12,
            estimatedHours: 1,
            plannedStartDate: daysFromNow(1).toISOString().slice(0, 10),
            plannedEndDate: daysFromNow(6).toISOString().slice(0, 10),
            machineId: 'MCH-PRESS-1',
            shiftId: 'SH-A',
            dieId: 'DIE-101',
            eligibleMachineIds: ['MCH-PRESS-1'],
          },
        ],
      },
    ],
  });
}

// ============================================================================
// Test Runner
// ============================================================================

async function main() {
  const mockPrisma = buildFixture();
  __setAdvancedPlanningPrismaForTests(mockPrisma);
  __setProductionWipPrismaForTests(mockPrisma);
  __setRelationalPlanProposalPrismaForTests(mockPrisma);

  let passed = 0;
  const runCase = async (name: string, fn: () => Promise<void>) => {
    await fn();
    passed++;
    console.log(`✅ [PASS] ${name}`);
  };

  // --------------------------------------------------------------------------
  // Case 1: Zero Synthetic Data & 1-to-1 PartInventoryPolicy Persistence
  // --------------------------------------------------------------------------
  await runCase('1. Zero synthetic demand/dates & PartInventoryPolicy persistence (no SystemSetting)', async () => {
    const initial = await getInventoryPoliciesAndAbcXyz();
    const noHist = initial.items.find((i) => i.partId === 'PART-NO-HIST');
    const withHist = initial.items.find((i) => i.partId === 'PART-WITH-HIST');

    assert.ok(noHist, 'PART-NO-HIST must be returned');
    assert.equal(noHist.hasConsumptionHistory, false, 'Part without outbound tx must set hasConsumptionHistory=false');
    assert.equal(noHist.avgDailyDemand, 0, 'Part without outbound tx must NOT fabricate demand');
    assert.equal(noHist.annualDemand, 0, 'Part without outbound tx must have annualDemand=0');
    assert.equal(noHist.cv, null, 'Part without outbound tx must have cv=null');
    assert.equal(noHist.xyzClass, 'N/A', 'Part without outbound tx must have xyzClass=N/A');
    assert.equal(noHist.lastReviewedAt, null, 'Unreviewed part must NOT fabricate lastReviewedAt');
    assert.equal(noHist.lastReviewedJalali, null, 'Unreviewed part must NOT fabricate lastReviewedJalali');

    assert.ok(withHist, 'PART-WITH-HIST must be returned');
    assert.equal(withHist.hasConsumptionHistory, true, 'Part with outbound tx must set hasConsumptionHistory=true');
    assert.ok(withHist.avgDailyDemand > 0, 'Part with outbound tx must compute real avgDailyDemand > 0');
    assert.ok(withHist.outboundTxCount === 3, 'Part with 3 outbound tx must report outboundTxCount=3');

    // Persist policy override to PartInventoryPolicy table
    const saved = await savePartPolicyOverride('PART-NO-HIST', {
      serviceLevelPct: 98,
      moq: 50,
      lotSizingMethod: 'FOQ',
      unitStdMaterialCost: 120000,
    });
    assert.equal(saved.serviceLevelPct, 98);
    assert.equal(saved.moq, 50);
    assert.equal(saved.lotSizingMethod, 'FOQ');
    assert.equal(mockPrisma.__state.partInventoryPolicies.length, 1, 'Policy must persist in PartInventoryPolicy');
    assert.equal(mockPrisma.__state.systemSettings.length, 0, 'Must NEVER write to SystemSetting');

    const refreshed = await getInventoryPoliciesAndAbcXyz();
    const updatedNoHist = refreshed.items.find((i) => i.partId === 'PART-NO-HIST')!;
    assert.equal(updatedNoHist.policyPersisted, true);
    assert.equal(updatedNoHist.serviceLevelPct, 98);
    assert.ok(updatedNoHist.lastReviewedAt !== null, 'Saved policy must carry real lastReviewedAt');
  });

  // --------------------------------------------------------------------------
  // Case 2: PL-10 Three-State Stock Status + Strict ISSUE Blocking
  // --------------------------------------------------------------------------
  await runCase('2. PL-10 three-state stock status via ledger + 409 ISSUE block on non-AVAILABLE', async () => {
    // Move 40 of 100 AVAILABLE -> QUALITY_INSPECTION (Movement 322)
    const toQi = await transitionStockStatus({
      partId: 'PART-NO-HIST',
      targetStatus: 'QUALITY_INSPECTION',
      quantity: 40,
      reason: 'نمونه‌برداری ابعادی',
      updatedBy: 'بازرس QC',
      actorUserId: 'USR-ADMIN',
    });
    assert.equal(toQi.movementType, '322');
    assert.equal(toQi.unrestrictedQty, 60);
    assert.equal(toQi.qiQty, 40);
    assert.equal(toQi.blockedQty, 0);
    assert.ok(toQi.documentId && toQi.documentNumber, 'Must post a real STOCK_STATUS_TRANSFER InventoryDocument');

    // Move 20 AVAILABLE -> BLOCKED / QUALITY_BLOCKED (Movement 344)
    const toBlocked = await transitionStockStatus({
      partId: 'PART-NO-HIST',
      targetStatus: 'BLOCKED',
      quantity: 20,
      sourceStatus: 'UNRESTRICTED',
      reason: 'ایراد سطحی ورق',
      updatedBy: 'بازرس QC',
      actorUserId: 'USR-ADMIN',
    });
    assert.equal(toBlocked.movementType, '344');
    assert.equal(toBlocked.unrestrictedQty, 40);
    assert.equal(toBlocked.qiQty, 40);
    assert.equal(toBlocked.blockedQty, 20);

    // Seed QUARANTINE and REJECTED balances to verify ALL 4 blocked statuses are rejected on ISSUE
    mockPrisma.__state.stockBalances.push(
      {
        id: 'SB-QUAR',
        partId: 'PART-NO-HIST',
        warehouseId: 'WH-MAIN',
        locationId: 'LOC-MAIN-01',
        materialLotId: null,
        physicalCoilId: null,
        ownership: 'COMPANY_OWNED',
        contractId: null,
        qualityStatus: 'QUARANTINE',
        quantityOnHand: 10,
        quantityReserved: 0,
        quantityAvailable: 10,
        weightKgOnHand: 15,
        weightKgReserved: 0,
        weightKgAvailable: 15,
        version: 1,
      },
      {
        id: 'SB-REJ',
        partId: 'PART-NO-HIST',
        warehouseId: 'WH-MAIN',
        locationId: 'LOC-MAIN-01',
        materialLotId: null,
        physicalCoilId: null,
        ownership: 'COMPANY_OWNED',
        contractId: null,
        qualityStatus: 'REJECTED',
        quantityOnHand: 5,
        quantityReserved: 0,
        quantityAvailable: 5,
        weightKgOnHand: 7.5,
        weightKgReserved: 0,
        weightKgAvailable: 7.5,
        version: 1,
      },
    );

    const blockedStatuses: StockQualityStatus[] = [
      'QUARANTINE',
      'QUALITY_INSPECTION',
      'QUALITY_BLOCKED',
      'REJECTED',
    ];

    for (const qs of blockedStatuses) {
      assert.equal(isIssueBlockedQualityStatus(qs), true, `${qs} must be flagged as issue-blocked`);
      const issueDocId = `DOC-ISSUE-BLOCK-${qs}`;
      const nowIso = new Date().toISOString();
      const issueDoc: InventoryDocument = {
        id: issueDocId,
        documentNumber: `ISS-BLK-${qs}`,
        documentType: 'ISSUE_RAW_MATERIAL',
        documentDate: nowIso.slice(0, 10),
        documentStatus: 'CONFIRMED',
        postingStatus: 'UNPOSTED',
        warehouseId: 'WH-MAIN',
        warehouseName: 'انبار مرکزی',
        ownership: 'COMPANY_OWNED',
        totalQuantity: 5,
        totalWeightKg: 7.5,
        createdByUid: 'USR-ADMIN',
        createdByName: 'اپراتور انبار',
        createdAt: nowIso,
        updatedAt: nowIso,
        lines: [
          {
            id: `LINE-${qs}`,
            documentId: issueDocId,
            lineNumber: 1,
            partId: 'PART-NO-HIST',
            partCode: 'PN-1001',
            partName: 'براکت بدون سابقه مصرف',
            unit: 'PCS',
            quantity: 5,
            quantityKg: 7.5,
            locationCode: 'MAIN-A1',
            ownership: 'COMPANY_OWNED',
            qualityStatus: qs,
          },
        ],
      };

      const res = await postInventoryDocumentInTransaction(
        issueDoc,
        { uid: 'USR-ADMIN', displayName: 'اپراتور انبار' },
        { prismaClient: mockPrisma, idempotencyKey: `blk-${qs}` },
      );
      assert.equal(res.success, false, `ISSUE from ${qs} MUST be blocked`);
      assert.equal(res.statusCode, 409, `ISSUE from ${qs} MUST return 409`);
      assert.equal(res.errorCode, 'QUALITY_STATUS_BLOCKED', `ISSUE from ${qs} MUST return QUALITY_STATUS_BLOCKED`);
    }

    // Release 40 from QUALITY_INSPECTION back to UNRESTRICTED (Movement 321) -> AVAILABLE becomes 80
    const releaseRes = await transitionStockStatus({
      partId: 'PART-NO-HIST',
      targetStatus: 'UNRESTRICTED',
      sourceStatus: 'QUALITY_INSPECTION',
      quantity: 40,
      reason: 'تایید آزمایشگاه QC',
      updatedBy: 'بازرس QC',
      actorUserId: 'USR-ADMIN',
    });
    assert.equal(releaseRes.movementType, '321');
    assert.equal(releaseRes.unrestrictedQty, 80);
    assert.equal(releaseRes.qiQty, 10, 'Only the 10 QUARANTINE balance should remain in the QI three-state bucket');
    const qiBalAfterRelease = mockPrisma.__state.stockBalances.find(
      (b: any) => b.partId === 'PART-NO-HIST' && b.qualityStatus === 'QUALITY_INSPECTION',
    );
    assert.equal(Number(qiBalAfterRelease?.quantityOnHand ?? 0), 0, 'QUALITY_INSPECTION balance must be 0 after 321 release');

    // ISSUE from AVAILABLE must now succeed
    const okIssueId = 'DOC-ISSUE-OK-1';
    const okIso = new Date().toISOString();
    const okIssue: InventoryDocument = {
      id: okIssueId,
      documentNumber: 'ISS-OK-001',
      documentType: 'ISSUE_RAW_MATERIAL',
      documentDate: okIso.slice(0, 10),
      documentStatus: 'CONFIRMED',
      postingStatus: 'UNPOSTED',
      warehouseId: 'WH-MAIN',
      warehouseName: 'انبار مرکزی',
      ownership: 'COMPANY_OWNED',
      totalQuantity: 10,
      totalWeightKg: 15,
      createdByUid: 'USR-ADMIN',
      createdByName: 'اپراتور انبار',
      createdAt: okIso,
      updatedAt: okIso,
      lines: [
        {
          id: 'LINE-OK-1',
          documentId: okIssueId,
          lineNumber: 1,
          partId: 'PART-NO-HIST',
          partCode: 'PN-1001',
          partName: 'براکت بدون سابقه مصرف',
          unit: 'PCS',
          quantity: 10,
          quantityKg: 15,
          locationCode: 'MAIN-A1',
          ownership: 'COMPANY_OWNED',
          qualityStatus: 'AVAILABLE',
        },
      ],
    };
    const okRes = await postInventoryDocumentInTransaction(
      okIssue,
      { uid: 'USR-ADMIN', displayName: 'اپراتور انبار' },
      { prismaClient: mockPrisma, idempotencyKey: 'ok-issue-1' },
    );
    assert.equal(okRes.success, true, 'ISSUE from AVAILABLE must succeed');
  });

  // --------------------------------------------------------------------------
  // Case 3: PL-11 Real Cycle Count + COUNT_ADJUSTMENT + Linked SCRAP + No Fake 98.4%
  // --------------------------------------------------------------------------
  await runCase('3. PL-11 real cycle count (COUNT_ADJUSTMENT + linked SCRAP + null empty accuracy)', async () => {
    const beforeSummary = await getStockStatusCycleCountCosting();
    assert.equal(
      beforeSummary.cycleCountSummary.avgInventoryAccuracyPct,
      null,
      'Empty cycle count history MUST return avgInventoryAccuracyPct = null (never fake 98.4)',
    );

    // Current AVAILABLE balance for PART-NO-HIST in WH-MAIN is 70 (80 - 10 issued above).
    // Count 63 with reasonCode QUALITY_DEFECT => variance -7, accuracy 90%, linkedScrapQty = 7.
    const shortageRec = await submitCycleCount({
      partId: 'PART-NO-HIST',
      warehouseId: 'WH-MAIN',
      abcClass: 'A',
      countedQty: 63,
      reasonCode: 'QUALITY_DEFECT',
      countedBy: 'انباردار ارشد',
      actorUserId: 'USR-ADMIN',
      notes: 'ضایعات زنگ‌زدگی شناسایی‌شده در انبارگردانی',
    });

    assert.equal(shortageRec.systemQty, 70);
    assert.equal(shortageRec.countedQty, 63);
    assert.equal(shortageRec.varianceQty, -7);
    assert.equal(shortageRec.accuracyPct, 90);
    assert.equal(shortageRec.linkedScrapQty, 7);
    assert.ok(shortageRec.adjustmentDocId && shortageRec.adjustmentDocNumber, 'Must create COUNT_ADJUSTMENT doc');
    assert.ok(shortageRec.scrapDocId && shortageRec.scrapDocNumber, 'Must create linked SCRAP doc for QUALITY_DEFECT');

    const adjDoc = mockPrisma.__state.inventoryDocuments.find((d: any) => d.id === shortageRec.adjustmentDocId);
    assert.equal(adjDoc?.documentType, 'COUNT_ADJUSTMENT');
    assert.equal(adjDoc?.postingStatus, 'POSTED');

    const scrapDoc = mockPrisma.__state.inventoryDocuments.find((d: any) => d.id === shortageRec.scrapDocId);
    assert.equal(scrapDoc?.documentType, 'SCRAP');
    assert.equal(scrapDoc?.postingStatus, 'POSTED');

    const availBal = mockPrisma.__state.stockBalances.find(
      (b: any) => b.partId === 'PART-NO-HIST' && b.warehouseId === 'WH-MAIN' && b.qualityStatus === 'AVAILABLE',
    );
    assert.equal(Number(availBal.quantityOnHand), 63, 'AVAILABLE StockBalance must be reduced to 63');

    const scrapBal = mockPrisma.__state.stockBalances.find(
      (b: any) => b.partId === 'PART-NO-HIST' && b.warehouseId === 'WH-MAIN' && b.qualityStatus === 'SCRAP',
    );
    assert.equal(Number(scrapBal?.quantityOnHand), 7, 'SCRAP StockBalance must record 7');

    const afterShortage = await getStockStatusCycleCountCosting();
    assert.equal(afterShortage.cycleCountSummary.avgInventoryAccuracyPct, 90);

    // Positive surplus count: 63 -> 68 with COUNT_RECONCILIATION => +5, no SCRAP doc
    const surplusRec = await submitCycleCount({
      partId: 'PART-NO-HIST',
      warehouseId: 'WH-MAIN',
      abcClass: 'A',
      countedQty: 68,
      reasonCode: 'COUNT_RECONCILIATION',
      countedBy: 'انباردار ارشد',
      actorUserId: 'USR-ADMIN',
    });
    assert.equal(surplusRec.varianceQty, 5);
    assert.equal(surplusRec.linkedScrapQty, 0);
    assert.ok(surplusRec.adjustmentDocId);
    assert.equal(surplusRec.scrapDocId, null, 'Surplus count must NOT create a SCRAP document');
    const availBalAfterSurplus = mockPrisma.__state.stockBalances.find(
      (b: any) => b.partId === 'PART-NO-HIST' && b.warehouseId === 'WH-MAIN' && b.qualityStatus === 'AVAILABLE',
    );
    assert.equal(Number(availBalAfterSurplus.quantityOnHand), 68, 'AVAILABLE StockBalance must increase to 68');
  });

  // --------------------------------------------------------------------------
  // Case 4: PL-08 CONWIP HOLD Gate Enforcement + overrideConwipHold AuditLog
  // --------------------------------------------------------------------------
  await runCase('4. PL-08 CONWIP HOLD 409 block & overrideConwipHold AuditLog in MO + Proposal release', async () => {
    // Configure 'سالن پرس سنگین' with wipCap=1 and gateStatus='HOLD'.
    // Note: MO-LINKED-1 is already RELEASED on MCH-PRESS-1 (hallLocation='سالن پرس سنگین') => openCount = 1 >= 1!
    const cfg = await saveConwipCap('HALL-PRESS-HEAVY', 'سالن پرس سنگین', 1, 'CONWIP', 'HOLD', 'مدیر تولید');
    assert.equal(cfg.gateStatus, 'HOLD');
    assert.equal(cfg.wipCap, 1);

    const capSnapshot = await getCapacitySmedConwip();
    const hallCard = capSnapshot.conwipLines.find((l) => l.lineName === 'سالن پرس سنگین');
    assert.ok(hallCard, 'Hall must appear in CONWIP lines');
    assert.equal(hallCard.gateStatus, 'HOLD');
    assert.equal(hallCard.currentWipCount, 1);

    // 4a. createManufacturingOrderDb WITHOUT override -> MUST throw 409
    let moBlockedErr: any = null;
    try {
      await createManufacturingOrderDb({
        partId: 'PART-NO-HIST',
        partCode: 'PN-1001',
        partName: 'براکت بدون سابقه مصرف',
        routingId: 'ROUTE-1',
        targetQuantity: 50,
        startDate: new Date().toISOString().slice(0, 10),
        dueDate: new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10),
        createdByUserId: 'USR-ADMIN',
        createdBy: 'مدیر تولید',
        allowCompatibilityWarnings: true,
      });
    } catch (err) {
      moBlockedErr = err;
    }
    assert.ok(moBlockedErr instanceof WipServiceError, 'createManufacturingOrderDb must throw WipServiceError');
    assert.equal(moBlockedErr.statusCode, 409, 'CONWIP HOLD block must return HTTP 409');

    // 4b. createManufacturingOrderDb WITH overrideConwipHold -> MUST succeed & log AuditLog
    const auditBeforeMo = mockPrisma.__state.auditLogs.length;
    const createdMo = await createManufacturingOrderDb({
      partId: 'PART-NO-HIST',
      partCode: 'PN-1001',
      partName: 'براکت بدون سابقه مصرف',
      routingId: 'ROUTE-1',
      targetQuantity: 50,
      startDate: new Date().toISOString().slice(0, 10),
      dueDate: new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10),
      createdByUserId: 'USR-ADMIN',
      createdBy: 'مدیر تولید',
      allowCompatibilityWarnings: true,
      overrideConwipHold: true,
      overrideConwipReason: 'سفارش فوری خط ساپکو',
    });
    assert.ok(createdMo.id, 'Overridden MO must be created');
    const overrideLogMo = mockPrisma.__state.auditLogs
      .slice(auditBeforeMo)
      .find((a: any) => a.action === 'CONWIP_HOLD_OVERRIDE');
    assert.ok(overrideLogMo, 'overrideConwipHold MUST write an AuditLog with action=CONWIP_HOLD_OVERRIDE');

    // 4c. releaseRelationalPlanProposal WITHOUT override -> MUST throw PlanningControlError 409
    let propBlockedErr: any = null;
    try {
      await releaseRelationalPlanProposal('PROP-1', 'مدیر برنامه‌ریزی', {
        skipDemandCurrencyCheck: true,
      });
    } catch (err) {
      propBlockedErr = err;
    }
    assert.ok(
      propBlockedErr instanceof PlanningControlError,
      'releaseRelationalPlanProposal must throw PlanningControlError on CONWIP HOLD',
    );
    assert.equal(propBlockedErr.statusCode, 409);
    assert.equal(propBlockedErr.code, 'CONWIP_HOLD_EXCEEDED');

    // 4d. releaseRelationalPlanProposal WITH overrideConwipHold -> MUST succeed & write AuditLog
    const auditBeforeProp = mockPrisma.__state.auditLogs.length;
    const released = await releaseRelationalPlanProposal('PROP-1', 'مدیر برنامه‌ریزی', {
      skipDemandCurrencyCheck: true,
      overrideConwipHold: true,
      overrideReason: 'تایید کمیته تولید',
      actorUserId: 'USR-ADMIN',
    });
    assert.ok(released.plan?.id, 'Overridden proposal release must create ProductionPlan');
    const overrideLogProp = mockPrisma.__state.auditLogs
      .slice(auditBeforeProp)
      .find((a: any) => a.action === 'CONWIP_HOLD_OVERRIDE' && a.entityName === 'ProductionPlanProposal');
    assert.ok(overrideLogProp, 'Proposal CONWIP override MUST write AuditLog');
  });

  // --------------------------------------------------------------------------
  // Case 5: PL-09 Real Relational FK Pegging — Zero Loose partId Matching
  // --------------------------------------------------------------------------
  await runCase('5. PL-09 real relational FK pegging (no loose partId matching)', async () => {
    // Reset PROP-1's created planLine so COL-2 remains strictly unpegged while MO-UNRELATED-2 exists for PART-NO-HIST
    mockPrisma.__state.productionPlanLines = mockPrisma.__state.productionPlanLines.filter(
      (pl: any) => pl.id === 'PLINE-1',
    );

    const mrp = await getMrpExceptionsAndPegging();
    const chainCol1 = mrp.peggingChains.find((c: any) => c.customerOrderNumber === 'ORD-1405-001');
    const chainCol2 = mrp.peggingChains.find((c: any) => c.customerOrderNumber === 'ORD-1405-002');

    assert.ok(chainCol1, 'Pegging chain for ORD-1405-001 must exist');
    assert.equal(chainCol1.supplyType, 'MO');
    assert.deepEqual(
      chainCol1.moNumbers,
      ['MO-LINKED-1'],
      'ORD-1405-001 MUST peg ONLY its FK-linked MO-LINKED-1 and NEVER MO-UNRELATED-2',
    );
    assert.ok(
      chainCol1.receiptDocNumbers.includes('RCPT-MO-001'),
      'ORD-1405-001 chain must include posted MO receipt voucher',
    );

    assert.ok(chainCol2, 'Pegging chain for ORD-1405-002 must exist');
    assert.equal(
      chainCol2.supplyType,
      'PLANNED_ORDER',
      'Unlinked order line must report PLANNED_ORDER rather than loosely matching MO-UNRELATED-2 by partId',
    );
    assert.equal(chainCol2.moNumbers.length, 0, 'Unlinked order line must have zero pegged MOs');
    assert.equal(chainCol2.supplyStatus, 'UNPEGGED');

    // Verify PR -> PurchaseRequisitionReceiptLink -> InventoryDocument pegging
    const prChain = mrp.peggingChains.find((c: any) => c.prNumbers?.includes('PR-1405-001'));
    assert.ok(prChain, 'PR pegging chain from PurchaseRequisitionLine must exist');
    assert.ok(
      prChain.receiptDocNumbers.includes('GRN-PR-001'),
      'PR pegging chain must surface GRN-PR-001 from PurchaseRequisitionReceiptLink',
    );
  });

  console.log(`\n🎉 ALL ${passed}/5 PLANNING & INVENTORY CONTROL REALIZATION TESTS PASSED.`);
}

main()
  .catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
  })
  .finally(() => {
    __setAdvancedPlanningPrismaForTests(null);
    __setProductionWipPrismaForTests(null);
    __setRelationalPlanProposalPrismaForTests(null);
  });
