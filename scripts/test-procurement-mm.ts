import assert from 'node:assert/strict';
import {
  __setProcurementPrismaForTests,
  applyPurchaseOrderReceiptLinkInTx,
  applySupplierLeadTimeToMrpParts,
  awardRfqAndCreatePo,
  cancelPurchaseOrder,
  computeLineAmountsExact,
  createPurchaseOrder,
  createRfq,
  createSupplier,
  createVendorInvoiceAndMatch,
  getProcurementOverview,
  getPurchaseOrderById,
  getRealSupplierScorecards,
  reversePurchaseOrderReceiptsForDocumentInTx,
  submitRfqVendorQuote,
  syncPurchaseOrdersAndSupplierOtifInTx,
  updateSupplier,
  updateVendorInvoicePaymentStatus,
  upsertSupplierPartCatalog,
  validatePurchaseOrderReceiptLineInTx,
  ProcurementError,
} from '../src/server/services/procurementService';
import { numberToMicroSafe } from '../src/server/services/prReceiptReconciliation';

function createInMemoryProcurementPrisma() {
  let idSeq = 1;
  const nextId = (prefix: string) => `${prefix}-${idSeq++}`;

  const state = {
    sequences: new Map<string, { id: string; prefix: string; fiscalYear: number; lastValue: number }>(),
    units: [
      { id: 'U-KG', code: 'KG', nameFa: 'کیلوگرم' },
      { id: 'U-PCS', code: 'PCS', nameFa: 'عدد' },
    ] as any[],
    parts: [
      { id: 'P-ST14', partNumber: 'RM-ST14-1.0', name: 'ورق روغنی ST14 ضخامت ۱ میلی‌متر', unitId: 'U-KG', leadTimeDays: 14, isActive: true },
      { id: 'P-BOLT', partNumber: 'STD-M8-20', name: 'پیچ M8 گالوانیزه', unitId: 'U-PCS', leadTimeDays: 5, isActive: true },
    ] as any[],
    contracts: [
      { id: 'C-SAPCO-1', contractNumber: 'SAP-1405-001', title: 'قرارداد ورق ساپکو', status: 'ACTIVE' },
    ] as any[],
    prs: [
      {
        id: 'PR-1',
        prNumber: 'PR-1405-0001',
        status: 'APPROVED',
        createdAt: new Date('2026-04-01T08:00:00Z'),
        updatedAt: new Date('2026-04-01T08:00:00Z'),
        externalOrderRef: null as string | null,
        orderedAt: null as Date | null,
        orderedByName: null as string | null,
      },
      {
        id: 'PR-2',
        prNumber: 'PR-1405-0002',
        status: 'APPROVED',
        createdAt: new Date('2026-04-02T08:00:00Z'),
        updatedAt: new Date('2026-04-02T08:00:00Z'),
        externalOrderRef: null as string | null,
        orderedAt: null as Date | null,
        orderedByName: null as string | null,
      },
    ] as any[],
    prLines: [
      {
        id: 'PRL-1',
        requisitionId: 'PR-1',
        lineNumber: 1,
        partId: 'P-ST14',
        unitId: 'U-KG',
        materialContractId: 'C-SAPCO-1',
        requestedQty: '1000.000000',
        receivedQty: '0.000000',
        requiredDate: new Date('2026-04-20T08:00:00Z'),
        status: 'APPROVED',
        notes: 'تامین ورق بدنه',
        updatedAt: new Date('2026-04-01T08:00:00Z'),
      },
      {
        id: 'PRL-2',
        requisitionId: 'PR-2',
        lineNumber: 1,
        partId: 'P-BOLT',
        unitId: 'U-PCS',
        materialContractId: null,
        requestedQty: '500.000000',
        receivedQty: '0.000000',
        requiredDate: new Date('2026-04-25T08:00:00Z'),
        status: 'APPROVED',
        notes: 'پیچ مونتاژ',
        updatedAt: new Date('2026-04-02T08:00:00Z'),
      },
    ] as any[],
    suppliers: [] as any[],
    catalogs: [] as any[],
    rfqs: [] as any[],
    rfqLines: [] as any[],
    rfqQuotes: [] as any[],
    pos: [] as any[],
    poLines: [] as any[],
    poReceiptLinks: [] as any[],
    invDocs: [
      { id: 'DOC-GRN-1', documentNumber: 'GRN-PO-1001', documentDate: new Date('2026-04-10T08:00:00Z'), isReversed: false },
      { id: 'DOC-GRN-2', documentNumber: 'GRN-PO-1002', documentDate: new Date('2026-04-12T08:00:00Z'), isReversed: false },
      { id: 'DOC-GRN-3', documentNumber: 'GRN-PO-1003', documentDate: new Date('2026-04-20T08:00:00Z'), isReversed: false },
    ] as any[],
    invoices: [] as any[],
    invoiceLines: [] as any[],
    matches: [] as any[],
    audits: [] as any[],
  };

  const attachUnit = (uId: string) => state.units.find(u => u.id === uId) || null;
  const attachPart = (pId: string) => {
    const p = state.parts.find(x => x.id === pId);
    return p ? { ...p, unit: attachUnit(p.unitId) } : null;
  };
  const attachContract = (cId: string | null) => (cId ? state.contracts.find(c => c.id === cId) || null : null);

  const hydrateSupplier = (s: any) => ({
    ...s,
    _count: {
      partCatalogs: state.catalogs.filter(c => c.supplierId === s.id).length,
      purchaseOrders: state.pos.filter(p => p.supplierId === s.id && p.status !== 'CANCELLED').length,
    },
  });

  const hydrateRfq = (r: any) => ({
    ...r,
    requisition: r.requisitionId ? state.prs.find(p => p.id === r.requisitionId) || null : null,
    awardedSupplier: r.awardedSupplierId ? state.suppliers.find(s => s.id === r.awardedSupplierId) || null : null,
    purchaseOrders: state.pos.filter(p => p.rfqId === r.id),
    lines: state.rfqLines
      .filter(l => l.rfqId === r.id)
      .sort((a, b) => a.lineNumber - b.lineNumber)
      .map(l => ({
        ...l,
        part: attachPart(l.partId),
        unit: attachUnit(l.unitId),
        quotes: state.rfqQuotes
          .filter(q => q.rfqLineId === l.id)
          .sort((a, b) => Number(a.quotedUnitPriceToman) - Number(b.quotedUnitPriceToman))
          .map(q => ({
            ...q,
            supplier: state.suppliers.find(s => s.id === q.supplierId) || null,
          })),
      })),
  });

  const hydratePoLine = (l: any) => ({
    ...l,
    part: attachPart(l.partId),
    unit: attachUnit(l.unitId),
    materialContract: attachContract(l.materialContractId),
    receiptLinks: state.poReceiptLinks
      .filter(rl => rl.purchaseOrderLineId === l.id && !rl.isReversed)
      .sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime())
      .map(rl => ({
        ...rl,
        inventoryDocument: state.invDocs.find(d => d.id === rl.inventoryDocumentId) || null,
      })),
    threeWayMatches: state.matches
      .filter(m => m.purchaseOrderLineId === l.id)
      .sort((a, b) => new Date(b.matchedAt).getTime() - new Date(a.matchedAt).getTime()),
  });

  const hydratePo = (po: any) => ({
    ...po,
    supplier: state.suppliers.find(s => s.id === po.supplierId) || null,
    requisition: po.requisitionId ? state.prs.find(p => p.id === po.requisitionId) || null : null,
    rfq: po.rfqId ? state.rfqs.find(r => r.id === po.rfqId) || null : null,
    materialContract: attachContract(po.materialContractId),
    lines: state.poLines
      .filter(l => l.purchaseOrderId === po.id)
      .sort((a, b) => a.lineNumber - b.lineNumber)
      .map(hydratePoLine),
    vendorInvoices: state.invoices.filter(i => i.purchaseOrderId === po.id),
  });

  const hydrateInvoice = (inv: any) => ({
    ...inv,
    supplier: state.suppliers.find(s => s.id === inv.supplierId) || null,
    purchaseOrder: inv.purchaseOrderId ? state.pos.find(p => p.id === inv.purchaseOrderId) || null : null,
    lines: state.invoiceLines
      .filter(l => l.vendorInvoiceId === inv.id)
      .sort((a, b) => a.lineNumber - b.lineNumber)
      .map(l => ({
        ...l,
        part: attachPart(l.partId),
        purchaseOrderLine: state.poLines.find(pl => pl.id === l.purchaseOrderLineId) || null,
      })),
    threeWayMatches: state.matches
      .filter(m => m.vendorInvoiceId === inv.id)
      .map(m => {
        const poLine = state.poLines.find(pl => pl.id === m.purchaseOrderLineId);
        const po = poLine ? state.pos.find(p => p.id === poLine.purchaseOrderId) : null;
        return {
          ...m,
          purchaseOrderLine: poLine
            ? { ...poLine, purchaseOrder: po, part: attachPart(poLine.partId) }
            : null,
          inventoryDocument: m.inventoryDocumentId
            ? state.invDocs.find(d => d.id === m.inventoryDocumentId) || null
            : null,
        };
      }),
  });

  const prismaMock: any = {
    $transaction: async (fn: any) => fn(prismaMock),
    documentSequence: {
      upsert: async ({ where, create, update }: any) => {
        const key = String(where.code);
        const existing = state.sequences.get(key) as any;
        if (existing) {
          existing.currentValue += update.currentValue.increment;
          return { ...existing };
        }
        const row = { id: nextId('SEQ'), ...create };
        state.sequences.set(key, row);
        return { ...row };
      },
    },
    part: {
      findUnique: async ({ where }: any) => attachPart(where.id),
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const p of state.parts) {
          if (where.id?.in?.includes(p.id)) {
            Object.assign(p, data);
            count++;
          }
        }
        return { count };
      },
    },
    supplier: {
      findMany: async () => state.suppliers.map(hydrateSupplier),
      findUnique: async ({ where }: any) => {
        const found = state.suppliers.find(s => (where.id ? s.id === where.id : s.code === where.code));
        return found ? hydrateSupplier(found) : null;
      },
      findFirst: async ({ where }: any) => {
        const conds = where.OR || [where];
        const found = state.suppliers.find(s =>
          conds.some((c: any) => (c.id && s.id === c.id) || (c.code && s.code === c.code)),
        );
        if (!found) return null;
        return {
          ...hydrateSupplier(found),
          partCatalogs: state.catalogs.filter(c => c.supplierId === found.id),
          purchaseOrders: state.pos.filter(p => p.supplierId === found.id).map(hydratePo),
        };
      },
      create: async ({ data }: any) => {
        const row = {
          id: nextId('SUP'),
          otifScore: null,
          avgActualLeadTimeDays: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        state.suppliers.push(row);
        return hydrateSupplier(row);
      },
      update: async ({ where, data }: any) => {
        const found = state.suppliers.find(s => s.id === where.id);
        if (!found) throw new Error('Supplier not found');
        Object.assign(found, data, { updatedAt: new Date() });
        return hydrateSupplier(found);
      },
    },
    supplierPartCatalog: {
      findMany: async ({ where }: any = {}) =>
        state.catalogs
          .filter(c => (!where?.supplierId || c.supplierId === where.supplierId) && (!where?.partId || c.partId === where.partId))
          .map(c => ({
            ...c,
            supplier: state.suppliers.find(s => s.id === c.supplierId),
            part: attachPart(c.partId),
          })),
      findUnique: async ({ where }: any) => state.catalogs.find(c => c.id === where.id) || null,
      upsert: async ({ where, create, update }: any) => {
        const existing = state.catalogs.find(
          c => c.supplierId === where.supplierId_partId.supplierId && c.partId === where.supplierId_partId.partId,
        );
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() });
          return { ...existing, supplier: state.suppliers.find(s => s.id === existing.supplierId), part: attachPart(existing.partId) };
        }
        const row = { id: nextId('AVL'), createdAt: new Date(), updatedAt: new Date(), ...create };
        state.catalogs.push(row);
        return { ...row, supplier: state.suppliers.find(s => s.id === row.supplierId), part: attachPart(row.partId) };
      },
      delete: async ({ where }: any) => {
        const idx = state.catalogs.findIndex(c => c.id === where.id);
        if (idx >= 0) state.catalogs.splice(idx, 1);
      },
    },
    purchaseRequisition: {
      findMany: async ({ where }: any = {}) =>
        state.prs
          .filter(pr => !where?.status?.in || where.status.in.includes(pr.status))
          .map(pr => ({
            ...pr,
            lines: state.prLines
              .filter(l => l.requisitionId === pr.id)
              .map(l => ({
                ...l,
                part: attachPart(l.partId),
                unit: attachUnit(l.unitId),
                materialContract: attachContract(l.materialContractId),
                purchaseOrderLines: state.poLines.filter(pl => pl.requisitionLineId === l.id && pl.status !== 'CANCELLED'),
              })),
          })),
      findUnique: async ({ where }: any) => {
        const pr = state.prs.find(p => p.id === where.id);
        if (!pr) return null;
        return { ...pr, lines: state.prLines.filter(l => l.requisitionId === pr.id) };
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const pr of state.prs) {
          if (pr.id === where.id && (!where.status || pr.status === where.status)) {
            Object.assign(pr, data);
            count++;
          }
        }
        return { count };
      },
    },
    purchaseRequisitionLine: {
      findUnique: async ({ where }: any) => {
        const line = state.prLines.find(l => l.id === where.id);
        if (!line) return null;
        return {
          ...line,
          requisition: state.prs.find(p => p.id === line.requisitionId) || null,
          purchaseOrderLines: state.poLines.filter(pl => pl.requisitionLineId === line.id && pl.status !== 'CANCELLED'),
        };
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const l of state.prLines) {
          if (where.id?.in?.includes(l.id) && (!where.status || l.status === where.status)) {
            Object.assign(l, data);
            count++;
          }
        }
        return { count };
      },
    },
    requestForQuotation: {
      findMany: async () => state.rfqs.map(hydrateRfq),
      findUnique: async ({ where }: any) => {
        const r = state.rfqs.find(x => x.id === where.id);
        return r ? hydrateRfq(r) : null;
      },
      create: async ({ data }: any) => {
        const { lines, ...header } = data;
        const row = { id: nextId('RFQ'), issueDate: new Date(), createdAt: new Date(), updatedAt: new Date(), ...header };
        state.rfqs.push(row);
        for (const l of lines?.create || []) {
          state.rfqLines.push({ id: nextId('RFQL'), rfqId: row.id, ...l });
        }
        return hydrateRfq(row);
      },
      update: async ({ where, data }: any) => {
        const r = state.rfqs.find(x => x.id === where.id);
        if (!r) throw new Error('RFQ not found');
        Object.assign(r, data, { updatedAt: new Date() });
        return hydrateRfq(r);
      },
    },
    rfqVendorQuote: {
      upsert: async ({ where, create, update }: any) => {
        const existing = state.rfqQuotes.find(
          q => q.rfqLineId === where.rfqLineId_supplierId.rfqLineId && q.supplierId === where.rfqLineId_supplierId.supplierId,
        );
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const row = { id: nextId('QT'), isWinner: false, quotedAt: new Date(), ...create };
        state.rfqQuotes.push(row);
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const q of state.rfqQuotes) {
          if (
            (!where.rfqId || q.rfqId === where.rfqId) &&
            (!where.supplierId || q.supplierId === where.supplierId)
          ) {
            Object.assign(q, data);
            count++;
          }
        }
        return { count };
      },
    },
    purchaseOrder: {
      findMany: async ({ where }: any = {}) =>
        state.pos
          .filter(po => {
            if (where?.supplierId && po.supplierId !== where.supplierId) return false;
            if (where?.status?.not && po.status === where.status.not) return false;
            if (typeof where?.status === 'string' && po.status !== where.status) return false;
            return true;
          })
          .map(hydratePo),
      findUnique: async ({ where }: any) => {
        const po = state.pos.find(
          p =>
            (where.id && p.id === where.id) ||
            (where.poNumber && p.poNumber === where.poNumber) ||
            (where.idempotencyKey && p.idempotencyKey === where.idempotencyKey),
        );
        return po ? hydratePo(po) : null;
      },
      findFirst: async ({ where }: any) => {
        const conds = where.OR || [where];
        const po = state.pos.find(p =>
          conds.some((c: any) => (c.id && p.id === c.id) || (c.poNumber && p.poNumber === c.poNumber)),
        );
        return po ? hydratePo(po) : null;
      },
      create: async ({ data }: any) => {
        const { lines, ...header } = data;
        const row = { id: nextId('PO'), version: 1, createdAt: new Date(), updatedAt: new Date(), ...header };
        state.pos.push(row);
        for (const l of lines?.create || []) {
          state.poLines.push({
            id: nextId('POL'),
            purchaseOrderId: row.id,
            version: 1,
            actualLastReceiptAt: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            ...l,
          });
        }
        return hydratePo(row);
      },
      update: async ({ where, data }: any) => {
        const po = state.pos.find(p => p.id === where.id);
        if (!po) throw new Error('PO not found');
        const { version, ...rest } = data;
        if (version?.increment) po.version += version.increment;
        Object.assign(po, rest, { updatedAt: new Date() });
        return hydratePo(po);
      },
    },
    purchaseOrderLine: {
      findFirst: async () => null,
      findUnique: async ({ where }: any) => {
        const line = state.poLines.find(l => l.id === where.id);
        if (!line) return null;
        return {
          ...hydratePoLine(line),
          purchaseOrder: state.pos.find(p => p.id === line.purchaseOrderId) || null,
        };
      },
      update: async ({ where, data }: any) => {
        const line = state.poLines.find(l => l.id === where.id);
        if (!line) throw new Error('PO line not found');
        const { version, ...rest } = data;
        if (version?.increment) line.version += version.increment;
        Object.assign(line, rest, { updatedAt: new Date() });
        return hydratePoLine(line);
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const l of state.poLines) {
          if (l.purchaseOrderId === where.purchaseOrderId) {
            Object.assign(l, data);
            count++;
          }
        }
        return { count };
      },
    },
    purchaseOrderReceiptLink: {
      findMany: async ({ where }: any) =>
        state.poReceiptLinks.filter(
          rl =>
            (!where?.inventoryDocumentId || rl.inventoryDocumentId === where.inventoryDocumentId) &&
            (where?.isReversed === undefined || rl.isReversed === where.isReversed),
        ),
      create: async ({ data }: any) => {
        const row = { id: nextId('PORL'), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.poReceiptLinks.push(row);
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const rl of state.poReceiptLinks) {
          if (
            (!where.inventoryDocumentId || rl.inventoryDocumentId === where.inventoryDocumentId) &&
            (where.isReversed === undefined || rl.isReversed === where.isReversed)
          ) {
            Object.assign(rl, data);
            count++;
          }
        }
        return { count };
      },
    },
    vendorInvoice: {
      findMany: async () => state.invoices.map(hydrateInvoice),
      findUnique: async ({ where }: any) => {
        const inv = state.invoices.find(i => i.id === where.id);
        return inv ? hydrateInvoice(inv) : null;
      },
      findFirst: async ({ where }: any) => {
        const inv = state.invoices.find(
          i => i.supplierId === where.supplierId && i.invoiceNumber === where.invoiceNumber && i.status !== 'CANCELLED',
        );
        return inv ? hydrateInvoice(inv) : null;
      },
      create: async ({ data }: any) => {
        const { lines, ...header } = data;
        const row = { id: nextId('VINV'), createdAt: new Date(), updatedAt: new Date(), ...header };
        state.invoices.push(row);
        for (const l of lines?.create || []) {
          state.invoiceLines.push({ id: nextId('VINVL'), vendorInvoiceId: row.id, ...l });
        }
        return hydrateInvoice(row);
      },
      update: async ({ where, data }: any) => {
        const inv = state.invoices.find(i => i.id === where.id);
        if (!inv) throw new Error('Invoice not found');
        Object.assign(inv, data, { updatedAt: new Date() });
        return hydrateInvoice(inv);
      },
    },
    threeWayMatchRecord: {
      create: async ({ data }: any) => {
        const row = { id: nextId('TWM'), matchedAt: new Date(), ...data };
        state.matches.push(row);
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const m of state.matches) {
          if (m.vendorInvoiceId === where.vendorInvoiceId && (!where.status?.in || where.status.in.includes(m.status))) {
            Object.assign(m, data);
            count++;
          }
        }
        return { count };
      },
    },
    auditLog: {
      create: async ({ data }: any) => {
        state.audits.push({ id: nextId('AUD'), ...data });
        return data;
      },
    },
  };

  return { prismaMock, state };
}

