import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import {
  listNonconformancesAsync,
  createNonconformanceRecord,
  dispositionNonconformance,
  type QualityInventoryBridge,
} from '../qualityManagementService';
import type {
  NonconformanceRecord,
  NcrSourceType as NonconformanceSourceType,
  NcrDispositionAction as OfficialNcrDispositionAction,
} from '../../types/quality';
import { getDiePmStatuses, listDowntimeEvents, listFirstArticleInspections } from './shopFloorKioskService';

/* ============================================================================
 * 1. SUBCONTRACTING / OUTSOURCING DISPATCH & RETURN RECONCILIATION
 * ============================================================================ */

export type SubcontractProcessType =
  | 'ZINC_PLATING'
  | 'ED_COATING'
  | 'POWDER_PAINT'
  | 'HEAT_TREATMENT'
  | 'OUTSOURCE_WELD'
  | 'OUTSOURCE_PRESS'
  | 'MACHINING'
  | 'OTHER';

export const SUBCONTRACT_PROCESS_LABELS: Record<SubcontractProcessType, string> = {
  ZINC_PLATING: 'آبکاری گالوانیزه / روی',
  ED_COATING: 'رنگ الکترواستاتیک / ED کوتینگ',
  POWDER_PAINT: 'رنگ پودری کوره',
  HEAT_TREATMENT: 'عملیات حرارتی و سخت‌کاری',
  OUTSOURCE_WELD: 'جوشکاری بیرون (CO2 / نقطه‌ای)',
  OUTSOURCE_PRESS: 'پرسکاری و فرم‌دهی بیرون',
  MACHINING: 'تراشکاری و ماشین‌کاری CNC',
  OTHER: 'سایر خدمات پیمانکاری',
};

export type SubcontractOrderStatus = 'DISPATCHED' | 'PARTIAL_RETURN' | 'COMPLETED' | 'DISCREPANCY';

export interface SubcontractReturnReceipt {
  id: string;
  receiptNumber: string;
  receivedDate: string;
  receivedGoodQty: number;
  vendorScrapQty: number;
  reworkQty: number;
  missingQty: number;
  receivedWeightKg?: number;
  driverOrWaybill?: string;
  inventoryDocId?: string;
  inventoryDocNumber?: string;
  scrapDocId?: string;
  scrapDocNumber?: string;
  receivedBy: string;
  notes?: string;
}

