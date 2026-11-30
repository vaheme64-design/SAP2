/**
 * =========================================================================
 * KPIMS WP-MRP-2B — Unit & Mocked Transactional Test Suite
 * PostgreSQL Purchase Requisition Foundation (Offline — Zero Live DB Touch)
 * =========================================================================
 * Verifies:
 *  1. Valid PR creation (single & multi-line, initial OPEN, SAPCO_CONTRACT link)
 *  2. Rejection of invalid/non-existent or inactive Part
 *  3. Rejection of mismatched, missing, or inactive UnitOfMeasure
 *  4. Rejection of zero, negative, malformed, >6-decimal qty & client prNumber tampering
 *  5. Atomic yearly DocumentSequence numbering (MRP_PR_<JALALI_YEAR> -> PR-<YEAR>-0001)
 *  6. High-concurrency parallel PR creation without sequence collisions
 *  7. Idempotency: safe replay on identical payload, 409 IDEMPOTENCY_PAYLOAD_MISMATCH on diff,
 *     and graceful P2002 concurrent race recovery
 *  8. State machine: valid/invalid transitions, immutability of APPROVED/ORDERED PRs,
 *     and WP-MRP-2D PARTIALLY_RECEIVED / CLOSED helper readiness
 *  9. Non-destructive cancellation (OPEN, APPROVED, strict ADMIN+reason+force+zero-receipt ORDERED)
 *     and 405 physical DELETE prohibition
 * 10. Fail-closed RBAC (missing/invalid/unauthorized roles strictly 403)
 * 11. Atomic AuditLog (PR_CREATE/UPDATE/APPROVE/MARK_ORDERED/CANCEL), honest unknown userId
 *     (never hardcoded USR-ADMIN), and full rollback when AuditLog write fails
 * 12. DECIMAL(18,6) exact precision & unknown weight preservation (null !== 0)
 * 13. Zero side effects on InventoryDocument / InventoryTransaction / StockBalance /
 *     InventoryReservation & sanitized error handling (zero raw Prisma leakage)
 * =========================================================================
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  approvePurchaseRequisition,
  buildPrSequenceKey,
  cancelPurchaseRequisition,
  canTransitionPrStatus,
  computePrLineStatusFromReceipts,
  createPurchaseRequisition,
  deletePurchaseRequisition,
  derivePrHeaderStatusFromLines,
  getPurchaseRequisitionByIdOrNumber,
  getTehranJalaliYear,
  isPrStatusEligibleForMrpSupply,
  listPurchaseRequisitions,
  markPurchaseRequisitionOrdered,
  PurchaseRequisitionError,
  updatePurchaseRequisition,
} from '../src/server/services/purchaseRequisitionService';
import type { PrActorContext } from '../src/types/mrp';

// =========================================================================
// Transactional In-Memory Mock Prisma Harness (Simulates PG Atomicity + Locks)
// =========================================================================

interface MockDbState {
  users: Map<string, any>;
  units: Map<string, any>;
  parts: Map<string, any>;
  contracts: Map<string, any>;
  sequences: Map<string, any>;
  requisitions: Map<string, any>;
  lines: Map<string, any>;
  receiptLinks: Map<string, any>;
  auditLogs: any[];
  inventoryMutationsDetected: string[];
}

function deepClone<T>(val: T): T {
  return structuredClone(val);
}

function createMockPrismaHarness(options?: {
  useRawSequenceSql?: boolean;
  failAuditLogCreate?: boolean;
  simulateRaceP2002OnIdempotencyKey?: string;
  simulateRawDbCrash?: boolean;
}) {
  const state: MockDbState = {
    users: new Map([
      ['usr-admin-real', { id: 'usr-admin-real', username: 'admin', fullName: 'مدیر سیستم واقعی', active: true }],
      ['usr-plan-01', { id: 'usr-plan-01', username: 'planner1', fullName: 'مهندس برنامه‌ریزی', active: true }],
      ['usr-wh-01', { id: 'usr-wh-01', username: 'warehouse1', fullName: 'سرپرست انبار', active: true }],
    ]),
    units: new Map([
      ['uom-kg', { id: 'uom-kg', code: 'KG', name: 'کیلوگرم', symbol: 'kg', active: true }],
      ['uom-pcs', { id: 'uom-pcs', code: 'PCS', name: 'عدد', symbol: 'pcs', active: true }],
      ['uom-old', { id: 'uom-old', code: 'OLD', name: 'واحد منسوخ', symbol: 'old', active: false }],
    ]),
    parts: new Map([
      [
        'part-steel-dc04',
        {
          id: 'part-steel-dc04',
          partNumber: 'RM-COIL-DC04-08',
          name: 'رول ورق روغنی DC04 ضخامت ۰.۸',
          category: 'RAW_MATERIAL',
          unitId: 'uom-kg',
          active: true,
          material: { id: 'mat-dc04', grade: 'DC04' },
        },
      ],
      [
        'part-nut-m6',
        {
          id: 'part-nut-m6',
          partNumber: 'FST-NUT-M6',
          name: 'مهره جوشی چهارگوش M6',
          category: 'RAW_MATERIAL',
          unitId: 'uom-pcs',
          active: true,
          material: null,
        },
      ],
      [
        'part-inactive',
        {
          id: 'part-inactive',
          partNumber: 'RM-OBS-01',
          name: 'ورق منسوخ غیرفعال',
          category: 'RAW_MATERIAL',
          unitId: 'uom-kg',
          active: false,
          material: null,
        },
      ],
      [
        'part-with-inactive-uom',
        {
          id: 'part-with-inactive-uom',
          partNumber: 'RM-OLD-UOM',
          name: 'کالا با واحد غیرفعال',
          category: 'RAW_MATERIAL',
          unitId: 'uom-old',
          active: true,
          material: null,
        },
      ],
    ]),
    contracts: new Map([
      [
        'cnt-sapco-active',
        {
          id: 'cnt-sapco-active',
          contractNumber: 'CNT-SAPCO-1405-01',
          status: 'ACTIVE',
        },
      ],
      [
        'cnt-sapco-terminated',
        {
          id: 'cnt-sapco-terminated',
          contractNumber: 'CNT-SAPCO-1402-OLD',
          status: 'TERMINATED',
        },
      ],
    ]),
    sequences: new Map(),
    requisitions: new Map(),
    lines: new Map(),
    receiptLinks: new Map(),
    auditLogs: [],
    inventoryMutationsDetected: [],
  };

  let p2002RaceTriggered = false;

  // Serialize sequence allocations just like PostgreSQL's row lock on document_sequences
  let sequenceLock = Promise.resolve();

  function hydrateRequisition(s: MockDbState, req: any): any {
    if (!req) return null;
    const reqLines = [...s.lines.values()]
      .filter(l => l.requisitionId === req.id)
      .sort((a, b) => a.lineNumber - b.lineNumber)
      .map(l => ({
        ...l,
        part: s.parts.get(l.partId) || null,
        unit: s.units.get(l.unitId) || null,
        materialContract: l.materialContractId ? s.contracts.get(l.materialContractId) || null : null,
        receiptLinks: [...s.receiptLinks.values()].filter(rl => rl.requisitionLineId === l.id),
      }));
    return {
      ...req,
      lines: reqLines,
    };
  }

  function makeTripwireDelegate(modelName: string) {
    return new Proxy(
      {},
      {
        get(_target, prop) {
          return () => {
            const msg = `FORBIDDEN_INVENTORY_MUTATION: ${modelName}.${String(prop)} was called during PR operation!`;
            state.inventoryMutationsDetected.push(msg);
            throw new Error(msg);
          };
        },
      }
    );
  }

  function buildDelegates(working: MockDbState) {
    const client: any = {
      // Tripwires guaranteeing ZERO inventory / stock side effects
      inventoryDocument: makeTripwireDelegate('inventoryDocument'),
      inventoryDocumentLine: makeTripwireDelegate('inventoryDocumentLine'),
      inventoryTransaction: makeTripwireDelegate('inventoryTransaction'),
      stockBalance: makeTripwireDelegate('stockBalance'),
      inventoryReservation: makeTripwireDelegate('inventoryReservation'),
      physicalCoil: makeTripwireDelegate('physicalCoil'),

      user: {
        async findUnique(args: any) {
          return working.users.get(args?.where?.id) || null;
        },
      },

      part: {
        async findMany(args: any) {
          const ids: string[] = args?.where?.id?.in || [];
          return ids
            .map(id => working.parts.get(id))
            .filter(Boolean)
            .map(p => ({ ...p, unit: working.units.get(p.unitId) || null }));
        },
      },

      unitOfMeasure: {
        async findMany(args: any) {
          const ids: string[] = args?.where?.id?.in || [];
          return ids.map(id => working.units.get(id)).filter(Boolean);
        },
      },

      materialContract: {
        async findMany(args: any) {
          const ids: string[] = args?.where?.id?.in || [];
          return ids.map(id => working.contracts.get(id)).filter(Boolean);
        },
      },

      documentSequence: {
        async upsert(args: any) {
          const code = args.where.code;
          const existing = working.sequences.get(code);
          if (existing) {
            const inc = args.update?.currentValue?.increment ?? 1;
            const next = { ...existing, currentValue: existing.currentValue + inc, updatedAt: new Date() };
            working.sequences.set(code, next);
            return next;
          }
          const created = {
            ...args.create,
            updatedAt: new Date(),
          };
          working.sequences.set(code, created);
          return created;
        },
      },

      purchaseRequisition: {
        async findUnique(args: any) {
          if (args?.where?.id) {
            return hydrateRequisition(working, working.requisitions.get(args.where.id));
          }
          if (args?.where?.prNumber) {
            const found = [...working.requisitions.values()].find(r => r.prNumber === args.where.prNumber);
            return hydrateRequisition(working, found);
          }
          if (args?.where?.idempotencyKey) {
            if (
              options?.simulateRaceP2002OnIdempotencyKey &&
              args.where.idempotencyKey === options.simulateRaceP2002OnIdempotencyKey &&
              !p2002RaceTriggered
            ) {
              // Simulate TOCTOU race: first findUnique inside tx returns null, then create hits P2002
              return null;
            }
            const found = [...working.requisitions.values()].find(
              r => r.idempotencyKey === args.where.idempotencyKey
            );
            return hydrateRequisition(working, found);
          }
          return null;
        },

        async findFirst(args: any) {
          const orList = args?.where?.OR || [];
          for (const cond of orList) {
            if (cond.id && working.requisitions.has(cond.id)) {
              return hydrateRequisition(working, working.requisitions.get(cond.id));
            }
            if (cond.prNumber) {
              const found = [...working.requisitions.values()].find(r => r.prNumber === cond.prNumber);
              if (found) return hydrateRequisition(working, found);
            }
          }
          return null;
        },

        async findMany(args: any) {
          let rows = [...working.requisitions.values()].map(r => hydrateRequisition(working, r));
          const w = args?.where || {};
          if (w.status) rows = rows.filter(r => r.status === w.status);
          if (w.mrpRunRef) rows = rows.filter(r => r.mrpRunRef === w.mrpRunRef);
          if (w.lines?.some?.partId) {
            rows = rows.filter(r => r.lines.some((l: any) => l.partId === w.lines.some.partId));
          }
          rows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          const skip = args?.skip ?? 0;
          const take = args?.take ?? rows.length;
          return rows.slice(skip, skip + take);
        },

        async create(args: any) {
          if (options?.simulateRawDbCrash) {
            throw new Error(
              'Raw PrismaClientKnownRequestError: relation "purchase_requisitions" column "secret_col" failed on postgres://user:pass@10.0.0.1/prod'
            );
          }
          const d = args.data;
          if (
            options?.simulateRaceP2002OnIdempotencyKey &&
            d.idempotencyKey === options.simulateRaceP2002OnIdempotencyKey &&
            !p2002RaceTriggered
          ) {
            p2002RaceTriggered = true;
            const err: any = new Error(
              'Unique constraint failed on the fields: (`idempotencyKey`) in table `purchase_requisitions`'
            );
            err.code = 'P2002';
            err.meta = { target: ['idempotencyKey'] };
            throw err;
          }
          // Enforce unique prNumber & unique idempotencyKey
          for (const existing of working.requisitions.values()) {
            if (existing.prNumber === d.prNumber) {
              const err: any = new Error('Unique constraint failed on (`prNumber`)');
              err.code = 'P2002';
              err.meta = { target: ['prNumber'] };
              throw err;
            }
            if (d.idempotencyKey && existing.idempotencyKey === d.idempotencyKey) {
              const err: any = new Error('Unique constraint failed on (`idempotencyKey`)');
              err.code = 'P2002';
              err.meta = { target: ['idempotencyKey'] };
              throw err;
            }
          }

          const id = crypto.randomUUID();
          const now = new Date();
          const header = {
            id,
            prNumber: d.prNumber,
            status: d.status ?? 'OPEN',
            mrpRunRef: d.mrpRunRef ?? null,
            mrpHorizonDays: d.mrpHorizonDays ?? null,
            mrpReferenceDate: d.mrpReferenceDate ?? null,
            mrpInputSnapshot: d.mrpInputSnapshot ?? null,
            requestedByUserId: d.requestedByUserId ?? null,
            requestedByName: d.requestedByName ?? null,
            approvedByUserId: null,
            approvedByName: null,
            approvedAt: null,
            orderedByUserId: null,
            orderedByName: null,
            orderedAt: null,
            externalOrderRef: null,
            cancelledByUserId: null,
            cancelledByName: null,
            cancelledAt: null,
            cancellationReason: null,
            notes: d.notes ?? null,
            idempotencyKey: d.idempotencyKey ?? null,
            requestFingerprint: d.requestFingerprint ?? null,
            version: d.version ?? 1,
            createdAt: now,
            updatedAt: now,
          };
          working.requisitions.set(id, header);

          for (const lineInput of d.lines?.create || []) {
            const lineId = crypto.randomUUID();
            working.lines.set(lineId, {
              id: lineId,
              requisitionId: id,
              ...lineInput,
              createdAt: now,
              updatedAt: now,
            });
          }

          return hydrateRequisition(working, header);
        },

        async update(args: any) {
          const id = args.where.id;
          const current = working.requisitions.get(id);
          if (!current) {
            const err: any = new Error('Record to update not found');
            err.code = 'P2025';
            throw err;
          }
          const { lines: linesNested, ...scalarUpdates } = args.data || {};
          const now = new Date();
          const next = { ...current, ...scalarUpdates, updatedAt: now };
          working.requisitions.set(id, next);

          if (linesNested?.create) {
            for (const lineInput of linesNested.create) {
              const lineId = crypto.randomUUID();
              working.lines.set(lineId, {
                id: lineId,
                requisitionId: id,
                ...lineInput,
                createdAt: now,
                updatedAt: now,
              });
            }
          }

          return hydrateRequisition(working, next);
        },
      },

      purchaseRequisitionLine: {
        async deleteMany(args: any) {
          const reqId = args?.where?.requisitionId;
          let count = 0;
          for (const [lineId, line] of working.lines.entries()) {
            if (line.requisitionId === reqId) {
              working.lines.delete(lineId);
              count++;
            }
          }
          return { count };
        },
        async updateMany(args: any) {
          const reqId = args?.where?.requisitionId;
          const statusFilter = args?.where?.status;
          let count = 0;
          for (const [lineId, line] of working.lines.entries()) {
            if (line.requisitionId !== reqId) continue;
            if (typeof statusFilter === 'string' && line.status !== statusFilter) continue;
            if (statusFilter?.not && line.status === statusFilter.not) continue;
            const nextVersion = args.data?.version?.increment
              ? (line.version ?? 1) + args.data.version.increment
              : line.version ?? 1;
            working.lines.set(lineId, {
              ...line,
              status: args.data?.status ?? line.status,
              version: nextVersion,
              updatedAt: new Date(),
            });
            count++;
          }
          return { count };
        },
      },

      auditLog: {
        async create(args: any) {
          if (options?.failAuditLogCreate) {
            throw new Error('Simulated AuditLog write failure inside transaction');
          }
          const rec = {
            id: crypto.randomUUID(),
            ...args.data,
            timestamp: new Date(),
          };
          working.auditLogs.push(rec);
          return rec;
        },
      },
    };

    if (options?.useRawSequenceSql !== false) {
      client.$queryRaw = async (_strings: TemplateStringsArray, ...values: any[]) => {
        // Parameters: (seqId, code, prefix, padding, year)
        const [seqId, code, prefix, padding, year] = values;
        // Simulate atomic PostgreSQL row-level conflict lock across concurrent transactions
        let resultRow: any;
        const nextLock = sequenceLock.then(async () => {
          // Small async yield to exercise real interleaving in Promise.all tests
          await Promise.resolve();
          // Sequence counter lives on shared committed state (like PG sequence/ON CONFLICT lock)
          const existing = state.sequences.get(code);
          if (existing) {
            const nextVal = existing.currentValue + existing.step;
            const updated = { ...existing, currentValue: nextVal, updatedAt: new Date() };
            state.sequences.set(code, updated);
            working.sequences.set(code, updated);
            resultRow = {
              prefix: updated.prefix,
              currentValue: updated.currentValue,
              padding: updated.padding,
            };
          } else {
            const created = {
              id: seqId,
              code,
              prefix,
              currentValue: 1,
              step: 1,
              padding,
              year,
              updatedAt: new Date(),
            };
            state.sequences.set(code, created);
            working.sequences.set(code, created);
            resultRow = {
              prefix: created.prefix,
              currentValue: created.currentValue,
              padding: created.padding,
            };
          }
        });
        sequenceLock = nextLock.catch(() => {});
        await nextLock;
        return [resultRow];
      };
    }

    return client;
  }

  const rootClient: any = {
    ...buildDelegates(state),
    async $transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      // Snapshot-and-commit semantics for rollback verification on tx failure
      const snapshotReqs = deepClone(state.requisitions);
      const snapshotLines = deepClone(state.lines);
      const snapshotAudit = deepClone(state.auditLogs);
      const working: MockDbState = {
        ...state,
        requisitions: deepClone(state.requisitions),
        lines: deepClone(state.lines),
        auditLogs: deepClone(state.auditLogs),
      };
      const txClient = buildDelegates(working);
      try {
        const result = await fn(txClient);
        // Merge committed deltas into shared state (preserving concurrent additions)
        for (const [k, v] of working.requisitions.entries()) {
          state.requisitions.set(k, v);
        }
        // Apply line deletions and inserts cleanly for touched requisitions
        const touchedReqIds = new Set<string>();
        for (const [k, v] of working.requisitions.entries()) {
          const prev = snapshotReqs.get(k);
          if (!prev || prev.version !== v.version) touchedReqIds.add(k);
        }
        for (const [lid, l] of state.lines.entries()) {
          if (touchedReqIds.has(l.requisitionId) && !working.lines.has(lid)) {
            state.lines.delete(lid);
          }
        }
        for (const [lid, l] of working.lines.entries()) {
          if (touchedReqIds.has(l.requisitionId) || !snapshotLines.has(lid)) {
            state.lines.set(lid, l);
          }
        }
        const newAudits = working.auditLogs.slice(snapshotAudit.length);
        state.auditLogs.push(...newAudits);
        return result;
      } catch (err) {
        // Transaction rolled back: working copy discarded, shared state untouched!
        throw err;
      }
    },
  };

  return { prisma: rootClient, state };
}

// =========================================================================
// Test Runner
// =========================================================================

const ADMIN_ACTOR: PrActorContext = {
  role: 'ADMIN',
  userId: 'usr-admin-real',
  userName: 'مدیر سیستم واقعی',
  ipAddress: '127.0.0.1',
  userAgent: 'wp-mrp-2b-test',
};

const PLANNER_ACTOR: PrActorContext = {
  role: 'PRODUCTION_MANAGER',
  userId: 'usr-plan-01',
  userName: 'مهندس برنامه‌ریزی',
};

const WAREHOUSE_ACTOR: PrActorContext = {
  role: 'WAREHOUSE_KEEPER',
  userId: 'usr-wh-01',
  userName: 'سرپرست انبار',
};

const FIXED_DATE_1405 = new Date('2026-06-15T10:00:00.000Z'); // 1405/03/25 Jalali
const FIXED_DATE_1404 = new Date('2025-06-15T10:00:00.000Z'); // 1404/03/25 Jalali
const REQ_DATE = new Date('2026-07-01T00:00:00.000Z');

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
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

async function expectPrError(
  fn: () => Promise<unknown> | unknown,
  expectedStatus: number,
  expectedCode: string
) {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof PurchaseRequisitionError, `Expected PurchaseRequisitionError, got: ${String(caught)}`);
  assert.equal(caught.statusCode, expectedStatus, `Expected status ${expectedStatus}, got ${caught.statusCode} (${caught.code}: ${caught.message})`);
  assert.equal(caught.code, expectedCode, `Expected code ${expectedCode}, got ${caught.code} (${caught.message})`);
  return caught;
}

async function main() {
  console.log('=========================================================================');
  console.log('KPIMS WP-MRP-2B — Purchase Requisition Foundation Unit & Mocked Tests');
  console.log('=========================================================================');

  // 1. Valid PR creation + initial OPEN + MRP supply exclusion + zero inventory side effects
  await runTest('1. Create valid multi-line PR in OPEN status with SAPCO contract & zero inventory mutation', async () => {
    const { prisma, state } = createMockPrismaHarness();
    const res = await createPurchaseRequisition(
      {
        mrpRunRef: 'MRP-RUN-2026-001',
        mrpHorizonDays: 30,
        mrpReferenceDate: FIXED_DATE_1405,
        sequenceReferenceDate: FIXED_DATE_1405,
        notes: 'تأمین ورق و مهره کسری MRP',
        lines: [
          {
            partId: 'part-steel-dc04',
            unitId: 'uom-kg',
            requestedQty: '1500.25',
            requestedWeightKg: '1500.25',
            mrpShortageAtCreation: '1500.25',
            requiredDate: REQ_DATE,
            supplySource: 'SAPCO_CONTRACT',
            materialContractId: 'cnt-sapco-active',
          },
          {
            partId: 'part-nut-m6',
            unitId: 'uom-pcs',
            requestedQty: 15000,
            requestedWeightKg: null, // Unknown weight preserved as null!
            requiredDate: REQ_DATE,
            supplySource: 'MARKET_PURCHASE',
          },
        ],
      },
      PLANNER_ACTOR,
      { prismaClient: prisma }
    );

    assert.equal(res.idempotentReplay, false);
    assert.equal(res.requisition.prNumber, 'PR-1405-0001');
    assert.equal(res.requisition.status, 'OPEN');
    assert.equal(res.requisition.version, 1);
    assert.equal(res.requisition.lines.length, 2);
    assert.equal(res.requisition.lines[0].status, 'OPEN');
    assert.equal(res.requisition.lines[0].isEligibleForMrpSupply, false);
    assert.equal(res.requisition.lines[0].requestedQty, '1500.25');
    assert.equal(res.requisition.lines[0].requestedWeightKg, '1500.25');
    assert.equal(res.requisition.lines[0].materialContractNumber, 'CNT-SAPCO-1405-01');
    assert.equal(res.requisition.lines[1].requestedQty, '15000');
    assert.equal(res.requisition.lines[1].requestedWeightKg, null);
    assert.equal(res.requisition.lines[1].requestedWeightKgNumber, null);
    assert.equal(res.requisition.lines[1].receivedWeightKg, null);
    assert.equal(isPrStatusEligibleForMrpSupply('OPEN'), false);
    assert.equal(state.inventoryMutationsDetected.length, 0);
    assert.equal(state.auditLogs.length, 1);
    assert.equal(state.auditLogs[0].action, 'PR_CREATE');
    assert.equal(state.auditLogs[0].userId, 'usr-plan-01');
  });

  // 2. Reject invalid or inactive Part
  await runTest('2. Reject non-existent Part (PR_PART_NOT_FOUND) and inactive Part (PR_PART_INACTIVE)', async () => {
    const { prisma } = createMockPrismaHarness();
    await expectPrError(
      () =>
        createPurchaseRequisition(
          {
            lines: [{ partId: 'part-does-not-exist', unitId: 'uom-kg', requestedQty: 100, requiredDate: REQ_DATE }],
          },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_PART_NOT_FOUND'
    );

    await expectPrError(
      () =>
        createPurchaseRequisition(
          {
            lines: [{ partId: 'part-inactive', unitId: 'uom-kg', requestedQty: 100, requiredDate: REQ_DATE }],
          },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_PART_INACTIVE'
    );
  });

  // 3. Reject mismatched, non-existent, or inactive UnitOfMeasure
  await runTest('3. Reject mismatched unit (PR_UNIT_MISMATCH), unknown unit, and inactive unit', async () => {
    const { prisma } = createMockPrismaHarness();
    // Steel part base unit is KG, passing PCS must fail
    await expectPrError(
      () =>
        createPurchaseRequisition(
          {
            lines: [{ partId: 'part-steel-dc04', unitId: 'uom-pcs', requestedQty: 500, requiredDate: REQ_DATE }],
          },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_UNIT_MISMATCH'
    );

    await expectPrError(
      () =>
        createPurchaseRequisition(
          {
            lines: [{ partId: 'part-steel-dc04', unitId: 'uom-missing', requestedQty: 500, requiredDate: REQ_DATE }],
          },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_UNIT_NOT_FOUND'
    );

    await expectPrError(
      () =>
        createPurchaseRequisition(
          {
            lines: [{ partId: 'part-with-inactive-uom', unitId: 'uom-old', requestedQty: 10, requiredDate: REQ_DATE }],
          },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_UNIT_INACTIVE'
    );
  });

  // 4. Reject zero, negative, >6-decimal qty, invalid contract, and client-supplied prNumber tampering
  await runTest('4. Reject zero/negative/excess-precision qty, terminated contract, and client prNumber tampering', async () => {
    const { prisma } = createMockPrismaHarness();

    await expectPrError(
      () =>
        createPurchaseRequisition(
          { lines: [{ partId: 'part-steel-dc04', unitId: 'uom-kg', requestedQty: 0, requiredDate: REQ_DATE }] },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_VALIDATION_ERROR'
    );

    await expectPrError(
      () =>
        createPurchaseRequisition(
          { lines: [{ partId: 'part-steel-dc04', unitId: 'uom-kg', requestedQty: -25, requiredDate: REQ_DATE }] },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_VALIDATION_ERROR'
    );

    await expectPrError(
      () =>
        createPurchaseRequisition(
          { lines: [{ partId: 'part-steel-dc04', unitId: 'uom-kg', requestedQty: '1.1234567', requiredDate: REQ_DATE }] },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_VALIDATION_ERROR'
    );

    // Client attempts to spoof prNumber or status
    await expectPrError(
      () =>
        createPurchaseRequisition(
          {
            prNumber: 'PR-FAKE-9999',
            lines: [{ partId: 'part-steel-dc04', unitId: 'uom-kg', requestedQty: 100, requiredDate: REQ_DATE }],
          } as any,
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_VALIDATION_ERROR'
    );

    // Terminated SAPCO contract rejected
    await expectPrError(
      () =>
        createPurchaseRequisition(
          {
            lines: [
              {
                partId: 'part-steel-dc04',
                unitId: 'uom-kg',
                requestedQty: 100,
                requiredDate: REQ_DATE,
                supplySource: 'SAPCO_CONTRACT',
                materialContractId: 'cnt-sapco-terminated',
              },
            ],
          },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_CONTRACT_INACTIVE'
    );
  });

  // 5. Atomic DocumentSequence numbering & yearly rollover (both $queryRaw and upsert fallback)
  await runTest('5. Atomic DocumentSequence numbering format PR-<JALALI_YEAR>-0001 and yearly rollover', async () => {
    assert.equal(getTehranJalaliYear(FIXED_DATE_1404), '1404');
    assert.equal(getTehranJalaliYear(FIXED_DATE_1405), '1405');
    assert.deepEqual(buildPrSequenceKey('1405'), {
      code: 'MRP_PR_1405',
      prefix: 'PR-1405-',
      padding: 4,
      year: '1405',
    });

    // Test PostgreSQL $queryRaw path
    const { prisma, state } = createMockPrismaHarness({ useRawSequenceSql: true });
    const r1 = await createPurchaseRequisition(
      {
        sequenceReferenceDate: FIXED_DATE_1404,
        lines: [{ partId: 'part-steel-dc04', unitId: 'uom-kg', requestedQty: 100, requiredDate: REQ_DATE }],
      },
      PLANNER_ACTOR,
      { prismaClient: prisma }
    );
    const r2 = await createPurchaseRequisition(
      {
        sequenceReferenceDate: FIXED_DATE_1404,
        lines: [{ partId: 'part-steel-dc04', unitId: 'uom-kg', requestedQty: 200, requiredDate: REQ_DATE }],
      },
      PLANNER_ACTOR,
      { prismaClient: prisma }
    );
    const r3 = await createPurchaseRequisition(
      {
        sequenceReferenceDate: FIXED_DATE_1405,
        lines: [{ partId: 'part-steel-dc04', unitId: 'uom-kg', requestedQty: 300, requiredDate: REQ_DATE }],
      },
      PLANNER_ACTOR,
      { prismaClient: prisma }
    );

    assert.equal(r1.requisition.prNumber, 'PR-1404-0001');
    assert.equal(r2.requisition.prNumber, 'PR-1404-0002');
    assert.equal(r3.requisition.prNumber, 'PR-1405-0001');
    assert.equal(state.sequences.get('MRP_PR_1404')?.currentValue, 2);
    assert.equal(state.sequences.get('MRP_PR_1405')?.currentValue, 1);

    // Also verify upsert fallback path when $queryRaw is absent
    const fallbackHarness = createMockPrismaHarness({ useRawSequenceSql: false });
    const f1 = await createPurchaseRequisition(
      {
        sequenceReferenceDate: FIXED_DATE_1405,
        lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 500, requiredDate: REQ_DATE }],
      },
      WAREHOUSE_ACTOR,
      { prismaClient: fallbackHarness.prisma }
    );
    assert.equal(f1.requisition.prNumber, 'PR-1405-0001');
  });

  // 6. Concurrent parallel PR requests -> zero sequence collisions
  await runTest('6. 25 concurrent parallel PR creations produce 25 unique sequential numbers with zero collisions', async () => {
    const { prisma, state } = createMockPrismaHarness({ useRawSequenceSql: true });
    const tasks = Array.from({ length: 25 }, (_, i) =>
      createPurchaseRequisition(
        {
          sequenceReferenceDate: FIXED_DATE_1405,
          notes: `Concurrent PR #${i + 1}`,
          lines: [
            {
              partId: 'part-steel-dc04',
              unitId: 'uom-kg',
              requestedQty: 100 + i,
              requiredDate: REQ_DATE,
            },
          ],
        },
        PLANNER_ACTOR,
        { prismaClient: prisma }
      )
    );

    const results = await Promise.all(tasks);
    const numbers = results.map(r => r.requisition.prNumber).sort();
    const uniqueNumbers = new Set(numbers);
    assert.equal(uniqueNumbers.size, 25);
    assert.equal(numbers[0], 'PR-1405-0001');
    assert.equal(numbers[24], 'PR-1405-0025');
    assert.equal(state.requisitions.size, 25);
    assert.equal(state.auditLogs.length, 25);
  });

  // 7. Idempotency: identical replay, payload mismatch 409, and concurrent P2002 race recovery
  await runTest('7. Idempotency: safe replay (no sequence burn), 409 IDEMPOTENCY_PAYLOAD_MISMATCH, and P2002 race recovery', async () => {
    const { prisma, state } = createMockPrismaHarness();
    const basePayload = {
      idempotencyKey: 'idem-pr-2026-alpha',
      sequenceReferenceDate: FIXED_DATE_1405,
      mrpRunRef: 'MRP-001',
      lines: [
        {
          partId: 'part-steel-dc04',
          unitId: 'uom-kg',
          requestedQty: 1500,
          requestedWeightKg: 1500,
          requiredDate: REQ_DATE,
        },
      ],
    };

    const first = await createPurchaseRequisition(basePayload, PLANNER_ACTOR, { prismaClient: prisma });
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.requisition.prNumber, 'PR-1405-0001');

    // Replay with semantically identical decimal string "1500.000000"
    const replay = await createPurchaseRequisition(
      {
        ...basePayload,
        lines: [
          {
            ...basePayload.lines[0],
            requestedQty: '1500.000000',
            requestedWeightKg: '1500.00',
          },
        ],
      },
      PLANNER_ACTOR,
      { prismaClient: prisma }
    );
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.requisition.id, first.requisition.id);
    assert.equal(replay.requisition.prNumber, 'PR-1405-0001');
    // Verify sequence was NOT burned and NO duplicate AuditLog was created
    assert.equal(state.sequences.get('MRP_PR_1405')?.currentValue, 1);
    assert.equal(state.auditLogs.length, 1);

    // Same key + different quantity -> 409 IDEMPOTENCY_PAYLOAD_MISMATCH
    await expectPrError(
      () =>
        createPurchaseRequisition(
          {
            ...basePayload,
            lines: [{ ...basePayload.lines[0], requestedQty: 2000 }],
          },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      409,
      'IDEMPOTENCY_PAYLOAD_MISMATCH'
    );

    // Simulated concurrent TOCTOU race hitting P2002 on idempotencyKey -> clean replay
    const raceHarness = createMockPrismaHarness({
      simulateRaceP2002OnIdempotencyKey: 'idem-race-key',
    });
    // Pre-seed the winning record that another concurrent tx committed first
    const winning = await createPurchaseRequisition(
      {
        ...basePayload,
        idempotencyKey: 'idem-seed-first',
      },
      PLANNER_ACTOR,
      { prismaClient: raceHarness.prisma }
    );
    // Retarget stored key to 'idem-race-key' to simulate concurrent committer
    const storedWin = raceHarness.state.requisitions.get(winning.requisition.id);
    storedWin.idempotencyKey = 'idem-race-key';

    const raceReplay = await createPurchaseRequisition(
      {
        ...basePayload,
        idempotencyKey: 'idem-race-key',
      },
      PLANNER_ACTOR,
      { prismaClient: raceHarness.prisma }
    );
    assert.equal(raceReplay.idempotentReplay, true);
    assert.equal(raceReplay.requisition.id, winning.requisition.id);
  });

  // 8. State machine transitions, approved PR immutability, optimistic version conflict, WP-MRP-2D helpers
  await runTest('8. State machine: valid/invalid transitions, APPROVED immutability, version check, and WP-MRP-2D helpers', async () => {
    const { prisma, state } = createMockPrismaHarness();
    const { requisition: created } = await createPurchaseRequisition(
      {
        sequenceReferenceDate: FIXED_DATE_1405,
        lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 1000, requiredDate: REQ_DATE }],
      },
      PLANNER_ACTOR,
      { prismaClient: prisma }
    );

    // Invalid jump: OPEN -> ORDERED (must approve first)
    await expectPrError(
      () => markPurchaseRequisitionOrdered(created.id, { externalOrderRef: 'EXT-1' }, WAREHOUSE_ACTOR, { prismaClient: prisma }),
      409,
      'PR_INVALID_STATUS_TRANSITION'
    );

    // Valid update while OPEN
    const updated = await updatePurchaseRequisition(
      created.id,
      {
        expectedVersion: 1,
        notes: 'اصلاح تعداد در وضعیت باز',
        lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 1200, requiredDate: REQ_DATE }],
      },
      PLANNER_ACTOR,
      { prismaClient: prisma }
    );
    assert.equal(updated.version, 2);
    assert.equal(updated.lines[0].requestedQty, '1200');

    // Optimistic version conflict on stale expectedVersion
    await expectPrError(
      () => approvePurchaseRequisition(created.id, { expectedVersion: 1 }, PLANNER_ACTOR, { prismaClient: prisma }),
      409,
      'PR_VERSION_CONFLICT'
    );

    // Valid: OPEN -> APPROVED
    const approved = await approvePurchaseRequisition(created.id, { expectedVersion: 2 }, PLANNER_ACTOR, { prismaClient: prisma });
    assert.equal(approved.status, 'APPROVED');
    assert.equal(approved.lines[0].status, 'APPROVED');
    assert.equal(approved.lines[0].isEligibleForMrpSupply, true);
    assert.equal(approved.version, 3);
    assert.ok(approved.approvedAt);

    // Approved PR MUST NOT be overwritten!
    await expectPrError(
      () =>
        updatePurchaseRequisition(
          created.id,
          {
            lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 5000, requiredDate: REQ_DATE }],
          },
          ADMIN_ACTOR,
          { prismaClient: prisma }
        ),
      409,
      'PR_LOCKED_FOR_MODIFICATION'
    );

    // Valid: APPROVED -> ORDERED
    const ordered = await markPurchaseRequisitionOrdered(
      created.prNumber,
      { expectedVersion: 3, externalOrderRef: 'EXT-PO-1405-77' },
      WAREHOUSE_ACTOR,
      { prismaClient: prisma }
    );
    assert.equal(ordered.status, 'ORDERED');
    assert.equal(ordered.lines[0].status, 'ORDERED');
    assert.equal(ordered.externalOrderRef, 'EXT-PO-1405-77');
    assert.equal(ordered.version, 4);

    // Verify all 4 audit actions logged in order
    assert.deepEqual(
      state.auditLogs.map(a => a.action),
      ['PR_CREATE', 'PR_UPDATE', 'PR_APPROVE', 'PR_MARK_ORDERED']
    );

    // Verify WP-MRP-2D receipt status transition helpers
    assert.equal(canTransitionPrStatus('ORDERED', 'PARTIALLY_RECEIVED'), true);
    assert.equal(canTransitionPrStatus('ORDERED', 'CLOSED'), true);
    assert.equal(canTransitionPrStatus('PARTIALLY_RECEIVED', 'CLOSED'), true);
    assert.equal(canTransitionPrStatus('PARTIALLY_RECEIVED', 'CANCELLED'), false);
    assert.equal(canTransitionPrStatus('CLOSED', 'CANCELLED'), false);

    assert.equal(
      computePrLineStatusFromReceipts({ currentStatus: 'ORDERED', requestedQty: '1000', receivedQty: '400' }),
      'PARTIALLY_RECEIVED'
    );
    assert.equal(
      computePrLineStatusFromReceipts({ currentStatus: 'PARTIALLY_RECEIVED', requestedQty: '1000', receivedQty: '1000' }),
      'CLOSED'
    );
    assert.equal(
      computePrLineStatusFromReceipts({ currentStatus: 'PARTIALLY_RECEIVED', requestedQty: '1000', receivedQty: '0', hasExternalOrder: true }),
      'ORDERED'
    );
    assert.equal(derivePrHeaderStatusFromLines(['CLOSED', 'ORDERED']), 'PARTIALLY_RECEIVED');
    assert.equal(derivePrHeaderStatusFromLines(['CLOSED', 'CLOSED']), 'CLOSED');
    assert.equal(derivePrHeaderStatusFromLines(['CANCELLED', 'CANCELLED']), 'CANCELLED');
  });

  // 9. Non-destructive cancellation rules & 405 physical delete prohibition
  await runTest('9. Non-destructive cancellation (OPEN/APPROVED/strict ORDERED) & 405 physical DELETE block', async () => {
    const { prisma, state } = createMockPrismaHarness();

    // Physical DELETE always throws 405
    await expectPrError(() => deletePurchaseRequisition('PR-1405-0001'), 405, 'PR_PHYSICAL_DELETE_FORBIDDEN');

    // A) OPEN -> CANCELLED
    const prOpen = (
      await createPurchaseRequisition(
        { sequenceReferenceDate: FIXED_DATE_1405, lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 100, requiredDate: REQ_DATE }] },
        PLANNER_ACTOR,
        { prismaClient: prisma }
      )
    ).requisition;
    const cancelledOpen = await cancelPurchaseRequisition(prOpen.id, { reason: 'تغییر برنامه تولید' }, PLANNER_ACTOR, { prismaClient: prisma });
    assert.equal(cancelledOpen.status, 'CANCELLED');
    assert.equal(cancelledOpen.lines[0].status, 'CANCELLED');
    assert.equal(cancelledOpen.lines[0].isEligibleForMrpSupply, false);
    // Record still exists in DB (non-destructive!)
    const stillExists = await getPurchaseRequisitionByIdOrNumber(prOpen.id, PLANNER_ACTOR, { prismaClient: prisma });
    assert.ok(stillExists);
    assert.equal(stillExists?.status, 'CANCELLED');

    // B) APPROVED -> CANCELLED
    const prApproved = (
      await createPurchaseRequisition(
        { sequenceReferenceDate: FIXED_DATE_1405, lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 200, requiredDate: REQ_DATE }] },
        PLANNER_ACTOR,
        { prismaClient: prisma }
      )
    ).requisition;
    await approvePurchaseRequisition(prApproved.id, {}, PLANNER_ACTOR, { prismaClient: prisma });
    const cancelledApproved = await cancelPurchaseRequisition(prApproved.id, { reason: 'تأمین از موجودی آزاد' }, PLANNER_ACTOR, { prismaClient: prisma });
    assert.equal(cancelledApproved.status, 'CANCELLED');

    // C) ORDERED -> CANCELLED strict gate
    const prOrdered = (
      await createPurchaseRequisition(
        { sequenceReferenceDate: FIXED_DATE_1405, lines: [{ partId: 'part-steel-dc04', unitId: 'uom-kg', requestedQty: 500, requiredDate: REQ_DATE }] },
        PLANNER_ACTOR,
        { prismaClient: prisma }
      )
    ).requisition;
    await approvePurchaseRequisition(prOrdered.id, {}, PLANNER_ACTOR, { prismaClient: prisma });
    await markPurchaseRequisitionOrdered(prOrdered.id, { externalOrderRef: 'EXT-99' }, WAREHOUSE_ACTOR, { prismaClient: prisma });

    // Non-admin (PRODUCTION_MANAGER) cannot cancel ORDERED -> 403
    await expectPrError(
      () => cancelPurchaseRequisition(prOrdered.id, { forceCancelOrdered: true, reason: 'لغو توسط برنامه‌ریزی' }, PLANNER_ACTOR, { prismaClient: prisma }),
      403,
      'PR_FORBIDDEN'
    );
    // ADMIN without forceCancelOrdered -> 400
    await expectPrError(
      () => cancelPurchaseRequisition(prOrdered.id, { reason: 'لغو بدون فلگ' }, ADMIN_ACTOR, { prismaClient: prisma }),
      400,
      'PR_VALIDATION_ERROR'
    );
    // ADMIN without mandatory reason -> 400
    await expectPrError(
      () => cancelPurchaseRequisition(prOrdered.id, { forceCancelOrdered: true, reason: '   ' }, ADMIN_ACTOR, { prismaClient: prisma }),
      400,
      'PR_VALIDATION_ERROR'
    );
    // ADMIN with forceCancelOrdered + reason + zero receipts -> SUCCESS
    const cancelledOrdered = await cancelPurchaseRequisition(
      prOrdered.id,
      { forceCancelOrdered: true, reason: 'تأمین‌کننده لغو کرد پیش از ارسال بار' },
      ADMIN_ACTOR,
      { prismaClient: prisma }
    );
    assert.equal(cancelledOrdered.status, 'CANCELLED');
    assert.equal(cancelledOrdered.cancellationReason, 'تأمین‌کننده لغو کرد پیش از ارسال بار');

    // D) PR with recorded receipt CANNOT be cancelled -> 409 PR_CANCEL_HAS_RECEIPTS
    const prWithReceipt = (
      await createPurchaseRequisition(
        { sequenceReferenceDate: FIXED_DATE_1405, lines: [{ partId: 'part-steel-dc04', unitId: 'uom-kg', requestedQty: 800, requiredDate: REQ_DATE }] },
        PLANNER_ACTOR,
        { prismaClient: prisma }
      )
    ).requisition;
    await approvePurchaseRequisition(prWithReceipt.id, {}, PLANNER_ACTOR, { prismaClient: prisma });
    await markPurchaseRequisitionOrdered(prWithReceipt.id, {}, WAREHOUSE_ACTOR, { prismaClient: prisma });
    // Simulate recorded receipt on the line (as WP-MRP-2D will do)
    const lineObj = state.lines.get(prWithReceipt.lines[0].id);
    lineObj.receivedQty = '200.000000';
    lineObj.status = 'PARTIALLY_RECEIVED';
    const headerObj = state.requisitions.get(prWithReceipt.id);
    headerObj.status = 'PARTIALLY_RECEIVED';

    await expectPrError(
      () =>
        cancelPurchaseRequisition(
          prWithReceipt.id,
          { forceCancelOrdered: true, reason: 'تلاش ابطال PR دارای رسید' },
          ADMIN_ACTOR,
          { prismaClient: prisma }
        ),
      409,
      'PR_CANCEL_HAS_RECEIPTS'
    );
  });

  // 10. Fail-closed RBAC verification (never fails open!)
  await runTest('10. Fail-closed RBAC rejects missing, empty, invalid, and unauthorized roles with 403', async () => {
    const { prisma } = createMockPrismaHarness();
    const validInput = {
      lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 50, requiredDate: REQ_DATE }],
    };

    // Missing / empty / invalid role MUST fail closed (403) — never fail open!
    await expectPrError(() => createPurchaseRequisition(validInput, {}, { prismaClient: prisma }), 403, 'PR_FORBIDDEN');
    await expectPrError(() => createPurchaseRequisition(validInput, { role: null }, { prismaClient: prisma }), 403, 'PR_FORBIDDEN');
    await expectPrError(() => createPurchaseRequisition(validInput, { role: '   ' }, { prismaClient: prisma }), 403, 'PR_FORBIDDEN');
    await expectPrError(() => createPurchaseRequisition(validInput, { role: 'ROOT_HACKER' }, { prismaClient: prisma }), 403, 'PR_FORBIDDEN');

    // QC_INSPECTOR and LINE_SUPERVISOR cannot create PR
    await expectPrError(() => createPurchaseRequisition(validInput, { role: 'QC_INSPECTOR' }, { prismaClient: prisma }), 403, 'PR_FORBIDDEN');
    await expectPrError(() => createPurchaseRequisition(validInput, { role: 'LINE_SUPERVISOR' }, { prismaClient: prisma }), 403, 'PR_FORBIDDEN');

    // Read operations also fail closed without valid role
    await expectPrError(() => listPurchaseRequisitions({}, {}, { prismaClient: prisma }), 403, 'PR_FORBIDDEN');

    // WAREHOUSE_KEEPER can create, but CANNOT approve or cancel
    const pr = (await createPurchaseRequisition(validInput, WAREHOUSE_ACTOR, { prismaClient: prisma })).requisition;
    await expectPrError(() => approvePurchaseRequisition(pr.id, {}, WAREHOUSE_ACTOR, { prismaClient: prisma }), 403, 'PR_FORBIDDEN');
    await expectPrError(() => cancelPurchaseRequisition(pr.id, { reason: 'test' }, WAREHOUSE_ACTOR, { prismaClient: prisma }), 403, 'PR_FORBIDDEN');
  });

  // 11. AuditLog honest actor identity (no USR-ADMIN hardcoding) + atomic rollback on AuditLog failure
  await runTest('11. AuditLog keeps unknown userId as null (never USR-ADMIN), rejects bogus userId, and rolls back on failure', async () => {
    const { prisma, state } = createMockPrismaHarness();

    // Valid role without userId -> userId MUST remain null (never fabricated USR-ADMIN!)
    const { requisition } = await createPurchaseRequisition(
      {
        sequenceReferenceDate: FIXED_DATE_1405,
        lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 300, requiredDate: REQ_DATE }],
      },
      { role: 'PRODUCTION_MANAGER' },
      { prismaClient: prisma }
    );
    assert.equal(requisition.requestedByUserId, null);
    assert.equal(state.auditLogs.length, 1);
    assert.equal(state.auditLogs[0].userId, null);
    assert.notEqual(state.auditLogs[0].userId, 'USR-ADMIN');
    assert.equal(state.auditLogs[0].newValues._auditMeta.actorIdentityKnown, false);
    assert.equal(state.auditLogs[0].newValues._auditMeta.actorRole, 'PRODUCTION_MANAGER');

    // Bogus userId rejected cleanly
    await expectPrError(
      () =>
        createPurchaseRequisition(
          { lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 10, requiredDate: REQ_DATE }] },
          { role: 'ADMIN', userId: 'USR-ADMIN-FAKE' },
          { prismaClient: prisma }
        ),
      400,
      'PR_INVALID_ACTOR_USER'
    );

    // If AuditLog creation throws inside transaction, PR row MUST roll back atomically!
    const rollbackHarness = createMockPrismaHarness({ failAuditLogCreate: true });
    await expectPrError(
      () =>
        createPurchaseRequisition(
          { lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 100, requiredDate: REQ_DATE }] },
          PLANNER_ACTOR,
          { prismaClient: rollbackHarness.prisma }
        ),
      503,
      'PR_DATABASE_UNAVAILABLE'
    );
    assert.equal(rollbackHarness.state.requisitions.size, 0, 'PR row must roll back when AuditLog fails');
    assert.equal(rollbackHarness.state.lines.size, 0, 'PR lines must roll back when AuditLog fails');
  });

  // 12. Exact DECIMAL(18,6) precision & unknown weight preservation (never 0)
  await runTest('12. DECIMAL(18,6) exact arithmetic without float drift & unknown weight stays null (never 0)', async () => {
    const { prisma, state } = createMockPrismaHarness();
    const { requisition } = await createPurchaseRequisition(
      {
        sequenceReferenceDate: FIXED_DATE_1405,
        lines: [
          {
            partId: 'part-steel-dc04',
            unitId: 'uom-kg',
            requestedQty: '987654321012.123456', // Exceeds JS Number exact integer precision!
            requestedWeightKg: '0.3',
            requiredDate: REQ_DATE,
          },
          {
            partId: 'part-nut-m6',
            unitId: 'uom-pcs',
            requestedQty: '0.3',
            // requestedWeightKg omitted -> MUST remain null, never 0
            requiredDate: REQ_DATE,
          },
        ],
      },
      PLANNER_ACTOR,
      { prismaClient: prisma }
    );

    assert.equal(requisition.lines[0].requestedQty, '987654321012.123456');
    assert.equal(requisition.lines[0].requestedWeightKg, '0.3');
    assert.equal(requisition.lines[1].requestedWeightKg, null);
    assert.equal(requisition.lines[1].requestedWeightKgNumber, null);
    assert.equal(requisition.lines[1].receivedWeightKg, null);

    // Simulate receivedQty = "0.1" on line 2 ("0.3" - "0.1" MUST equal exact "0.2", not "0.19999999999999998")
    const storedLine2 = state.lines.get(requisition.lines[1].id);
    storedLine2.receivedQty = '0.100000';
    const reloaded = await getPurchaseRequisitionByIdOrNumber(requisition.id, PLANNER_ACTOR, { prismaClient: prisma });
    assert.equal(reloaded?.lines[1].remainingQty, '0.2');

    // Explicit weight = 0 MUST be rejected (cannot disguise unknown weight as 0)
    await expectPrError(
      () =>
        createPurchaseRequisition(
          {
            lines: [
              {
                partId: 'part-nut-m6',
                unitId: 'uom-pcs',
                requestedQty: 500,
                requestedWeightKg: 0,
                requiredDate: REQ_DATE,
              },
            ],
          },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      400,
      'PR_VALIDATION_ERROR'
    );
  });

  // 13. Error sanitization (no raw Prisma internals / credentials / table names leaked) + zero inventory mutations
  await runTest('13. Raw Prisma/DB errors are sanitized cleanly and inventory tables are never touched', async () => {
    const { prisma, state } = createMockPrismaHarness({ simulateRawDbCrash: true });
    const err = await expectPrError(
      () =>
        createPurchaseRequisition(
          { lines: [{ partId: 'part-nut-m6', unitId: 'uom-pcs', requestedQty: 10, requiredDate: REQ_DATE }] },
          PLANNER_ACTOR,
          { prismaClient: prisma }
        ),
      503,
      'PR_DATABASE_UNAVAILABLE'
    );
    assert.equal(err.message.includes('postgres://'), false);
    assert.equal(err.message.includes('secret_col'), false);
    assert.equal(err.message.includes('PrismaClientKnownRequestError'), false);
    assert.equal(state.inventoryMutationsDetected.length, 0);
  });

  console.log('-------------------------------------------------------------------------');
  console.log(`WP-MRP-2B Test Summary: ${passed} PASSED, ${failed} FAILED (Total: ${passed + failed})`);
  console.log('=========================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
