import fs from 'fs';
import path from 'path';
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
  inventoryDocNumber?: string;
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
 * 2. QUALITY NON-CONFORMANCE REPORT (NCR), QUARANTINE & DISPOSITION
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

interface PersistedFactoryOpsState {
  version: number;
  updatedAt: string;
  subcontractSeq: number;
  ncrSeq: number;
  offcutSeq: number;
  subcontracts: SubcontractOrderRecord[];
  ncrs: QualityNcrRecord[];
  offcuts: UsableOffcutRecord[];
  handovers: ShiftHandoverEntry[];
}

const STATE_FILE_PATH = path.resolve(process.cwd(), 'data', 'factory-operations-control.json');
let cachedState: PersistedFactoryOpsState | null = null;

function createInitialState(): PersistedFactoryOpsState {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    subcontractSeq: 1001,
    ncrSeq: 5001,
    offcutSeq: 2001,
    subcontracts: [],
    ncrs: [],
    offcuts: [],
    handovers: [],
  };
}

function loadState(): PersistedFactoryOpsState {
  if (cachedState) return cachedState;
  try {
    if (fs.existsSync(STATE_FILE_PATH)) {
      const raw = fs.readFileSync(STATE_FILE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        cachedState = {
          version: Number(parsed.version || 1),
          updatedAt: String(parsed.updatedAt || new Date().toISOString()),
          subcontractSeq: Number(parsed.subcontractSeq || 1001),
          ncrSeq: Number(parsed.ncrSeq || 5001),
          offcutSeq: Number(parsed.offcutSeq || 2001),
          subcontracts: Array.isArray(parsed.subcontracts) ? parsed.subcontracts : [],
          ncrs: Array.isArray(parsed.ncrs) ? parsed.ncrs : [],
          offcuts: Array.isArray(parsed.offcuts) ? parsed.offcuts : [],
          handovers: Array.isArray(parsed.handovers) ? parsed.handovers : [],
        };
        return cachedState;
      }
    }
  } catch {
    // ignore corrupted file
  }
  cachedState = createInitialState();
  return cachedState;
}