export interface SubcontractOrderRecord {
  id: string;
  dispatchNumber: string;
  vendorName: string;
  vendorPhone?: string;
  processType: SubcontractProcessType;
  processLabelFa: string;
  partId: string;
  partCode: string;
  partName: string;
  moId?: string | null;
  moNumber?: string | null;
  sentQty: number;
  sentWeightKg?: number;
  unitPriceRial?: number;
  palletCount: number;
  dispatchDate: string;
  expectedReturnDate: string;
  driverName?: string;
  vehiclePlate?: string;
  warehouseId: string;
  warehouseName: string;
  dispatchInventoryDocId?: string;
  dispatchInventoryDocNumber?: string;
  returns: SubcontractReturnReceipt[];
  totalGoodReturned: number;
  totalVendorScrap: number;
  totalReworkReturned: number;
  totalMissingQty: number;
  pendingQty: number;
  status: SubcontractOrderStatus;
  createdBy: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

/* ============================================================================
 * 2. QUALITY NON-CONFORMANCE REPORT (NCR) — DELEGATED TO QualityNonconformance
 * ============================================================================ */

export type NcrSeverity = 'CRITICAL' | 'MAJOR' | 'MINOR';
export type NcrSourceType = 'PRODUCTION_LINE' | 'SUBCONTRACTOR' | 'INCOMING_COIL' | 'FINAL_QC';
export type NcrDispositionAction = 'PENDING' | 'REWORK' | 'RELEASE_TO_STOCK' | 'SCRAP' | 'RETURN_TO_VENDOR';

export const NCR_DEFECT_CATEGORIES: Array<{ code: string; labelFa: string }> = [
  { code: 'DIMENSION_OUT', labelFa: 'خروج ابعادی از تلرانس نقشه / گیج' },
  { code: 'CRACK_SPLIT', labelFa: 'ترک، پارگی یا چروک کشش' },
  { code: 'BURR_EDGE', labelFa: 'پلیسه شدید یا بریدگی لبه' },
  { code: 'PLATING_PAINT_DEFECT', labelFa: 'نقص آبکاری / رنگ‌ریختگی / زنگ‌زدگی' },
  { code: 'WELD_FAILURE', labelFa: 'نقص جوش / پاشش / نفوذ ناقص' },
  { code: 'PUNCH_MISSING', labelFa: 'سوراخ‌کاری ناقص یا دفرمگی پانچ' },
  { code: 'MATERIAL_DEFECT', labelFa: 'عیب متریال ورق (پوسته، ضخامت نامنطبق)' },
];

export interface NcrDispositionEvent {
  id: string;
  action: Exclude<NcrDispositionAction, 'PENDING'>;
  actionLabelFa: string;
  quantity: number;
  decidedBy: string;
  decidedAt: string;
  rootCause?: string;
  correctiveAction?: string;
  inventoryDocNumber?: string;
  notes?: string;
}

export interface QualityNcrRecord {
  id: string;
  ncrNumber: string;
  sourceType: NcrSourceType;
  severity: NcrSeverity;
  defectCode: string;
  defectLabelFa: string;
  partId: string;
  partCode: string;
  partName: string;
  moId?: string | null;
  moNumber?: string | null;
  subcontractId?: string | null;
  subcontractNumber?: string | null;
  coilPackSerial?: string | null;
  quarantinedQty: number;
  remainingQuarantineQty: number;
  reworkedQty: number;
  releasedGoodQty: number;
  scrappedQty: number;
  returnedVendorQty: number;
  quarantineLocation: string;
  quarantineInventoryDocNumber?: string;
  status: 'OPEN' | 'IN_REWORK' | 'CLOSED';
  reportedBy: string;
  reportedAt: string;
  rootCause?: string;
  correctiveAction?: string;
  notes?: string;
  dispositions: NcrDispositionEvent[];
  updatedAt: string;
}

/* ============================================================================
 * 3. USABLE COIL OFFCUTS, STRIP REMNANTS & END-PIECES
 * ============================================================================ */

export type OffcutStatus = 'AVAILABLE' | 'RESERVED' | 'CONSUMED' | 'SCRAPPED';

export interface UsableOffcutRecord {
  id: string;
  offcutCode: string;
  sourceCoilSerial?: string | null;
  sourceCuttingNumber?: string | null;
  rawMaterialCode?: string | null;
  materialGrade: string;
  thicknessMm: number;
  widthMm: number;
  lengthMm: number;
  pieceCount: number;
  weightKg: number;
  remainingWeightKg: number;
  storageLocation: string;
  status: OffcutStatus;
  reservedForMoNumber?: string | null;
  consumedByMoNumber?: string | null;
  consumedPartName?: string | null;
  inventoryDocNumber?: string | null;
  createdBy: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

/* ============================================================================
 * 4. EXECUTIVE MORNING BRIEF & SHIFT HANDOVER LOGBOOK
 * ============================================================================ */

export interface ShiftHandoverEntry {
  id: string;
  handoverDate: string;
  fromShift: string;
  toShift: string;
  outgoingSupervisor: string;
  incomingSupervisor?: string | null;
  acknowledgedAt?: string | null;
  priorityLevel: 'NORMAL' | 'HIGH' | 'CRITICAL';
  urgentMos?: string;
  machineAndDieNotes?: string;
  qualityAndSubcontractNotes?: string;
  generalNotes: string;
  createdAt: string;
}

// Optional test-only Prisma override
let testPrismaOverride: any = null;
export function __setFactoryOpsPrismaForTests(prismaMock: any | null): void {
  testPrismaOverride = prismaMock;
}

function getDbClient(): any | null {
  if (testPrismaOverride) return testPrismaOverride;
  if (!isDatabaseUrlConfigured()) return null;
  return getPrismaClient();
}

// Memory fallback ONLY when DATABASE_URL is absent (no disk JSON files, no duplicate NCR store)
const memoryFallback = {
  subcontractSeq: 1001,
  offcutSeq: 2001,
  subcontracts: [] as SubcontractOrderRecord[],
  offcuts: [] as UsableOffcutRecord[],
  handovers: [] as ShiftHandoverEntry[],
};

function encodeMetaNotes(meta: Record<string, any>, notes?: string | null): string {
  const cleanNotes = notes ? String(notes).trim() : '';
  return `__META__:${JSON.stringify(meta)}${cleanNotes ? `\n${cleanNotes}` : ''}`;
}

function decodeMetaNotes(raw?: string | null): { meta: Record<string, any>; notes?: string } {
  if (!raw) return { meta: {}, notes: undefined };
  if (raw.startsWith('__META__:')) {
    const nl = raw.indexOf('\n');
    const jsonStr = nl >= 0 ? raw.slice(9, nl) : raw.slice(9);
    const rest = nl >= 0 ? raw.slice(nl + 1).trim() : '';
    try {
      const parsed = JSON.parse(jsonStr);
      return { meta: parsed && typeof parsed === 'object' ? parsed : {}, notes: rest || undefined };
    } catch {
      return { meta: {}, notes: raw };
    }
  }
  return { meta: {}, notes: raw };
}

function mapDbStatusToSubcontractStatus(dbStatus: string): SubcontractOrderStatus {
  const s = String(dbStatus || 'SENT').toUpperCase();
  if (s === 'PARTIALLY_RETURNED' || s === 'PARTIAL_RETURN') return 'PARTIAL_RETURN';
  if (s === 'COMPLETED') return 'COMPLETED';
  if (s === 'DISCREPANCY') return 'DISCREPANCY';
  return 'DISPATCHED';
}

function mapDbReturnRow(row: any): SubcontractReturnReceipt {
  const { meta, notes } = decodeMetaNotes(row.notes);
  return {
    id: row.id,
    receiptNumber: row.receiptNumber,
    receivedDate: row.receivedDate,
    receivedGoodQty: Number(row.goodQty || 0),
    vendorScrapQty: Number(row.scrapQty || 0),
    reworkQty: Number(row.reworkQty || 0),
    missingQty: Number(meta.missingQty || 0),
    receivedWeightKg: Number(row.receivedWeightKg || 0) || undefined,
    driverOrWaybill: meta.driverOrWaybill || undefined,
    inventoryDocId: row.receiptInventoryDocId || undefined,
    inventoryDocNumber: row.receiptDocNumber || undefined,
    scrapDocId: row.scrapInventoryDocId || undefined,
    scrapDocNumber: row.scrapDocNumber || undefined,
    receivedBy: row.qcInspector || 'مسئول انبار / QC',
    notes,
  };
}

function mapDbSubcontractRow(row: any): SubcontractOrderRecord {
  const { meta, notes } = decodeMetaNotes(row.notes);
  const returns: SubcontractReturnReceipt[] = Array.isArray(row.returns)
    ? row.returns.map(mapDbReturnRow)
    : [];
  const sentQty = Number(row.sentQty || 0);
  const totalGoodReturned = Number(row.returnedGoodQty || 0);
  const totalVendorScrap = Number(row.returnedScrapQty || 0);
  const totalReworkReturned = Number(row.returnedReworkQty || 0);
  const totalMissingQty = returns.reduce((s, r) => s + r.missingQty, 0);
  const totalAccounted = totalGoodReturned + totalVendorScrap + totalReworkReturned + totalMissingQty;
  const pendingQty = Math.max(0, sentQty - totalAccounted);
  const processType = (row.serviceType in SUBCONTRACT_PROCESS_LABELS
    ? row.serviceType
    : meta.processType || 'OTHER') as SubcontractProcessType;

  return {
    id: row.id,
    dispatchNumber: row.dispatchNumber,
    vendorName: row.subcontractorName,
    vendorPhone: meta.vendorPhone || row.subcontractorCode || undefined,
    processType,
    processLabelFa: SUBCONTRACT_PROCESS_LABELS[processType] || String(row.serviceType || 'خدمات پیمانکاری'),
    partId: row.partId || meta.partId || '',
    partCode: row.partNumber,
    partName: row.partName,
    moId: row.manufacturingOrderId || meta.moId || null,
    moNumber: row.moNumber || null,
    sentQty,
    sentWeightKg: Number(row.sentWeightKg || 0) || undefined,
    unitPriceRial: row.unitPriceToman != null ? Number(row.unitPriceToman) * 10 : undefined,
    palletCount: Math.max(1, Number(meta.palletCount || 1)),
    dispatchDate: row.sentDate,
    expectedReturnDate: row.expectedReturnDate,
    driverName: row.driverName || undefined,
    vehiclePlate: row.vehiclePlate || undefined,
    warehouseId: meta.warehouseId || 'WH-WIP',
    warehouseName: meta.warehouseName || 'انبار نیمه‌ساخته (WIP)',
    dispatchInventoryDocId: row.dispatchInventoryDocId || undefined,
    dispatchInventoryDocNumber: row.dispatchDocNumber || undefined,
    returns,
    totalGoodReturned,
    totalVendorScrap,
    totalReworkReturned,
    totalMissingQty,
    pendingQty,
    status: mapDbStatusToSubcontractStatus(row.status),
    createdBy: row.createdBy || 'مسئول برنامه‌ریزی / انبار',
    notes,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : new Date().toISOString(),
  };
}

/**
 * Persists a real PostgreSQL InventoryDocument (+ line + transaction) for subcontracting
 * dispatch or return receipt when a live/mock Prisma client is active.
 */
async function createRelationalInventoryVoucher(
  tx: any,
  params: {
    documentNumber: string;
    documentType: 'ISSUE_PRODUCTION' | 'RECEIPT_PRODUCTION' | 'SCRAP_WRITEOFF';
    partId?: string | null;
    partNumber: string;
    warehouseCodeOrId?: string;
    quantity: number;
    weightKg: number;
    referenceNumber: string;
    notes: string;
  },
): Promise<{ id: string; documentNumber: string } | null> {
  if (!tx?.inventoryDocument?.create || params.quantity <= 0) return null;

  const part =
    (params.partId && tx.part?.findUnique
      ? await tx.part.findUnique({ where: { id: params.partId }, select: { id: true, unitId: true } })
      : null) ||
    (tx.part?.findFirst
      ? await tx.part.findFirst({
          where: { OR: [{ partNumber: params.partNumber }, ...(params.partId ? [{ id: params.partId }] : [])] },
          select: { id: true, unitId: true },
        })
      : null);

  const warehouse = tx.warehouse?.findFirst
    ? await tx.warehouse.findFirst({
        where: params.warehouseCodeOrId
          ? { OR: [{ id: params.warehouseCodeOrId }, { code: params.warehouseCodeOrId }] }
          : undefined,
        select: { id: true },
      })
    : null;

  const fallbackWarehouse =
    warehouse ||
    (tx.warehouse?.findFirst ? await tx.warehouse.findFirst({ select: { id: true } }) : null);

  const creator = tx.user?.findFirst ? await tx.user.findFirst({ select: { id: true } }) : null;

  if (!part || !fallbackWarehouse || !creator) {
    return null;
  }

  const now = new Date();
  const doc = await tx.inventoryDocument.create({
    data: {
      documentNumber: params.documentNumber,
      documentType: params.documentType,
      documentDate: now,
      documentStatus: 'CONFIRMED',
      postingStatus: 'POSTED',
      warehouseId: fallbackWarehouse.id,
      referenceType: 'MANUFACTURING_ORDER',
      referenceNumber: params.referenceNumber,
      createdByUserId: creator.id,
      postedByUserId: creator.id,
      postedAt: now,
      notes: params.notes,
      lines: {
        create: [
          {
            lineNumber: 1,
            partId: part.id,
            quantity: params.quantity,
            unitId: part.unitId,
            weightKg: params.weightKg,
            notes: params.notes,
          },
        ],
      },
    },
    select: { id: true, documentNumber: true },
  });

  if (tx.inventoryTransaction?.create) {
    const isInbound = params.documentType === 'RECEIPT_PRODUCTION';
    await tx.inventoryTransaction.create({
      data: {
        transactionDate: now,
        documentId: doc.id,
        transactionType: isInbound ? 'INBOUND' : 'OUTBOUND',
        partId: part.id,
        warehouseId: fallbackWarehouse.id,
        quantityDelta: isInbound ? params.quantity : -params.quantity,
        weightDeltaKg: isInbound ? params.weightKg : -params.weightKg,
        unitId: part.unitId,
        createdByUserId: creator.id,
        notes: params.notes,
      },
    });
  }

  return doc;
}

/* ---------------- SUBCONTRACTING OPERATIONS ---------------- */

export async function listSubcontractOrders(filter?: { status?: string; vendor?: string }) {
  const prisma = getDbClient();
  let source: SubcontractOrderRecord[];

  if (prisma?.subcontractOrder) {
    const dbRows = await prisma.subcontractOrder.findMany({
      include: { returns: { orderBy: { createdAt: 'desc' } } },
      orderBy: { createdAt: 'desc' },
    });
    source = dbRows.map(mapDbSubcontractRow);
  } else {
    source = [...memoryFallback.subcontracts];
  }

  const nowMs = Date.now();
  const rows = source
    .filter(item => {
      if (filter?.status && filter.status !== 'ALL' && item.status !== filter.status) return false;
      if (filter?.vendor && !item.vendorName.toLowerCase().includes(filter.vendor.toLowerCase())) return false;
      return true;
    })
    .map(item => {
      const dueMs = item.expectedReturnDate ? new Date(item.expectedReturnDate).getTime() : NaN;
      const isOverdue = item.pendingQty > 0 && Number.isFinite(dueMs) && dueMs < nowMs - 86_400_000;
      const overdueDays = isOverdue ? Math.max(1, Math.floor((nowMs - dueMs) / 86_400_000)) : 0;
      return { ...item, isOverdue, overdueDays };
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const summary = {
    totalDispatches: rows.length,
    openOrders: rows.filter(r => r.pendingQty > 0).length,
    overdueOrders: rows.filter(r => r.isOverdue).length,
    totalSentQty: rows.reduce((s, r) => s + r.sentQty, 0),
    totalPendingAtVendorsQty: rows.reduce((s, r) => s + r.pendingQty, 0),
    totalDiscrepancyQty: rows.reduce((s, r) => s + r.totalVendorScrap + r.totalMissingQty, 0),
  };

  return { summary, orders: rows };
}

export async function createSubcontractOrder(input: {
  vendorName: string;
  vendorPhone?: string;
  processType: SubcontractProcessType;
  partId: string;
  partCode: string;
  partName: string;
  moId?: string | null;
  moNumber?: string | null;
  sentQty: number;
  sentWeightKg?: number;
  unitPriceRial?: number;
  palletCount?: number;
  dispatchDate?: string;
  expectedReturnDate: string;
  driverName?: string;
  vehiclePlate?: string;
  warehouseId?: string;
  warehouseName?: string;
  dispatchInventoryDocNumber?: string;
  createdBy?: string;
  notes?: string;
}): Promise<SubcontractOrderRecord> {
  const now = new Date().toISOString();
  const sentQty = Math.max(1, Math.round(Number(input.sentQty) || 0));
  const sentWeightKg = input.sentWeightKg != null && input.sentWeightKg > 0 ? Number(input.sentWeightKg) : 0;
  const dispatchNumber = `SUB-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 4).toUpperCase()}`;

  const prisma = getDbClient();
  if (prisma?.subcontractOrder) {
    const runTx = async (tx: any) => {
      const partMatch = tx.part?.findFirst
        ? await tx.part.findFirst({
            where: { OR: [{ id: input.partId || '' }, { partNumber: input.partCode || '' }] },
            select: { id: true },
          })
        : null;
      const moMatch =
        input.moId || input.moNumber
          ? await tx.manufacturingOrder?.findFirst?.({
              where: {
                OR: [
                  ...(input.moId ? [{ id: input.moId }] : []),
                  ...(input.moNumber ? [{ moNumber: input.moNumber }] : []),
                ],
              },
              select: { id: true },
            })
          : null;

      const invDocNum =
        input.dispatchInventoryDocNumber ||
        `DOC-SUB-OUT-${Date.now().toString().slice(-6)}`;
      const voucher = await createRelationalInventoryVoucher(tx, {
        documentNumber: invDocNum,
        documentType: 'ISSUE_PRODUCTION',
        partId: partMatch?.id || input.partId,
        partNumber: input.partCode,
        warehouseCodeOrId: input.warehouseId || 'WH-WIP',
        quantity: sentQty,
        weightKg: sentWeightKg,
        referenceNumber: dispatchNumber,
        notes: `حواله خروج برون‌سپاری ${dispatchNumber} به پیمانکار ${input.vendorName.trim()} (${SUBCONTRACT_PROCESS_LABELS[input.processType] || input.processType})`,
      });

      const created = await tx.subcontractOrder.create({
        data: {
          dispatchNumber,
          subcontractorName: input.vendorName.trim(),
          subcontractorCode: input.vendorPhone?.trim() || null,
          serviceType: input.processType,
          partId: partMatch?.id || null,
          partNumber: input.partCode,
          partName: input.partName,
          manufacturingOrderId: moMatch?.id || null,
          moNumber: input.moNumber || null,
          sentQty,
          sentWeightKg,
          unitPriceToman:
            input.unitPriceRial != null && input.unitPriceRial > 0
              ? Number(input.unitPriceRial) / 10
              : null,
          sentDate: input.dispatchDate || now.slice(0, 10),
          expectedReturnDate: input.expectedReturnDate || now.slice(0, 10),
          status: 'SENT',
          driverName: input.driverName?.trim() || null,
          vehiclePlate: input.vehiclePlate?.trim() || null,
          dispatchInventoryDocId: voucher?.id || null,
          dispatchDocNumber: voucher?.documentNumber || input.dispatchInventoryDocNumber || null,
          notes: encodeMetaNotes(
            {
              vendorPhone: input.vendorPhone?.trim(),
              processType: input.processType,
              partId: input.partId,
              moId: input.moId || null,
              palletCount: Math.max(1, Math.round(Number(input.palletCount) || 1)),
              warehouseId: input.warehouseId || 'WH-WIP',
              warehouseName: input.warehouseName || 'انبار نیمه‌ساخته (WIP)',
            },
            input.notes,
          ),
          createdBy: input.createdBy?.trim() || 'مسئول برنامه‌ریزی / انبار',
        },
        include: { returns: true },
      });

      if (tx.auditLog?.create) {
        await tx.auditLog.create({
          data: {
            action: 'SUBCONTRACT_DISPATCH_CREATE',
            entityName: 'SubcontractOrder',
            entityId: created.id,
            newValue: {
              dispatchNumber: created.dispatchNumber,
              vendorName: input.vendorName.trim(),
              sentQty,
              dispatchDocNumber: created.dispatchDocNumber,
            },
          },
        });
      }

      return mapDbSubcontractRow(created);
    };

    return typeof prisma.$transaction === 'function' ? prisma.$transaction(runTx) : runTx(prisma);
  }

  const seq = memoryFallback.subcontractSeq++;
  const record: SubcontractOrderRecord = {
    id: `SUB-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
    dispatchNumber: `SUB-${seq}`,
    vendorName: input.vendorName.trim(),
    vendorPhone: input.vendorPhone?.trim() || undefined,
    processType: input.processType,
    processLabelFa: SUBCONTRACT_PROCESS_LABELS[input.processType] || input.processType,
    partId: input.partId,
    partCode: input.partCode,
    partName: input.partName,
    moId: input.moId || null,
    moNumber: input.moNumber || null,
    sentQty,
    sentWeightKg: sentWeightKg > 0 ? sentWeightKg : undefined,
    unitPriceRial: input.unitPriceRial != null && input.unitPriceRial > 0 ? Number(input.unitPriceRial) : undefined,
    palletCount: Math.max(1, Math.round(Number(input.palletCount) || 1)),
    dispatchDate: input.dispatchDate || now.slice(0, 10),
    expectedReturnDate: input.expectedReturnDate || now.slice(0, 10),
    driverName: input.driverName?.trim() || undefined,
    vehiclePlate: input.vehiclePlate?.trim() || undefined,
    warehouseId: input.warehouseId || 'WH-WIP',
    warehouseName: input.warehouseName || 'انبار نیمه‌ساخته (WIP)',
    dispatchInventoryDocNumber: input.dispatchInventoryDocNumber,
    returns: [],
    totalGoodReturned: 0,
    totalVendorScrap: 0,
    totalReworkReturned: 0,
    totalMissingQty: 0,
    pendingQty: sentQty,
    status: 'DISPATCHED',
    createdBy: input.createdBy?.trim() || 'مسئول برنامه‌ریزی / انبار',
    notes: input.notes?.trim() || undefined,
    createdAt: now,
    updatedAt: now,
  };
  memoryFallback.subcontracts.unshift(record);
  return record;
}

export async function recordSubcontractReturn(
  orderId: string,
  input: {
    receivedGoodQty: number;
    vendorScrapQty?: number;
    reworkQty?: number;
    missingQty?: number;
    receivedWeightKg?: number;
    driverOrWaybill?: string;
    inventoryDocNumber?: string;
    scrapDocNumber?: string;
    receivedBy?: string;
    notes?: string;
  },
): Promise<SubcontractOrderRecord> {
  const good = Math.max(0, Math.round(Number(input.receivedGoodQty) || 0));
  const scrap = Math.max(0, Math.round(Number(input.vendorScrapQty) || 0));
  const rework = Math.max(0, Math.round(Number(input.reworkQty) || 0));
  const missing = Math.max(0, Math.round(Number(input.missingQty) || 0));
  const accountedNow = good + scrap + rework + missing;
  if (accountedNow <= 0) {
    throw new Error('حداقل یکی از مقادیر سالم، ضایعات پیمانکار، دوباره‌کاری یا کسری باید بزرگ‌تر از صفر باشد.');
  }

  const now = new Date().toISOString();
  const prisma = getDbClient();

  if (prisma?.subcontractOrder) {
    const runTx = async (tx: any) => {
      const existing = await tx.subcontractOrder.findFirst({
        where: { OR: [{ id: orderId }, { dispatchNumber: orderId }] },
        include: { returns: { orderBy: { createdAt: 'desc' } } },
      });
      if (!existing) throw new Error('حواله برون‌سپاری مورد نظر یافت نشد.');

      const { meta } = decodeMetaNotes(existing.notes);
      const receiptNumber = `RET-${existing.dispatchNumber}-${(existing.returns?.length || 0) + 1}`;
      const recvWeight = input.receivedWeightKg != null && input.receivedWeightKg > 0 ? Number(input.receivedWeightKg) : 0;

      const goodVoucher =
        good > 0
          ? await createRelationalInventoryVoucher(tx, {
              documentNumber: input.inventoryDocNumber || `DOC-SUB-IN-${Date.now().toString().slice(-6)}`,
              documentType: 'RECEIPT_PRODUCTION',
              partId: existing.partId,
              partNumber: existing.partNumber,
              warehouseCodeOrId: meta.warehouseId || 'WH-WIP',
              quantity: good,
              weightKg: recvWeight,
              referenceNumber: receiptNumber,
              notes: `رسید بازگشت سالم از پیمانکار (${existing.subcontractorName}) بابت ${existing.dispatchNumber}`,
            })
          : null;

      const scrapVoucher =
        scrap > 0
          ? await createRelationalInventoryVoucher(tx, {
              documentNumber: input.scrapDocNumber || `DOC-SUB-SCRAP-${Date.now().toString().slice(-6)}`,
              documentType: 'SCRAP_WRITEOFF',
              partId: existing.partId,
              partNumber: existing.partNumber,
              warehouseCodeOrId: meta.warehouseId || 'WH-WIP',
              quantity: scrap,
              weightKg: 0,
              referenceNumber: receiptNumber,
              notes: `ضایعات پیمانکاری بابت ${existing.dispatchNumber} (${existing.subcontractorName})`,
            })
          : null;

      await tx.subcontractReturnReceipt.create({
        data: {
          subcontractOrderId: existing.id,
          receiptNumber,
          receivedDate: now.slice(0, 10),
          goodQty: good,
          reworkQty: rework,
          scrapQty: scrap,
          receivedWeightKg: recvWeight,
          receiptInventoryDocId: goodVoucher?.id || null,
          receiptDocNumber: goodVoucher?.documentNumber || input.inventoryDocNumber || null,
          scrapInventoryDocId: scrapVoucher?.id || null,
          scrapDocNumber: scrapVoucher?.documentNumber || input.scrapDocNumber || null,
          qcInspector: input.receivedBy?.trim() || 'مسئول انبار / QC',
          notes: encodeMetaNotes(
            { missingQty: missing, driverOrWaybill: input.driverOrWaybill?.trim() },
            input.notes,
          ),
        },
      });

      const prevMissing = (existing.returns || []).reduce(
        (sum: number, r: any) => sum + Number(decodeMetaNotes(r.notes).meta.missingQty || 0),
        0,
      );
      const newGood = Number(existing.returnedGoodQty || 0) + good;
      const newRework = Number(existing.returnedReworkQty || 0) + rework;
      const newScrap = Number(existing.returnedScrapQty || 0) + scrap;
      const newMissing = prevMissing + missing;
      const sentQty = Number(existing.sentQty || 0);
      const pendingQty = Math.max(0, sentQty - (newGood + newRework + newScrap + newMissing));
      const newStatus =
        pendingQty === 0
          ? newScrap > 0 || newMissing > 0
            ? 'DISCREPANCY'
            : 'COMPLETED'
          : 'PARTIALLY_RETURNED';

      const updated = await tx.subcontractOrder.update({
        where: { id: existing.id },
        data: {
          returnedGoodQty: newGood,
          returnedReworkQty: newRework,
          returnedScrapQty: newScrap,
          status: newStatus,
        },
        include: { returns: { orderBy: { createdAt: 'desc' } } },
      });

      if (tx.auditLog?.create) {
        await tx.auditLog.create({
          data: {
            action: 'SUBCONTRACT_RETURN_RECEIPT',
            entityName: 'SubcontractOrder',
            entityId: existing.id,
            newValue: {
              receiptNumber,
              good,
              scrap,
              rework,
              missing,
              status: newStatus,
              receiptDocNumber: goodVoucher?.documentNumber || input.inventoryDocNumber || null,
            },
          },
        });
      }

      return mapDbSubcontractRow(updated);
    };

    return typeof prisma.$transaction === 'function' ? prisma.$transaction(runTx) : runTx(prisma);
  }

  const order = memoryFallback.subcontracts.find(o => o.id === orderId || o.dispatchNumber === orderId);
  if (!order) throw new Error('حواله برون‌سپاری مورد نظر یافت نشد.');

  const receipt: SubcontractReturnReceipt = {
    id: `SUBR-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    receiptNumber: `RET-${order.dispatchNumber}-${order.returns.length + 1}`,
    receivedDate: now.slice(0, 10),
    receivedGoodQty: good,
    vendorScrapQty: scrap,
    reworkQty: rework,
    missingQty: missing,
    receivedWeightKg: input.receivedWeightKg != null && input.receivedWeightKg > 0 ? Number(input.receivedWeightKg) : undefined,
    driverOrWaybill: input.driverOrWaybill?.trim() || undefined,
    inventoryDocNumber: input.inventoryDocNumber,
    scrapDocNumber: input.scrapDocNumber,
    receivedBy: input.receivedBy?.trim() || 'مسئول انبار / QC',
    notes: input.notes?.trim() || undefined,
  };

  order.returns.unshift(receipt);
  order.totalGoodReturned += good;
  order.totalVendorScrap += scrap;
  order.totalReworkReturned += rework;
  order.totalMissingQty += missing;

  const totalAccounted =
    order.totalGoodReturned + order.totalVendorScrap + order.totalReworkReturned + order.totalMissingQty;
  order.pendingQty = Math.max(0, order.sentQty - totalAccounted);

  if (order.pendingQty === 0) {
    order.status = order.totalVendorScrap > 0 || order.totalMissingQty > 0 ? 'DISCREPANCY' : 'COMPLETED';
  } else {
    order.status = 'PARTIAL_RETURN';
  }
  order.updatedAt = now;
  return order;
}

/* ---------------- QUALITY NCR & QUARANTINE (SINGLE SOURCE OF TRUTH: QualityNonconformance) ---------------- */

const DISPOSITION_LABELS: Record<Exclude<NcrDispositionAction, 'PENDING'>, string> = {
  REWORK: 'ارسال به دوباره‌کاری (Rework)',
  RELEASE_TO_STOCK: 'آزادسازی به انبار سالم (کد ۳۲۱)',
  SCRAP: 'اسقاط قطعی و کسر از موجودی (کد ۵۵۱)',
  RETURN_TO_VENDOR: 'مرجوع به پیمانکار / تامین‌کننده',
};

function mapFactorySourceToOfficial(src: NcrSourceType): NonconformanceSourceType {
  if (src === 'INCOMING_COIL') return 'INCOMING_MATERIAL';
  if (src === 'FINAL_QC') return 'FINAL_PRODUCT';
  if (src === 'SUBCONTRACTOR') return 'INCOMING_MATERIAL';
  return 'IN_PROCESS';
}

function mapOfficialSourceToFactory(src: string): NcrSourceType {
  if (src === 'INCOMING_MATERIAL') return 'INCOMING_COIL';
  if (src === 'FINAL_PRODUCT' || src === 'CUSTOMER_COMPLAINT') return 'FINAL_QC';
  return 'PRODUCTION_LINE';
}

function mapFactoryDispositionToOfficial(action: Exclude<NcrDispositionAction, 'PENDING'>): OfficialNcrDispositionAction {
  if (action === 'RELEASE_TO_STOCK') return 'USE_AS_IS';
  if (action === 'RETURN_TO_VENDOR') return 'RETURN_TO_SUPPLIER';
  if (action === 'SCRAP') return 'SCRAP';
  return 'REWORK';
}

function mapOfficialNcrToFactoryRecord(rec: NonconformanceRecord): QualityNcrRecord {
  const affectedQty = Number(rec.affectedQty || 0);
  const reworkedQty = Number(rec.reworkedGoodQty || 0);
  const scrappedQty = Number(rec.scrappedQty || 0);
  const releasedGoodQty = Number(rec.returnedToProductionQty || 0);
  const returnedVendorQty = Number(rec.returnedToSupplierQty || 0);
  const disposedTotal = reworkedQty + scrappedQty + releasedGoodQty + returnedVendorQty;
  const remainingQuarantineQty =
    rec.status === 'CLOSED'
      ? 0
      : Math.max(0, affectedQty - disposedTotal);

  const mappedStatus: 'OPEN' | 'IN_REWORK' | 'CLOSED' =
    rec.status === 'CLOSED'
      ? 'CLOSED'
      : rec.status === 'IN_REWORK'
        ? 'IN_REWORK'
        : 'OPEN';

  const dispositions: NcrDispositionEvent[] = [];
  if (rec.disposition && rec.disposition !== 'PENDING' && rec.dispositionedAt) {
    const mappedAction: Exclude<NcrDispositionAction, 'PENDING'> =
      rec.disposition === 'USE_AS_IS'
        ? 'RELEASE_TO_STOCK'
        : rec.disposition === 'RETURN_TO_SUPPLIER'
          ? 'RETURN_TO_VENDOR'
          : rec.disposition === 'SCRAP'
            ? 'SCRAP'
            : 'REWORK';
    dispositions.push({
      id: `DISP-${rec.id}`,
      action: mappedAction,
      actionLabelFa: DISPOSITION_LABELS[mappedAction] || mappedAction,
      quantity: Math.max(1, disposedTotal || affectedQty),
      decidedBy: rec.dispositionedByName || 'کمیته کیفیت (MRB / QC)',
      decidedAt: rec.dispositionedAt,
      rootCause: rec.rootCause,
      correctiveAction: rec.correctiveAction,
      inventoryDocNumber: rec.dispositionDocNumber,
      notes: rec.dispositionNotes,
    });
  }

  return {
    id: rec.id,
    ncrNumber: rec.ncrNumber,
    sourceType: mapOfficialSourceToFactory(rec.sourceType),
    severity: (rec.severity || 'MAJOR') as NcrSeverity,
    defectCode: rec.defectCode || rec.category || 'OTHER',
    defectLabelFa: rec.defectLabelFa || rec.title || rec.description,
    partId: rec.partId,
    partCode: rec.partCode,
    partName: rec.partName,
    moId: rec.manufacturingOrderId || null,
    moNumber: rec.moNumber || null,
    subcontractId: null,
    subcontractNumber: rec.supplierName || null,
    coilPackSerial: rec.coilPackNumber || rec.lotNumber || null,
    quarantinedQty: affectedQty,
    remainingQuarantineQty,
    reworkedQty,
    releasedGoodQty,
    scrappedQty,
    returnedVendorQty,
    quarantineLocation: rec.locationCode || rec.warehouseName || 'انبار قرنطینه کیفی (QC-HOLD)',
    quarantineInventoryDocNumber: rec.containmentQmDocNumber,
    status: mappedStatus,
    reportedBy: rec.createdByName || 'مسئول کنترل کیفیت (QC)',
    reportedAt: rec.createdAt,
    rootCause: rec.rootCause,
    correctiveAction: rec.correctiveAction,
    notes: rec.description,
    dispositions,
    updatedAt: rec.updatedAt,
  };
}

export async function listQualityNcrs(filter?: { status?: string; severity?: string }) {
  const prisma = getDbClient();
  let rows: QualityNcrRecord[] = [];

  if (testPrismaOverride?.qualityNonconformance) {
    const dbRows = await testPrismaOverride.qualityNonconformance.findMany({
      include: { part: true, warehouse: true, manufacturingOrder: true },
      orderBy: { createdAt: 'desc' },
    });
    rows = dbRows.map((r: any) =>
      mapOfficialNcrToFactoryRecord({
        id: r.id,
        ncrNumber: r.ncrNumber,
        title: r.title,
        sourceType: r.sourceType,
        severity: r.severity,
        category: r.category,
        defectCode: r.defectCode || undefined,
        defectLabelFa: r.defectLabelFa || undefined,
        status: r.status,
        disposition: r.disposition,
        partId: r.partId,
        partCode: r.part?.partNumber || '',
        partName: r.part?.name || '',
        warehouseId: r.warehouseId || 'WH-QC',
        warehouseName: r.warehouse?.name || 'انبار قرنطینه کیفی (QC-HOLD)',
        locationCode: r.locationCode || undefined,
        manufacturingOrderId: r.manufacturingOrderId || undefined,
        moNumber: r.moNumber || r.manufacturingOrder?.moNumber || undefined,
        coilPackNumber: r.coilPackNumber || undefined,
        affectedQty: Number(r.affectedQty || 0),
        containedQty: Number(r.containedQty || 0),
        reworkedGoodQty: Number(r.reworkedGoodQty || 0),
        scrappedQty: Number(r.scrappedQty || 0),
        returnedToProductionQty: Number(r.returnedToProductionQty || 0),
        returnedToSupplierQty: Number(r.returnedToSupplierQty || 0),
        unit: (r.unit || 'PCS') as any,
        weightKg: Number(r.weightKg || 0),
        description: r.description,
        rootCause: r.rootCause || undefined,
        correctiveAction: r.correctiveAction || undefined,
        containmentQmDocNumber: r.containmentQmDocNumber || undefined,
        dispositionDocNumber: r.dispositionDocNumber || undefined,
        dispositionedByName: r.dispositionedByName || undefined,
        dispositionedAt: r.dispositionedAt ? new Date(r.dispositionedAt).toISOString() : undefined,
        createdByUid: r.createdByUserId || 'system',
        createdByName: r.createdByName || 'QC',
        createdAt: r.createdAt ? new Date(r.createdAt).toISOString() : new Date().toISOString(),
        updatedAt: r.updatedAt ? new Date(r.updatedAt).toISOString() : new Date().toISOString(),
      }),
    );
  } else {
    const official = await listNonconformancesAsync({
      severity: filter?.severity && filter.severity !== 'ALL' ? filter.severity : undefined,
    });
    rows = official.map(mapOfficialNcrToFactoryRecord);
  }

  const filtered = rows
    .filter(item => {
      if (filter?.status && filter.status !== 'ALL' && item.status !== filter.status) return false;
      if (filter?.severity && filter.severity !== 'ALL' && item.severity !== filter.severity) return false;
      return true;
    })
    .sort((a, b) => new Date(b.reportedAt).getTime() - new Date(a.reportedAt).getTime());

  // Unused prisma lint guard when testPrismaOverride is null
  void prisma;

  return {
    summary: {
      totalNcrs: filtered.length,
      openCount: filtered.filter(r => r.status !== 'CLOSED').length,
      criticalOpenCount: filtered.filter(r => r.status !== 'CLOSED' && r.severity === 'CRITICAL').length,
      totalQuarantinedQty: filtered.reduce((s, r) => s + r.remainingQuarantineQty, 0),
      totalScrappedQty: filtered.reduce((s, r) => s + r.scrappedQty, 0),
      totalReleasedQty: filtered.reduce((s, r) => s + r.releasedGoodQty, 0),
    },
    ncrs: filtered,
  };
}

export async function createQualityNcr(
  input: {
    sourceType: NcrSourceType;
    severity: NcrSeverity;
    defectCode: string;
    partId: string;
    partCode: string;
    partName: string;
    moId?: string | null;
    moNumber?: string | null;
    subcontractId?: string | null;
    subcontractNumber?: string | null;
    coilPackSerial?: string | null;
    quarantinedQty: number;
    quarantineLocation?: string;
    quarantineInventoryDocNumber?: string;
    reportedBy?: string;
    rootCause?: string;
    notes?: string;
  },
  bridge?: QualityInventoryBridge,
): Promise<QualityNcrRecord> {
  const qty = Math.max(1, Math.round(Number(input.quarantinedQty) || 0));
  const defectObj = NCR_DEFECT_CATEGORIES.find(d => d.code === input.defectCode);
  const defectLabel = defectObj?.labelFa || input.defectCode || 'عدم انطباق کیفی';
  const description = input.notes?.trim() || `${defectLabel} — ${input.partName}`;

  if (testPrismaOverride?.qualityNonconformance) {
    const created = await testPrismaOverride.qualityNonconformance.create({
      data: {
        ncrNumber: `NCR-${Date.now().toString().slice(-6)}`,
        title: defectLabel,
        sourceType: mapFactorySourceToOfficial(input.sourceType),
        severity: input.severity,
        category: 'DIMENSIONAL',
        defectCode: input.defectCode,
        defectLabelFa: defectLabel,
        status: 'CONTAINED',
        disposition: 'PENDING',
        partId: input.partId,
        moNumber: input.moNumber || null,
        coilPackNumber: input.coilPackSerial || null,
        affectedQty: qty,
        containedQty: qty,
        locationCode: input.quarantineLocation?.trim() || 'QC-HOLD',
        containmentQmDocNumber: input.quarantineInventoryDocNumber || null,
        description,
        rootCause: input.rootCause?.trim() || null,
        createdByName: input.reportedBy?.trim() || 'مسئول کنترل کیفیت (QC)',
      },
    });
    return mapOfficialNcrToFactoryRecord({
      id: created.id,
      ncrNumber: created.ncrNumber,
      title: created.title,
      sourceType: created.sourceType,
      severity: created.severity,
      category: created.category,
      defectCode: created.defectCode,
      defectLabelFa: created.defectLabelFa,
      status: created.status,
      disposition: created.disposition,
      partId: input.partId,
      partCode: input.partCode,
      partName: input.partName,
      warehouseId: 'WH-QC',
      warehouseName: input.quarantineLocation || 'انبار قرنطینه کیفی (QC-HOLD)',
      locationCode: created.locationCode,
      manufacturingOrderId: input.moId || undefined,
      moNumber: input.moNumber || undefined,
      coilPackNumber: input.coilPackSerial || undefined,
      affectedQty: qty,
      containedQty: qty,
      reworkedGoodQty: 0,
      scrappedQty: 0,
      returnedToProductionQty: 0,
      returnedToSupplierQty: 0,
      unit: 'PCS',
      weightKg: 0,
      description,
      rootCause: input.rootCause,
      containmentQmDocNumber: input.quarantineInventoryDocNumber,
      createdByUid: 'factory-ops',
      createdByName: input.reportedBy || 'مسئول کنترل کیفیت (QC)',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  if (!bridge) {
    throw new Error('اتصال سرویس کیفیت (QualityInventoryBridge) برای ثبت رسمی عدم انطباق الزامی است.');
  }

  const res = await createNonconformanceRecord(
    {
      title: defectLabel,
      sourceType: mapFactorySourceToOfficial(input.sourceType),
      severity: input.severity,
      defectCode: input.defectCode,
      partId: input.partId,
      partCode: input.partCode,
      locationCode: input.quarantineLocation?.trim() || 'QC-HOLD',
      lotNumber: input.coilPackSerial || undefined,
      manufacturingOrderId: input.moId || undefined,
      moNumber: input.moNumber || undefined,
      supplierName: input.subcontractNumber || undefined,
      affectedQty: qty,
      description,
      rootCause: input.rootCause?.trim() || undefined,
      containImmediately: false,
      user: {
        uid: 'factory-ops',
        displayName: input.reportedBy?.trim() || 'مسئول کنترل کیفیت (QC)',
      },
    },
    bridge,
  );

  if (!res.ok || !res.ncr) {
    throw new Error(res.error || 'ثبت گزارش عدم انطباق در سرویس مرکزی کیفیت ناموفق بود.');
  }
  return mapOfficialNcrToFactoryRecord(res.ncr);
}

export async function applyNcrDisposition(
  ncrId: string,
  input: {
    action: Exclude<NcrDispositionAction, 'PENDING'>;
    quantity: number;
    decidedBy?: string;
    rootCause?: string;
    correctiveAction?: string;
    inventoryDocNumber?: string;
    notes?: string;
  },
  bridge?: QualityInventoryBridge,
): Promise<QualityNcrRecord> {
  const qty = Math.max(1, Math.round(Number(input.quantity) || 0));

  if (testPrismaOverride?.qualityNonconformance) {
    const existing = await testPrismaOverride.qualityNonconformance.findFirst({
      where: { OR: [{ id: ncrId }, { ncrNumber: ncrId }] },
    });
    if (!existing) throw new Error('گزارش عدم انطباق (NCR) یافت نشد.');

    const updated = await testPrismaOverride.qualityNonconformance.update({
      where: { id: existing.id },
      data: {
        disposition: mapFactoryDispositionToOfficial(input.action),
        status: input.action === 'REWORK' ? 'IN_REWORK' : 'CLOSED',
        reworkedGoodQty: input.action === 'REWORK' ? Number(existing.reworkedGoodQty || 0) + qty : existing.reworkedGoodQty,
        returnedToProductionQty:
          input.action === 'RELEASE_TO_STOCK'
            ? Number(existing.returnedToProductionQty || 0) + qty
            : existing.returnedToProductionQty,
        scrappedQty: input.action === 'SCRAP' ? Number(existing.scrappedQty || 0) + qty : existing.scrappedQty,
        returnedToSupplierQty:
          input.action === 'RETURN_TO_VENDOR'
            ? Number(existing.returnedToSupplierQty || 0) + qty
            : existing.returnedToSupplierQty,
        rootCause: input.rootCause?.trim() || existing.rootCause,
        correctiveAction: input.correctiveAction?.trim() || existing.correctiveAction,
        dispositionDocNumber: input.inventoryDocNumber || existing.dispositionDocNumber,
        dispositionedByName: input.decidedBy?.trim() || 'کمیته کیفیت (MRB / QC)',
        dispositionedAt: new Date(),
      },
    });
    return mapOfficialNcrToFactoryRecord({
      id: updated.id,
      ncrNumber: updated.ncrNumber,
      title: updated.title,
      sourceType: updated.sourceType,
      severity: updated.severity,
      category: updated.category,
      defectCode: updated.defectCode,
      defectLabelFa: updated.defectLabelFa,
      status: updated.status,
      disposition: updated.disposition,
      partId: updated.partId,
      partCode: updated.part?.partNumber || '',
      partName: updated.part?.name || '',
      warehouseId: 'WH-QC',
      warehouseName: 'انبار قرنطینه کیفی (QC-HOLD)',
      affectedQty: Number(updated.affectedQty || 0),
      containedQty: Number(updated.containedQty || 0),
      reworkedGoodQty: Number(updated.reworkedGoodQty || 0),
      scrappedQty: Number(updated.scrappedQty || 0),
      returnedToProductionQty: Number(updated.returnedToProductionQty || 0),
      returnedToSupplierQty: Number(updated.returnedToSupplierQty || 0),
      unit: 'PCS',
      weightKg: 0,
      description: updated.description || '',
      rootCause: updated.rootCause,
      correctiveAction: updated.correctiveAction,
      dispositionDocNumber: updated.dispositionDocNumber,
      dispositionedByName: updated.dispositionedByName,
      dispositionedAt: new Date().toISOString(),
      createdByUid: 'factory-ops',
      createdByName: updated.createdByName || 'QC',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  if (!bridge) {
    throw new Error('اتصال سرویس کیفیت (QualityInventoryBridge) برای تعیین‌تکلیف رسمی عدم انطباق الزامی است.');
  }

  const res = await dispositionNonconformance(
    ncrId,
    {
      disposition: mapFactoryDispositionToOfficial(input.action),
      rootCause: input.rootCause,
      correctiveAction: input.correctiveAction,
      dispositionNotes: input.notes,
      user: {
        uid: 'factory-ops',
        displayName: input.decidedBy?.trim() || 'کمیته کیفیت (MRB / QC)',
      },
    },
    bridge,
  );

  if (!res.ok || !res.ncr) {
    throw new Error(res.error || 'تعیین‌تکلیف عدم انطباق در سرویس مرکزی کیفیت ناموفق بود.');
  }
  return mapOfficialNcrToFactoryRecord(res.ncr);
}

/* ---------------- USABLE OFFCUTS & STRIP REMNANTS ---------------- */

function mapDbOffcutRow(row: any): UsableOffcutRecord {
  const { meta, notes } = decodeMetaNotes(row.notes);
  const weightKg = Number(row.weightKg || 0);
  const remainingWeightKg =
    meta.remainingWeightKg != null ? Number(meta.remainingWeightKg) : row.status === 'CONSUMED' || row.status === 'SCRAPPED' ? 0 : weightKg;

  return {
    id: row.id,
    offcutCode: row.offcutCode,
    sourceCoilSerial: row.sourceCoilPackNumber || null,
    sourceCuttingNumber: row.sourceCuttingProgramNumber || null,
    rawMaterialCode: meta.rawMaterialCode || null,
    materialGrade: row.materialGrade,
    thicknessMm: Number(row.thicknessMm || 0),
    widthMm: Number(row.widthMm || 0),
    lengthMm: Number(row.lengthMm || 0),
    pieceCount: Number(row.sheetCount || 1),
    weightKg,
    remainingWeightKg,
    storageLocation: row.rackLocation || row.warehouseCode || 'قفسه نوارهای مازاد سالن برش',
    status: (row.status || 'AVAILABLE') as OffcutStatus,
    reservedForMoNumber: row.reservedForMoNumber || null,
    consumedByMoNumber: row.consumedByMoNumber || null,
    consumedPartName: meta.consumedPartName || null,
    inventoryDocNumber: row.inventoryDocNumber || null,
    createdBy: row.createdBy || 'اپراتور برشکاری / انبار',
    notes,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString(),
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : new Date().toISOString(),
  };
}

export async function listUsableOffcuts(
  partsStoreRef: any[],
  filter?: { status?: string; grade?: string },
) {
  const prisma = getDbClient();
  let source: UsableOffcutRecord[];

  if (prisma?.usableOffcut) {
    const dbRows = await prisma.usableOffcut.findMany({
      orderBy: { createdAt: 'desc' },
    });
    source = dbRows.map(mapDbOffcutRow);
  } else {
    source = [...memoryFallback.offcuts];
  }

  const rows = source
    .filter(o => {
      if (filter?.status && filter.status !== 'ALL' && o.status !== filter.status) return false;
      if (filter?.grade && !o.materialGrade.toLowerCase().includes(filter.grade.toLowerCase())) return false;
      return true;
    })
    .map(o => {
      const compatibleParts = (partsStoreRef || [])
        .filter((p: any) => {
          const pThick = Number(p.thicknessMm || p.sheetThicknessMm || 0);
          if (pThick <= 0) return false;
          const thickOk = Math.abs(pThick - o.thicknessMm) <= 0.12;
          const pGrade = String(p.materialGrade || p.sheetGrade || '').toUpperCase();
          const gradeOk =
            !pGrade ||
            !o.materialGrade ||
            pGrade.includes(o.materialGrade.toUpperCase()) ||
            o.materialGrade.toUpperCase().includes(pGrade);
          return thickOk && gradeOk;
        })
        .slice(0, 4)
        .map((p: any) => ({
          id: p.id,
          code: p.code || p.partNumber || '',
          name: p.name || '',
        }));
      return { ...o, compatibleParts };
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const availableRows = rows.filter(r => r.status === 'AVAILABLE' || r.status === 'RESERVED');
  return {
    summary: {
      totalItems: rows.length,
      availableCount: availableRows.length,
      availableWeightKg: Math.round(availableRows.reduce((s, r) => s + r.remainingWeightKg, 0)),
      consumedWeightKg: Math.round(
        rows.filter(r => r.status === 'CONSUMED').reduce((s, r) => s + r.weightKg, 0),
      ),
    },
    offcuts: rows,
  };
}

export async function createUsableOffcut(input: {
  sourceCoilSerial?: string | null;
  sourceCuttingNumber?: string | null;
  rawMaterialCode?: string | null;
  materialGrade: string;
  thicknessMm: number;
  widthMm: number;
  lengthMm: number;
  pieceCount?: number;
  weightKg: number;
  storageLocation?: string;
  inventoryDocNumber?: string | null;
  createdBy?: string;
  notes?: string;
}): Promise<UsableOffcutRecord> {
  const now = new Date().toISOString();
  const weightKg = Math.max(0.5, Number(input.weightKg) || 0);
  const offcutCode = `REM-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 4).toUpperCase()}`;

  const prisma = getDbClient();
  if (prisma?.usableOffcut) {
    const created = await prisma.usableOffcut.create({
      data: {
        offcutCode,
        sourceCoilPackNumber: input.sourceCoilSerial?.trim() || null,
        sourceCuttingProgramNumber: input.sourceCuttingNumber?.trim() || null,
        materialGrade: input.materialGrade.trim() || 'DC01A',
        thicknessMm: Number(input.thicknessMm) || 1,
        widthMm: Number(input.widthMm) || 100,
        lengthMm: Number(input.lengthMm) || 1000,
        sheetCount: Math.max(1, Math.round(Number(input.pieceCount) || 1)),
        weightKg,
        warehouseCode: 'WH-OFFCUT',
        rackLocation: input.storageLocation?.trim() || 'قفسه نوارهای مازاد سالن برش',
        status: 'AVAILABLE',
        inventoryDocNumber: input.inventoryDocNumber || null,
        notes: encodeMetaNotes(
          { rawMaterialCode: input.rawMaterialCode?.trim() || null, remainingWeightKg: weightKg },
          input.notes,
        ),
        createdBy: input.createdBy?.trim() || 'اپراتور برشکاری / انبار',
      },
    });
    return mapDbOffcutRow(created);
  }

  const seq = memoryFallback.offcutSeq++;
  const rec: UsableOffcutRecord = {
    id: `OFF-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    offcutCode: `REM-${seq}`,
    sourceCoilSerial: input.sourceCoilSerial?.trim() || null,
    sourceCuttingNumber: input.sourceCuttingNumber?.trim() || null,
    rawMaterialCode: input.rawMaterialCode?.trim() || null,
    materialGrade: input.materialGrade.trim() || 'DC01A',
    thicknessMm: Number(input.thicknessMm) || 1,
    widthMm: Number(input.widthMm) || 100,
    lengthMm: Number(input.lengthMm) || 1000,
    pieceCount: Math.max(1, Math.round(Number(input.pieceCount) || 1)),
    weightKg,
    remainingWeightKg: weightKg,
    storageLocation: input.storageLocation?.trim() || 'قفسه نوارهای مازاد سالن برش',
    status: 'AVAILABLE',
    inventoryDocNumber: input.inventoryDocNumber || null,
    createdBy: input.createdBy?.trim() || 'اپراتور برشکاری / انبار',
    notes: input.notes?.trim() || undefined,
    createdAt: now,
    updatedAt: now,
  };
  memoryFallback.offcuts.unshift(rec);
  return rec;
}

export async function consumeOrUpdateOffcut(
  offcutId: string,
  input: {
    action: 'RESERVE' | 'CONSUME' | 'SCRAP' | 'RELEASE';
    moNumber?: string;
    partName?: string;
    consumeWeightKg?: number;
    inventoryDocNumber?: string;
    notes?: string;
  },
): Promise<UsableOffcutRecord> {
  const prisma = getDbClient();
  if (prisma?.usableOffcut) {
    const existing = await prisma.usableOffcut.findFirst({
      where: { OR: [{ id: offcutId }, { offcutCode: offcutId }] },
    });
    if (!existing) throw new Error('تکه‌ورق / نوار مازاد یافت نشد.');

    const mapped = mapDbOffcutRow(existing);
    const { meta, notes: prevNotes } = decodeMetaNotes(existing.notes);
    let nextStatus = mapped.status;
    let nextRemaining = mapped.remainingWeightKg;
    let reservedFor = mapped.reservedForMoNumber;
    let consumedBy = mapped.consumedByMoNumber;
    let consumedPartName = mapped.consumedPartName;
    let consumedAt = existing.consumedAt;

    if (input.action === 'RESERVE') {
      nextStatus = 'RESERVED';
      reservedFor = input.moNumber?.trim() || null;
    } else if (input.action === 'RELEASE') {
      nextStatus = 'AVAILABLE';
      reservedFor = null;
    } else if (input.action === 'SCRAP') {
      nextStatus = 'SCRAPPED';
      nextRemaining = 0;
    } else if (input.action === 'CONSUME') {
      const usedKg =
        input.consumeWeightKg != null && input.consumeWeightKg > 0
          ? Math.min(nextRemaining, Number(input.consumeWeightKg))
          : nextRemaining;
      nextRemaining = Math.max(0, Number((nextRemaining - usedKg).toFixed(2)));
      consumedBy = input.moNumber?.trim() || consumedBy || null;
      consumedPartName = input.partName?.trim() || consumedPartName || null;
      consumedAt = new Date();
      nextStatus = nextRemaining <= 0.1 ? 'CONSUMED' : 'AVAILABLE';
    }

    const updated = await prisma.usableOffcut.update({
      where: { id: existing.id },
      data: {
        status: nextStatus,
        reservedForMoNumber: reservedFor,
        consumedByMoNumber: consumedBy,
        consumedAt,
        inventoryDocNumber: input.inventoryDocNumber || existing.inventoryDocNumber,
        notes: encodeMetaNotes(
          { ...meta, remainingWeightKg: nextRemaining, consumedPartName },
          input.notes?.trim() || prevNotes,
        ),
      },
    });
    return mapDbOffcutRow(updated);
  }

  const rec = memoryFallback.offcuts.find(o => o.id === offcutId || o.offcutCode === offcutId);
  if (!rec) throw new Error('تکه‌ورق / نوار مازاد یافت نشد.');

  const now = new Date().toISOString();
  if (input.action === 'RESERVE') {
    rec.status = 'RESERVED';
    rec.reservedForMoNumber = input.moNumber?.trim() || null;
  } else if (input.action === 'RELEASE') {
    rec.status = 'AVAILABLE';
    rec.reservedForMoNumber = null;
  } else if (input.action === 'SCRAP') {
    rec.status = 'SCRAPPED';
    rec.remainingWeightKg = 0;
  } else if (input.action === 'CONSUME') {
    const usedKg =
      input.consumeWeightKg != null && input.consumeWeightKg > 0
        ? Math.min(rec.remainingWeightKg, Number(input.consumeWeightKg))
        : rec.remainingWeightKg;
    rec.remainingWeightKg = Math.max(0, Number((rec.remainingWeightKg - usedKg).toFixed(2)));
    rec.consumedByMoNumber = input.moNumber?.trim() || rec.consumedByMoNumber || null;
    rec.consumedPartName = input.partName?.trim() || rec.consumedPartName || null;
    if (input.inventoryDocNumber) rec.inventoryDocNumber = input.inventoryDocNumber;
    rec.status = rec.remainingWeightKg <= 0.1 ? 'CONSUMED' : 'AVAILABLE';
  }
  if (input.notes?.trim()) rec.notes = input.notes.trim();
  rec.updatedAt = now;
  return rec;
}

/* ---------------- MORNING BRIEF & SHIFT HANDOVER LOGBOOK ---------------- */

function mapDbHandoverRow(row: any): ShiftHandoverEntry {
  const issues =
    row.pendingIssuesJson && typeof row.pendingIssuesJson === 'object' && !Array.isArray(row.pendingIssuesJson)
      ? row.pendingIssuesJson
      : {};
  return {
    id: row.id,
    handoverDate: row.shiftDate,
    fromShift: issues.fromShift || row.shiftCode || 'شیفت شب',
    toShift: issues.toShift || 'شیفت صبح',
    outgoingSupervisor: row.supervisorName,
    incomingSupervisor: row.incomingSupervisorName || row.acknowledgedBy || null,
    acknowledgedAt: row.acknowledgedAt ? new Date(row.acknowledgedAt).toISOString() : null,
    priorityLevel: (issues.priorityLevel || 'NORMAL') as 'NORMAL' | 'HIGH' | 'CRITICAL',
    urgentMos: issues.urgentMos || undefined,
    machineAndDieNotes: row.machineNotes || undefined,
    qualityAndSubcontractNotes: row.dieNotes || undefined,
    generalNotes: row.summary,
    createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : new Date().toISOString(),
  };
}

export async function listShiftHandovers(): Promise<ShiftHandoverEntry[]> {
  const prisma = getDbClient();
  if (prisma?.shiftHandoverLog) {
    const rows = await prisma.shiftHandoverLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map(mapDbHandoverRow);
  }
  return [...memoryFallback.handovers].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

export async function createShiftHandover(input: {
  handoverDate?: string;
  fromShift: string;
  toShift: string;
  outgoingSupervisor: string;
  priorityLevel?: 'NORMAL' | 'HIGH' | 'CRITICAL';
  urgentMos?: string;
  machineAndDieNotes?: string;
  qualityAndSubcontractNotes?: string;
  generalNotes: string;
}): Promise<ShiftHandoverEntry> {
  const now = new Date().toISOString();
  const logNumber = `HND-${Date.now().toString().slice(-6)}-${Math.random().toString(36).slice(2, 4).toUpperCase()}`;

  const prisma = getDbClient();
  if (prisma?.shiftHandoverLog) {
    const created = await prisma.shiftHandoverLog.create({
      data: {
        logNumber,
        shiftDate: input.handoverDate || now.slice(0, 10),
        shiftCode: input.fromShift || 'MORNING',
        supervisorName: input.outgoingSupervisor.trim() || 'سرپرست شیفت',
        hallName: 'سالن تولید',
        summary: input.generalNotes.trim(),
        pendingIssuesJson: {
          fromShift: input.fromShift || 'شیفت شب',
          toShift: input.toShift || 'شیفت صبح',
          priorityLevel: input.priorityLevel || 'NORMAL',
          urgentMos: input.urgentMos?.trim() || undefined,
        },
        machineNotes: input.machineAndDieNotes?.trim() || null,
        dieNotes: input.qualityAndSubcontractNotes?.trim() || null,
      },
    });
    return mapDbHandoverRow(created);
  }

  const entry: ShiftHandoverEntry = {
    id: logNumber,
    handoverDate: input.handoverDate || now.slice(0, 10),
    fromShift: input.fromShift || 'شیفت شب',
    toShift: input.toShift || 'شیفت صبح',
    outgoingSupervisor: input.outgoingSupervisor.trim() || 'سرپرست شیفت',
    incomingSupervisor: null,
    acknowledgedAt: null,
    priorityLevel: input.priorityLevel || 'NORMAL',
    urgentMos: input.urgentMos?.trim() || undefined,
    machineAndDieNotes: input.machineAndDieNotes?.trim() || undefined,
    qualityAndSubcontractNotes: input.qualityAndSubcontractNotes?.trim() || undefined,
    generalNotes: input.generalNotes.trim(),
    createdAt: now,
  };
  memoryFallback.handovers.unshift(entry);
  if (memoryFallback.handovers.length > 200) memoryFallback.handovers.length = 200;
  return entry;
}

export async function acknowledgeShiftHandover(
  handoverId: string,
  incomingSupervisor: string,
): Promise<ShiftHandoverEntry> {
  const prisma = getDbClient();
  if (prisma?.shiftHandoverLog) {
    const existing = await prisma.shiftHandoverLog.findFirst({
      where: { OR: [{ id: handoverId }, { logNumber: handoverId }] },
    });
    if (!existing) throw new Error('رکورد تحویل شیفت یافت نشد.');
    const updated = await prisma.shiftHandoverLog.update({
      where: { id: existing.id },
      data: {
        incomingSupervisorName: incomingSupervisor.trim() || 'سرپرست تحویل‌گیرنده',
        acknowledgedBy: incomingSupervisor.trim() || 'سرپرست تحویل‌گیرنده',
        acknowledgedAt: new Date(),
      },
    });
    return mapDbHandoverRow(updated);
  }

  const entry = memoryFallback.handovers.find(h => h.id === handoverId);
  if (!entry) throw new Error('رکورد تحویل شیفت یافت نشد.');
  entry.incomingSupervisor = incomingSupervisor.trim() || 'سرپرست تحویل‌گیرنده';
  entry.acknowledgedAt = new Date().toISOString();
  return entry;
}

export async function buildExecutiveMorningBrief(params: {
  diesStoreRef: any[];
  partsStoreRef: any[];
  manufacturingOrdersRef: any[];
}) {
  const [subData, ncrData, offcutData, diePmData, recentDowntimeAll, recentFaiAll, handoversAll] =
    await Promise.all([
      listSubcontractOrders(),
      listQualityNcrs(),
      listUsableOffcuts(params.partsStoreRef),
      getDiePmStatuses(params.diesStoreRef),
      listDowntimeEvents(),
      listFirstArticleInspections(),
      listShiftHandovers(),
    ]);

  const recentDowntime = recentDowntimeAll.slice(0, 10);
  const recentFai = recentFaiAll.slice(0, 10);
  const handovers = handoversAll.slice(0, 15);

  const nowMs = Date.now();
  const activeMos = (params.manufacturingOrdersRef || []).filter(
    (m: any) => m.status !== 'COMPLETED' && m.status !== 'CANCELLED',
  );
  const overdueMos = activeMos.filter((m: any) => {
    const dueMs = m.dueDate ? new Date(m.dueDate).getTime() : NaN;
    return Number.isFinite(dueMs) && dueMs < nowMs - 86_400_000;
  });

  const alerts: Array<{
    id: string;
    severity: 'CRITICAL' | 'WARNING' | 'INFO';
    category: 'SUBCONTRACT' | 'NCR_QUALITY' | 'DIE_PM' | 'PRODUCTION_MO' | 'OFFCUT';
    title: string;
    detail: string;
  }> = [];

  for (const sub of subData.orders.filter(o => o.isOverdue)) {
    alerts.push({
      id: `ALERT-SUB-${sub.id}`,
      severity: 'CRITICAL',
      category: 'SUBCONTRACT',
      title: `تاخیر بازگشت از پیمانکار (${sub.vendorName}) — ${sub.dispatchNumber}`,
      detail: `${sub.partName} · ${sub.pendingQty} عدد هنوز برنگشته (${sub.overdueDays} روز تاخیر از موعد)`,
    });
  }

  for (const ncr of ncrData.ncrs.filter(n => n.status !== 'CLOSED' && n.severity === 'CRITICAL')) {
    alerts.push({
      id: `ALERT-NCR-${ncr.id}`,
      severity: 'CRITICAL',
      category: 'NCR_QUALITY',
      title: `عدم انطباق بحرانی باز (${ncr.ncrNumber}) — ${ncr.partName}`,
      detail: `${ncr.remainingQuarantineQty} عدد در قرنطینه (${ncr.defectLabelFa})`,
    });
  }

  for (const die of diePmData.dies.filter(d => d.pmAlertLevel === 'OVERDUE')) {
    alerts.push({
      id: `ALERT-DIE-${die.id}`,
      severity: 'CRITICAL',
      category: 'DIE_PM',
      title: `قالب ${die.code} نیازمند تیزکاری/سرویس فوری`,
      detail: `${die.name} · ${die.strokesSinceLastPm} از ${die.pmIntervalStrokes} ضرب (${die.pmUsagePercent}٪)`,
    });
  }

  for (const mo of overdueMos.slice(0, 6)) {
    alerts.push({
      id: `ALERT-MO-${mo.id}`,
      severity: 'WARNING',
      category: 'PRODUCTION_MO',
      title: `دستور ساخت عقب‌افتاده: ${mo.moNumber}`,
      detail: `${mo.partName} · تکمیل ${mo.completedQuantity || 0} از ${mo.targetQuantity || 0} عدد`,
    });
  }

  if (offcutData.summary.availableWeightKg > 0) {
    alerts.push({
      id: 'ALERT-OFFCUT-SUMMARY',
      severity: 'INFO',
      category: 'OFFCUT',
      title: `${offcutData.summary.availableWeightKg} کیلوگرم نوار و تکه‌ورق قابل مصرف در انبار`,
      detail: `${offcutData.summary.availableCount} قلم سرکلاف و نوار مازاد آماده تخصیص پیش از برش رول جدید`,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    kpis: {
      activeMosCount: activeMos.length,
      overdueMosCount: overdueMos.length,
      pendingAtSubcontractorsQty: subData.summary.totalPendingAtVendorsQty,
      overdueSubcontractsCount: subData.summary.overdueOrders,
      openNcrsCount: ncrData.summary.openCount,
      quarantinedPiecesCount: ncrData.summary.totalQuarantinedQty,
      overdueDiePmCount: diePmData.summary.overdueCount,
      warningDiePmCount: diePmData.summary.warningCount,
      availableOffcutWeightKg: offcutData.summary.availableWeightKg,
      recentDowntimeMinutes: recentDowntime.reduce((s, d) => s + d.durationMinutes, 0),
    },
    alerts,
    handovers,
    recentDowntime: recentDowntime.slice(0, 6),
    recentFai: recentFai.slice(0, 6),
  };
}
