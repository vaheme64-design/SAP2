/**
 * =========================================================================
 * KPIMS WP-MRP-2D — Transactional Receipt, QM, Scrap, Return, Reversal &
 * MRP Supply Netting Integration Verification (Offline — Zero Live DB Touch)
 * =========================================================================
 * Covers all 13 WP-MRP-2D behavioral guarantees end-to-end across:
 *   - inventoryLedgerService (postInventoryDocumentInTransaction, reversal, QM, SCRAP, RETURN)
 *   - purchaseRequisitionService (create, approve, order, returnPurchaseRequisitionReceipt, get)
 *   - qualityManagementService (IQC, NCR containment 344, SCRAP/RETURN dispositions)
 *   - relationalMrpReadModel (loadMrpRuntimeSnapshotFromDb in RepeatableRead)
 *   - mrpEngine (runFullMrp zero double-counting & remainingSupplyNeedQty)
 *
 * Scenarios:
 *   1. Partial & multi-receipt linking against ORDERED/APPROVED PR -> updates receivedQty,
 *      PARTIALLY_RECEIVED -> CLOSED, and preserves idempotent replay + conflict rejection.
 *   2. Receipt into QUARANTINE (full qty): stays PARTIALLY_RECEIVED (NEVER auto-closes),
 *      remainingSupplyNeedQty = 0, plannedPrQuantity = 0, quarantinedPrQuantity = req, netAvailable = 0.
 *   3. QM release (321) on quarantined PR receipt -> acceptedQty updates, PR auto-closes (CLOSED),
 *      netAvailable increases, plannedPrQuantity = 0, zero double-counting.
 *   4. QM hold (322 / 344) after full receipt -> reopens PR from CLOSED -> PARTIALLY_RECEIVED,
 *      removes usable stock from netAvailable, keeps effectiveFulfilled quarantined.
 *   5. IQC REJECTED & MRB SCRAP (including WH-SCRAP positive ledger isolation) -> rejected/scrap
 *      excluded from fulfillment, PR reopens remainingSupplyNeedQty allowing replacement receipt
 *      without 409 PR_OVER_RECEIPT_FORBIDDEN.
 *   6. Transactional supplier return (`returnPurchaseRequisitionReceipt`) -> posts RETURN doc,
 *      deducts StockBalance + PhysicalCoil + MaterialContract, logs PR_RETURN AuditLog,
 *      reopens PR remaining qty, blocks over-return (409), supports idempotent replay.
 *   7. Direct receipt reversal & QM/RETURN doc reversal -> marks PurchaseRequisitionReceiptLink.isReversed,
 *      syncs PR back cleanly, and reopens MRP supply.
 *   8. Over-receipt block (409 PR_OVER_RECEIPT_FORBIDDEN) vs explicit allowPrOverReceipt override.
 *   9. Exact unit conversions (KG <-> PCS via Part.weightNetKg / requestedWeightKg) & strict
 *      400 PR_UNIT_MISMATCH rejection without convertible weight.
 *  10. SAPCO contract mismatch rejection (409 PR_CONTRACT_MISMATCH) + coil split segments
 *      creating separate PurchaseRequisitionReceiptLinks without SAPCO quota double-counting.
 *  11. Unlinked receipt NEVER increments any PR; explicit PR reference without matching PR fails closed.
 *  12. Production consumption (`ISSUE_RAW_MATERIAL`) of accepted stock keeps PR CLOSED (no false reopening).
 *  13. End-to-end RepeatableRead `loadMrpRuntimeSnapshotFromDb` + `runFullMrp` snapshot verification.
 * =========================================================================
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  postInventoryDocumentInTransaction,
  queryDetailedStockBalancesFromDb,
  queryContractsAndSapcoAccountFromDb,
} from '../src/server/services/inventoryLedgerService';
import {
  approvePurchaseRequisition,
  createPurchaseRequisition,
  getPurchaseRequisitionByIdOrNumber,
  markPurchaseRequisitionOrdered,
  PurchaseRequisitionError,
  returnPurchaseRequisitionReceipt,
} from '../src/server/services/purchaseRequisitionService';
import {
  __setQualityPrismaForTests,
  containNonconformance,
  createNonconformanceRecord,
  createQualityInspection,
  decideQualityInspection,
  dispositionNonconformance,
  resetQualityStateForTests,
  type QualityInventoryBridge,
} from '../src/server/qualityManagementService';
import { loadMrpRuntimeSnapshotFromDb } from '../src/server/relationalMrpReadModel';
import { runFullMrp } from '../src/server/mrpEngine';
import type { InventoryDocument, PhysicalCoil, DetailedStockBalance, Part, WarehouseDefinition } from '../src/types/inventory';
import type { AdvancedBomDefinition } from '../src/types/bomAndParallelFlow';
import type { PrActorContext } from '../src/types/mrp';

if (process.env.DATABASE_URL && process.env.DATABASE_URL.trim() !== '') {
  throw new Error('ABORT: WP-MRP-2D test is strictly offline and MUST NOT run when DATABASE_URL is configured.');
}

// =========================================================================
// Unified Transactional Mock Prisma Client (All PR + Ledger + QM Tables)
// =========================================================================

interface MockDbState {
  roles: any[];
  users: any[];
  warehouses: any[];
  warehouseLocations: any[];
  units: any[];
  materials: any[];
  parts: any[];
  materialContracts: any[];
  materialLots: any[];
  physicalCoils: any[];
  contractCoilAllocations: any[];
  materialContractTransactions: any[];
  inventoryDocuments: any[];
  inventoryDocumentLines: any[];
  inventoryTransactions: any[];
  inventoryReservations: any[];
  stockBalances: any[];
  coilIssueReturnRecords: any[];
  documentSequences: any[];
  purchaseRequisitions: any[];
  purchaseRequisitionLines: any[];
  purchaseRequisitionReceiptLinks: any[];
  qualityInspections: any[];
  qualityNonconformances: any[];
  qualityReworkOrders: any[];
  qualityIdempotencyRecords: any[];
  manufacturingOrders: any[];
  productionOperations: any[];
  productionTransfers: any[];
  customerOrders: any[];
  bomComponents: any[];
  auditLogs: any[];
  sapcoAccountSummaries: any[];
  seq: number;
}

function deepClone<T>(v: T): T {
  return structuredClone(v);
}

function makeUniqueError(target: string[]): any {
  const err: any = new Error(`Unique constraint failed on (${target.join(', ')})`);
  err.code = 'P2002';
  err.meta = { target };
  return err;
}

function matchScalarOrOperator(val: any, cond: any): boolean {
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
    if ('contains' in cond && !String(val || '').includes(String(cond.contains))) return false;
    return true;
  }
  return val === cond;
}

function createUnifiedMockPrisma() {
  const now = new Date('2026-05-10T08:00:00.000Z');
  const state: MockDbState = {
    roles: [{ id: 'role-admin', code: 'ADMIN', name: 'مدیر سیستم' }],
    users: [
      { id: 'usr-admin-1', username: 'admin', fullName: 'مدیر سیستم تست', active: true, roleId: 'role-admin' },
      { id: 'usr-wh-1', username: 'wh1', fullName: 'انباردار تست', active: true, roleId: 'role-admin' },
      { id: 'usr-qc-1', username: 'qc1', fullName: 'بازرس کنترل کیفیت', active: true, roleId: 'role-admin' },
    ],
    warehouses: [
      { id: 'wh-raw', code: 'WH-RAW', name: 'انبار مواد اولیه و رول', type: 'RAW_MATERIAL', active: true },
      { id: 'wh-scrap', code: 'WH-SCRAP', name: 'انبار ضایعات کارخانه', type: 'SCRAP', active: true },
      { id: 'wh-wip', code: 'WH-WIP-PRESS', name: 'انبار جریان تولید پرس', type: 'WIP', active: true },
    ],
    warehouseLocations: [
      { id: 'loc-raw-a1', warehouseId: 'wh-raw', code: 'LOC-RAW-A1', name: 'ردیف A1', active: true },
      { id: 'loc-scrap-1', warehouseId: 'wh-scrap', code: 'SCRAP-BIN-01', name: 'ضایعات ۱', active: true },
    ],
    units: [
      { id: 'uom-kg', code: 'KG', name: 'کیلوگرم', symbol: 'kg', active: true },
      { id: 'uom-pcs', code: 'PCS', name: 'عدد', symbol: 'pcs', active: true },
      { id: 'uom-m', code: 'M', name: 'متر', symbol: 'm', active: true },
    ],
    materials: [
      { id: 'mat-dc04', grade: 'DC04', standard: 'EN10130', density: 7.85, thicknessMm: 1.5, widthMm: 1140 },
    ],
    parts: [
      {
        id: 'part-coil-dc04',
        partNumber: 'RM-COIL-DC04-1.5',
        name: 'رول ورق DC04 ضخامت 1.5mm',
        category: 'RAW_MATERIAL',
        unitId: 'uom-kg',
        materialId: 'mat-dc04',
        thicknessMm: 1.5,
        widthMm: 1140,
        weightNetKg: 1,
        weightGrossKg: 1,
        minSafetyStock: 0,
        active: true,
        carModel: 'عمومی',
      },
      {
        id: 'part-nut-m6',
        partNumber: 'FST-NUT-M6',
        name: 'مهره جوشی M6',
        category: 'RAW_MATERIAL',
        unitId: 'uom-pcs',
        materialId: null,
        thicknessMm: null,
        widthMm: null,
        weightNetKg: 0.01,
        weightGrossKg: 0.01,
        minSafetyStock: 0,
        active: true,
        carModel: 'عمومی',
      },
      {
        id: 'part-bolt-noweight',
        partNumber: 'FST-BOLT-NOWT',
        name: 'پیچ بدون وزن تعریف‌شده',
        category: 'RAW_MATERIAL',
        unitId: 'uom-pcs',
        materialId: null,
        thicknessMm: null,
        widthMm: null,
        weightNetKg: null,
        weightGrossKg: null,
        minSafetyStock: 0,
        active: true,
        carModel: 'عمومی',
      },
      {
        id: 'part-fg-bracket',
        partNumber: 'FG-BRK-DC04',
        name: 'براکت بدنه خودرو DC04',
        category: 'FINISHED_GOOD',
        unitId: 'uom-pcs',
        materialId: null,
        weightNetKg: 2,
        weightGrossKg: 2,
        minSafetyStock: 0,
        active: true,
        carModel: 'پژو ۲۰۷',
      },
    ],
    materialContracts: [
      {
        id: 'cnt-sapco-1',
        contractNumber: 'CNT-SAPCO-1405-01',
        contractType: 'MATERIAL_SUPPLY',
        status: 'ACTIVE',
        customerName: 'ساپکو',
        materialId: 'mat-dc04',
        materialGrade: 'DC04',
        thicknessMm: 1.5,
        widthMm: 1140,
        totalAllocatedWeightKg: 2000,
        receivedWeightKg: 0,
        consumedWeightKg: 0,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T23:59:59.000Z'),
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: now,
      },
      {
        id: 'cnt-sapco-2',
        contractNumber: 'CNT-SAPCO-1405-02',
        contractType: 'MATERIAL_SUPPLY',
        status: 'ACTIVE',
        customerName: 'ساپکو ۲',
        materialId: 'mat-dc04',
        materialGrade: 'DC04',
        thicknessMm: 1.5,
        widthMm: 1140,
        totalAllocatedWeightKg: 1500,
        receivedWeightKg: 0,
        consumedWeightKg: 0,
        startDate: new Date('2026-01-05T00:00:00.000Z'),
        endDate: new Date('2026-12-31T23:59:59.000Z'),
        createdAt: new Date('2026-01-05T00:00:00.000Z'),
        updatedAt: now,
      },
    ],
    materialLots: [],
    physicalCoils: [],
    contractCoilAllocations: [],
    materialContractTransactions: [],
    inventoryDocuments: [],
    inventoryDocumentLines: [],
    inventoryTransactions: [],
    inventoryReservations: [],
    stockBalances: [],
    coilIssueReturnRecords: [],
    documentSequences: [],
    purchaseRequisitions: [],
    purchaseRequisitionLines: [],
    purchaseRequisitionReceiptLinks: [],
    qualityInspections: [],
    qualityNonconformances: [],
    qualityReworkOrders: [],
    qualityIdempotencyRecords: [],
    manufacturingOrders: [],
    productionOperations: [],
    productionTransfers: [],
    customerOrders: [],
    bomComponents: [],
    auditLogs: [],
    sapcoAccountSummaries: [],
    seq: 1,
  };

  function applyUpdateData(row: any, data: Record<string, any>): void {
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      if (v && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v)) {
        if ('increment' in v) {
          row[k] = Number(row[k] || 0) + Number(v.increment);
          continue;
        }
        if ('decrement' in v) {
          row[k] = Number(row[k] || 0) - Number(v.decrement);
          continue;
        }
      }
      row[k] = v;
    }
  }

  function nextId(prefix: string, working: MockDbState): string {
    return `${prefix}-${working.seq++}`;
  }

  function hydratePart(working: MockDbState, p: any) {
    if (!p) return null;
    return {
      ...deepClone(p),
      unit: working.units.find(u => u.id === p.unitId) || null,
      material: working.materials.find(m => m.id === p.materialId) || null,
    };
  }

  function hydrateCoil(working: MockDbState, c: any) {
    if (!c) return null;
    return {
      ...deepClone(c),
      part: hydratePart(working, working.parts.find(p => p.id === c.partId)),
      material: working.materials.find(m => m.id === c.materialId) || null,
      warehouse: working.warehouses.find(w => w.id === c.warehouseId) || null,
      warehouseLocation: working.warehouseLocations.find(l => l.id === c.warehouseLocationId) || null,
      contractAllocations: working.contractCoilAllocations
        .filter(a => a.coilId === c.id)
        .map(a => ({
          ...deepClone(a),
          contract: working.materialContracts.find(ct => ct.id === a.contractId) || null,
        })),
    };
  }

  function hydrateDoc(working: MockDbState, d: any) {
    if (!d) return null;
    return {
      ...deepClone(d),
      warehouse: working.warehouses.find(w => w.id === d.warehouseId) || null,
      targetWarehouse: working.warehouses.find(w => w.id === d.targetWarehouseId) || null,
      transactions: working.inventoryTransactions
        .filter(t => t.documentId === d.id)
        .map(t => deepClone(t)),
      lines: working.inventoryDocumentLines
        .filter(l => l.documentId === d.id)
        .sort((a, b) => a.lineNumber - b.lineNumber)
        .map(l => ({
          ...deepClone(l),
          part: hydratePart(working, working.parts.find(p => p.id === l.partId)),
          unit: working.units.find(u => u.id === l.unitId) || null,
          physicalCoil: working.physicalCoils.find(c => c.id === l.physicalCoilId) || null,
          materialLot: working.materialLots.find(ml => ml.id === l.materialLotId) || null,
        })),
    };
  }

  function hydratePrLine(working: MockDbState, l: any) {
    if (!l) return null;
    const req = working.purchaseRequisitions.find(r => r.id === l.requisitionId) || null;
    const part = hydratePart(working, working.parts.find(p => p.id === l.partId));
    const unit = working.units.find(u => u.id === l.unitId) || null;
    const materialContract = l.materialContractId
      ? working.materialContracts.find(c => c.id === l.materialContractId) || null
      : null;
    const hydrateDocLine = (dlId: string) => {
      const dl = working.inventoryDocumentLines.find(x => x.id === dlId);
      if (!dl) return null;
      return {
        ...deepClone(dl),
        location: working.warehouseLocations.find(loc => loc.id === dl.locationId) || null,
      };
    };
    const receiptLinks = working.purchaseRequisitionReceiptLinks
      .filter(rl => rl.requisitionLineId === l.id)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
      .map(rl => ({
        ...deepClone(rl),
        requisitionLine: { ...deepClone(l), requisition: deepClone(req) },
        inventoryDocument: working.inventoryDocuments.find(d => d.id === rl.inventoryDocumentId) || null,
        inventoryDocumentLine: hydrateDocLine(rl.inventoryDocumentLineId),
      }));
    return {
      ...deepClone(l),
      requisition: req ? deepClone(req) : null,
      part,
      unit,
      materialContract,
      receiptLinks,
    };
  }

  function hydratePr(working: MockDbState, r: any) {
    if (!r) return null;
    return {
      ...deepClone(r),
      lines: working.purchaseRequisitionLines
        .filter(l => l.requisitionId === r.id)
        .sort((a, b) => a.lineNumber - b.lineNumber)
        .map(l => hydratePrLine(working, l)),
    };
  }

  function matchesRowWhere(working: MockDbState, table: keyof MockDbState, row: any, where: any): boolean {
    if (!where) return true;
    for (const [key, cond] of Object.entries(where)) {
      if (cond === undefined) continue;
      if (key === 'OR' && Array.isArray(cond)) {
        if (!cond.some(sub => matchesRowWhere(working, table, row, sub))) return false;
        continue;
      }
      if (key === 'AND' && Array.isArray(cond)) {
        if (!cond.every(sub => matchesRowWhere(working, table, row, sub))) return false;
        continue;
      }
      if (key === 'warehouse' && cond && typeof cond === 'object') {
        const wh = working.warehouses.find(w => w.id === row.warehouseId);
        if (!wh || !matchesRowWhere(working, 'warehouses', wh, cond)) return false;
        continue;
      }
      if (key === 'requisition' && cond && typeof cond === 'object') {
        const req = working.purchaseRequisitions.find(r => r.id === row.requisitionId);
        if (!req || !matchesRowWhere(working, 'purchaseRequisitions', req, cond)) return false;
        continue;
      }
      if (key === 'requisitionLine' && cond && typeof cond === 'object') {
        const line = working.purchaseRequisitionLines.find(l => l.id === row.requisitionLineId);
        if (!line || !matchesRowWhere(working, 'purchaseRequisitionLines', line, cond)) return false;
        continue;
      }
      if (key === 'inventoryDocumentLine' && cond && typeof cond === 'object') {
        const dl = working.inventoryDocumentLines.find(x => x.id === row.inventoryDocumentLineId);
        if (!dl || !matchesRowWhere(working, 'inventoryDocumentLines', dl, cond)) return false;
        continue;
      }
      if (key === 'lines' && cond && typeof cond === 'object' && 'some' in cond) {
        const lines = working.purchaseRequisitionLines.filter(l => l.requisitionId === row.id);
        if (!lines.some(l => matchesRowWhere(working, 'purchaseRequisitionLines', l, (cond as any).some))) return false;
        continue;
      }
      if (!matchScalarOrOperator(row[key], cond)) return false;
    }
    return true;
  }

  const activeDirtySets = new Set<Set<keyof MockDbState>>();

  function buildDelegates(working: MockDbState, dirtyTables?: Set<keyof MockDbState>) {
    const touch = (table: keyof MockDbState) => {
      if (dirtyTables) dirtyTables.add(table);
    };
    const simpleDelegate = (table: keyof MockDbState, prefix: string, customHydrate?: (r: any) => any) => {
      const hyd = customHydrate || ((r: any) => deepClone(r));
      return {
        findFirst: async (args?: any) => {
          const rows = working[table] as any[];
          const found = rows.find(r => matchesRowWhere(working, table, r, args?.where));
          return found ? hyd(found) : null;
        },
        findUnique: async (args?: any) => {
          const rows = working[table] as any[];
          const w = args?.where || {};
          let found: any = null;
          if (w.partId_warehouseId_locationId_materialLotId_physicalCoilId_ownership_contractId_qualityStatus) {
            const k = w.partId_warehouseId_locationId_materialLotId_physicalCoilId_ownership_contractId_qualityStatus;
            found = rows.find(
              r =>
                r.partId === k.partId &&
                r.warehouseId === k.warehouseId &&
                (r.locationId ?? null) === (k.locationId ?? null) &&
                (r.materialLotId ?? null) === (k.materialLotId ?? null) &&
                (r.physicalCoilId ?? null) === (k.physicalCoilId ?? null) &&
                r.ownership === k.ownership &&
                (r.contractId ?? null) === (k.contractId ?? null) &&
                r.qualityStatus === k.qualityStatus
            );
          } else if (w.partId_warehouseId_locationId_materialLotId_physicalCoilId_ownership_qualityStatus) {
            const k = w.partId_warehouseId_locationId_materialLotId_physicalCoilId_ownership_qualityStatus;
            found = rows.find(
              r =>
                r.partId === k.partId &&
                r.warehouseId === k.warehouseId &&
                (r.locationId ?? null) === (k.locationId ?? null) &&
                (r.materialLotId ?? null) === (k.materialLotId ?? null) &&
                (r.physicalCoilId ?? null) === (k.physicalCoilId ?? null) &&
                r.ownership === k.ownership &&
                r.qualityStatus === k.qualityStatus
            );
          } else if (w.requisitionLineId_inventoryDocumentLineId) {
            const k = w.requisitionLineId_inventoryDocumentLineId;
            found = rows.find(
              r =>
                r.requisitionLineId === k.requisitionLineId &&
                r.inventoryDocumentLineId === k.inventoryDocumentLineId
            );
          } else if (w.scope_idempotencyKey) {
            const k = w.scope_idempotencyKey;
            found = rows.find(r => r.scope === k.scope && r.idempotencyKey === k.idempotencyKey);
          } else {
            found = rows.find(r => matchesRowWhere(working, table, r, w));
          }
          return found ? hyd(found) : null;
        },
        findMany: async (args?: any) => {
          let rows = (working[table] as any[]).filter(r => matchesRowWhere(working, table, r, args?.where));
          if (args?.take) rows = rows.slice(0, args.take);
          return rows.map(hyd);
        },
        count: async (args?: any) => {
          return (working[table] as any[]).filter(r => matchesRowWhere(working, table, r, args?.where)).length;
        },
        create: async (args: any) => {
          touch(table);
          const rows = working[table] as any[];
          const d = deepClone(args.data || {});
          const row = {
            id: d.id || nextId(prefix, working),
            version: d.version ?? 1,
            createdAt: d.createdAt ?? new Date(),
            updatedAt: d.updatedAt ?? new Date(),
            ...d,
          };
          rows.push(row);
          return hyd(row);
        },
        update: async (args: any) => {
          touch(table);
          const rows = working[table] as any[];
          const idx = rows.findIndex(r => matchesRowWhere(working, table, r, args.where));
          if (idx === -1) throw new Error(`Record not found for update in ${String(table)}`);
          applyUpdateData(rows[idx], args.data);
          return hyd(rows[idx]);
        },
        updateMany: async (args: any) => {
          touch(table);
          const rows = working[table] as any[];
          let count = 0;
          for (const r of rows) {
            if (matchesRowWhere(working, table, r, args.where)) {
              applyUpdateData(r, args.data);
              count++;
            }
          }
          return { count };
        },
        deleteMany: async (args?: any) => {
          touch(table);
          const rows = working[table] as any[];
          const before = rows.length;
          const kept = rows.filter(r => !matchesRowWhere(working, table, r, args?.where));
          (working[table] as any[]) = kept;
          return { count: before - kept.length };
        },
      };
    };

    const client: any = {
      role: simpleDelegate('roles', 'ROLE'),
      user: simpleDelegate('users', 'USR'),
      warehouse: simpleDelegate('warehouses', 'WH'),
      warehouseLocation: simpleDelegate('warehouseLocations', 'LOC'),
      unitOfMeasure: simpleDelegate('units', 'UOM'),
      material: simpleDelegate('materials', 'MAT'),
      part: simpleDelegate('parts', 'PRT', r => hydratePart(working, r)),
      materialContract: simpleDelegate('materialContracts', 'CNT', r => ({
        ...deepClone(r),
        material: working.materials.find(m => m.id === r.materialId) || null,
        coils: [],
        commercialLines: [],
      })),
      materialLot: simpleDelegate('materialLots', 'LOT', r => ({
        ...deepClone(r),
        material: working.materials.find(m => m.id === r.materialId) || null,
      })),
      physicalCoil: simpleDelegate('physicalCoils', 'COIL', r => hydrateCoil(working, r)),
      contractCoilAllocation: simpleDelegate('contractCoilAllocations', 'ALLOC'),
      materialContractTransaction: simpleDelegate('materialContractTransactions', 'CNTTX'),
      inventoryDocument: {
        ...simpleDelegate('inventoryDocuments', 'DOC', r => hydrateDoc(working, r)),
        create: async (args: any) => {
          touch('inventoryDocuments');
          touch('inventoryDocumentLines');
          const d = deepClone(args.data || {});
          if (working.inventoryDocuments.some(x => x.documentNumber === d.documentNumber)) {
            throw makeUniqueError(['documentNumber']);
          }
          if (d.idempotencyKey && working.inventoryDocuments.some(x => x.idempotencyKey === d.idempotencyKey)) {
            throw makeUniqueError(['idempotencyKey']);
          }
          const nestedLines = Array.isArray(d.lines?.create) ? d.lines.create : [];
          delete d.lines;
          const docRow = {
            id: d.id || nextId('DOC', working),
            isReversed: d.isReversed ?? false,
            createdAt: d.createdAt ?? new Date(),
            updatedAt: d.updatedAt ?? new Date(),
            ...d,
          };
          working.inventoryDocuments.push(docRow);
          for (const nl of nestedLines) {
            working.inventoryDocumentLines.push({
              id: nl.id || nextId('DL', working),
              documentId: docRow.id,
              ...deepClone(nl),
            });
          }
          return hydrateDoc(working, docRow);
        },
      },
      inventoryDocumentLine: simpleDelegate('inventoryDocumentLines', 'DL', r => ({
        ...deepClone(r),
        part: hydratePart(working, working.parts.find(p => p.id === r.partId)),
        unit: working.units.find(u => u.id === r.unitId) || null,
      })),
      inventoryTransaction: simpleDelegate('inventoryTransactions', 'TRX', r => ({
        ...deepClone(r),
        unit: working.units.find(u => u.id === r.unitId) || null,
        warehouse: working.warehouses.find(w => w.id === r.warehouseId) || null,
        part: hydratePart(working, working.parts.find(p => p.id === r.partId)),
        document: hydrateDoc(working, working.inventoryDocuments.find(d => d.id === r.documentId)),
      })),
      inventoryReservation: simpleDelegate('inventoryReservations', 'RES'),
      stockBalance: {
        ...simpleDelegate('stockBalances', 'SB', r => ({
          ...deepClone(r),
          part: hydratePart(working, working.parts.find(p => p.id === r.partId)),
          warehouse: working.warehouses.find(w => w.id === r.warehouseId) || null,
          location: working.warehouseLocations.find(l => l.id === r.locationId) || null,
          materialLot: working.materialLots.find(ml => ml.id === r.materialLotId) || null,
          physicalCoil: working.physicalCoils.find(pc => pc.id === r.physicalCoilId) || null,
        })),
        create: async (args: any) => {
          touch('stockBalances');
          const d = deepClone(args.data || {});
          const dup = working.stockBalances.find(
            r =>
              r.partId === d.partId &&
              r.warehouseId === d.warehouseId &&
              (r.locationId ?? null) === (d.locationId ?? null) &&
              (r.materialLotId ?? null) === (d.materialLotId ?? null) &&
              (r.physicalCoilId ?? null) === (d.physicalCoilId ?? null) &&
              r.ownership === d.ownership &&
              (r.contractId ?? null) === (d.contractId ?? null) &&
              r.qualityStatus === d.qualityStatus
          );
          if (dup) throw makeUniqueError(['stock_balances_unique']);
          const row = {
            id: d.id || nextId('SB', working),
            version: d.version ?? 1,
            updatedAt: new Date(),
            ...d,
          };
          working.stockBalances.push(row);
          return deepClone(row);
        },
      },
      coilIssueReturnRecord: simpleDelegate('coilIssueReturnRecords', 'CIR'),
      documentSequence: {
        upsert: async (args: any) => {
          touch('documentSequences');
          const existing = working.documentSequences.find(s => s.code === args.where.code);
          if (existing) {
            applyUpdateData(existing, args.update);
            return deepClone(existing);
          }
          const created = { ...deepClone(args.create), updatedAt: new Date() };
          working.documentSequences.push(created);
          return deepClone(created);
        },
      },
      purchaseRequisition: {
        ...simpleDelegate('purchaseRequisitions', 'PR', r => hydratePr(working, r)),
        create: async (args: any) => {
          touch('purchaseRequisitions');
          touch('purchaseRequisitionLines');
          const d = deepClone(args.data || {});
          const nestedLines = Array.isArray(d.lines?.create) ? d.lines.create : [];
          delete d.lines;
          const row = {
            id: d.id || nextId('PR', working),
            version: d.version ?? 1,
            createdAt: d.createdAt ?? new Date(),
            updatedAt: d.updatedAt ?? new Date(),
            ...d,
          };
          working.purchaseRequisitions.push(row);
          for (const nl of nestedLines) {
            working.purchaseRequisitionLines.push({
              id: nl.id || nextId('PRL', working),
              requisitionId: row.id,
              receivedQty: nl.receivedQty ?? '0.000000',
              receivedWeightKg: nl.receivedWeightKg ?? null,
              status: nl.status ?? row.status,
              version: 1,
              createdAt: new Date(),
              updatedAt: new Date(),
              ...deepClone(nl),
            });
          }
          return hydratePr(working, row);
        },
      },
      purchaseRequisitionLine: simpleDelegate('purchaseRequisitionLines', 'PRL', r => hydratePrLine(working, r)),
      purchaseRequisitionReceiptLink: {
        ...simpleDelegate('purchaseRequisitionReceiptLinks', 'PRLINK', r => {
          const line = working.purchaseRequisitionLines.find(l => l.id === r.requisitionLineId);
          const dl = working.inventoryDocumentLines.find(x => x.id === r.inventoryDocumentLineId);
          return {
            ...deepClone(r),
            requisitionLine: line ? hydratePrLine(working, line) : null,
            inventoryDocument: working.inventoryDocuments.find(d => d.id === r.inventoryDocumentId) || null,
            inventoryDocumentLine: dl
              ? {
                  ...deepClone(dl),
                  location: working.warehouseLocations.find(loc => loc.id === dl.locationId) || null,
                }
              : null,
          };
        }),
        create: async (args: any) => {
          touch('purchaseRequisitionReceiptLinks');
          const d = deepClone(args.data || {});
          const dup = working.purchaseRequisitionReceiptLinks.find(
            x =>
              x.requisitionLineId === d.requisitionLineId &&
              x.inventoryDocumentLineId === d.inventoryDocumentLineId
          );
          if (dup) throw makeUniqueError(['requisitionLineId', 'inventoryDocumentLineId']);
          const row = {
            id: d.id || nextId('PRLINK', working),
            isReversed: false,
            reversedAt: null,
            createdAt: new Date(),
            ...d,
          };
          working.purchaseRequisitionReceiptLinks.push(row);
          return deepClone(row);
        },
      },
      qualityInspection: simpleDelegate('qualityInspections', 'QIN'),
      qualityNonconformance: simpleDelegate('qualityNonconformances', 'NCR'),
      qualityReworkOrder: simpleDelegate('qualityReworkOrders', 'RWK'),
      qualityIdempotencyRecord: simpleDelegate('qualityIdempotencyRecords', 'QIDEM'),
      manufacturingOrder: simpleDelegate('manufacturingOrders', 'MO'),
      productionOperation: simpleDelegate('productionOperations', 'OP'),
      productionTransfer: simpleDelegate('productionTransfers', 'TRF'),
      customerOrder: simpleDelegate('customerOrders', 'ORD'),
      bomComponent: simpleDelegate('bomComponents', 'BOM'),
      auditLog: simpleDelegate('auditLogs', 'AUD'),
      sapcoAccountSummary: simpleDelegate('sapcoAccountSummaries', 'SAPSUM'),
      $queryRaw: async (_strings: TemplateStringsArray, ...values: any[]) => {
        touch('documentSequences');
        const [seqId, code, prefix, padding, year] = values;
        const existing = working.documentSequences.find(s => s.code === code);
        if (existing) {
          existing.currentValue = Number(existing.currentValue) + Number(existing.step || 1);
          existing.updatedAt = new Date();
          return [{ prefix: existing.prefix, currentValue: existing.currentValue, padding: existing.padding }];
        }
        const created = { id: seqId, code, prefix, currentValue: 1, step: 1, padding, year, updatedAt: new Date() };
        working.documentSequences.push(created);
        return [{ prefix, currentValue: 1, padding }];
      },
    };
    return client;
  }

  let committedState = state;
  const activeTransactions: Array<{ working: MockDbState; dirty: Set<keyof MockDbState> }> = [];

  // READ-COMMITTED + dirty-table commit tracking so nested transactions inside QM bridges never get wiped out
  const rootProxy: any = {
    $transaction: async <T>(fn: (tx: any) => Promise<T>, _opts?: any): Promise<T> => {
      const working = deepClone(committedState);
      const dirty = new Set<keyof MockDbState>();
      const entry = { working, dirty };
      activeTransactions.push(entry);
      try {
        const txClient = buildDelegates(working, dirty);
        const res = await fn(txClient);
        const tablesToCommit = dirty.size > 0 ? [...dirty] : [];
        for (const key of tablesToCommit) {
          (committedState as any)[key] = (working as any)[key];
        }
        committedState.seq = Math.max(committedState.seq, working.seq);
        // Propagate newly committed changes to any active outer transaction on tables it hasn't modified yet
        for (const outer of activeTransactions) {
          if (outer === entry) continue;
          outer.working.seq = Math.max(outer.working.seq, committedState.seq);
          for (const key of tablesToCommit) {
            if (!outer.dirty.has(key)) {
              (outer.working as any)[key] = deepClone((committedState as any)[key]);
            }
          }
        }
        return res;
      } finally {
        const idx = activeTransactions.indexOf(entry);
        if (idx >= 0) activeTransactions.splice(idx, 1);
      }
    },
    __state: () => committedState,
  };
  for (const key of Object.keys(buildDelegates(committedState))) {
    Object.defineProperty(rootProxy, key, {
      get() {
        return buildDelegates(committedState)[key];
      },
    });
  }

  return rootProxy;
}

const ADMIN_ACTOR: PrActorContext = {
  role: 'ADMIN',
  userId: 'usr-admin-1',
  userName: 'مدیر سیستم تست',
  ipAddress: '127.0.0.1',
};

const WH_USER = { uid: 'usr-wh-1', displayName: 'انباردار تست' };
const QC_USER = { uid: 'usr-qc-1', displayName: 'بازرس کنترل کیفیت' };

function buildReceiptDoc(opts: {
  docNumber: string;
  partId: string;
  partCode: string;
  partName: string;
  unit: 'KG' | 'PCS';
  quantity: number;
  quantityKg?: number;
  qualityStatus?: 'AVAILABLE' | 'QUARANTINE' | 'QUALITY_BLOCKED' | 'REJECTED';
  ownership?: 'COMPANY_OWNED' | 'SAPCO_SUPPLIER_OWNED';
  warehouseId?: string;
  locationCode?: string;
  coilId?: string;
  coilPackNumber?: string;
  lotNumber?: string;
  heatNumber?: string;
  contractId?: string;
  contractNumber?: string;
  contractAllocations?: Array<{ contractId: string; contractNumber?: string; allocatedWeightKg: number }>;
  purchaseRequisitionLineId?: string;
  prNumber?: string;
  prLineNumber?: number;
  allowPrOverReceipt?: boolean;
  referenceType?: string;
  referenceNumber?: string;
  idempotencyKey?: string;
}): InventoryDocument {
  const nowIso = '2026-05-10T09:00:00.000Z';
  const qtyKg = opts.quantityKg ?? (opts.unit === 'KG' ? opts.quantity : opts.quantity * 0.01);
  return {
    id: `doc-tmp-${opts.docNumber}`,
    documentNumber: opts.docNumber,
    documentType: 'RECEIPT_RAW_MATERIAL',
    movementType: '101',
    documentDate: nowIso,
    documentStatus: 'CONFIRMED',
    postingStatus: 'POSTED',
    warehouseId: opts.warehouseId || 'WH-RAW',
    warehouseName: 'انبار مواد اولیه و رول',
    ownership: opts.ownership || 'COMPANY_OWNED',
    contractId: opts.contractId,
    contractNumber: opts.contractNumber,
    referenceType: opts.referenceType as any,
    referenceNumber: opts.referenceNumber,
    idempotencyKey: opts.idempotencyKey,
    allowPrOverReceipt: opts.allowPrOverReceipt,
    lines: [
      {
        id: `dl-tmp-${opts.docNumber}-1`,
        documentId: `doc-tmp-${opts.docNumber}`,
        lineNumber: 1,
        partId: opts.partId,
        partCode: opts.partCode,
        partName: opts.partName,
        coilId: opts.coilId,
        coilPackNumber: opts.coilPackNumber,
        lotNumber: opts.lotNumber,
        heatNumber: opts.heatNumber,
        materialGrade: opts.coilId ? 'DC04' : undefined,
        thicknessMm: opts.coilId ? 1.5 : undefined,
        widthMm: opts.coilId ? 1140 : undefined,
        ownership: opts.ownership || 'COMPANY_OWNED',
        contractId: opts.contractId,
        contractNumber: opts.contractNumber,
        contractAllocations: opts.contractAllocations,
        locationCode: opts.locationCode || 'LOC-RAW-A1',
        quantity: opts.quantity,
        unit: opts.unit,
        quantityKg: qtyKg,
        qualityStatus: opts.qualityStatus || 'AVAILABLE',
        purchaseRequisitionLineId: opts.purchaseRequisitionLineId,
        prNumber: opts.prNumber,
        prLineNumber: opts.prLineNumber,
        allowPrOverReceipt: opts.allowPrOverReceipt,
      },
    ],
    totalQuantity: opts.quantity,
    totalWeightKg: qtyKg,
    createdByUid: WH_USER.uid,
    createdByName: WH_USER.displayName,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

async function postQmStatusTransferViaLedger(
  prisma: any,
  opts: {
    docNumber: string;
    partId: string;
    partCode: string;
    partName: string;
    unit: 'KG' | 'PCS';
    quantity: number;
    quantityKg?: number;
    movementType: '321' | '322' | '344';
    sourceQualityStatus: 'AVAILABLE' | 'QUARANTINE' | 'QUALITY_BLOCKED';
    targetQualityStatus: 'AVAILABLE' | 'QUARANTINE' | 'QUALITY_BLOCKED';
    coilId?: string;
    physicalCoilId?: string;
    materialLotId?: string;
    lotNumber?: string;
    ownership?: 'COMPANY_OWNED' | 'SAPCO_SUPPLIER_OWNED';
    contractId?: string;
    contractNumber?: string;
    idempotencyKey?: string;
  }
) {
  const qmStatusTarget =
    opts.targetQualityStatus === 'AVAILABLE'
      ? 'UNRESTRICTED'
      : opts.targetQualityStatus === 'QUALITY_BLOCKED'
      ? 'BLOCKED'
      : 'QUALITY_INSPECTION';
  const doc: InventoryDocument = {
    id: `doc-qm-${opts.docNumber}`,
    documentNumber: opts.docNumber,
    documentType: 'STOCK_STATUS_TRANSFER',
    movementType: opts.movementType,
    qmStatusTarget,
    documentDate: '2026-05-10T10:00:00.000Z',
    documentStatus: 'CONFIRMED',
    postingStatus: 'POSTED',
    warehouseId: 'WH-RAW',
    warehouseName: 'انبار مواد اولیه',
    ownership: opts.ownership || 'COMPANY_OWNED',
    contractId: opts.contractId,
    contractNumber: opts.contractNumber,
    idempotencyKey: opts.idempotencyKey,
    lines: [
      {
        id: `dl-qm-${opts.docNumber}-1`,
        documentId: `doc-qm-${opts.docNumber}`,
        lineNumber: 1,
        partId: opts.partId,
        partCode: opts.partCode,
        partName: opts.partName,
        coilId: opts.coilId,
        physicalCoilId: opts.physicalCoilId,
        materialLotId: opts.materialLotId,
        lotNumber: opts.lotNumber,
        ownership: opts.ownership || 'COMPANY_OWNED',
        contractId: opts.contractId,
        contractNumber: opts.contractNumber,
        locationCode: 'LOC-RAW-A1',
        quantity: opts.quantity,
        unit: opts.unit,
        quantityKg: opts.quantityKg ?? (opts.unit === 'KG' ? opts.quantity : opts.quantity * 0.01),
        qualityStatus: opts.sourceQualityStatus,
        sourceQualityStatus: opts.sourceQualityStatus,
        targetQualityStatus: opts.targetQualityStatus,
      },
    ],
    totalQuantity: opts.quantity,
    totalWeightKg: opts.quantityKg ?? (opts.unit === 'KG' ? opts.quantity : opts.quantity * 0.01),
    createdByUid: QC_USER.uid,
    createdByName: QC_USER.displayName,
    createdAt: '2026-05-10T10:00:00.000Z',
    updatedAt: '2026-05-10T10:00:00.000Z',
  };
  return postInventoryDocumentInTransaction(doc, QC_USER, { prismaClient: prisma });
}

function buildQualityBridgeFromPrisma(prisma: any): QualityInventoryBridge {
  const st = prisma.__state();
  const warehouses: WarehouseDefinition[] = st.warehouses.map((w: any) => ({
    id: w.code,
    name: w.name,
    type: w.type,
    locations: ['LOC-RAW-A1'],
  }));
  const parts: Part[] = st.parts.map((p: any) => ({
    id: p.id,
    code: p.partNumber,
    name: p.name,
    category: p.category,
    carModel: p.carModel || 'عمومی',
    unit: (st.units.find((u: any) => u.id === p.unitId)?.code || 'KG') as any,
    weightPerUnitKg: Number(p.weightNetKg ?? 1),
    minStock: 0,
  }));
  const coils: PhysicalCoil[] = st.physicalCoils.map((c: any) => ({
    id: c.id,
    coilId: c.coilId,
    coilPackNumber: c.coilPackNumber || c.coilId,
    partId: c.partId,
    partCode: st.parts.find((p: any) => p.id === c.partId)?.partNumber || '',
    partName: st.parts.find((p: any) => p.id === c.partId)?.name || '',
    materialGrade: 'DC04',
    heatNumber: c.heatNumber || '',
    thicknessMm: Number(c.thicknessMm || 1.5),
    widthMm: Number(c.widthMm || 1140),
    originalWeightKg: Number(c.originalWeightKg || 0),
    remainingWeightKg: Number(c.remainingWeightKg || 0),
    warehouseId: 'WH-RAW',
    warehouseName: 'انبار مواد اولیه',
    ownership: c.ownership,
    qualityStatus: c.qualityStatus,
    physicalStatus: c.physicalStatus,
    supplierName: c.supplierName || '',
    receiptDate: new Date().toISOString(),
    allocations: [],
  }));
  const balances: DetailedStockBalance[] = st.stockBalances.map((sb: any) => {
    const p = st.parts.find((x: any) => x.id === sb.partId);
    const w = st.warehouses.find((x: any) => x.id === sb.warehouseId);
    const lot = st.materialLots.find((x: any) => x.id === sb.materialLotId);
    const coil = st.physicalCoils.find((x: any) => x.id === sb.physicalCoilId);
    const q = String(sb.qualityStatus || 'AVAILABLE');
    const phys = Number(sb.quantityOnHand || 0);
    return {
      id: sb.id,
      partId: sb.partId,
      partCode: p?.partNumber || '',
      partName: p?.name || '',
      category: p?.category || 'RAW_MATERIAL',
      warehouseId: w?.code || 'WH-RAW',
      warehouseName: w?.name || '',
      locationCode: 'LOC-RAW-A1',
      materialLotId: sb.materialLotId || undefined,
      physicalCoilId: sb.physicalCoilId || undefined,
      lotNumber: lot?.lotNumber || coil?.coilId,
      ownership: sb.ownership,
      qualityStatus: q as any,
      unit: 'KG',
      physicalQty: phys,
      unrestrictedQty: q === 'AVAILABLE' ? phys : 0,
      qualityInspectionQty: q === 'QUARANTINE' ? phys : 0,
      blockedQty: q === 'QUALITY_BLOCKED' || q === 'REJECTED' ? phys : 0,
      ownedQty: sb.ownership === 'COMPANY_OWNED' ? phys : 0,
      supplierOwnedQty: sb.ownership !== 'COMPANY_OWNED' ? phys : 0,
      reservedQty: Number(sb.quantityReserved || 0),
      qualityBlockedQty: q !== 'AVAILABLE' ? phys : 0,
      availableQty: q === 'AVAILABLE' ? phys : 0,
      physicalKg: Number(sb.weightKgOnHand || phys),
      unrestrictedKg: q === 'AVAILABLE' ? Number(sb.weightKgOnHand || phys) : 0,
      qualityInspectionKg: q === 'QUARANTINE' ? Number(sb.weightKgOnHand || phys) : 0,
      blockedKg: q !== 'AVAILABLE' ? Number(sb.weightKgOnHand || phys) : 0,
      ownedKg: sb.ownership === 'COMPANY_OWNED' ? Number(sb.weightKgOnHand || phys) : 0,
      supplierOwnedKg: sb.ownership !== 'COMPANY_OWNED' ? Number(sb.weightKgOnHand || phys) : 0,
      reservedKg: 0,
      qualityBlockedKg: q !== 'AVAILABLE' ? Number(sb.weightKgOnHand || phys) : 0,
      availableKg: q === 'AVAILABLE' ? Number(sb.weightKgOnHand || phys) : 0,
      lastTransactionAt: new Date().toISOString(),
    };
  });

  return {
    parts,
    warehouses,
    coils,
    balances,
    manufacturingOrders: [],
    executeQmTransfer: async params => {
      const pAny = params as any;
      const part = st.parts.find((p: any) => p.id === params.partId || p.partNumber === params.partId);
      const unitCode = (st.units.find((u: any) => u.id === part?.unitId)?.code || 'KG') as 'KG' | 'PCS';
      const srcQ =
        pAny.sourceQualityStatus === 'UNRESTRICTED'
          ? 'AVAILABLE'
          : pAny.sourceQualityStatus === 'QI'
          ? 'QUARANTINE'
          : pAny.sourceQualityStatus || 'QUARANTINE';
      const dstQ =
        params.movementType === '321'
          ? 'AVAILABLE'
          : params.movementType === '344'
          ? 'QUALITY_BLOCKED'
          : 'QUARANTINE';
      const lot = params.lotNumber
        ? st.materialLots.find((l: any) => l.lotNumber === params.lotNumber && l.partId === part.id)
        : undefined;
      const res = await postQmStatusTransferViaLedger(prisma, {
        docNumber: `QM-${params.movementType}-${crypto.randomBytes(2).toString('hex')}`,
        partId: part.id,
        partCode: part.partNumber,
        partName: part.name,
        unit: unitCode,
        quantity: Number(params.heldQty || 0),
        movementType: params.movementType,
        sourceQualityStatus: srcQ as any,
        targetQualityStatus: dstQ,
        physicalCoilId: params.physicalCoilId,
        materialLotId: pAny.materialLotId || lot?.id,
        lotNumber: params.lotNumber,
        ownership:
          params.ownership === 'SAPCO_SUPPLIER_OWNED' ? 'SAPCO_SUPPLIER_OWNED' : 'COMPANY_OWNED',
        idempotencyKey: params.idempotencyKey,
      });
      return {
        success: res.success,
        error: res.error,
        statusCode: res.statusCode,
        document: res.postedDocument,
      };
    },
    postQualityAdjustment: async params => {
      const part = st.parts.find((p: any) => p.id === params.partId || p.partNumber === params.partId);
      const unitCode = (st.units.find((u: any) => u.id === part?.unitId)?.code || 'KG') as 'KG' | 'PCS';
      const isNeg = params.quantityDelta < 0;
      const qty = Math.abs(params.quantityDelta);
      const docNum = `QM-ADJ-${crypto.randomBytes(3).toString('hex')}`;
      const doc: InventoryDocument = {
        id: `doc-adj-${docNum}`,
        documentNumber: docNum,
        documentType: params.referenceType === 'QUALITY_SCRAP' && isNeg ? 'SCRAP' : 'ADJUSTMENT',
        movementType: isNeg ? '702' : '701',
        documentDate: '2026-05-10T11:00:00.000Z',
        documentStatus: 'CONFIRMED',
        postingStatus: 'POSTED',
        warehouseId: params.warehouseId || 'WH-RAW',
        warehouseName: 'انبار مواد اولیه',
        ownership: params.ownership || 'COMPANY_OWNED',
        referenceType: params.referenceType as any,
        referenceNumber: params.referenceNumber,
        idempotencyKey: params.idempotencyKey,
        auditNote: `${params.referenceType} — ${params.reasonFa}`,
        lines: [
          {
            id: `dl-adj-${docNum}-1`,
            documentId: `doc-adj-${docNum}`,
            lineNumber: 1,
            partId: part.id,
            partCode: part.partNumber,
            partName: part.name,
            physicalCoilId: params.physicalCoilId,
            lotNumber: params.lotNumber,
            ownership: params.ownership || 'COMPANY_OWNED',
            locationCode: params.locationCode || 'LOC-RAW-A1',
            quantity: isNeg ? qty : params.quantityDelta,
            unit: unitCode,
            quantityKg: qty,
            qualityStatus: params.qualityStatus || 'QUALITY_BLOCKED',
            notes: `${params.referenceType}: ${params.reasonFa}`,
          },
        ],
        totalQuantity: qty,
        totalWeightKg: qty,
        createdByUid: QC_USER.uid,
        createdByName: QC_USER.displayName,
        createdAt: '2026-05-10T11:00:00.000Z',
        updatedAt: '2026-05-10T11:00:00.000Z',
      };
      const res = await postInventoryDocumentInTransaction(doc, QC_USER, { prismaClient: prisma });
      if (!res.success) {
        return { success: false, statusCode: res.statusCode, error: res.error };
      }

      // Also credit WH-SCRAP positively just like apiRouter does (WH-SCRAP MUST stay excluded from PR & MRP!)
      if (params.creditScrapWarehouse && isNeg) {
        const scrapInNum = `SCRAP-IN-${crypto.randomBytes(2).toString('hex')}`;
        const scrapInDoc: InventoryDocument = {
          ...doc,
          id: `doc-scr-${scrapInNum}`,
          documentNumber: scrapInNum,
          documentType: 'ADJUSTMENT',
          movementType: '701',
          warehouseId: 'WH-SCRAP',
          warehouseName: 'انبار ضایعات',
          idempotencyKey: undefined,
          lines: [
            {
              ...doc.lines[0],
              id: `dl-scr-${scrapInNum}-1`,
              documentId: `doc-scr-${scrapInNum}`,
              physicalCoilId: undefined,
              locationCode: 'SCRAP-BIN-01',
              qualityStatus: 'REJECTED',
              quantity: qty,
            },
          ],
        };
        await postInventoryDocumentInTransaction(scrapInDoc, QC_USER, { prismaClient: prisma });
      }

      return { success: true, document: res.postedDocument };
    },
    recordAudit: () => {},
    persist: async () => {},
  };
}

let passed = 0;
let failed = 0;

async function runCase(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL: ${name}`);
    console.error(`        ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

async function createAndOrderPr(
  prisma: any,
  opts: {
    partId: string;
    unitId: string;
    requestedQty: string;
    requestedWeightKg?: string | null;
    supplySource?: 'MARKET_PURCHASE' | 'SAPCO_CONTRACT';
    materialContractId?: string | null;
    idempotencyKey: string;
  }
) {
  const created = await createPurchaseRequisition(
    {
      idempotencyKey: opts.idempotencyKey,
      lines: [
        {
          partId: opts.partId,
          unitId: opts.unitId,
          requestedQty: opts.requestedQty,
          requestedWeightKg: opts.requestedWeightKg ?? null,
          requiredDate: '2026-05-15T00:00:00.000Z',
          supplySource: opts.supplySource || 'MARKET_PURCHASE',
          materialContractId: opts.materialContractId ?? null,
        },
      ],
    },
    ADMIN_ACTOR,
    { prismaClient: prisma }
  );
  await approvePurchaseRequisition(
    created.requisition.id,
    { expectedVersion: created.requisition.version },
    ADMIN_ACTOR,
    { prismaClient: prisma }
  );
  const ordered = await markPurchaseRequisitionOrdered(
    created.requisition.id,
    { externalOrderRef: `PO-${created.requisition.prNumber}` },
    ADMIN_ACTOR,
    { prismaClient: prisma }
  );
  return ordered;
}

function buildScenarioBom(): AdvancedBomDefinition[] {
  return [
    {
      id: 'BOM-FG-BRK',
      assemblyPartId: 'part-fg-bracket',
      assemblyPartCode: 'FG-BRK-DC04',
      assemblyPartName: 'براکت بدنه خودرو DC04',
      carModel: 'پژو ۲۰۷',
      version: 'V1',
      isActive: true,
      effectiveDate: '2026-01-01',
      totalNetWeightKg: 1,
      totalGrossWeightKg: 1,
      yieldEfficiencyPercent: 100,
      components: [
        {
          id: 'CMP-1',
          bomId: 'BOM-FG-BRK',
          componentPartId: 'part-coil-dc04',
          componentPartCode: 'RM-COIL-DC04-1.5',
          componentPartName: 'رول ورق DC04 ضخامت 1.5mm',
          componentType: 'RAW_SHEET',
          quantityPerAssembly: 1,
          unit: 'KG',
          grossWeightKg: 1,
          netWeightKg: 1,
          scrapAllowancePercent: 0,
          subMoRequired: false,
        },
      ],
    },
  ];
}

function mapSimpleDbDoc(dbDoc: any): InventoryDocument {
  return {
    id: dbDoc.id,
    documentNumber: dbDoc.documentNumber,
    documentType: dbDoc.documentType || 'RECEIPT_RAW_MATERIAL',
    movementType: dbDoc.movementType || '101',
    documentDate: dbDoc.documentDate ? new Date(dbDoc.documentDate).toISOString() : new Date().toISOString(),
    documentStatus: dbDoc.documentStatus || 'CONFIRMED',
    postingStatus: dbDoc.postingStatus || 'POSTED',
    reversalOfDocumentId: dbDoc.reversalOfDocumentId || undefined,
    warehouseId: dbDoc.warehouse?.code || dbDoc.warehouseId || 'WH-RAW',
    warehouseName: dbDoc.warehouse?.name || 'انبار',
    ownership: dbDoc.ownership || 'COMPANY_OWNED',
    contractId: dbDoc.contractId || undefined,
    contractNumber: dbDoc.contractNumber || undefined,
    referenceType: dbDoc.referenceType || undefined,
    referenceNumber: dbDoc.referenceNumber || undefined,
    lines: (dbDoc.lines || []).map((l: any) => ({
      id: l.id,
      documentId: dbDoc.id,
      lineNumber: l.lineNumber,
      partId: l.partId,
      partCode: l.part?.partNumber || l.partId,
      partName: l.part?.name || '',
      physicalCoilId: l.physicalCoilId || undefined,
      materialLotId: l.materialLotId || undefined,
      ownership: l.ownership || 'COMPANY_OWNED',
      quantity: Number(l.quantity || 0),
      unit: l.unit?.code || 'KG',
      quantityKg: Number(l.weightKg ?? l.quantity ?? 0),
      qualityStatus: l.qualityStatus || 'AVAILABLE',
    })),
    totalQuantity: Number(dbDoc.totalQuantity || 0),
    totalWeightKg: Number(dbDoc.totalWeightKg || 0),
    createdByUid: 'usr-wh-1',
    createdByName: 'انباردار تست',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

async function runMrpFromPrisma(prisma: any, demandQtyKg: number) {
  const snap = await loadMrpRuntimeSnapshotFromDb(prisma, {
    mapDbDocumentToInventoryDocument: mapSimpleDbDoc,
    fallbackBoms: buildScenarioBom(),
  });
  return runFullMrp({
    referenceDate: '2026-05-10',
    horizonDays: 30,
    runtimeSnapshot: {
      ...snap,
      boms: buildScenarioBom(),
      customerOrders: [
        {
          id: 'ORD-TEST-1',
          orderNumber: 'ORD-1405-01',
          customerName: 'ایران خودرو',
          contractNumber: 'C1',
          orderDate: '2026-05-01',
          dueDate: '2026-05-20',
          priority: 1,
          status: 'OPEN',
          createdAt: '2026-05-01T00:00:00.000Z',
          lines: [
            {
              id: 'ORDL-1',
              orderId: 'ORD-TEST-1',
              partId: 'part-fg-bracket',
              partCode: 'FG-BRK-DC04',
              partName: 'براکت بدنه خودرو DC04',
              orderedQuantity: demandQtyKg,
              deliveredQuantity: 0,
              remainingQuantity: demandQtyKg,
              dueDate: '2026-05-20',
            },
          ],
        },
      ],
    },
  });
}

async function main() {
  console.log('=========================================================================');
  console.log('KPIMS WP-MRP-2D — Receipt, QM, Scrap, Supplier Return & Reversal Tests');
  console.log('=========================================================================');

  // 1. Partial & multi-receipt linking -> PARTIALLY_RECEIVED -> CLOSED + idempotency
  await runCase('1. Partial & multi-receipt linking updates receivedQty, transitions PARTIALLY_RECEIVED -> CLOSED & preserves idempotency', async () => {
    const prisma = createUnifiedMockPrisma();
    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '1000',
      idempotencyKey: 'c1-pr',
    });
    const lineId = pr.lines[0].id;

    // Receipt #1: 400 kg AVAILABLE
    const doc1 = buildReceiptDoc({
      docNumber: 'REC-C1-01',
      partId: 'part-coil-dc04',
      partCode: 'RM-COIL-DC04-1.5',
      partName: 'رول ورق DC04 ضخامت 1.5mm',
      unit: 'KG',
      quantity: 400,
      qualityStatus: 'AVAILABLE',
      lotNumber: 'LOT-C1-1',
      purchaseRequisitionLineId: lineId,
      idempotencyKey: 'c1-rec1',
    });
    const r1 = await postInventoryDocumentInTransaction(deepClone(doc1), WH_USER, { prismaClient: prisma });
    assert.equal(r1.success, true, r1.error);

    // Idempotent replay MUST NOT duplicate PurchaseRequisitionReceiptLink or double-credit
    const r1Replay = await postInventoryDocumentInTransaction(deepClone(doc1), WH_USER, { prismaClient: prisma });
    assert.equal(r1Replay.success, true, r1Replay.error);
    assert.equal(r1Replay.idempotentReplay, true);

    let after1 = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(after1!.status, 'PARTIALLY_RECEIVED');
    assert.equal(after1!.lines[0].status, 'PARTIALLY_RECEIVED');
    assert.equal(after1!.lines[0].receivedQty, '400');
    assert.equal(after1!.lines[0].remainingQty, '600');
    assert.equal(after1!.lines[0].receiptLinks!.length, 1);

    // Receipt #2: remaining 600 kg via (prNumber + prLineNumber) reference
    const doc2 = buildReceiptDoc({
      docNumber: 'REC-C1-02',
      partId: 'part-coil-dc04',
      partCode: 'RM-COIL-DC04-1.5',
      partName: 'رول ورق DC04 ضخامت 1.5mm',
      unit: 'KG',
      quantity: 600,
      qualityStatus: 'AVAILABLE',
      lotNumber: 'LOT-C1-2',
      prNumber: pr.prNumber,
      prLineNumber: 1,
      idempotencyKey: 'c1-rec2',
    });
    const r2 = await postInventoryDocumentInTransaction(doc2, WH_USER, { prismaClient: prisma });
    assert.equal(r2.success, true, r2.error);

    const after2 = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(after2!.status, 'CLOSED');
    assert.equal(after2!.lines[0].status, 'CLOSED');
    assert.equal(after2!.lines[0].receivedQty, '1000');
    assert.equal(after2!.lines[0].acceptedQty, '1000');
    assert.equal(after2!.lines[0].remainingSupplyNeedQty, '0');
    assert.equal(after2!.lines[0].receiptLinks!.length, 2);
  });

  // 2. Full receipt into QUARANTINE
  await runCase('2. Full receipt into QUARANTINE stays PARTIALLY_RECEIVED (not CLOSED), remainingSupplyNeed=0, plannedPr=0, netAvail=0', async () => {
    const prisma = createUnifiedMockPrisma();
    prisma.__state().materialContracts = [];
    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '500',
      idempotencyKey: 'c2-pr',
    });
    const doc = buildReceiptDoc({
      docNumber: 'REC-C2-Q',
      partId: 'part-coil-dc04',
      partCode: 'RM-COIL-DC04-1.5',
      partName: 'رول ورق DC04 ضخامت 1.5mm',
      unit: 'KG',
      quantity: 500,
      qualityStatus: 'QUARANTINE',
      coilId: 'COIL-C2-1',
      coilPackNumber: 'PK-C2-1',
      lotNumber: 'LOT-C2-1',
      purchaseRequisitionLineId: pr.lines[0].id,
      idempotencyKey: 'c2-rec1',
    });
    const res = await postInventoryDocumentInTransaction(doc, WH_USER, { prismaClient: prisma });
    assert.equal(res.success, true, res.error);

    const prDto = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prDto!.status, 'PARTIALLY_RECEIVED');
    assert.equal(prDto!.lines[0].status, 'PARTIALLY_RECEIVED');
    assert.equal(prDto!.lines[0].quarantinedQty, '500');
    assert.equal(prDto!.lines[0].acceptedQty, '0');
    assert.equal(prDto!.lines[0].remainingSupplyNeedQty, '0');
    assert.equal(prDto!.lines[0].effectiveQualityStatus, 'QUARANTINE');

    const mrp = await runMrpFromPrisma(prisma, 500);
    const mat = mrp.materials.find(m => m.materialCode === 'RM-COIL-DC04-1.5')!;
    assert.equal(mat.netAvailable, 0);
    assert.equal(mat.onHandQuarantined, 500);
    assert.equal(mat.plannedPrQuantity, 0);
    assert.equal(mat.quarantinedPrQuantity, 500);
    assert.equal(mat.shortageQuantity, 500);
    assert.equal(mat.hardShortageQuantity, 500);
  });

  // 3. QM release 321 on quarantined PR receipt
  await runCase('3. QM release (321) transitions PR from PARTIALLY_RECEIVED -> CLOSED, raises netAvailable, zero double-counting', async () => {
    const prisma = createUnifiedMockPrisma();
    prisma.__state().materialContracts = [];
    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '500',
      idempotencyKey: 'c3-pr',
    });
    const doc = buildReceiptDoc({
      docNumber: 'REC-C3-Q',
      partId: 'part-coil-dc04',
      partCode: 'RM-COIL-DC04-1.5',
      partName: 'رول ورق DC04 ضخامت 1.5mm',
      unit: 'KG',
      quantity: 500,
      qualityStatus: 'QUARANTINE',
      lotNumber: 'LOT-C3-1',
      purchaseRequisitionLineId: pr.lines[0].id,
      idempotencyKey: 'c3-rec',
    });
    const r = await postInventoryDocumentInTransaction(doc, WH_USER, { prismaClient: prisma });
    assert.equal(r.success, true);

    const lotRow = prisma.__state().materialLots[0];
    const qmRes = await postQmStatusTransferViaLedger(prisma, {
      docNumber: 'QM-C3-321',
      partId: 'part-coil-dc04',
      partCode: 'RM-COIL-DC04-1.5',
      partName: 'رول ورق DC04 ضخامت 1.5mm',
      unit: 'KG',
      quantity: 500,
      movementType: '321',
      sourceQualityStatus: 'QUARANTINE',
      targetQualityStatus: 'AVAILABLE',
      materialLotId: lotRow.id,
      lotNumber: lotRow.lotNumber,
      idempotencyKey: 'c3-321',
    });
    assert.equal(qmRes.success, true, qmRes.error);

    const prAfter = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prAfter!.status, 'CLOSED');
    assert.equal(prAfter!.lines[0].status, 'CLOSED');
    assert.equal(prAfter!.lines[0].acceptedQty, '500');
    assert.equal(prAfter!.lines[0].quarantinedQty, '0');
    assert.equal(prAfter!.lines[0].effectiveQualityStatus, 'AVAILABLE');

    const mrp = await runMrpFromPrisma(prisma, 600);
    const mat = mrp.materials.find(m => m.materialCode === 'RM-COIL-DC04-1.5')!;
    assert.equal(mat.netAvailable, 500);
    assert.equal(mat.onHandQuarantined, 0);
    assert.equal(mat.plannedPrQuantity, 0);
    assert.equal(mat.quarantinedPrQuantity, 0);
    assert.equal(mat.shortageQuantity, 100);
    assert.equal(mat.hardShortageQuantity, 100);
  });

  // 4. QM hold 322/344 after full receipt -> reopens CLOSED PR to PARTIALLY_RECEIVED
  await runCase('4. QM hold (322) after full AVAILABLE receipt reopens CLOSED PR -> PARTIALLY_RECEIVED & updates netAvailable', async () => {
    const prisma = createUnifiedMockPrisma();
    prisma.__state().materialContracts = [];
    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '800',
      idempotencyKey: 'c4-pr',
    });
    const r = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C4-OK',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 800,
        qualityStatus: 'AVAILABLE',
        lotNumber: 'LOT-C4-1',
        purchaseRequisitionLineId: pr.lines[0].id,
        idempotencyKey: 'c4-rec',
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(r.success, true);

    let prState = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prState!.status, 'CLOSED');

    const lotRow = prisma.__state().materialLots[0];
    const holdRes = await postQmStatusTransferViaLedger(prisma, {
      docNumber: 'QM-C4-322',
      partId: 'part-coil-dc04',
      partCode: 'RM-COIL-DC04-1.5',
      partName: 'رول ورق DC04 ضخامت 1.5mm',
      unit: 'KG',
      quantity: 300,
      movementType: '322',
      sourceQualityStatus: 'AVAILABLE',
      targetQualityStatus: 'QUARANTINE',
      materialLotId: lotRow.id,
      lotNumber: lotRow.lotNumber,
      idempotencyKey: 'c4-322',
    });
    assert.equal(holdRes.success, true, holdRes.error);

    prState = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prState!.status, 'PARTIALLY_RECEIVED');
    assert.equal(prState!.lines[0].acceptedQty, '500');
    assert.equal(prState!.lines[0].quarantinedQty, '300');
    assert.equal(prState!.lines[0].effectiveQualityStatus, 'MIXED');

    const mrp = await runMrpFromPrisma(prisma, 800);
    const mat = mrp.materials.find(m => m.materialCode === 'RM-COIL-DC04-1.5')!;
    assert.equal(mat.netAvailable, 500);
    assert.equal(mat.onHandQuarantined, 300);
    assert.equal(mat.quarantinedPrQuantity, 300);
    assert.equal(mat.plannedPrQuantity, 0);
    assert.equal(mat.shortageQuantity, 300);
    assert.equal(mat.hardShortageQuantity, 300);
  });

  // 5. IQC REJECTED & MRB SCRAP (with WH-SCRAP isolation) -> reopens PR supply capacity for replacement receipt
  await runCase('5. IQC REJECTED & MRB SCRAP (with WH-SCRAP isolation) reopens PR supply & allows replacement receipt', async () => {
    resetQualityStateForTests();
    const prisma = createUnifiedMockPrisma();
    __setQualityPrismaForTests(prisma);
    try {
      const pr = await createAndOrderPr(prisma, {
        partId: 'part-coil-dc04',
        unitId: 'uom-kg',
        requestedQty: '1000',
        idempotencyKey: 'c5-pr',
      });
      const recRes = await postInventoryDocumentInTransaction(
        buildReceiptDoc({
          docNumber: 'REC-C5-Q',
          partId: 'part-coil-dc04',
          partCode: 'RM-COIL-DC04-1.5',
          partName: 'رول ورق DC04 ضخامت 1.5mm',
          unit: 'KG',
          quantity: 1000,
          qualityStatus: 'QUARANTINE',
          coilId: 'COIL-C5-1',
          coilPackNumber: 'PK-C5-1',
          lotNumber: 'LOT-C5-1',
          purchaseRequisitionLineId: pr.lines[0].id,
          idempotencyKey: 'c5-rec',
        }),
        WH_USER,
        { prismaClient: prisma }
      );
      assert.equal(recRes.success, true);

      const bridge1 = buildQualityBridgeFromPrisma(prisma);
      const coilId = prisma.__state().physicalCoils[0].id;
      const insp = await createQualityInspection(
        {
          inspectionType: 'INCOMING_MATERIAL',
          partId: 'part-coil-dc04',
          partCode: 'RM-COIL-DC04-1.5',
          warehouseId: 'WH-RAW',
          lotNumber: 'LOT-C5-1',
          physicalCoilId: coilId,
          inspectedQty: 1000,
          user: QC_USER,
        },
        bridge1
      );
      assert.equal(insp.ok, true, insp.error);

      const dec = await decideQualityInspection(
        insp.inspection!.id,
        {
          decision: 'REJECTED',
          acceptedQty: 0,
          rejectedQty: 1000,
          reworkQty: 0,
          notes: 'زنگ‌زدگی سطح کلاف در بازرسی ورودی',
          autoCreateNcr: true,
          user: QC_USER,
        },
        buildQualityBridgeFromPrisma(prisma)
      );
      assert.equal(dec.ok, true, dec.error);
      assert.ok(dec.ncr, 'IQC REJECTED must auto-create NCR');

      // Right after IQC REJECTED (before SCRAP): 1000kg must show as rejectedQty, reopening 1000kg supply need!
      let prDto = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
      assert.equal(prDto!.status, 'ORDERED');
      assert.equal(prDto!.lines[0].rejectedQty, '1000');
      assert.equal(prDto!.lines[0].quarantinedQty, '0');
      assert.equal(prDto!.lines[0].receivedQty, '0');
      assert.equal(prDto!.lines[0].remainingSupplyNeedQty, '1000');
      assert.equal(prDto!.lines[0].effectiveQualityStatus, 'REJECTED');

      let mrp = await runMrpFromPrisma(prisma, 1000);
      let mat = mrp.materials.find(m => m.materialCode === 'RM-COIL-DC04-1.5')!;
      assert.equal(mat.netAvailable, 0);
      assert.equal(mat.rejectedPrQuantity, 1000);
      assert.equal(mat.plannedPrQuantity, 1000); // Reopened PR now supplies replacement!

      // Now contain & dispose MRB SCRAP (also credits WH-SCRAP with +1000 REJECTED)
      const containRes = await containNonconformance(
        dec.ncr!.id,
        {
          containmentAction: 'ایزوله‌سازی کامل کلاف مردود در قرنطینه مسدود',
          holdType: 'BLOCKED',
          containQty: 1000,
          user: QC_USER,
        },
        buildQualityBridgeFromPrisma(prisma)
      );
      assert.equal(containRes.ok, true, containRes.error);

      const dispRes = await dispositionNonconformance(
        dec.ncr!.id,
        {
          disposition: 'SCRAP',
          dispositionNotes: 'اسقاط کلاف معیوب و انتقال ضایعات به انبار WH-SCRAP',
          user: QC_USER,
        },
        buildQualityBridgeFromPrisma(prisma)
      );
      assert.equal(dispRes.ok, true, dispRes.error);

      prDto = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
      assert.equal(prDto!.lines[0].scrapQty, '1000');
      assert.equal(prDto!.lines[0].rejectedQty, '0');
      assert.equal(prDto!.lines[0].remainingSupplyNeedQty, '1000');
      assert.equal(prDto!.lines[0].effectiveQualityStatus, 'SCRAP');

      // Verify WH-SCRAP received +1000 REJECTED physical record while MRP stays strictly isolated
      const scrapBal = prisma.__state().stockBalances.find((sb: any) => sb.warehouseId === 'wh-scrap');
      assert.ok(scrapBal && Number(scrapBal.quantityOnHand) === 1000, 'Expected 1000kg in WH-SCRAP');

      mrp = await runMrpFromPrisma(prisma, 1000);
      mat = mrp.materials.find(m => m.materialCode === 'RM-COIL-DC04-1.5')!;
      // WH-SCRAP balance (+1000) MUST NEVER pollute PR reconciliation or MRP supply!
      assert.equal(mat.netAvailable, 0);
      assert.equal(mat.scrapPrQuantity, 1000);
      assert.equal(mat.rejectedPrQuantity, 0);
      assert.equal(mat.plannedPrQuantity, 1000);

      // Post replacement receipt (1000kg AVAILABLE) against the same PR WITHOUT 409 PR_OVER_RECEIPT_FORBIDDEN!
      const replRes = await postInventoryDocumentInTransaction(
        buildReceiptDoc({
          docNumber: 'REC-C5-REPL',
          partId: 'part-coil-dc04',
          partCode: 'RM-COIL-DC04-1.5',
          partName: 'رول ورق DC04 ضخامت 1.5mm',
          unit: 'KG',
          quantity: 1000,
          qualityStatus: 'AVAILABLE',
          coilId: 'COIL-C5-REPL',
          coilPackNumber: 'PK-C5-REPL',
          lotNumber: 'LOT-C5-REPL',
          purchaseRequisitionLineId: pr.lines[0].id,
          idempotencyKey: 'c5-repl',
        }),
        WH_USER,
        { prismaClient: prisma }
      );
      assert.equal(replRes.success, true, replRes.error);

      prDto = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
      assert.equal(prDto!.status, 'CLOSED');
      assert.equal(prDto!.lines[0].acceptedQty, '1000');
      assert.equal(prDto!.lines[0].remainingSupplyNeedQty, '0');
    } finally {
      __setQualityPrismaForTests(null);
      resetQualityStateForTests();
    }
  });

  // 6. Transactional supplier return (`returnPurchaseRequisitionReceipt`)
  await runCase('6. Supplier return deducts stock/coil/SAPCO contract, logs PR_RETURN, blocks over-return (409) & replays idempotently', async () => {
    const prisma = createUnifiedMockPrisma();
    // Scope SAPCO quota assertions cleanly to cnt-sapco-1
    prisma.__state().materialContracts.splice(1, 1);

    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '1000',
      supplySource: 'SAPCO_CONTRACT',
      materialContractId: 'cnt-sapco-1',
      idempotencyKey: 'c6-pr',
    });

    const recRes = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C6-SAP',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 1000,
        qualityStatus: 'AVAILABLE',
        ownership: 'SAPCO_SUPPLIER_OWNED',
        contractId: 'cnt-sapco-1',
        contractNumber: 'CNT-SAPCO-1405-01',
        contractAllocations: [
          { contractId: 'cnt-sapco-1', contractNumber: 'CNT-SAPCO-1405-01', allocatedWeightKg: 1000 },
        ],
        coilId: 'COIL-C6-1',
        coilPackNumber: 'PK-C6-1',
        lotNumber: 'LOT-C6-1',
        purchaseRequisitionLineId: pr.lines[0].id,
        idempotencyKey: 'c6-rec',
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(recRes.success, true, recRes.error);

    let prDto = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prDto!.status, 'CLOSED');
    const linkId = prDto!.lines[0].receiptLinks![0].id;
    assert.equal(Number(prisma.__state().materialContracts[0].receivedWeightKg), 1000);

    // Return 300kg to supplier via returnPurchaseRequisitionReceipt
    const retOut = await returnPurchaseRequisitionReceipt(
      pr.id,
      linkId,
      {
        quantity: '300',
        reason: 'کسری ضخامت و برگشت بخشی از کلاف به ساپکو',
        expectedVersion: prDto!.version,
        idempotencyKey: 'c6-ret-300',
      },
      ADMIN_ACTOR,
      { prismaClient: prisma }
    );
    assert.ok(retOut.returnDocumentId);
    assert.equal(retOut.idempotentReplay, false);
    assert.equal(retOut.requisition.status, 'PARTIALLY_RECEIVED');
    assert.equal(retOut.requisition.lines[0].acceptedQty, '700');
    assert.equal(retOut.requisition.lines[0].reversedOrReturnedQty, '300');
    assert.equal(retOut.requisition.lines[0].remainingSupplyNeedQty, '300');
    assert.equal(Number(prisma.__state().physicalCoils[0].remainingWeightKg), 700);
    assert.equal(Number(prisma.__state().materialContracts[0].receivedWeightKg), 700);

    const prReturnAudit = prisma.__state().auditLogs.find((a: any) => a.action === 'PR_RETURN');
    assert.ok(prReturnAudit, 'Expected PR_RETURN AuditLog record');

    // Over-return (>700kg remaining) MUST throw 409 PR_RETURN_EXCEEDS_RECEIPT
    let overErr: any = null;
    try {
      await returnPurchaseRequisitionReceipt(
        pr.id,
        linkId,
        { quantity: '800', reason: 'مازاد برگشت' },
        ADMIN_ACTOR,
        { prismaClient: prisma }
      );
    } catch (e) {
      overErr = e;
    }
    assert.ok(overErr instanceof PurchaseRequisitionError);
    assert.equal(overErr.code, 'PR_RETURN_EXCEEDS_RECEIPT');
    assert.equal(overErr.statusCode, 409);

    // Verify MRP sees: 700kg on-hand, 300kg planned PR, remaining contract quota = 2000 - 700 - 300(PR) = 1000kg (no double-count!)
    const mrp = await runMrpFromPrisma(prisma, 1500);
    const mat = mrp.materials.find(m => m.materialCode === 'RM-COIL-DC04-1.5')!;
    assert.equal(mat.netAvailable, 700);
    assert.equal(mat.returnedPrQuantity, 300);
    assert.equal(mat.plannedPrQuantity, 300);
    assert.equal(mat.matchedSapcoPrQuantity, 300);
    assert.equal(mat.openContractQuantity, 1000);
  });

  // 7. Receipt reversal & RETURN document reversal
  await runCase('7. Receipt reversal sets link.isReversed=true & reopens PR; reversal of RETURN doc restores receipt credit', async () => {
    const prisma = createUnifiedMockPrisma();
    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '500',
      idempotencyKey: 'c7-pr',
    });

    const recRes = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C7-01',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 500,
        qualityStatus: 'AVAILABLE',
        lotNumber: 'LOT-C7-1',
        purchaseRequisitionLineId: pr.lines[0].id,
        idempotencyKey: 'c7-rec',
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(recRes.success, true);

    let prDto = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    const linkId = prDto!.lines[0].receiptLinks![0].id;
    assert.equal(prDto!.status, 'CLOSED');

    // Return 200kg, then REVERSE the RETURN doc!
    const retOut = await returnPurchaseRequisitionReceipt(
      pr.id,
      linkId,
      { quantity: '200', reason: 'برگشت اشتباه قابل ابطال' },
      ADMIN_ACTOR,
      { prismaClient: prisma }
    );
    assert.equal(retOut.requisition.lines[0].acceptedQty, '300');

    const retDocId = retOut.returnDocumentId!;
    const revRetDoc: InventoryDocument = {
      id: 'rev-ret-c7',
      documentNumber: 'REV-RET-C7',
      documentType: 'REVERSAL',
      movementType: '102',
      documentDate: '2026-05-10T12:00:00.000Z',
      documentStatus: 'CONFIRMED',
      postingStatus: 'POSTED',
      warehouseId: 'WH-RAW',
      warehouseName: 'انبار مواد اولیه',
      ownership: 'COMPANY_OWNED',
      reversalOfDocumentId: retDocId,
      adjustmentReason: 'ابطال سند برگشت اشتباه',
      lines: [],
      totalQuantity: 0,
      totalWeightKg: 0,
      createdByUid: WH_USER.uid,
      createdByName: WH_USER.displayName,
      createdAt: '2026-05-10T12:00:00.000Z',
      updatedAt: '2026-05-10T12:00:00.000Z',
    };
    const revRetRes = await postInventoryDocumentInTransaction(revRetDoc, WH_USER, { prismaClient: prisma });
    assert.equal(revRetRes.success, true, revRetRes.error);

    prDto = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prDto!.status, 'CLOSED');
    assert.equal(prDto!.lines[0].acceptedQty, '500');
    assert.equal(prDto!.lines[0].reversedOrReturnedQty, '0');

    // Now reverse the original receipt document directly
    const revRecDoc: InventoryDocument = {
      id: 'rev-rec-c7',
      documentNumber: 'REV-REC-C7',
      documentType: 'REVERSAL',
      movementType: '102',
      documentDate: '2026-05-10T13:00:00.000Z',
      documentStatus: 'CONFIRMED',
      postingStatus: 'POSTED',
      warehouseId: 'WH-RAW',
      warehouseName: 'انبار مواد اولیه',
      ownership: 'COMPANY_OWNED',
      reversalOfDocumentId: recRes.dbDocumentId!,
      adjustmentReason: 'ابطال رسید اولیه اشتباه',
      lines: [],
      totalQuantity: 0,
      totalWeightKg: 0,
      createdByUid: WH_USER.uid,
      createdByName: WH_USER.displayName,
      createdAt: '2026-05-10T13:00:00.000Z',
      updatedAt: '2026-05-10T13:00:00.000Z',
    };
    const revRecRes = await postInventoryDocumentInTransaction(revRecDoc, WH_USER, { prismaClient: prisma });
    assert.equal(revRecRes.success, true, revRecRes.error);

    prDto = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prDto!.status, 'ORDERED');
    assert.equal(prDto!.lines[0].acceptedQty, '0');
    assert.equal(prDto!.lines[0].remainingSupplyNeedQty, '500');
    assert.equal(prDto!.lines[0].receiptLinks![0].isReversed, true);
  });

  // 8. Over-receipt protection vs allowPrOverReceipt override
  await runCase('8. Over-receipt blocks with 409 PR_OVER_RECEIPT_FORBIDDEN unless allowPrOverReceipt=true', async () => {
    const prisma = createUnifiedMockPrisma();
    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '500',
      idempotencyKey: 'c8-pr',
    });

    const overRes = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C8-OVER',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 600,
        lotNumber: 'LOT-C8-1',
        purchaseRequisitionLineId: pr.lines[0].id,
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(overRes.success, false);
    assert.equal(overRes.statusCode, 409);
    assert.equal(overRes.errorCode, 'PR_OVER_RECEIPT_FORBIDDEN');

    const okOverride = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C8-ALLOW',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 600,
        lotNumber: 'LOT-C8-2',
        purchaseRequisitionLineId: pr.lines[0].id,
        allowPrOverReceipt: true,
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(okOverride.success, true, okOverride.error);
    const prDto = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prDto!.status, 'CLOSED');
    assert.equal(prDto!.lines[0].receivedQty, '600');
  });

  // 9. Unit conversions KG <-> PCS & strict 400 PR_UNIT_MISMATCH without weight
  await runCase('9. Exact KG <-> PCS unit conversion via Part.weightNetKg and strict 400 PR_UNIT_MISMATCH without weight', async () => {
    const prisma = createUnifiedMockPrisma();

    // Case A: PR in PCS (1000 PCS, weightNetKg=0.01 kg/pc => 10 kg), receipt posted in KG (5 kg => 500 PCS credited)
    const prNut = await createAndOrderPr(prisma, {
      partId: 'part-nut-m6',
      unitId: 'uom-pcs',
      requestedQty: '1000',
      idempotencyKey: 'c9-pr-nut',
    });
    const rNut = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C9-NUT',
        partId: 'part-nut-m6',
        partCode: 'FST-NUT-M6',
        partName: 'مهره جوشی M6',
        unit: 'KG',
        quantity: 5,
        quantityKg: 5,
        lotNumber: 'LOT-C9-NUT',
        purchaseRequisitionLineId: prNut.lines[0].id,
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(rNut.success, true, rNut.error);
    const prNutDto = await getPurchaseRequisitionByIdOrNumber(prNut.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prNutDto!.lines[0].receivedQty, '500');
    assert.equal(prNutDto!.status, 'PARTIALLY_RECEIVED');

    // Case B: Part without weightNetKg/weightGrossKg and PR without requestedWeightKg -> receipt in KG MUST fail 400 PR_UNIT_MISMATCH
    const prBolt = await createAndOrderPr(prisma, {
      partId: 'part-bolt-noweight',
      unitId: 'uom-pcs',
      requestedQty: '100',
      requestedWeightKg: null,
      idempotencyKey: 'c9-pr-bolt',
    });
    const rBolt = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C9-BOLT',
        partId: 'part-bolt-noweight',
        partCode: 'FST-BOLT-NOWT',
        partName: 'پیچ بدون وزن تعریف‌شده',
        unit: 'KG',
        quantity: 2,
        quantityKg: 2,
        lotNumber: 'LOT-C9-BOLT',
        purchaseRequisitionLineId: prBolt.lines[0].id,
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(rBolt.success, false);
    assert.equal(rBolt.statusCode, 400);
    assert.equal(rBolt.errorCode, 'PR_UNIT_MISMATCH');
  });

  // 10. SAPCO contract mismatch (409) & multi-contract coil split per segment
  await runCase('10. Rejects SAPCO contract mismatch (409 PR_CONTRACT_MISMATCH) & links multi-contract coil segments without double-count', async () => {
    const prisma = createUnifiedMockPrisma();
    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '1000',
      supplySource: 'SAPCO_CONTRACT',
      materialContractId: 'cnt-sapco-1',
      idempotencyKey: 'c10-pr',
    });

    // Receipt under DIFFERENT contract cnt-sapco-2 MUST reject 409 PR_CONTRACT_MISMATCH
    const mismatchRes = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C10-BAD',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 1000,
        ownership: 'SAPCO_SUPPLIER_OWNED',
        contractId: 'cnt-sapco-2',
        contractNumber: 'CNT-SAPCO-1405-02',
        coilId: 'COIL-C10-BAD',
        lotNumber: 'LOT-C10-BAD',
        purchaseRequisitionLineId: pr.lines[0].id,
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(mismatchRes.success, false);
    assert.equal(mismatchRes.statusCode, 409);
    assert.equal(mismatchRes.errorCode, 'PR_CONTRACT_MISMATCH');

    // Market PR allows multi-contract coil split (600kg cnt-1 + 400kg cnt-2) -> 2 links totaling 1000kg
    const prSplit = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '1000',
      supplySource: 'MARKET_PURCHASE',
      idempotencyKey: 'c10-pr-split',
    });
    const splitRes = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C10-SPLIT',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 1000,
        ownership: 'SAPCO_SUPPLIER_OWNED',
        coilId: 'COIL-C10-SPL',
        coilPackNumber: 'PK-C10-SPL',
        lotNumber: 'LOT-C10-SPL',
        contractAllocations: [
          { contractId: 'cnt-sapco-1', contractNumber: 'CNT-SAPCO-1405-01', allocatedWeightKg: 600 },
          { contractId: 'cnt-sapco-2', contractNumber: 'CNT-SAPCO-1405-02', allocatedWeightKg: 400 },
        ],
        purchaseRequisitionLineId: prSplit.lines[0].id,
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(splitRes.success, true, splitRes.error);
    const prSplitDto = await getPurchaseRequisitionByIdOrNumber(prSplit.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prSplitDto!.status, 'CLOSED');
    assert.equal(prSplitDto!.lines[0].receivedQty, '1000');
    assert.equal(prSplitDto!.lines[0].receiptLinks!.length, 2);
    assert.equal(Number(prisma.__state().materialContracts[0].receivedWeightKg), 600);
    assert.equal(Number(prisma.__state().materialContracts[1].receivedWeightKg), 400);
  });

  // 11. Unlinked receipt isolation & fail-closed bogus PR reference
  await runCase('11. Unlinked receipt never modifies PR; bogus explicit PR reference fails closed (404 PR_NOT_FOUND)', async () => {
    const prisma = createUnifiedMockPrisma();
    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '500',
      idempotencyKey: 'c11-pr',
    });

    // Unlinked receipt for same part MUST NOT touch PR
    const unlinkedRes = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C11-UNL',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 200,
        lotNumber: 'LOT-C11-1',
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(unlinkedRes.success, true);

    const prAfter = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prAfter!.status, 'ORDERED');
    assert.equal(prAfter!.lines[0].receivedQty, '0');
    assert.equal(prAfter!.lines[0].receiptLinks!.length, 0);

    // Explicit referenceType=PURCHASE_REQUISITION with missing PR fails closed
    const badPrRefRes = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C11-BADPR',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 100,
        lotNumber: 'LOT-C11-2',
        referenceType: 'PURCHASE_REQUISITION',
        referenceNumber: 'PR-DOES-NOT-EXIST',
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(badPrRefRes.success, false);
    assert.equal(badPrRefRes.statusCode, 404);
    assert.equal(badPrRefRes.errorCode, 'PR_NOT_FOUND');
  });

  // 12. Production consumption of accepted PR stock keeps PR CLOSED (no false reopening)
  await runCase('12. Production ISSUE_RAW_MATERIAL of accepted stock preserves CLOSED PR status (no false reopening)', async () => {
    const prisma = createUnifiedMockPrisma();
    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '400',
      idempotencyKey: 'c12-pr',
    });
    const recRes = await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C12-1',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 400,
        qualityStatus: 'AVAILABLE',
        lotNumber: 'LOT-C12-1',
        purchaseRequisitionLineId: pr.lines[0].id,
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    assert.equal(recRes.success, true);

    const issueDoc: InventoryDocument = {
      id: 'iss-c12-1',
      documentNumber: 'ISS-C12-1',
      documentType: 'ISSUE_RAW_MATERIAL',
      movementType: '261',
      documentDate: '2026-05-10T14:00:00.000Z',
      documentStatus: 'CONFIRMED',
      postingStatus: 'POSTED',
      warehouseId: 'WH-RAW',
      warehouseName: 'انبار مواد اولیه',
      ownership: 'COMPANY_OWNED',
      lines: [
        {
          id: 'dl-iss-c12-1',
          documentId: 'iss-c12-1',
          lineNumber: 1,
          partId: 'part-coil-dc04',
          partCode: 'RM-COIL-DC04-1.5',
          partName: 'رول ورق DC04 ضخامت 1.5mm',
          lotNumber: 'LOT-C12-1',
          ownership: 'COMPANY_OWNED',
          locationCode: 'LOC-RAW-A1',
          quantity: 250,
          unit: 'KG',
          quantityKg: 250,
          qualityStatus: 'AVAILABLE',
        },
      ],
      totalQuantity: 250,
      totalWeightKg: 250,
      createdByUid: WH_USER.uid,
      createdByName: WH_USER.displayName,
      createdAt: '2026-05-10T14:00:00.000Z',
      updatedAt: '2026-05-10T14:00:00.000Z',
    };
    const issRes = await postInventoryDocumentInTransaction(issueDoc, WH_USER, { prismaClient: prisma });
    assert.equal(issRes.success, true, issRes.error);

    const prAfter = await getPurchaseRequisitionByIdOrNumber(pr.id, ADMIN_ACTOR, { prismaClient: prisma });
    assert.equal(prAfter!.status, 'CLOSED');
    assert.equal(prAfter!.lines[0].status, 'CLOSED');
    assert.equal(prAfter!.lines[0].acceptedQty, '400');
    assert.equal(prAfter!.lines[0].remainingSupplyNeedQty, '0');
  });

  // 13. Combined RepeatableRead Snapshot + MRP multi-state netting (accepted + quarantined + rejected + remaining PR + SAPCO)
  await runCase('13. Combined RepeatableRead snapshot + MRP netting prevents double-counting across netAvailable, plannedPR & SAPCO quota', async () => {
    const prisma = createUnifiedMockPrisma();
    // PR requested 1000kg under cnt-sapco-1 (quota 2000kg):
    // - 300kg received AVAILABLE
    // - 200kg received QUARANTINE
    // - 100kg received REJECTED
    // Expected:
    // - netAvailable = 300kg
    // - onHandQuarantined = 300kg (200 quarantine + 100 rejected)
    // - quarantinedPrQuantity = 200kg, rejectedPrQuantity = 100kg
    // - effectiveFulfilled = 300 + 200 = 500kg => plannedPrQuantity = 500kg
    // - openContractQuantity = 2000 - (received 600? wait: physical receipts = 600 on contract) - 500 (planned PR) = 900kg
    // Wait: let's verify exact contract remaining after 3 receipts of 300+200+100 = 600kg receivedWeightKg:
    // remaining on contract BEFORE PR = 2000 - 600 = 1400kg; after PR 500kg deduction => 900kg!
    // Demand = 1600kg => shortageBeforePr = 1300kg -> coveredByPr = 500kg -> shortageQuantity = 800kg -> coveredByContract = 800kg -> hardShortage = 0!
    const pr = await createAndOrderPr(prisma, {
      partId: 'part-coil-dc04',
      unitId: 'uom-kg',
      requestedQty: '1000',
      supplySource: 'SAPCO_CONTRACT',
      materialContractId: 'cnt-sapco-1',
      idempotencyKey: 'c13-pr',
    });

    await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C13-AV',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 300,
        qualityStatus: 'AVAILABLE',
        ownership: 'SAPCO_SUPPLIER_OWNED',
        contractId: 'cnt-sapco-1',
        contractNumber: 'CNT-SAPCO-1405-01',
        contractAllocations: [
          { contractId: 'cnt-sapco-1', contractNumber: 'CNT-SAPCO-1405-01', allocatedWeightKg: 300 },
        ],
        coilId: 'COIL-C13-AV',
        lotNumber: 'LOT-C13-AV',
        purchaseRequisitionLineId: pr.lines[0].id,
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C13-Q',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 200,
        qualityStatus: 'QUARANTINE',
        ownership: 'SAPCO_SUPPLIER_OWNED',
        contractId: 'cnt-sapco-1',
        contractNumber: 'CNT-SAPCO-1405-01',
        contractAllocations: [
          { contractId: 'cnt-sapco-1', contractNumber: 'CNT-SAPCO-1405-01', allocatedWeightKg: 200 },
        ],
        coilId: 'COIL-C13-Q',
        lotNumber: 'LOT-C13-Q',
        purchaseRequisitionLineId: pr.lines[0].id,
      }),
      WH_USER,
      { prismaClient: prisma }
    );
    await postInventoryDocumentInTransaction(
      buildReceiptDoc({
        docNumber: 'REC-C13-REJ',
        partId: 'part-coil-dc04',
        partCode: 'RM-COIL-DC04-1.5',
        partName: 'رول ورق DC04 ضخامت 1.5mm',
        unit: 'KG',
        quantity: 100,
        qualityStatus: 'REJECTED',
        ownership: 'SAPCO_SUPPLIER_OWNED',
        contractId: 'cnt-sapco-1',
        contractNumber: 'CNT-SAPCO-1405-01',
        contractAllocations: [
          { contractId: 'cnt-sapco-1', contractNumber: 'CNT-SAPCO-1405-01', allocatedWeightKg: 100 },
        ],
        coilId: 'COIL-C13-REJ',
        lotNumber: 'LOT-C13-REJ',
        purchaseRequisitionLineId: pr.lines[0].id,
      }),
      WH_USER,
      { prismaClient: prisma }
    );

    // Note: in mock state, associate cnt-sapco-2 isn't matched (no commercial lines vs cnt-sapco-1?
    // Wait: both contracts have commercialLines:[] and no coils passed on contract rows unless we test single contract cnt-sapco-1).
    // Remove cnt-sapco-2 so only cnt-sapco-1 is evaluated here cleanly:
    prisma.__state().materialContracts.splice(1, 1);

    const mrp = await runMrpFromPrisma(prisma, 1600);
    const mat = mrp.materials.find(m => m.materialCode === 'RM-COIL-DC04-1.5')!;
    assert.equal(mat.netAvailable, 300);
    assert.equal(mat.onHandQuarantined, 300);
    assert.equal(mat.quarantinedPrQuantity, 200);
    assert.equal(mat.rejectedPrQuantity, 100);
    assert.equal(mat.plannedPrQuantity, 500);
    assert.equal(mat.coveredByPr, 500);
    assert.equal(mat.shortageQuantity, 800);
    assert.equal(mat.openContractQuantity, 900);
    assert.equal(mat.coveredByContract, 800);
    assert.equal(mat.hardShortageQuantity, 0);
  });

  console.log('-------------------------------------------------------------------------');
  console.log(`WP-MRP-2D Test Summary: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('=========================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
