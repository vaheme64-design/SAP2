import assert from 'node:assert/strict';
import {
  __setWmsPrismaForTests,
  WmsOperationError,
  executeBinToBinTransfer,
  listWarehouseBinsWithUtilization,
  suggestPickingSources,
} from '../src/server/services/wmsOperationsService';

function matchesWhere(row: any, where: any): boolean {
  if (!where) return true;
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR' && Array.isArray(v)) {
      if (!v.some((sub: any) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (k === 'AND' && Array.isArray(v)) {
      if (!v.every((sub: any) => matchesWhere(row, sub))) return false;
      continue;
    }
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      if ('in' in v && Array.isArray((v as any).in)) {
        if (!(v as any).in.includes(row[k])) return false;
        continue;
      }
      if ('gte' in v) {
        if (Number(row[k] ?? 0) < Number((v as any).gte)) return false;
        continue;
      }
    }
    if (v === undefined) continue;
    if ((row[k] ?? null) !== (v ?? null)) return false;
  }
  return true;
}

function createWmsMockPrisma() {
  let seqCounter = 0;
  const warehouses = [
    { id: 'wh-1', code: 'WH-COIL', name: 'انبار ورق و کلاف' },
    { id: 'wh-2', code: 'WH-FG', name: 'انبار محصول نهایی' },
  ];
  const locations: any[] = [
    { id: 'loc-a1', warehouseId: 'wh-1', code: 'A-01-01', maxCapacityKg: 5000, active: true },
    { id: 'loc-a2', warehouseId: 'wh-1', code: 'A-01-02', maxCapacityKg: 1200, active: true },
    { id: 'loc-a3', warehouseId: 'wh-1', code: 'A-01-03', maxCapacityKg: 3000, active: true },
    { id: 'loc-b1', warehouseId: 'wh-2', code: 'B-01-01', maxCapacityKg: 5000, active: true },
  ];
  const units = [{ id: 'u-kg', code: 'KG', name: 'کیلوگرم' }];
  const materials = [
    { id: 'mat-st14', grade: 'ST14', thicknessMm: 0.8 },
    { id: 'mat-st12', grade: 'ST12', thicknessMm: 1.5 },
  ];
  const parts = [
    { id: 'part-1', partNumber: 'RM-ST14-08', name: 'کلاف ST14 ضخامت 0.8', unitId: 'u-kg', materialId: 'mat-st14', weightNetKg: 1 },
  ];
  const users = [{ id: 'usr-1', displayName: 'انباردار تست' }];
  const stockBalances: any[] = [
    {
      id: 'sb-1',
      partId: 'part-1',
      warehouseId: 'wh-1',
      locationId: 'loc-a1',
      materialLotId: null,
      physicalCoilId: 'coil-1',
      ownership: 'COMPANY_OWNED',
      contractId: null,
      contractNumber: null,
      qualityStatus: 'AVAILABLE',
      quantityOnHand: 2000,
      quantityReserved: 0,
      quantityAvailable: 2000,
      weightKgOnHand: 2000,
      weightKgReserved: 0,
      weightKgAvailable: 2000,
      version: 1,
    },
    {
      id: 'sb-2',
      partId: 'part-1',
      warehouseId: 'wh-1',
      locationId: 'loc-a2',
      materialLotId: null,
      physicalCoilId: null,
      ownership: 'COMPANY_OWNED',
      contractId: null,
      contractNumber: null,
      qualityStatus: 'AVAILABLE',
      quantityOnHand: 700,
      quantityReserved: 0,
      quantityAvailable: 700,
      weightKgOnHand: 700,
      weightKgReserved: 0,
      weightKgAvailable: 700,
      version: 1,
    },
  ];
  const physicalCoils: any[] = [
    {
      id: 'coil-1',
      coilId: 'COIL-PARTIAL-OLD',
      coilPackNumber: 'PK-P-OLD',
      partId: 'part-1',
      materialId: 'mat-st14',
      warehouseId: 'wh-1',
      warehouseLocationId: 'loc-a1',
      thicknessMm: 0.8,
      widthMm: 1250,
      remainingWeightKg: 800,
      receiptDate: new Date('2026-01-05T00:00:00Z'),
      createdAt: new Date('2026-01-05T00:00:00Z'),
      physicalStatus: 'PARTIALLY_ISSUED',
      qualityStatus: 'AVAILABLE',
      ownership: 'COMPANY_OWNED',
      version: 1,
    },
    {
      id: 'coil-2',
      coilId: 'COIL-PARTIAL-NEW',
      coilPackNumber: 'PK-P-NEW',
      partId: 'part-1',
      materialId: 'mat-st14',
      warehouseId: 'wh-1',
      warehouseLocationId: 'loc-a1',
      thicknessMm: 0.8,
      widthMm: 1250,
      remainingWeightKg: 600,
      receiptDate: new Date('2026-02-10T00:00:00Z'),
      createdAt: new Date('2026-02-10T00:00:00Z'),
      physicalStatus: 'PARTIALLY_ISSUED',
      qualityStatus: 'AVAILABLE',
      ownership: 'COMPANY_OWNED',
      version: 1,
    },
    {
      id: 'coil-3',
      coilId: 'COIL-FULL-OLD',
      coilPackNumber: 'PK-F-OLD',
      partId: 'part-1',
      materialId: 'mat-st14',
      warehouseId: 'wh-1',
      warehouseLocationId: 'loc-a1',
      thicknessMm: 0.8,
      widthMm: 1250,
      remainingWeightKg: 4500,
      receiptDate: new Date('2026-01-20T00:00:00Z'),
      createdAt: new Date('2026-01-20T00:00:00Z'),
      physicalStatus: 'AVAILABLE',
      qualityStatus: 'AVAILABLE',
      ownership: 'COMPANY_OWNED',
      version: 1,
    },
    {
      id: 'coil-4',
      coilId: 'COIL-FULL-NEW',
      coilPackNumber: 'PK-F-NEW',
      partId: 'part-1',
      materialId: 'mat-st14',
      warehouseId: 'wh-1',
      warehouseLocationId: 'loc-a1',
      thicknessMm: 0.8,
      widthMm: 1250,
      remainingWeightKg: 4000,
      receiptDate: new Date('2026-03-15T00:00:00Z'),
      createdAt: new Date('2026-03-15T00:00:00Z'),
      physicalStatus: 'AVAILABLE',
      qualityStatus: 'AVAILABLE',
      ownership: 'COMPANY_OWNED',
      version: 1,
    },
    {
      id: 'coil-quarantine',
      coilId: 'COIL-HOLD',
      coilPackNumber: 'PK-HOLD',
      partId: 'part-1',
      materialId: 'mat-st14',
      warehouseId: 'wh-1',
      warehouseLocationId: 'loc-a1',
      thicknessMm: 0.8,
      widthMm: 1250,
      remainingWeightKg: 3000,
      receiptDate: new Date('2025-12-01T00:00:00Z'),
      createdAt: new Date('2025-12-01T00:00:00Z'),
      physicalStatus: 'AVAILABLE',
      qualityStatus: 'QUARANTINE',
      ownership: 'COMPANY_OWNED',
      version: 1,
    },
  ];
  const usableOffcuts: any[] = [
    {
      id: 'off-match',
      offcutCode: 'OFF-ST14-08',
      materialGrade: 'ST14',
      thicknessMm: 0.8,
      widthMm: 450,
      lengthMm: 1000,
      weightKg: 350,
      status: 'AVAILABLE',
      warehouseCode: 'WH-OFFCUT',
      rackLocation: 'R-01',
      createdAt: new Date('2026-03-01T00:00:00Z'),
    },
    {
      id: 'off-wrong-grade',
      offcutCode: 'OFF-ST12-08',
      materialGrade: 'ST12',
      thicknessMm: 0.8,
      widthMm: 500,
      lengthMm: 1000,
      weightKg: 400,
      status: 'AVAILABLE',
      warehouseCode: 'WH-OFFCUT',
      rackLocation: 'R-02',
      createdAt: new Date('2026-02-01T00:00:00Z'),
    },
    {
      id: 'off-consumed',
      offcutCode: 'OFF-ST14-USED',
      materialGrade: 'ST14',
      thicknessMm: 0.8,
      widthMm: 500,
      lengthMm: 1000,
      weightKg: 300,
      status: 'CONSUMED',
      warehouseCode: 'WH-OFFCUT',
      rackLocation: 'R-03',
      createdAt: new Date('2026-01-01T00:00:00Z'),
    },
  ];
  const documents: any[] = [];
  const transactions: any[] = [];
  const audits: any[] = [];

  const hydrateLoc = (l: any) => l ? { ...l, warehouse: warehouses.find(w => w.id === l.warehouseId) } : null;
  const hydratePart = (p: any) =>
    p
      ? {
          ...p,
          unit: units.find(u => u.id === p.unitId),
          material: materials.find(m => m.id === p.materialId),
        }
      : null;

  const db: any = {
    $transaction: async (fn: any) => fn(db),
    documentSequence: {
      upsert: async () => {
        seqCounter += 1;
        return { code: 'BIN-2026', currentValue: seqCounter, padding: 4 };
      },
    },
    user: {
      findUnique: async ({ where }: any) => users.find(u => u.id === where.id) || null,
      findFirst: async () => users[0] || null,
    },
    warehouseLocation: {
      findUnique: async ({ where }: any) => hydrateLoc(locations.find(l => l.id === where.id)),
      findMany: async ({ where }: any) => locations.filter(l => matchesWhere(l, where)).map(hydrateLoc),
    },
    part: {
      findUnique: async ({ where }: any) => hydratePart(parts.find(p => p.id === where.id)),
    },
    stockBalance: {
      findMany: async ({ where }: any) => stockBalances.filter(sb => matchesWhere(sb, where)),
      updateMany: async ({ where, data }: any) => {
        const targets = stockBalances.filter(sb => matchesWhere(sb, where));
        for (const t of targets) {
          for (const [k, v] of Object.entries(data)) {
            if (v && typeof v === 'object' && 'increment' in v) t[k] = Number(t[k] || 0) + Number((v as any).increment);
            else t[k] = v;
          }
        }
        return { count: targets.length };
      },
      update: async ({ where, data }: any) => {
        const t = stockBalances.find(sb => sb.id === where.id);
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === 'object' && 'increment' in v) t[k] = Number(t[k] || 0) + Number((v as any).increment);
          else t[k] = v;
        }
        return t;
      },
      create: async ({ data }: any) => {
        const rec = { id: `sb-${stockBalances.length + 1}`, ...data };
        stockBalances.push(rec);
        return rec;
      },
    },
    physicalCoil: {
      findUnique: async ({ where }: any) => physicalCoils.find(c => c.id === where.id) || null,
      findMany: async ({ where }: any) =>
        physicalCoils
          .filter(c => matchesWhere(c, where))
          .map(c => ({
            ...c,
            material: materials.find(m => m.id === c.materialId),
            warehouse: warehouses.find(w => w.id === c.warehouseId),
            warehouseLocation: locations.find(l => l.id === c.warehouseLocationId),
          })),
      update: async ({ where, data }: any) => {
        const c = physicalCoils.find(x => x.id === where.id);
        for (const [k, v] of Object.entries(data)) {
          if (v && typeof v === 'object' && 'increment' in v) c[k] = Number(c[k] || 0) + Number((v as any).increment);
          else c[k] = v;
        }
        return c;
      },
    },
    usableOffcut: {
      findMany: async ({ where }: any) => usableOffcuts.filter(o => matchesWhere(o, where)),
    },
    inventoryDocument: {
      findUnique: async ({ where }: any) => {
        const doc = documents.find(d => d.idempotencyKey === where.idempotencyKey || d.id === where.id);
        if (!doc) return null;
        return {
          ...doc,
          warehouse: warehouses.find(w => w.id === doc.warehouseId),
          lines: (doc.lines || []).map((l: any) => ({
            ...l,
            part: parts.find(p => p.id === l.partId),
            location: locations.find(x => x.id === l.locationId),
            targetLocation: locations.find(x => x.id === l.targetLocationId),
          })),
        };
      },
      create: async ({ data }: any) => {
        const doc = {
          id: `doc-${documents.length + 1}`,
          ...data,
          lines: data.lines?.create || [],
        };
        documents.push(doc);
        return doc;
      },
    },
    inventoryTransaction: {
      create: async ({ data }: any) => {
        const tx = { id: `tx-${transactions.length + 1}`, ...data };
        transactions.push(tx);
        return tx;
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        audits.push(data);
        return data;
      },
    },
    _debug: { documents, transactions, audits, stockBalances, physicalCoils },
  };
  return db;
}