function saveState(state: PersistedFactoryOpsState): void {
  state.updatedAt = new Date().toISOString();
  cachedState = state;
  try {
    const dir = path.dirname(STATE_FILE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${STATE_FILE_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE_PATH);
  } catch {
    // non-fatal
  }
}

/* ---------------- SUBCONTRACTING OPERATIONS ---------------- */

export function listSubcontractOrders(filter?: { status?: string; vendor?: string }) {
  const state = loadState();
  const nowMs = Date.now();
  const rows = state.subcontracts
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

export function createSubcontractOrder(input: {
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
}): SubcontractOrderRecord {
  const state = loadState();
  const seq = state.subcontractSeq++;
  const now = new Date().toISOString();
  const sentQty = Math.max(1, Math.round(Number(input.sentQty) || 0));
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
    sentWeightKg: input.sentWeightKg != null && input.sentWeightKg > 0 ? Number(input.sentWeightKg) : undefined,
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
  state.subcontracts.unshift(record);
  saveState(state);
  return record;
}

export function recordSubcontractReturn(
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
): SubcontractOrderRecord {
  const state = loadState();
  const order = state.subcontracts.find(o => o.id === orderId || o.dispatchNumber === orderId);
  if (!order) throw new Error('حواله برون‌سپاری مورد نظر یافت نشد.');

  const good = Math.max(0, Math.round(Number(input.receivedGoodQty) || 0));
  const scrap = Math.max(0, Math.round(Number(input.vendorScrapQty) || 0));
  const rework = Math.max(0, Math.round(Number(input.reworkQty) || 0));
  const missing = Math.max(0, Math.round(Number(input.missingQty) || 0));
  const accountedNow = good + scrap + rework + missing;
  if (accountedNow <= 0) {
    throw new Error('حداقل یکی از مقادیر سالم، ضایعات پیمانکار، دوباره‌کاری یا کسری باید بزرگ‌تر از صفر باشد.');
  }

  const now = new Date().toISOString();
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
  saveState(state);
  return order;
}

/* ---------------- QUALITY NCR & QUARANTINE ---------------- */

const DISPOSITION_LABELS: Record<Exclude<NcrDispositionAction, 'PENDING'>, string> = {
  REWORK: 'ارسال به دوباره‌کاری (Rework)',
  RELEASE_TO_STOCK: 'آزادسازی به انبار سالم (کد ۳۲۱)',
  SCRAP: 'اسقاط قطعی و کسر از موجودی (کد ۵۵۱)',
  RETURN_TO_VENDOR: 'مرجوع به پیمانکار / تامین‌کننده',
};

export function listQualityNcrs(filter?: { status?: string; severity?: string }) {
  const state = loadState();
  const rows = state.ncrs
    .filter(item => {
      if (filter?.status && filter.status !== 'ALL' && item.status !== filter.status) return false;
      if (filter?.severity && filter.severity !== 'ALL' && item.severity !== filter.severity) return false;
      return true;
    })
    .sort((a, b) => new Date(b.reportedAt).getTime() - new Date(a.reportedAt).getTime());

  return {
    summary: {
      totalNcrs: rows.length,
      openCount: rows.filter(r => r.status !== 'CLOSED').length,
      criticalOpenCount: rows.filter(r => r.status !== 'CLOSED' && r.severity === 'CRITICAL').length,
      totalQuarantinedQty: rows.reduce((s, r) => s + r.remainingQuarantineQty, 0),
      totalScrappedQty: rows.reduce((s, r) => s + r.scrappedQty, 0),
      totalReleasedQty: rows.reduce((s, r) => s + r.releasedGoodQty, 0),
    },
    ncrs: rows,
  };
}

export function createQualityNcr(input: {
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
}): QualityNcrRecord {
  const state = loadState();
  const seq = state.ncrSeq++;
  const now = new Date().toISOString();
  const qty = Math.max(1, Math.round(Number(input.quarantinedQty) || 0));
  const defectObj = NCR_DEFECT_CATEGORIES.find(d => d.code === input.defectCode);

  const rec: QualityNcrRecord = {
    id: `NCR-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    ncrNumber: `NCR-${seq}`,
    sourceType: input.sourceType,
    severity: input.severity,
    defectCode: input.defectCode,
    defectLabelFa: defectObj?.labelFa || input.defectCode,
    partId: input.partId,
    partCode: input.partCode,
    partName: input.partName,
    moId: input.moId || null,
    moNumber: input.moNumber || null,
    subcontractId: input.subcontractId || null,
    subcontractNumber: input.subcontractNumber || null,
    coilPackSerial: input.coilPackSerial || null,
    quarantinedQty: qty,
    remainingQuarantineQty: qty,
    reworkedQty: 0,
    releasedGoodQty: 0,
    scrappedQty: 0,
    returnedVendorQty: 0,
    quarantineLocation: input.quarantineLocation?.trim() || 'انبار قرنطینه کیفی (QC-HOLD)',
    quarantineInventoryDocNumber: input.quarantineInventoryDocNumber,
    status: 'OPEN',
    reportedBy: input.reportedBy?.trim() || 'مسئول کنترل کیفیت (QC)',
    reportedAt: now,
    rootCause: input.rootCause?.trim() || undefined,
    notes: input.notes?.trim() || undefined,
    dispositions: [],
    updatedAt: now,
  };

  state.ncrs.unshift(rec);
  saveState(state);
  return rec;
}

export function applyNcrDisposition(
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
): QualityNcrRecord {
  const state = loadState();
  const rec = state.ncrs.find(n => n.id === ncrId || n.ncrNumber === ncrId);
  if (!rec) throw new Error('گزارش عدم انطباق (NCR) یافت نشد.');

  const qty = Math.max(1, Math.round(Number(input.quantity) || 0));
  if (qty > rec.remainingQuarantineQty) {
    throw new Error(`تعداد تعیین‌تکلیف (${qty}) نمی‌تواند بیشتر از مانده قرنطینه (${rec.remainingQuarantineQty}) باشد.`);
  }

  const now = new Date().toISOString();
  const event: NcrDispositionEvent = {
    id: `DISP-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
    action: input.action,
    actionLabelFa: DISPOSITION_LABELS[input.action] || input.action,
    quantity: qty,
    decidedBy: input.decidedBy?.trim() || 'کمیته کیفیت (MRB / QC)',
    decidedAt: now,
    rootCause: input.rootCause?.trim() || undefined,
    correctiveAction: input.correctiveAction?.trim() || undefined,
    inventoryDocNumber: input.inventoryDocNumber,
    notes: input.notes?.trim() || undefined,
  };

  rec.dispositions.unshift(event);
  rec.remainingQuarantineQty = Math.max(0, rec.remainingQuarantineQty - qty);
  if (input.action === 'REWORK') rec.reworkedQty += qty;
  else if (input.action === 'RELEASE_TO_STOCK') rec.releasedGoodQty += qty;
  else if (input.action === 'SCRAP') rec.scrappedQty += qty;
  else if (input.action === 'RETURN_TO_VENDOR') rec.returnedVendorQty += qty;

  if (input.rootCause?.trim()) rec.rootCause = input.rootCause.trim();
  if (input.correctiveAction?.trim()) rec.correctiveAction = input.correctiveAction.trim();

  if (rec.remainingQuarantineQty === 0) {
    rec.status = 'CLOSED';
  } else if (rec.reworkedQty > 0) {
    rec.status = 'IN_REWORK';
  }
  rec.updatedAt = now;
  saveState(state);
  return rec;
}

/* ---------------- USABLE OFFCUTS & STRIP REMNANTS ---------------- */

export function listUsableOffcuts(
  partsStoreRef: any[],
  filter?: { status?: string; grade?: string },
) {
  const state = loadState();
  const rows = state.offcuts
    .filter(o => {
      if (filter?.status && filter.status !== 'ALL' && o.status !== filter.status) return false;
      if (filter?.grade && !o.materialGrade.toLowerCase().includes(filter.grade.toLowerCase())) return false;
      return true;
    })
    .map(o => {
      // Smart matching against Parts with matching thickness (±0.1mm) & grade
      const compatibleParts = (partsStoreRef || [])
        .filter((p: any) => {
          const pThick = Number(p.thicknessMm || p.sheetThicknessMm || 0);
          if (pThick <= 0) return false;
          const thickOk = Math.abs(pThick - o.thicknessMm) <= 0.12;
          const pGrade = String(p.materialGrade || p.sheetGrade || '').toUpperCase();
          const gradeOk = !pGrade || !o.materialGrade || pGrade.includes(o.materialGrade.toUpperCase()) || o.materialGrade.toUpperCase().includes(pGrade);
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

export function createUsableOffcut(input: {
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
}): UsableOffcutRecord {
  const state = loadState();
  const seq = state.offcutSeq++;
  const now = new Date().toISOString();
  const weightKg = Math.max(0.5, Number(input.weightKg) || 0);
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
  state.offcuts.unshift(rec);
  saveState(state);
  return rec;
}

export function consumeOrUpdateOffcut(
  offcutId: string,
  input: {
    action: 'RESERVE' | 'CONSUME' | 'SCRAP' | 'RELEASE';
    moNumber?: string;
    partName?: string;
    consumeWeightKg?: number;
    inventoryDocNumber?: string;
    notes?: string;
  },
): UsableOffcutRecord {
  const state = loadState();
  const rec = state.offcuts.find(o => o.id === offcutId || o.offcutCode === offcutId);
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
  saveState(state);
  return rec;
}

/* ---------------- MORNING BRIEF & SHIFT HANDOVER LOGBOOK ---------------- */

export function listShiftHandovers(): ShiftHandoverEntry[] {
  const state = loadState();
  return [...state.handovers].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

export function createShiftHandover(input: {
  handoverDate?: string;
  fromShift: string;
  toShift: string;
  outgoingSupervisor: string;
  priorityLevel?: 'NORMAL' | 'HIGH' | 'CRITICAL';
  urgentMos?: string;
  machineAndDieNotes?: string;
  qualityAndSubcontractNotes?: string;
  generalNotes: string;
}): ShiftHandoverEntry {
  const state = loadState();
  const now = new Date().toISOString();
  const entry: ShiftHandoverEntry = {
    id: `HND-${Date.now()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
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
  state.handovers.unshift(entry);
  if (state.handovers.length > 200) state.handovers.length = 200;
  saveState(state);
  return entry;
}

export function acknowledgeShiftHandover(handoverId: string, incomingSupervisor: string): ShiftHandoverEntry {
  const state = loadState();
  const entry = state.handovers.find(h => h.id === handoverId);
  if (!entry) throw new Error('رکورد تحویل شیفت یافت نشد.');
  entry.incomingSupervisor = incomingSupervisor.trim() || 'سرپرست تحویل‌گیرنده';
  entry.acknowledgedAt = new Date().toISOString();
  saveState(state);
  return entry;
}

export async function buildExecutiveMorningBrief(params: {
  diesStoreRef: any[];
  partsStoreRef: any[];
  manufacturingOrdersRef: any[];
}) {
  const subData = listSubcontractOrders();
  const ncrData = listQualityNcrs();
  const offcutData = listUsableOffcuts(params.partsStoreRef);
  const diePmData = await getDiePmStatuses(params.diesStoreRef);
  const recentDowntime = listDowntimeEvents().slice(0, 10);
  const recentFai = listFirstArticleInspections().slice(0, 10);
  const handovers = listShiftHandovers().slice(0, 15);

  const nowMs = Date.now();
  const activeMos = (params.manufacturingOrdersRef || []).filter(
    (m: any) => m.status !== 'COMPLETED' && m.status !== 'CANCELLED',
  );
  const overdueMos = activeMos.filter((m: any) => {
    const dueMs = m.dueDate ? new Date(m.dueDate).getTime() : NaN;
    return Number.isFinite(dueMs) && dueMs < nowMs - 86_400_000;
  });

  // Build prioritized live alert queue for Morning Meeting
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