async function runTests() {
  const { prismaMock, state } = createInMemoryProcurementPrisma();
  __setProcurementPrismaForTests(prismaMock);

  try {
    // 1. Exact BigInt Decimal(18,6) math check
    const amounts = computeLineAmountsExact({
      qtyMicro: numberToMicroSafe('1000.5'),
      unitPriceToman: 52000,
      discountPercent: 5,
      taxPercent: 10,
    });
    assert.equal(amounts.grossToman, 52026000);
    assert.equal(amounts.discountToman, 2601300);
    assert.equal(amounts.taxToman, 4942470);
    assert.equal(amounts.lineTotalToman, 54367170);
    console.log('✓ 1. Exact BigInt Decimal(18,6) PO line financial calculation passed');

    // 2. Supplier & AVL CRUD + Suspended Supplier Guard
    const supA = await createSupplier({
      name: 'فولاد مبارکه اصفهان (تامین ساپکو)',
      nationalOrEconomicId: '10260289464',
      category: 'STEEL_MILL_SAPCO',
      allowedGrades: ['ST14', 'DC01A'],
      paymentTermsDays: 45,
      qualityScore: 97,
    });
    assert.match(supA.code, /^SUP-\d{4}$/);

    const supB = await createSupplier({
      name: 'بازرگانی پیچ و مهره صنعت',
      category: 'FASTENERS',
      allowedGrades: ['8.8', '10.9'],
      paymentTermsDays: 30,
    });
    assert.notEqual(supA.code, supB.code);

    const supSuspended = await createSupplier({
      name: 'تامین‌کننده تعلیق‌شده',
      category: 'GENERAL',
      status: 'SUSPENDED',
    });

    const avl = await upsertSupplierPartCatalog({
      supplierId: supA.id,
      partId: 'P-ST14',
      vendorPartCode: 'MSC-ST14-10',
      moq: 500,
      contractLeadTimeDays: 12,
      baseUnitPriceToman: 51500,
      isPreferred: true,
    });
    assert.equal(avl.moqNumber, 500);
    assert.equal(avl.contractLeadTimeDays, 12);

    await assert.rejects(
      () =>
        createPurchaseOrder({
          supplierId: supSuspended.id,
          expectedDeliveryDate: '2026-04-20',
          lines: [{ partId: 'P-ST14', orderedQty: 100, unitPriceToman: 50000 }],
        }),
      (err: any) => err instanceof ProcurementError && err.code === 'PROCUREMENT_SUPPLIER_SUSPENDED',
    );
    console.log('✓ 2. Supplier auto-numbering, AVL catalog, and suspended-vendor guard passed');

    // 3. PR -> RFQ -> Multi-Vendor Quotes -> Award -> Auto PO + PR ORDERED
    const rfq = await createRfq({
      title: 'استعلام تامین ورق ST14 بر اساس PR-1405-0001',
      requisitionId: 'PR-1',
      closingDate: '2026-04-12',
    });
    assert.match(rfq.rfqNumber, /^RFQ-\d{4}-\d{4}$/);
    assert.equal(rfq.lines.length, 1);

    await submitRfqVendorQuote(rfq.id, {
      rfqLineId: rfq.lines[0].id,
      supplierId: supA.id,
      quotedUnitPriceToman: 51000,
      quotedLeadTimeDays: 8,
    });
    await submitRfqVendorQuote(rfq.id, {
      rfqLineId: rfq.lines[0].id,
      supplierId: supB.id,
      quotedUnitPriceToman: 54000,
      quotedLeadTimeDays: 10,
    });

    const awarded = await awardRfqAndCreatePo(rfq.id, {
      supplierId: supA.id,
      awardNotes: 'قیمت کمتر و گرید تاییدشده ST14',
      createPurchaseOrder: true,
    });
    assert.equal(awarded.rfq.status, 'AWARDED');
    assert.ok(awarded.purchaseOrder, 'Awarding RFQ must auto-create PurchaseOrder');
    assert.match(awarded.purchaseOrder!.poNumber, /^PO-\d{4}-\d{4}$/);
    assert.equal(state.prs.find(p => p.id === 'PR-1').status, 'ORDERED');
    assert.equal(state.prLines.find(l => l.id === 'PRL-1').status, 'ORDERED');
    console.log('✓ 3. RFQ multi-vendor comparison, award-to-PO, and PR ORDERED transition passed');

    // 4. Direct PR -> PO conversion, Over-Order Guard, Idempotency Replay & Cancel Guard
    const directPo = await createPurchaseOrder({
      supplierId: supB.id,
      requisitionId: 'PR-2',
      expectedDeliveryDate: '2026-04-25',
      idempotencyKey: 'IDEM-PO-PR2',
      lines: [
        {
          requisitionLineId: 'PRL-2',
          partId: 'P-BOLT',
          orderedQty: 500,
          unitPriceToman: 1200,
          discountPercent: 0,
          taxPercent: 10,
        },
      ],
    });
    // Replay with same idempotencyKey returns identical PO without creating duplicate
    const replayedPo = await createPurchaseOrder({
      supplierId: supB.id,
      requisitionId: 'PR-2',
      expectedDeliveryDate: '2026-04-25',
      idempotencyKey: 'IDEM-PO-PR2',
      lines: [
        {
          requisitionLineId: 'PRL-2',
          partId: 'P-BOLT',
          orderedQty: 500,
          unitPriceToman: 1200,
        },
      ],
    });
    assert.equal(replayedPo.id, directPo.id);

    // Over-ordering PR-2 is rejected
    await assert.rejects(
      () =>
        createPurchaseOrder({
          supplierId: supB.id,
          requisitionId: 'PR-2',
          expectedDeliveryDate: '2026-04-26',
          lines: [{ requisitionLineId: 'PRL-2', partId: 'P-BOLT', orderedQty: 50, unitPriceToman: 1200 }],
        }),
      (err: any) => err instanceof ProcurementError && err.code === 'PROCUREMENT_OVER_ORDER',
    );
    console.log('✓ 4. Direct PR->PO conversion, idempotency replay, and over-order rejection passed');

    // 5. Atomic Goods Receipt <-> PO Linkage, Over-Receipt Guard, Real OTIF & Reversal Rollback
    const po1 = awarded.purchaseOrder!;
    const po1Line = po1.lines[0];
    const pendingMap = new Map<string, bigint>();

    // Partial receipt (600 KG of 1000 KG)
    const res1 = await validatePurchaseOrderReceiptLineInTx(prismaMock, {
      purchaseOrderLineId: po1Line.id,
      part: state.parts[0],
      unit: { code: 'KG' },
      qty: 600,
      weightKg: 600,
      pendingPoCreditedByLineId: pendingMap,
    });
    assert.ok(res1);
    assert.equal(res1!.requisitionLineId, 'PRL-1');

    await applyPurchaseOrderReceiptLinkInTx(prismaMock, {
      resolution: res1!,
      inventoryDocumentId: 'DOC-GRN-1',
      inventoryDocumentLineId: 'DOCL-GRN-1',
      receiptDate: new Date(po1.expectedDeliveryDate), // On-Time!
    });
    await syncPurchaseOrdersAndSupplierOtifInTx(prismaMock, [po1.id]);

    let refreshedPo1 = await getPurchaseOrderById(po1.id);
    assert.equal(refreshedPo1.status, 'PARTIALLY_RECEIVED');
    assert.equal(refreshedPo1.lines[0].receivedQtyNumber, 600);

    // Reject over-receipt (500 KG > remaining 400 KG)
    await assert.rejects(
      () =>
        validatePurchaseOrderReceiptLineInTx(prismaMock, {
          purchaseOrderLineId: po1Line.id,
          part: state.parts[0],
          unit: { code: 'KG' },
          qty: 500,
          weightKg: 500,
          pendingPoCreditedByLineId: new Map(),
        }),
      (err: any) => err instanceof ProcurementError && err.code === 'PROCUREMENT_OVER_RECEIPT',
    );

    // Cannot cancel a PO that already has received goods
    await assert.rejects(
      () => cancelPurchaseOrder(po1.id, 'تست ابطال'),
      (err: any) => err instanceof ProcurementError && err.code === 'PROCUREMENT_INVALID_TRANSITION',
    );

    // Remaining 400 KG receipt completes PO -> status RECEIVED + OTIF = 100%
    const res2 = await validatePurchaseOrderReceiptLineInTx(prismaMock, {
      purchaseOrderLineId: po1Line.id,
      part: state.parts[0],
      unit: { code: 'KG' },
      qty: 400,
      weightKg: 400,
      pendingPoCreditedByLineId: new Map(),
    });
    await applyPurchaseOrderReceiptLinkInTx(prismaMock, {
      resolution: res2!,
      inventoryDocumentId: 'DOC-GRN-2',
      inventoryDocumentLineId: 'DOCL-GRN-2',
      receiptDate: new Date(po1.expectedDeliveryDate),
    });
    await syncPurchaseOrdersAndSupplierOtifInTx(prismaMock, [po1.id]);

    refreshedPo1 = await getPurchaseOrderById(po1.id);
    assert.equal(refreshedPo1.status, 'RECEIVED');
    assert.equal(refreshedPo1.lines[0].receivedQtyNumber, 1000);

    const updatedSupA = state.suppliers.find(s => s.id === supA.id);
    assert.equal(updatedSupA.otifScore, 100);
    assert.ok(updatedSupA.avgActualLeadTimeDays > 0);
    console.log('✓ 5. Atomic PO receipt reconciliation, over-receipt guard, and real OTIF calculation passed');

    // 6. True 3-Way Match (PO <-> Posted GRN <-> Vendor Invoice) & Discrepancy Override Guard
    // 6A: Discrepancy invoice (price 10% above PO)
    const discrepancyInv = await createVendorInvoiceAndMatch({
      supplierId: supA.id,
      purchaseOrderId: po1.id,
      invoiceNumber: 'V-INV-BAD-01',
      invoiceDate: '2026-04-15',
      dueDate: '2026-05-15',
      lines: [
        {
          purchaseOrderLineId: po1Line.id,
          invoicedQty: 1000,
          invoicedUnitPriceToman: 56100, // +10% above 51000 PO price!
          taxPercent: 10,
        },
      ],
    });
    assert.equal(discrepancyInv.status, 'DISCREPANCY');
    assert.equal(discrepancyInv.matches[0].status, 'PRICE_VARIANCE');

    // Attempting to approve discrepancy invoice without overrideReason MUST fail
    await assert.rejects(
      () => updateVendorInvoicePaymentStatus(discrepancyInv.id, { status: 'APPROVED_FOR_PAYMENT' }),
      (err: any) => err instanceof ProcurementError && err.code === 'PROCUREMENT_CONFLICT',
    );

    // Approving with explicit overrideReason succeeds -> PAID
    const paidOverride = await updateVendorInvoicePaymentStatus(discrepancyInv.id, {
      status: 'PAID',
      overrideReason: 'تاییدیه رسمی کمیته بازرگانی بابت نوسان نرخ بورس کالا',
    });
    assert.equal(paidOverride.status, 'PAID');
    assert.equal(paidOverride.matches[0].status, 'OVERRIDDEN');

    // 6B: Exact MATCHED invoice on directPo after receipt
    const resDirect = await validatePurchaseOrderReceiptLineInTx(prismaMock, {
      purchaseOrderLineId: directPo.lines[0].id,
      part: state.parts[1],
      unit: { code: 'PCS' },
      qty: 500,
      weightKg: 0,
      pendingPoCreditedByLineId: new Map(),
    });
    await applyPurchaseOrderReceiptLinkInTx(prismaMock, {
      resolution: resDirect!,
      inventoryDocumentId: 'DOC-GRN-3',
      inventoryDocumentLineId: 'DOCL-GRN-DIRECT',
      receiptDate: new Date(directPo.expectedDeliveryDate),
    });
    await syncPurchaseOrdersAndSupplierOtifInTx(prismaMock, [directPo.id]);

    const matchedInv = await createVendorInvoiceAndMatch({
      supplierId: supB.id,
      purchaseOrderId: directPo.id,
      invoiceNumber: 'V-INV-OK-02',
      invoiceDate: '2026-04-20',
      dueDate: '2026-05-20',
      lines: [
        {
          purchaseOrderLineId: directPo.lines[0].id,
          invoicedQty: 500,
          invoicedUnitPriceToman: 1200,
          taxPercent: 10,
        },
      ],
    });
    assert.equal(matchedInv.status, 'MATCHED');
    assert.equal(matchedInv.matches[0].status, 'MATCHED');
    console.log('✓ 6. True 3-Way Match (MATCHED & PRICE_VARIANCE) and override guard passed');

    // 7. Reversal Rollback Check: reversing DOC-GRN-1 + DOC-GRN-2 rolls po1 back to ISSUED
    await reversePurchaseOrderReceiptsForDocumentInTx(prismaMock, 'DOC-GRN-1');
    await reversePurchaseOrderReceiptsForDocumentInTx(prismaMock, 'DOC-GRN-2');
    const rolledBackPo1 = await getPurchaseOrderById(po1.id);
    assert.equal(rolledBackPo1.status, 'ISSUED');
    assert.equal(rolledBackPo1.lines[0].receivedQtyNumber, 0);
    console.log('✓ 7. Inventory receipt reversal atomic rollback on PO & OTIF passed');

    // 8. Real Supplier Scorecards & MRP Lead-Time Feedback + Overview KPIs
    const scorecards = await getRealSupplierScorecards();
    assert.equal(scorecards.length, 3);
    const supBScore = scorecards.find(s => s.supplierId === supB.id);
    assert.ok(supBScore);
    assert.equal(supBScore!.otifPct, 100);

    const mrpFeedback = await applySupplierLeadTimeToMrpParts({
      supplierId: supA.id,
      actualLeadTimeDays: 9,
    });
    assert.equal(mrpFeedback.updatedPartsCount, 1);
    assert.equal(state.parts.find(p => p.id === 'P-ST14').leadTimeDays, 9);

    await updateSupplier(supSuspended.id, { status: 'ACTIVE' });
    const overview = await getProcurementOverview();
    assert.equal(overview.kpis.activeSuppliersCount, 3);
    assert.ok(overview.purchaseOrders.length >= 2);
    console.log('✓ 8. Real Supplier OTIF Scorecard, MRP lead-time feedback, and Overview DTO passed');

    console.log('\nALL SAP MM PURCHASING INTEGRATION TESTS PASSED (8/8).');
  } finally {
    __setProcurementPrismaForTests(null);
  }
}

runTests().catch(err => {
  console.error('SAP MM Purchasing tests FAILED:', err);
  process.exit(1);
});