async function run() {
  const mock = createWmsMockPrisma();
  __setWmsPrismaForTests(mock);
  try {
    // 1. Cross-warehouse transfer blocked
    await assert.rejects(
      () =>
        executeBinToBinTransfer({
          sourceLocationId: 'loc-a1',
          targetLocationId: 'loc-b1',
          partId: 'part-1',
          quantity: 100,
        }),
      (err: unknown) => err instanceof WmsOperationError && err.code === 'BIN_TRANSFER_CROSS_WAREHOUSE',
    );

    // 2. Same-location transfer blocked
    await assert.rejects(
      () =>
        executeBinToBinTransfer({
          sourceLocationId: 'loc-a1',
          targetLocationId: 'loc-a1',
          partId: 'part-1',
          quantity: 100,
        }),
      (err: unknown) => err instanceof WmsOperationError && err.code === 'BIN_TRANSFER_SAME_LOCATION',
    );

    // 3. Target bin maxCapacityKg overflow blocked (loc-a2 has 700 / 1200 kg; adding 600 exceeds!)
    await assert.rejects(
      () =>
        executeBinToBinTransfer({
          sourceLocationId: 'loc-a1',
          targetLocationId: 'loc-a2',
          partId: 'part-1',
          quantity: 600,
          weightKg: 600,
        }),
      (err: unknown) => err instanceof WmsOperationError && err.code === 'LOCATION_CAPACITY_EXCEEDED',
    );

    // 4. Overdraft blocked
    await assert.rejects(
      () =>
        executeBinToBinTransfer({
          sourceLocationId: 'loc-a1',
          targetLocationId: 'loc-a3',
          partId: 'part-1',
          quantity: 2500,
          weightKg: 2500,
        }),
      (err: unknown) => err instanceof WmsOperationError && err.code === 'INSUFFICIENT_SOURCE_BIN_STOCK',
    );

    // 5. Valid Bin-to-Bin transfer succeeds + paired ledger txns + coil location updated
    const res1 = await executeBinToBinTransfer({
      sourceLocationId: 'loc-a1',
      targetLocationId: 'loc-a3',
      partId: 'part-1',
      quantity: 800,
      weightKg: 800,
      physicalCoilId: 'coil-1',
      idempotencyKey: 'KEY-BIN-001',
      actorName: 'تست انباردار',
    });
    assert.equal(res1.idempotentReplay, false);
    assert.equal(res1.sourceLocationCode, 'A-01-01');
    assert.equal(res1.targetLocationCode, 'A-01-03');
    assert.equal(mock._debug.transactions.length, 2);
    assert.equal(mock._debug.transactions[0].transactionType, 'TRANSFER_OUT');
    assert.equal(mock._debug.transactions[0].weightKgSigned, -800);
    assert.equal(mock._debug.transactions[1].transactionType, 'TRANSFER_IN');
    assert.equal(mock._debug.transactions[1].weightKgSigned, 800);
    assert.equal(mock._debug.physicalCoils.find((c: any) => c.id === 'coil-1').warehouseLocationId, 'loc-a3');

    // 6. Idempotency replay returns same doc without duplicating transactions
    const resReplay = await executeBinToBinTransfer({
      sourceLocationId: 'loc-a1',
      targetLocationId: 'loc-a3',
      partId: 'part-1',
      quantity: 800,
      weightKg: 800,
      idempotencyKey: 'KEY-BIN-001',
    });
    assert.equal(resReplay.idempotentReplay, true);
    assert.equal(resReplay.documentId, res1.documentId);
    assert.equal(mock._debug.transactions.length, 2);

    // 7. Utilization view reflects transferred weight
    const bins = await listWarehouseBinsWithUtilization('wh-1');
    const a1 = bins.find(b => b.id === 'loc-a1')!;
    const a3 = bins.find(b => b.id === 'loc-a3')!;
    assert.equal(a1.currentWeightKg, 1200);
    assert.equal(a3.currentWeightKg, 800);
    assert.equal(a3.availableCapacityKg, 2200);

    // 8. FIFO + Offcut picking priority check
    const pick = await suggestPickingSources({
      partId: 'part-1',
      requiredWidthMm: 400,
      requiredWeightKg: 2500,
      warehouseId: 'wh-1',
    });
    assert.equal(pick.offcutCount, 1); // wrong grade & consumed excluded
    assert.equal(pick.partialCoilCount, 2);
    assert.equal(pick.fullCoilCount, 2); // quarantine excluded
    const order = pick.suggestions.map(s => s.code);
    assert.deepEqual(order, [
      'OFF-ST14-08',
      'PK-P-OLD',
      'PK-P-NEW',
      'PK-F-OLD',
      'PK-F-NEW',
    ]);
    assert.equal(pick.coveredWeightKg, 2500);
    assert.equal(pick.shortageWeightKg, 0);
    assert.equal(pick.suggestions[0].recommendedPickKg, 350);
    assert.equal(pick.suggestions[1].recommendedPickKg, 800);
    assert.equal(pick.suggestions[2].recommendedPickKg, 600);
    assert.equal(pick.suggestions[3].recommendedPickKg, 750);
    assert.equal(pick.suggestions[4].recommendedPickKg, 0);

    console.log('test-wms-bin-fifo-offcut: 8/8 checks PASSED');
  } finally {
    __setWmsPrismaForTests(null);
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
