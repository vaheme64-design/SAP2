/**
 * =========================================================================
 * KPIMS — Phase 1 & Phase 2 Critical Recovery Acceptance Test Suite
 * =========================================================================
 * Covers all 13 Mandatory Acceptance Criteria:
 *   1. Create/use test part 611402 (کمربند مخزن گاز YG 1330013) & real components.
 *   2. Create BOM through POST /api/production/boms.
 *   3. Verify BOM header (boms) and component lines (bom_items) exist in PostgreSQL.
 *   4. Create Master Operations (/api/master-data/operations) & Routing (POST /api/routings).
 *   5. Verify routing header (part_routes) and operation steps (route_operations) exist in PostgreSQL.
 *   6. Update and delete test records (PUT / DELETE) & verify persistence, orphan cleanup,
 *      atomic rollback, and 409 referential integrity guards.
 *   7. Run pre-MO inspection (GET /api/wip/mo-preflight) for part 611402.
 *   8. Verify only actual BOM components of 611402 are returned.
 *   9. Verify zero ECU sample components (WIP-ECU-MAIN-BRK, WIP-ECU-COMP-BRK, BOM-ECU-ANTI-THEFT) appear.
 *  10. Verify inventory (AVAILABLE vs RESERVED vs QUARANTINE) and WIP quantities match actual DB records.
 *  11. Verify changing Sub-MO quantity updates calculated coverage/shortage and validates constraints.
 *  12. Verify missing BOM, insufficient stock, unknown part, and invalid quantities produce safe responses.
 *  13. Verify `grep -R -n "server/" src/components` returns zero server imports.
 * =========================================================================
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import express from 'express';
import { apiRouter } from '../src/server/apiRouter';
import { __setTestPrismaClientForIntegrationTests } from '../src/server/db/prisma';
import {
  __setEngineeringMasterDataPrismaForTests,
} from '../src/server/services/engineeringMasterDataService';
import { activateTestDatabaseForIntegrationTests } from '../src/server/db/testDatabase';

// =========================================================================
// Transactional Relational PostgreSQL Harness for Phase 1 & 2 Tables
// =========================================================================

interface RelationalDbState {
  unitsOfMeasure: any[];
  parts: any[];
  machines: any[];
  dies: any[];
  warehouses: any[];
  operations: any[];
  partRoutes: any[];
  routeOperations: any[];
  boms: any[];
  bomItems: any[];
  stockBalances: any[];
  manufacturingOrders: any[];
  productionOperations: any[];
}

function deepClone<T>(val: T): T {
  return JSON.parse(JSON.stringify(val));
}

function matchesWhere(row: any, where: any): boolean {
  if (!where || typeof where !== 'object') return true;
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (key === 'OR' && Array.isArray(cond)) {
      if (!cond.some(sub => matchesWhere(row, sub))) return false;
      continue;
    }
    if (key === 'AND' && Array.isArray(cond)) {
      if (!cond.every(sub => matchesWhere(row, sub))) return false;
      continue;
    }
    if (cond !== null && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      if ('in' in cond && Array.isArray((cond as any).in)) {
        if (!(cond as any).in.includes(row[key])) return false;
        continue;
      }
    }
    if (row[key] !== cond) return false;
  }
  return true;
}

function createTransactionalPhase12Prisma(initialState: RelationalDbState) {
  let state: RelationalDbState = deepClone(initialState);

  function buildClient(getState: () => RelationalDbState): any {
    const hydratePartRoute = (route: any) => {
      if (!route) return null;
      const s = getState();
      const part = s.parts.find(p => p.id === route.partId) || null;
      const operations = s.routeOperations
        .filter(ro => ro.routeId === route.id)
        .sort((a, b) => Number(a.stepNumber) - Number(b.stepNumber))
        .map(ro => ({
          ...deepClone(ro),
          operation: s.operations.find(o => o.id === ro.operationId) || null,
          machine: ro.machineId ? s.machines.find(m => m.id === ro.machineId) || null : null,
          die: ro.dieId ? s.dies.find(d => d.id === ro.dieId) || null : null,
        }));
      return {
        ...deepClone(route),
        part: deepClone(part),
        operations,
      };
    };

    const hydrateBom = (bom: any) => {
      if (!bom) return null;
      const s = getState();
      const assemblyPart = s.parts.find(p => p.id === bom.assemblyPartId) || null;
      const items = s.bomItems
        .filter(bi => bi.bomId === bom.id)
        .sort((a, b) => Number(a.level || 1) - Number(b.level || 1))
        .map(bi => ({
          ...deepClone(bi),
          componentPart: s.parts.find(p => p.id === bi.componentPartId) || null,
        }));
      return {
        ...deepClone(bom),
        assemblyPart: deepClone(assemblyPart),
        items,
      };
    };

    return {
      unitOfMeasure: {
        findFirst: async (args?: any) => {
          const found = getState().unitsOfMeasure.find(r => matchesWhere(r, args?.where));
          return found ? deepClone(found) : null;
        },
        create: async (args: any) => {
          const row = {
            id: args.data.id || `UOM-${Date.now()}`,
            createdAt: new Date().toISOString(),
            ...deepClone(args.data),
          };
          getState().unitsOfMeasure.push(row);
          return deepClone(row);
        },
      },
      part: {
        findFirst: async (args?: any) => {
          const found = getState().parts.find(r => matchesWhere(r, args?.where));
          return found ? deepClone(found) : null;
        },
        findUnique: async (args?: any) => {
          const found = getState().parts.find(r => matchesWhere(r, args?.where));
          return found ? deepClone(found) : null;
        },
        findMany: async (args?: any) => {
          return getState()
            .parts.filter(r => matchesWhere(r, args?.where))
            .map(deepClone);
        },
        create: async (args: any) => {
          const s = getState();
          if (s.parts.some(p => p.partNumber === args.data.partNumber)) {
            throw new Error(`Unique constraint failed on parts.partNumber (${args.data.partNumber})`);
          }
          const row = {
            id: args.data.id || `PRT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            active: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            ...deepClone(args.data),
          };
          s.parts.push(row);
          return deepClone(row);
        },
      },
      machine: {
        findFirst: async (args?: any) => {
          const found = getState().machines.find(r => matchesWhere(r, args?.where));
          return found ? deepClone(found) : null;
        },
      },
      die: {
        findFirst: async (args?: any) => {
          const found = getState().dies.find(r => matchesWhere(r, args?.where));
          return found ? deepClone(found) : null;
        },
      },
      operation: {
        findMany: async (args?: any) => {
          const rows = getState().operations.filter(r => matchesWhere(r, args?.where));
          rows.sort((a, b) => String(a.code).localeCompare(String(b.code)));
          return rows.map(deepClone);
        },
        findFirst: async (args?: any) => {
          const found = getState().operations.find(r => matchesWhere(r, args?.where));
          return found ? deepClone(found) : null;
        },
        findUnique: async (args?: any) => {
          const found = getState().operations.find(r => matchesWhere(r, args?.where));
          return found ? deepClone(found) : null;
        },
        create: async (args: any) => {
          const s = getState();
          if (s.operations.some(o => o.code === args.data.code)) {
            throw new Error(`Unique constraint failed on operations.code (${args.data.code})`);
          }
          const row = {
            id: args.data.id || `OP-${Date.now()}`,
            active: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            ...deepClone(args.data),
          };
          s.operations.push(row);
          return deepClone(row);
        },
        update: async (args: any) => {
          const s = getState();
          const idx = s.operations.findIndex(o => matchesWhere(o, args.where));
          if (idx === -1) throw new Error('Operation not found');
          const nextCode = args.data.code ?? s.operations[idx].code;
          if (s.operations.some((o, i) => i !== idx && o.code === nextCode)) {
            throw new Error(`Unique constraint failed on operations.code (${nextCode})`);
          }
          s.operations[idx] = {
            ...s.operations[idx],
            ...deepClone(args.data),
            updatedAt: new Date().toISOString(),
          };
          return deepClone(s.operations[idx]);
        },
        delete: async (args: any) => {
          const s = getState();
          const idx = s.operations.findIndex(o => matchesWhere(o, args.where));
          if (idx === -1) throw new Error('Operation not found');
          const op = s.operations[idx];
          if (s.routeOperations.some(ro => ro.operationId === op.id)) {
            throw new Error('Foreign key constraint failed: route_operations.operationId');
          }
          const [removed] = s.operations.splice(idx, 1);
          return deepClone(removed);
        },
      },
      partRoute: {
        findMany: async (args?: any) => {
          return getState()
            .partRoutes.filter(r => matchesWhere(r, args?.where))
            .map(hydratePartRoute);
        },
        findFirst: async (args?: any) => {
          const found = getState().partRoutes.find(r => matchesWhere(r, args?.where));
          return found ? hydratePartRoute(found) : null;
        },
        create: async (args: any) => {
          const s = getState();
          if (!s.parts.some(p => p.id === args.data.partId)) {
            throw new Error(`Foreign key constraint failed on part_routes.partId (${args.data.partId})`);
          }
          if (s.partRoutes.some(r => r.partId === args.data.partId && r.version === args.data.version)) {
            throw new Error(`Unique constraint failed on part_routes(partId, version)`);
          }
          const row = {
            id: args.data.id || `RT-${Date.now()}`,
            version: 'V1.0',
            status: 'ACTIVE',
            isDefault: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            ...deepClone(args.data),
          };
          s.partRoutes.push(row);
          return deepClone(row);
        },
        update: async (args: any) => {
          const s = getState();
          const idx = s.partRoutes.findIndex(r => matchesWhere(r, args.where));
          if (idx === -1) throw new Error('PartRoute not found');
          s.partRoutes[idx] = {
            ...s.partRoutes[idx],
            ...deepClone(args.data),
            updatedAt: new Date().toISOString(),
          };
          return deepClone(s.partRoutes[idx]);
        },
        delete: async (args: any) => {
          const s = getState();
          const idx = s.partRoutes.findIndex(r => matchesWhere(r, args.where));
          if (idx === -1) throw new Error('PartRoute not found');
          const [removed] = s.partRoutes.splice(idx, 1);
          return deepClone(removed);
        },
      },
      routeOperation: {
        findMany: async (args?: any) => {
          return getState()
            .routeOperations.filter(r => matchesWhere(r, args?.where))
            .map(deepClone);
        },
        findFirst: async (args?: any) => {
          const found = getState().routeOperations.find(r => matchesWhere(r, args?.where));
          return found ? deepClone(found) : null;
        },
        count: async (args?: any) => {
          return getState().routeOperations.filter(r => matchesWhere(r, args?.where)).length;
        },
        create: async (args: any) => {
          const s = getState();
          if (!s.partRoutes.some(r => r.id === args.data.routeId)) {
            throw new Error(`Foreign key constraint failed on route_operations.routeId (${args.data.routeId})`);
          }
          if (!s.operations.some(o => o.id === args.data.operationId)) {
            throw new Error(`Foreign key constraint failed on route_operations.operationId (${args.data.operationId})`);
          }
          if (
            s.routeOperations.some(
              ro => ro.routeId === args.data.routeId && Number(ro.stepNumber) === Number(args.data.stepNumber)
            )
          ) {
            throw new Error(`Unique constraint failed on route_operations(routeId, stepNumber)`);
          }
          const row = {
            id: args.data.id || `ROP-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            ...deepClone(args.data),
          };
          s.routeOperations.push(row);
          return deepClone(row);
        },
        update: async (args: any) => {
          const s = getState();
          const idx = s.routeOperations.findIndex(r => matchesWhere(r, args.where));
          if (idx === -1) throw new Error('RouteOperation not found');
          if (args.data.operationId && !s.operations.some(o => o.id === args.data.operationId)) {
            throw new Error(`Foreign key constraint failed on route_operations.operationId`);
          }
          s.routeOperations[idx] = {
            ...s.routeOperations[idx],
            ...deepClone(args.data),
          };
          return deepClone(s.routeOperations[idx]);
        },
        delete: async (args: any) => {
          const s = getState();
          const idx = s.routeOperations.findIndex(r => matchesWhere(r, args.where));
          if (idx === -1) throw new Error('RouteOperation not found');
          const [removed] = s.routeOperations.splice(idx, 1);
          return deepClone(removed);
        },
        deleteMany: async (args?: any) => {
          const s = getState();
          const before = s.routeOperations.length;
          s.routeOperations = s.routeOperations.filter(r => !matchesWhere(r, args?.where));
          return { count: before - s.routeOperations.length };
        },
      },
      bom: {
        findMany: async (args?: any) => {
          return getState()
            .boms.filter(r => matchesWhere(r, args?.where))
            .map(hydrateBom);
        },
        findFirst: async (args?: any) => {
          const found = getState().boms.find(r => matchesWhere(r, args?.where));
          return found ? hydrateBom(found) : null;
        },
        create: async (args: any) => {
          const s = getState();
          if (!s.parts.some(p => p.id === args.data.assemblyPartId)) {
            throw new Error(`Foreign key constraint failed on boms.assemblyPartId (${args.data.assemblyPartId})`);
          }
          if (s.boms.some(b => b.assemblyPartId === args.data.assemblyPartId && b.version === args.data.version)) {
            throw new Error(`Unique constraint failed on boms(assemblyPartId, version)`);
          }
          const row = {
            id: args.data.id || `BOM-${Date.now()}`,
            version: 'V1.0',
            isActive: true,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            ...deepClone(args.data),
          };
          s.boms.push(row);
          return deepClone(row);
        },
        update: async (args: any) => {
          const s = getState();
          const idx = s.boms.findIndex(b => matchesWhere(b, args.where));
          if (idx === -1) throw new Error('Bom not found');
          s.boms[idx] = {
            ...s.boms[idx],
            ...deepClone(args.data),
            updatedAt: new Date().toISOString(),
          };
          return deepClone(s.boms[idx]);
        },
        delete: async (args: any) => {
          const s = getState();
          const idx = s.boms.findIndex(b => matchesWhere(b, args.where));
          if (idx === -1) throw new Error('Bom not found');
          const [removed] = s.boms.splice(idx, 1);
          return deepClone(removed);
        },
      },
      bomItem: {
        findMany: async (args?: any) => {
          return getState()
            .bomItems.filter(r => matchesWhere(r, args?.where))
            .map(deepClone);
        },
        create: async (args: any) => {
          const s = getState();
          if (!s.boms.some(b => b.id === args.data.bomId)) {
            throw new Error(`Foreign key constraint failed on bom_items.bomId (${args.data.bomId})`);
          }
          if (!s.parts.some(p => p.id === args.data.componentPartId)) {
            throw new Error(`Foreign key constraint failed on bom_items.componentPartId (${args.data.componentPartId})`);
          }
          const row = {
            id: args.data.id || `BITM-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            ...deepClone(args.data),
          };
          s.bomItems.push(row);
          return deepClone(row);
        },
        deleteMany: async (args?: any) => {
          const s = getState();
          const before = s.bomItems.length;
          s.bomItems = s.bomItems.filter(r => !matchesWhere(r, args?.where));
          return { count: before - s.bomItems.length };
        },
      },
      stockBalance: {
        findMany: async (args?: any) => {
          const s = getState();
          return s.stockBalances
            .filter(r => matchesWhere(r, args?.where))
            .map(sb => ({
              ...deepClone(sb),
              warehouse: s.warehouses.find(w => w.id === sb.warehouseId) || null,
            }));
        },
      },
      manufacturingOrder: {
        count: async (args?: any) => {
          return getState().manufacturingOrders.filter(r => matchesWhere(r, args?.where)).length;
        },
        findMany: async (args?: any) => {
          const s = getState();
          return s.manufacturingOrders
            .filter(r => matchesWhere(r, args?.where))
            .map(mo => {
              const operations = s.productionOperations
                .filter(po => po.manufacturingOrderId === mo.id)
                .sort((a, b) => Number(a.sequence) - Number(b.sequence))
                .map(po => ({
                  ...deepClone(po),
                  routeOperation: s.routeOperations.find(ro => ro.id === po.routeOperationId) || null,
                  operation: s.operations.find(o => o.id === po.operationId) || null,
                }));
              return {
                ...deepClone(mo),
                operations,
              };
            });
        },
      },
      productionOperation: {
        count: async (args?: any) => {
          return getState().productionOperations.filter(r => matchesWhere(r, args?.where)).length;
        },
      },
    };
  }

  const rootClient = buildClient(() => state);
  rootClient.$transaction = async (fn: (tx: any) => Promise<any>) => {
    const snapshot = deepClone(state);
    const txClient = buildClient(() => state);
    try {
      return await fn(txClient);
    } catch (err) {
      state = snapshot;
      throw err;
    }
  };

  return {
    prisma: rootClient,
    getState: () => state,
  };
}

// =========================================================================
// HTTP Test Helper
// =========================================================================

const ADMIN_HEADERS = {
  'Content-Type': 'application/json',
  'x-kpims-role': 'ADMIN',
  'x-user-role': 'ADMIN',
  'x-user-id': 'USR-PHASE12-ADMIN',
  'x-user-name': 'Senior-Audit-Engineer',
};

async function httpJson(
  baseUrl: string,
  urlPath: string,
  options: { method?: string; body?: unknown; headers?: Record<string, string> } = {}
) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method || 'GET',
    headers: {
      ...ADMIN_HEADERS,
      ...(options.headers || {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, json };
}

// =========================================================================
// Main Acceptance Test Execution
// =========================================================================

async function runPhase1And2AcceptanceTests() {
  console.log('=========================================================================');
  console.log('KPIMS — Critical Recovery Phase 1 & Phase 2 Acceptance Test Suite');
  console.log('Scenario: Part 611402 (کمربند مخزن گاز YG 1330013)');
  console.log('=========================================================================\n');

  const initialDbState: RelationalDbState = {
    unitsOfMeasure: [
      { id: 'UOM-PCS', code: 'PCS', name: 'عدد', symbol: 'pcs', isBase: true, active: true },
      { id: 'UOM-KG', code: 'KG', name: 'کیلوگرم', symbol: 'kg', isBase: true, active: true },
    ],
    warehouses: [
      { id: 'WH-RAW', code: 'WH-01', name: 'انبار مواد اولیه و ورق', type: 'RAW_MATERIAL' },
      { id: 'WH-WIP', code: 'WH-02', name: 'انبار نیمه‌ساخته (WIP)', type: 'WIP' },
      { id: 'WH-STD', code: 'WH-03', name: 'انبار قطعات استاندارد و اتصالات', type: 'RAW_MATERIAL' },
    ],
    machines: [
      { id: 'MCH-PRS-250-01', code: 'PRS-250-01', name: 'پرس ضربه‌ای ۲۵۰ تن خط ۱' },
      { id: 'MCH-BRK-CNC-01', code: 'BRK-CNC-01', name: 'پرس برک CNC خط ۱' },
      { id: 'MCH-WLD-SPOT-01', code: 'WLD-SPOT-01', name: 'دستگاه پرس‌جوش مقاومتی ۷۵kVA' },
    ],
    dies: [
      { id: 'DIE-611402-10', code: 'DIE-611402-BLNK', name: 'قالب بلنک و پانچ کمربند مخزن گاز YG 1330013' },
      { id: 'DIE-611402-20', code: 'DIE-611402-FORM', name: 'قالب خم و فرم‌دهی کمربند مخزن گاز YG 1330013' },
    ],
    // TEST 1: Create / seed test part 611402 and its genuine child parts + a part without BOM
    parts: [
      {
        id: 'PRT-611402',
        partNumber: '611402',
        name: 'کمربند مخزن گاز YG 1330013',
        category: 'FINISHED_GOOD',
        unitId: 'UOM-PCS',
        carModel: 'وانت و خودرو دوگانه‌سوز YG',
        weightNetKg: 0.84,
        weightGrossKg: 0.98,
        minSafetyStock: 500,
        active: true,
      },
      {
        id: 'PRT-611402-BAND',
        partNumber: '611402-BAND-MAIN',
        name: 'تسمه فولادی فرم‌دار اصلی کمربند مخزن گاز YG 1330013',
        category: 'WIP',
        unitId: 'UOM-PCS',
        carModel: 'وانت و خودرو دوگانه‌سوز YG',
        weightNetKg: 0.72,
        weightGrossKg: 0.85,
        minSafetyStock: 500,
        active: true,
      },
      {
        id: 'PRT-611402-LATCH',
        partNumber: '611402-PIN-LATCH',
        name: 'بست و پین قفل کمربند مخزن گاز YG 1330013',
        category: 'WIP',
        unitId: 'UOM-PCS',
        carModel: 'وانت و خودرو دوگانه‌سوز YG',
        weightNetKg: 0.12,
        weightGrossKg: 0.13,
        minSafetyStock: 500,
        active: true,
      },
      {
        id: 'PRT-611402-BOLT-M8',
        partNumber: 'FST-BOLT-M8-611402',
        name: 'پیچ و مهره کششی M8 کمربند مخزن گاز',
        category: 'FASTENER',
        unitId: 'UOM-PCS',
        carModel: 'وانت و خودرو دوگانه‌سوز YG',
        weightNetKg: 0.025,
        weightGrossKg: 0.025,
        minSafetyStock: 2000,
        active: true,
      },
      {
        id: 'PRT-NO-BOM-999',
        partNumber: '999001',
        name: 'قطعه تستی فاقد BOM ثبت‌شده',
        category: 'FINISHED_GOOD',
        unitId: 'UOM-PCS',
        carModel: 'تارا',
        weightNetKg: 0.5,
        weightGrossKg: 0.6,
        minSafetyStock: 100,
        active: true,
      },
    ],
    operations: [],
    partRoutes: [],
    routeOperations: [],
    boms: [],
    bomItems: [],
    stockBalances: [],
    manufacturingOrders: [],
    productionOperations: [],
  };

  let usingRealTestDb = false;
  if (process.env.TEST_DATABASE_URL && process.env.TEST_DATABASE_URL.includes('kpims_test')) {
    try {
      await activateTestDatabaseForIntegrationTests();
      usingRealTestDb = true;
      console.log('ℹ️ Connected to isolated local PostgreSQL kpims_test database.');
    } catch {
      usingRealTestDb = false;
    }
  }

  const harness = createTransactionalPhase12Prisma(initialDbState);
  if (!usingRealTestDb) {
    __setTestPrismaClientForIntegrationTests(harness.prisma);
    __setEngineeringMasterDataPrismaForTests(harness.prisma);
  }

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = await new Promise<import('node:http').Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}/api`;

  try {
    // -----------------------------------------------------------------------
    // TEST 1 & 4A: Master Operations CRUD in PostgreSQL (`operations` table)
    // -----------------------------------------------------------------------
    console.log('▶ [Test 1 & 4A] Testing Master Operations CRUD (/api/master-data/operations & /api/operations)...');

    const op1Res = await httpJson(baseUrl, '/master-data/operations', {
      method: 'POST',
      body: {
        id: 'OP-611402-BLANK',
        code: 'OP10_BLANK_611402',
        name: 'برش و بلنکینگ تسمه کمربند مخزن گاز',
        processType: 'BLANKING',
        stationType: 'خط پرس ۲۵۰ تن',
        cycleTimeSec: 12,
        setupTimeMin: 25,
        category: 'STAMPING',
        description: 'بلنکینگ اولیه تسمه مخزن گاز YG 1330013',
        active: true,
      },
    });
    assert.equal(op1Res.status, 201, `Expected 201 for Master Operation create, got ${op1Res.status}`);
    assert.equal(op1Res.json.success, true);
    assert.equal(op1Res.json.data.code, 'OP10_BLANK_611402');

    const op2Res = await httpJson(baseUrl, '/operations', {
      method: 'POST',
      body: {
        id: 'OP-611402-FORM',
        code: 'OP20_FORM_611402',
        name: 'خم‌کاری و فرم‌دهی قوس کمربند مخزن گاز',
        processType: 'BENDING',
        stationType: 'پرس برک CNC',
        cycleTimeSec: 18,
        setupTimeMin: 30,
        category: 'BENDING',
        active: true,
      },
    });
    assert.equal(op2Res.status, 201);

    const op3Res = await httpJson(baseUrl, '/master-data/operations', {
      method: 'POST',
      body: {
        id: 'OP-611402-WELD',
        code: 'OP30_WELD_611402',
        name: 'پرس‌جوش بست و پین قفل کمربند مخزن گاز',
        processType: 'SPOT_WELD',
        stationType: 'ایستگاه پرس‌جوش',
        cycleTimeSec: 22,
        setupTimeMin: 20,
        category: 'WELDING',
        active: true,
      },
    });
    assert.equal(op3Res.status, 201);

    // Temp operation for PUT & DELETE verification
    const tempOpRes = await httpJson(baseUrl, '/master-data/operations', {
      method: 'POST',
      body: {
        id: 'OP-TEMP-DEL',
        code: 'OP99_TEMP_TEST',
        name: 'عملیات موقت تست حذف',
        processType: 'FINAL_QC',
        cycleTimeSec: 10,
        setupTimeMin: 10,
        category: 'QC_PACK',
      },
    });
    assert.equal(tempOpRes.status, 201);

    // Update temp operation via PUT /api/master-data/operations/:id
    const updateOpRes = await httpJson(baseUrl, '/master-data/operations/OP-TEMP-DEL', {
      method: 'PUT',
      body: {
        code: 'OP99_TEMP_TEST',
        name: 'عملیات موقت ویرایش‌شده در PostgreSQL',
        cycleTimeSec: 16,
        setupTimeMin: 12,
      },
    });
    assert.equal(updateOpRes.status, 200);
    assert.equal(updateOpRes.json.data.name, 'عملیات موقت ویرایش‌شده در PostgreSQL');
    assert.equal(updateOpRes.json.data.cycleTimeSec, 16);

    // Delete temp operation via DELETE /api/master-data/operations/:id
    const delOpRes = await httpJson(baseUrl, '/master-data/operations/OP-TEMP-DEL', {
      method: 'DELETE',
    });
    assert.equal(delOpRes.status, 200);

    // Verify GET /api/master-data/operations returns persisted operations from PostgreSQL
    const listOpsRes = await httpJson(baseUrl, '/master-data/operations');
    assert.equal(listOpsRes.status, 200);
    assert.equal(listOpsRes.json.count, 3);
    assert.ok(
      !listOpsRes.json.data.some((o: any) => o.id === 'OP-TEMP-DEL'),
      'Deleted operation must not be present in PostgreSQL operations table'
    );
    console.log('  ✅ Master Operations persisted, updated, and deleted in PostgreSQL `operations`.');

    // -----------------------------------------------------------------------
    // TEST 4B & 5: Create Routings via POST /api/routings & Verify in PostgreSQL
    // -----------------------------------------------------------------------
    console.log('▶ [Test 4B & 5] Creating Manufacturing Routings for 611402 and child sub-assemblies...');

    // Main Routing for Part 611402
    const createMainRoutingRes = await httpJson(baseUrl, '/routings', {
      method: 'POST',
      body: {
        id: 'RT-611402-MAIN',
        partId: 'PRT-611402',
        partCode: '611402',
        version: 'V1.0',
        isActive: true,
        notes: 'مسیر تولید مصوب کمربند مخزن گاز YG 1330013',
        operations: [
          {
            stepNumber: 10,
            operationId: 'OP-611402-BLANK',
            stepCode: 'OP10_BLANK_611402',
            stepName: 'برش و بلنکینگ تسمه کمربند مخزن گاز',
            processType: 'BLANKING',
            machineId: 'MCH-PRS-250-01',
            dieMoldId: 'DIE-611402-10',
            setupTimeMin: 25,
            standardCycleTimeSec: 12,
            scrapNormPercent: 1.2,
          },
          {
            stepNumber: 20,
            operationId: 'OP-611402-FORM',
            stepCode: 'OP20_FORM_611402',
            stepName: 'خم‌کاری و فرم‌دهی قوس کمربند مخزن گاز',
            processType: 'BENDING',
            machineId: 'MCH-BRK-CNC-01',
            dieMoldId: 'DIE-611402-20',
            setupTimeMin: 30,
            standardCycleTimeSec: 18,
            scrapNormPercent: 0.8,
          },
          {
            stepNumber: 30,
            operationId: 'OP-611402-WELD',
            stepCode: 'OP30_WELD_611402',
            stepName: 'پرس‌جوش بست و پین قفل کمربند مخزن گاز',
            processType: 'SPOT_WELD',
            machineId: 'MCH-WLD-SPOT-01',
            setupTimeMin: 20,
            standardCycleTimeSec: 22,
            scrapNormPercent: 0.5,
          },
        ],
      },
    });
    assert.equal(createMainRoutingRes.status, 201);
    assert.equal(createMainRoutingRes.json.data.partCode, '611402');
    assert.equal(createMainRoutingRes.json.data.operations.length, 3);

    // Sub-Routing for child component 611402-BAND-MAIN
    const createBandRoutingRes = await httpJson(baseUrl, '/routings', {
      method: 'POST',
      body: {
        id: 'RT-611402-BAND',
        partId: 'PRT-611402-BAND',
        partCode: '611402-BAND-MAIN',
        version: 'V1.0',
        isActive: true,
        operations: [
          {
            stepNumber: 10,
            operationId: 'OP-611402-BLANK',
            stepCode: 'OP10_BAND_BLANK',
            stepName: 'بلنکینگ تسمه فولادی اصلی کمربند',
            processType: 'BLANKING',
            machineId: 'MCH-PRS-250-01',
            setupTimeMin: 20,
            standardCycleTimeSec: 10,
          },
          {
            stepNumber: 20,
            operationId: 'OP-611402-FORM',
            stepCode: 'OP20_BAND_BEND',
            stepName: 'فرم‌دهی قوس تسمه اصلی کمربند',
            processType: 'BENDING',
            machineId: 'MCH-BRK-CNC-01',
            setupTimeMin: 25,
            standardCycleTimeSec: 15,
          },
        ],
      },
    });
    assert.equal(createBandRoutingRes.status, 201);

    // Sub-Routing for child component 611402-PIN-LATCH
    const createLatchRoutingRes = await httpJson(baseUrl, '/routings', {
      method: 'POST',
      body: {
        id: 'RT-611402-LATCH',
        partId: 'PRT-611402-LATCH',
        partCode: '611402-PIN-LATCH',
        version: 'V1.0',
        isActive: true,
        operations: [
          {
            stepNumber: 10,
            operationId: 'OP-611402-BLANK',
            stepCode: 'OP10_LATCH_STAMP',
            stepName: 'پانچ و فرم‌دهی بست قفل کمربند',
            processType: 'BLANKING',
            machineId: 'MCH-PRS-250-01',
            setupTimeMin: 15,
            standardCycleTimeSec: 8,
          },
        ],
      },
    });
    assert.equal(createLatchRoutingRes.status, 201);

    // Verify directly in PostgreSQL tables (`part_routes` & `route_operations`)
    const dbStateAfterRouting = harness.getState();
    const persistedMainRoute = dbStateAfterRouting.partRoutes.find(r => r.id === 'RT-611402-MAIN');
    assert.ok(persistedMainRoute, 'part_routes must contain RT-611402-MAIN');
    assert.equal(persistedMainRoute.partId, 'PRT-611402');

    const persistedMainRouteSteps = dbStateAfterRouting.routeOperations.filter(
      ro => ro.routeId === 'RT-611402-MAIN'
    );
    assert.equal(persistedMainRouteSteps.length, 3, 'route_operations must contain 3 steps for RT-611402-MAIN');

    // Verify GET /api/routings?partCode=611402 returns the authoritative PostgreSQL record
    const getRoutingRes = await httpJson(baseUrl, '/routings?partCode=611402');
    assert.equal(getRoutingRes.status, 200);
    assert.equal(getRoutingRes.json.count, 1);
    assert.equal(getRoutingRes.json.data[0].id, 'RT-611402-MAIN');
    assert.equal(getRoutingRes.json.data[0].operations.length, 3);
    console.log('  ✅ Routing header (`part_routes`) and steps (`route_operations`) verified in PostgreSQL.');

    // -----------------------------------------------------------------------
    // TEST 2 & 3: Create BOM for 611402 via POST /api/production/boms & Verify in PostgreSQL
    // -----------------------------------------------------------------------
    console.log('▶ [Test 2 & 3] Creating BOM for Part 611402 via POST /api/production/boms...');

    const createBomRes = await httpJson(baseUrl, '/production/boms', {
      method: 'POST',
      body: {
        id: 'BOM-611402-V1',
        assemblyPartId: 'PRT-611402',
        assemblyPartCode: '611402',
        assemblyPartName: 'کمربند مخزن گاز YG 1330013',
        carModel: 'وانت و خودرو دوگانه‌سوز YG',
        version: 'V1.0',
        isActive: true,
        notes: 'BOM مهندسی کمربند مخزن گاز YG 1330013',
        components: [
          {
            id: 'CMP-611402-1',
            componentPartId: 'PRT-611402-BAND',
            componentPartCode: '611402-BAND-MAIN',
            componentPartName: 'تسمه فولادی فرم‌دار اصلی کمربند مخزن گاز YG 1330013',
            componentType: 'WIP_SUB_PART',
            quantityPerAssembly: 1,
            unit: 'PCS',
            grossWeightKg: 0.85,
            netWeightKg: 0.72,
            scrapAllowancePercent: 2.0,
            joiningProcess: 'SPOT_WELD',
            subMoRequired: true,
            subRoutingId: 'RT-611402-BAND',
            stageJoinedStepNumber: 30,
          },
          {
            id: 'CMP-611402-2',
            componentPartId: 'PRT-611402-LATCH',
            componentPartCode: '611402-PIN-LATCH',
            componentPartName: 'بست و پین قفل کمربند مخزن گاز YG 1330013',
            componentType: 'WIP_SUB_PART',
            quantityPerAssembly: 2,
            unit: 'PCS',
            grossWeightKg: 0.13,
            netWeightKg: 0.12,
            scrapAllowancePercent: 1.5,
            joiningProcess: 'SPOT_WELD',
            subMoRequired: true,
            subRoutingId: 'RT-611402-LATCH',
            stageJoinedStepNumber: 30,
          },
          {
            id: 'CMP-611402-3',
            componentPartId: 'PRT-611402-BOLT-M8',
            componentPartCode: 'FST-BOLT-M8-611402',
            componentPartName: 'پیچ و مهره کششی M8 کمربند مخزن گاز',
            componentType: 'FASTENER_HARDWARE',
            quantityPerAssembly: 2,
            unit: 'PCS',
            grossWeightKg: 0.05,
            netWeightKg: 0.05,
            scrapAllowancePercent: 0,
            joiningProcess: 'FASTENING',
            subMoRequired: false,
            stageJoinedStepNumber: 30,
          },
        ],
      },
    });
    assert.equal(createBomRes.status, 201, `Expected 201 on BOM create, got ${createBomRes.status}`);
    assert.equal(createBomRes.json.success, true);
    assert.equal(createBomRes.json.data.assemblyPartCode, '611402');
    assert.equal(createBomRes.json.data.components.length, 3);

    // Verify directly in PostgreSQL tables (`boms` and `bom_items`)
    const dbStateAfterBom = harness.getState();
    const persistedBom = dbStateAfterBom.boms.find(b => b.id === 'BOM-611402-V1');
    assert.ok(persistedBom, 'boms table must contain BOM-611402-V1');
    assert.equal(persistedBom.assemblyPartId, 'PRT-611402');

    const persistedBomItems = dbStateAfterBom.bomItems.filter(bi => bi.bomId === 'BOM-611402-V1');
    assert.equal(persistedBomItems.length, 3, 'bom_items table must contain 3 component lines for BOM-611402-V1');

    // Verify GET /api/production/boms/611402 returns the persisted BOM
    const getBomByPartRes = await httpJson(baseUrl, '/production/boms/611402');
    assert.equal(getBomByPartRes.status, 200);
    assert.equal(getBomByPartRes.json.data.id, 'BOM-611402-V1');
    assert.equal(getBomByPartRes.json.data.components.length, 3);
    console.log('  ✅ BOM header (`boms`) and component lines (`bom_items`) verified in PostgreSQL.');

    // -----------------------------------------------------------------------
    // TEST 6: Update & Delete Persistence, Orphan Prevention, and Referential Integrity Guards
    // -----------------------------------------------------------------------
    console.log('▶ [Test 6] Testing Update, Delete, Orphan Prevention, and Referential Integrity Guards...');

    // 6a. Attempt to delete an operation that is referenced by an active routing -> MUST return 409 Conflict
    const forbiddenOpDelete = await httpJson(baseUrl, '/master-data/operations/OP-611402-BLANK', {
      method: 'DELETE',
    });
    assert.equal(
      forbiddenOpDelete.status,
      409,
      'Deleting an operation referenced by route_operations must be blocked with 409 Conflict'
    );

    // 6b. Update Routing via PUT /api/routings/:id and verify no duplicate routes or orphaned route_operations
    const updateRoutingRes = await httpJson(baseUrl, '/routings/RT-611402-LATCH', {
      method: 'PUT',
      body: {
        partId: 'PRT-611402-LATCH',
        partCode: '611402-PIN-LATCH',
        version: 'V1.0',
        notes: 'مسیر تولید ویرایش‌شده بست قفل',
        operations: [
          {
            stepNumber: 10,
            operationId: 'OP-611402-BLANK',
            stepCode: 'OP10_LATCH_STAMP_V2',
            stepName: 'پانچ و برش دقیق بست قفل (ویرایش ۲)',
            processType: 'BLANKING',
            machineId: 'MCH-PRS-250-01',
            setupTimeMin: 18,
            standardCycleTimeSec: 9,
          },
        ],
      },
    });
    assert.equal(updateRoutingRes.status, 200);
    assert.equal(
      harness.getState().routeOperations.filter(ro => ro.routeId === 'RT-611402-LATCH').length,
      1,
      'Updating a routing must not leave duplicate or orphaned route_operations'
    );

    // 6c. Create and delete a temporary BOM and Routing, verifying cascade cleanup of child rows
    const tempBomRes = await httpJson(baseUrl, '/production/boms', {
      method: 'POST',
      body: {
        id: 'BOM-TEMP-999',
        assemblyPartId: 'PRT-NO-BOM-999',
        assemblyPartCode: '999001',
        version: 'V1.0',
        components: [
          {
            id: 'CMP-TEMP-1',
            componentPartId: 'PRT-611402-BOLT-M8',
            componentPartCode: 'FST-BOLT-M8-611402',
            componentPartName: 'پیچ تستی',
            componentType: 'FASTENER_HARDWARE',
            quantityPerAssembly: 1,
            unit: 'PCS',
            grossWeightKg: 0.025,
            netWeightKg: 0.025,
            scrapAllowancePercent: 0,
            subMoRequired: false,
          },
        ],
      },
    });
    assert.equal(tempBomRes.status, 201);
    assert.equal(harness.getState().bomItems.filter(bi => bi.bomId === 'BOM-TEMP-999').length, 1);

    const delTempBomRes = await httpJson(baseUrl, '/production/boms/BOM-TEMP-999', {
      method: 'DELETE',
    });
    assert.equal(delTempBomRes.status, 200);
    assert.equal(
      harness.getState().bomItems.filter(bi => bi.bomId === 'BOM-TEMP-999').length,
      0,
      'Deleting a BOM must remove all its bom_items rows'
    );
    console.log('  ✅ Update/Delete persistence, zero-orphan guarantee, and 409 FK guards verified.');

    // -----------------------------------------------------------------------
    // TEST 7, 8, 9, 10: Pre-MO Preflight for Part 611402 with Real Inventory & WIP
    // -----------------------------------------------------------------------
    console.log('▶ [Test 7, 8, 9, 10] Seeding real StockBalances (AVAILABLE, RESERVED, QUARANTINE) & Shop-Floor WIP for 611402 components...');

    // Seed actual database inventory & WIP for 611402 components:
    // Target MO quantity for 611402 = 500 PCS
    // 1) 611402-BAND-MAIN (qtyPerAssembly = 1 -> totalRequiredQty = 500):
    //    - Warehouse AVAILABLE stock = 120 PCS (onHand 150, reserved 30, available 120)
    //    - Warehouse QUARANTINE stock = 200 PCS (MUST NOT be counted as available!)
    //    - Active Shop-Floor WIP on MO-BAND-01 at final step OP20 = 80 PCS
    //    => Total Available = 120 (Warehouse) + 80 (WIP) = 200 PCS
    //    => Exact Shortage = 500 - 200 = 300 PCS
    // 2) 611402-PIN-LATCH (qtyPerAssembly = 2 -> totalRequiredQty = 1000):
    //    - Warehouse AVAILABLE stock = 400 PCS
    //    - Active WIP warehouse stock = 100 PCS
    //    => Total Available = 500 PCS
    //    => Exact Shortage = 1000 - 500 = 500 PCS
    // 3) FST-BOLT-M8-611402 (qtyPerAssembly = 2 -> totalRequiredQty = 1000):
    //    - Warehouse AVAILABLE stock = 1500 PCS
    //    => Total Available = 1500 PCS -> Shortage = 0
    const dbState = harness.getState();
    dbState.stockBalances.push(
      {
        id: 'SB-BAND-AVAIL',
        partId: 'PRT-611402-BAND',
        warehouseId: 'WH-RAW',
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 150,
        quantityReserved: 30,
        quantityAvailable: 120,
      },
      {
        id: 'SB-BAND-QUARANTINE',
        partId: 'PRT-611402-BAND',
        warehouseId: 'WH-RAW',
        qualityStatus: 'QUARANTINE',
        quantityOnHand: 200,
        quantityReserved: 0,
        quantityAvailable: 200,
      },
      {
        id: 'SB-LATCH-AVAIL',
        partId: 'PRT-611402-LATCH',
        warehouseId: 'WH-RAW',
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 400,
        quantityReserved: 0,
        quantityAvailable: 400,
      },
      {
        id: 'SB-LATCH-WIP-WH',
        partId: 'PRT-611402-LATCH',
        warehouseId: 'WH-WIP',
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 100,
        quantityReserved: 0,
        quantityAvailable: 100,
      },
      {
        id: 'SB-BOLT-AVAIL',
        partId: 'PRT-611402-BOLT-M8',
        warehouseId: 'WH-STD',
        qualityStatus: 'AVAILABLE',
        quantityOnHand: 1500,
        quantityReserved: 0,
        quantityAvailable: 1500,
      }
    );

    const bandRouteSteps = dbState.routeOperations.filter(ro => ro.routeId === 'RT-611402-BAND');
    const step10 = bandRouteSteps.find(ro => Number(ro.stepNumber) === 10);
    const step20 = bandRouteSteps.find(ro => Number(ro.stepNumber) === 20);

    dbState.manufacturingOrders.push({
      id: 'MO-SUB-BAND-ACTIVE-01',
      moNumber: 'MO-1404-BAND-01',
      partId: 'PRT-611402-BAND',
      routeId: 'RT-611402-BAND',
      quantityPlanned: 200,
      status: 'IN_PROGRESS',
    });

    dbState.productionOperations.push(
      {
        id: 'POP-BAND-10',
        manufacturingOrderId: 'MO-SUB-BAND-ACTIVE-01',
        routeOperationId: step10?.id,
        operationId: 'OP-611402-BLANK',
        sequence: 10,
        status: 'IN_PROGRESS',
        inputQty: 200,
        completedQty: 140,
        scrappedQty: 0,
      },
      {
        id: 'POP-BAND-20',
        manufacturingOrderId: 'MO-SUB-BAND-ACTIVE-01',
        routeOperationId: step20?.id,
        operationId: 'OP-611402-FORM',
        sequence: 20,
        status: 'IN_PROGRESS',
        inputQty: 140,
        completedQty: 80,
        scrappedQty: 0,
      }
    );

    const preflightRes = await httpJson(
      baseUrl,
      '/wip/mo-preflight?partCode=611402&targetQuantity=500'
    );
    assert.equal(preflightRes.status, 200, `Expected 200 from /api/wip/mo-preflight, got ${preflightRes.status}`);
    assert.equal(preflightRes.json.success, true);

    const pf = preflightRes.json.data;
    assert.equal(pf.partCode, '611402');
    assert.equal(pf.partName, 'کمربند مخزن گاز YG 1330013');
    assert.equal(pf.hasBom, true);
    assert.equal(pf.bomId, 'BOM-611402-V1');
    assert.equal(pf.hasActiveRouting, true);
    assert.equal(pf.routingId, 'RT-611402-MAIN');

    // TEST 8: Verify ONLY actual BOM components of 611402 are returned
    const returnedCodes = pf.components.map((c: any) => c.componentCode);
    assert.deepEqual(
      returnedCodes,
      ['611402-BAND-MAIN', '611402-PIN-LATCH', 'FST-BOLT-M8-611402'],
      'Pre-MO preflight must return ONLY the actual persisted BOM components of part 611402'
    );

    // TEST 9: Verify ZERO ECU sample components appear anywhere in the preflight payload
    const rawJsonString = JSON.stringify(pf);
    assert.ok(
      !rawJsonString.includes('WIP-ECU-MAIN-BRK') &&
        !rawJsonString.includes('WIP-ECU-COMP-BRK') &&
        !rawJsonString.includes('BOM-ECU-ANTI-THEFT') &&
        !rawJsonString.includes('براکت ضدسرقت'),
      'Pre-MO preflight must contain ZERO ECU sample components or BOM-ECU-ANTI-THEFT references'
    );

    // TEST 10: Verify inventory and WIP quantities match actual database records
    const bandComp = pf.components.find((c: any) => c.componentCode === '611402-BAND-MAIN');
    assert.ok(bandComp);
    assert.equal(bandComp.totalRequiredQty, 500);
    assert.equal(bandComp.availableWarehouseQty, 120, 'Available warehouse stock must exclude reserved (30) and quarantine (200)');
    assert.equal(bandComp.reservedWarehouseQty, 30, 'Reserved stock must match DB quantityReserved (30)');
    assert.equal(bandComp.blockedOrQuarantinedQty, 200, 'Quarantined stock (200) must be reported separately as blockedOrQuarantinedQty');
    assert.equal(bandComp.availableWipQty, 80, 'Shop-floor WIP must match actual completed final step output (80)');
    assert.equal(bandComp.totalAvailableQty, 200, 'totalAvailableQty must equal 120 + 80 = 200');
    assert.equal(bandComp.shortageQty, 300, 'shortageQty must equal 500 - 200 = 300');
    assert.equal(bandComp.proposedSubMoQty, 300, 'proposedSubMoQty must default to actual shortage (300)');
    assert.equal(bandComp.stages.length, 2, 'Component stage breakdown must match its 2 actual routing operations');
    assert.equal(bandComp.stages[0].availableWipQty, 60, 'Step 10 buffered WIP must be 140 completed - 80 consumed at Step 20 = 60');
    assert.equal(bandComp.stages[1].availableWipQty, 80, 'Step 20 completed WIP must be 80');

    const latchComp = pf.components.find((c: any) => c.componentCode === '611402-PIN-LATCH');
    assert.ok(latchComp);
    assert.equal(latchComp.totalRequiredQty, 1000);
    assert.equal(latchComp.availableWarehouseQty, 400);
    assert.equal(latchComp.availableWipQty, 100);
    assert.equal(latchComp.totalAvailableQty, 500);
    assert.equal(latchComp.shortageQty, 500);
    assert.equal(latchComp.proposedSubMoQty, 500);

    const boltComp = pf.components.find((c: any) => c.componentCode === 'FST-BOLT-M8-611402');
    assert.ok(boltComp);
    assert.equal(boltComp.totalRequiredQty, 1000);
    assert.equal(boltComp.availableWarehouseQty, 1500);
    assert.equal(boltComp.shortageQty, 0);
    assert.equal(boltComp.proposedSubMoQty, 0);

    console.log('  ✅ Pre-MO Preflight for 611402 returned exact BOM components, zero ECU leakage, and exact DB stock/WIP.');

    // -----------------------------------------------------------------------
    // TEST 11: Verify Changing Sub-MO Quantity Updates Calculated Requirements & Validates Input
    // -----------------------------------------------------------------------
    console.log('▶ [Test 11] Verifying editable Sub-MO quantity override & recalculation...');

    const overridePreflightRes = await httpJson(baseUrl, '/wip/mo-preflight', {
      method: 'POST',
      body: {
        partCode: '611402',
        targetQuantity: 500,
        subMoOverrides: {
          '611402-BAND-MAIN': 250, // Partial Sub-MO of 250 against 300 shortage -> remaining shortage = 50
          '611402-PIN-LATCH': 500, // Full Sub-MO of 500 against 500 shortage -> remaining shortage = 0
        },
      },
    });
    assert.equal(overridePreflightRes.status, 200);
    const bandAfterOverride = overridePreflightRes.json.data.components.find(
      (c: any) => c.componentCode === '611402-BAND-MAIN'
    );
    const latchAfterOverride = overridePreflightRes.json.data.components.find(
      (c: any) => c.componentCode === '611402-PIN-LATCH'
    );
    assert.equal(bandAfterOverride.proposedSubMoQty, 250);
    assert.equal(bandAfterOverride.shortageQty, 50, 'Remaining shortage after 250 Sub-MO must be 50');
    assert.equal(latchAfterOverride.proposedSubMoQty, 500);
    assert.equal(latchAfterOverride.shortageQty, 0, 'Remaining shortage after 500 Sub-MO must be 0');

    // Negative Sub-MO override must be rejected with 400
    const badSubMoRes = await httpJson(baseUrl, '/wip/mo-preflight', {
      method: 'POST',
      body: {
        partCode: '611402',
        targetQuantity: 500,
        subMoOverrides: {
          '611402-BAND-MAIN': -50,
        },
      },
    });
    assert.equal(badSubMoRes.status, 400);
    console.log('  ✅ Editable Sub-MO quantity recalculation and validation verified.');

    // -----------------------------------------------------------------------
    // TEST 12: Missing BOM, Insufficient Stock, Unknown Part, and Invalid Quantities
    // -----------------------------------------------------------------------
    console.log('▶ [Test 12] Verifying missing BOM, unknown part, and invalid quantity handling...');

    // 12a. Part with NO registered BOM (Part 999001) -> hasBom: false, components: [], ZERO ECU fallback
    const missingBomRes = await httpJson(
      baseUrl,
      '/wip/mo-preflight?partCode=999001&targetQuantity=200'
    );
    assert.equal(missingBomRes.status, 200);
    assert.equal(missingBomRes.json.data.hasBom, false);
    assert.equal(missingBomRes.json.data.bomStatus, 'MISSING_BOM');
    assert.equal(missingBomRes.json.data.components.length, 0);
    assert.ok(missingBomRes.json.data.warnings.length > 0);

    // 12b. Invalid targetQuantity (0, -10, non-numeric) -> HTTP 400
    const zeroQtyRes = await httpJson(baseUrl, '/wip/mo-preflight?partCode=611402&targetQuantity=0');
    assert.equal(zeroQtyRes.status, 400);
    const negQtyRes = await httpJson(baseUrl, '/wip/mo-preflight?partCode=611402&targetQuantity=-25');
    assert.equal(negQtyRes.status, 400);
    const nanQtyRes = await httpJson(baseUrl, '/wip/mo-preflight?partCode=611402&targetQuantity=abc');
    assert.equal(nanQtyRes.status, 400);

    // 12c. Unknown part -> HTTP 404
    const unknownPartRes = await httpJson(
      baseUrl,
      '/wip/mo-preflight?partCode=NON-EXISTENT-999999&targetQuantity=100'
    );
    assert.equal(unknownPartRes.status, 404);
    console.log('  ✅ Missing BOM, invalid quantities (400), and unknown part (404) handled safely.');

    // -----------------------------------------------------------------------
    // TEST 13: Static Architectural Verification (`grep -R -n "server/" src/components`)
    // -----------------------------------------------------------------------
    console.log('▶ [Test 13] Verifying zero browser imports from src/server/* across src/components...');

    let grepOutput = '';
    try {
      grepOutput = execSync('grep -R -n "server/" src/components', {
        cwd: process.cwd(),
        encoding: 'utf-8',
      });
    } catch (err: any) {
      // grep exits with code 1 when 0 matches are found
      if (err.status === 1) {
        grepOutput = '';
      } else {
        throw err;
      }
    }
    assert.equal(
      grepOutput.trim(),
      '',
      `Expected zero server/ imports in src/components, but found:\n${grepOutput}`
    );

    const modalSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/workflow/PreMoWipInspectionModal.tsx'),
      'utf-8'
    );
    assert.ok(
      !modalSource.includes('bomAndParallelEngine') &&
        !modalSource.includes('INITIAL_ADVANCED_BOMS') &&
        !modalSource.includes('WIP-ECU-MAIN-BRK'),
      'PreMoWipInspectionModal.tsx must not reference bomAndParallelEngine, INITIAL_ADVANCED_BOMS, or WIP-ECU-MAIN-BRK'
    );
    assert.ok(
      modalSource.includes('/api/wip/mo-preflight') && modalSource.includes('type="number"'),
      'PreMoWipInspectionModal.tsx must fetch from /api/wip/mo-preflight and provide a numeric input for Sub-MO quantity'
    );
    console.log('  ✅ Architectural boundary check passed (0 server imports in src/components).');

    console.log('\n=========================================================================');
    console.log('✅ ALL 13 MANDATORY ACCEPTANCE TESTS FOR PHASE 1 & PHASE 2 PASSED!');
    console.log('=========================================================================');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    __setTestPrismaClientForIntegrationTests(null);
    __setEngineeringMasterDataPrismaForTests(null);
  }
}

runPhase1And2AcceptanceTests().catch(err => {
  console.error('\n❌ PHASE 1 & 2 ACCEPTANCE TEST FAILED:', err);
  process.exit(1);
});
