import { getPrismaClient, isDatabaseUrlConfigured } from '../db/prisma';
import { formatToJalali } from '../../utils/jalali';

export type ChangeDocumentCategory =
  | 'INVENTORY_DOC'
  | 'MANUFACTURING_ORDER'
  | 'PRODUCTION_REPORT'
  | 'WIP_TRANSFER'
  | 'COIL_MOVEMENT'
  | 'MASTER_DATA_ECN'
  | 'PLANNING_SALES'
  | 'QUALITY_MAINTENANCE'
  | 'SYSTEM_AUDIT';

export type ChangeActionType =
  | 'CREATE'
  | 'UPDATE'
  | 'POST'
  | 'REVERSE'
  | 'DELETE'
  | 'STATUS_CHANGE';

export interface SystemChangeDocumentEntry {
  id: string;
  timestamp: string;
  gregorianDate: string;
  jalaliDate: string;
  timeStr: string;
  sourceCategory: ChangeDocumentCategory;
  categoryLabel: string;
  actionType: ChangeActionType;
  actionLabel: string;
  documentNumber: string;
  title: string;
  description: string;
  actorName: string;
  statusLabel?: string;
  statusTone?: 'positive' | 'brand' | 'critical' | 'negative' | 'neutral';
  partCode?: string;
  partName?: string;
  moNumber?: string;
  quantitySummary?: string;
  entityName: string;
  entityId: string;
  oldValues?: Record<string, any> | null;
  newValues?: Record<string, any> | null;
  targetRoute?: {
    tab: string;
    inventorySubTab?: string;
    productionModuleTab?: string;
    wipSubTab?: string;
    planningSubTab?: string;
    masterSubSection?: string;
    reportSubTab?: string;
    docQuery?: string;
    moId?: string;
  };
}

export const CATEGORY_LABELS: Record<ChangeDocumentCategory, string> = {
  INVENTORY_DOC: 'اسناد انبار (رسید/حواله/انتقال)',
  MANUFACTURING_ORDER: 'دستورات ساخت (MO)',
  PRODUCTION_REPORT: 'گزارش تولید و کارکرد کارگاه',
  WIP_TRANSFER: 'انتقال بین‌مرحله‌ای (WIP)',
  COIL_MOVEMENT: 'تحویل و برگشت کلاف/ورق',
  MASTER_DATA_ECN: 'تغییرات مهندسی و اطلاعات پایه',
  PLANNING_SALES: 'برنامه‌ریزی (MPS) و سفارش مشتری',
  QUALITY_MAINTENANCE: 'کنترل کیفیت (QC) و نت',
  SYSTEM_AUDIT: 'سایر تغییرات و ممیزی سیستم',
};

export const ACTION_LABELS: Record<ChangeActionType, string> = {
  CREATE: 'ثبت سند / ایجاد',
  UPDATE: 'ویرایش / اصلاح (ECN)',
  POST: 'ثبت قطعی / تایید',
  REVERSE: 'ابطال معکوس',
  DELETE: 'حذف و بازگشت',
  STATUS_CHANGE: 'تغییر وضعیت',
};

const DOC_TYPE_LABELS: Record<string, string> = {
  RECEIPT: 'رسید انبار / ورود کالا',
  GOODS_RECEIPT: 'رسید انبار / ورود کالا',
  PURCHASE_RECEIPT: 'رسید خرید به انبار',
  PRODUCTION_RECEIPT: 'رسید محصول از خط تولید (۱۰۱)',
  ISSUE: 'حواله خروج از انبار',
  GOODS_ISSUE: 'حواله خروج از انبار',
  ISSUE_PRODUCTION: 'حواله مصرف به تولید (۲۶۱)',
  PRODUCTION_ISSUE: 'حواله مصرف به تولید (۲۶۱)',
  MATERIAL_ISSUE: 'حواله تحویل مواد اولیه (۲۶۱)',
  RETURN: 'برگشت از تولید به انبار (۲۶۲)',
  PRODUCTION_RETURN: 'برگشت از تولید به انبار (۲۶۲)',
  TRANSFER: 'انتقال بین‌انباری (۳۱۱)',
  WAREHOUSE_TRANSFER: 'انتقال بین‌انباری (۳۱۱)',
  STOCK_TRANSFER: 'انتقال بین‌انباری (۳۱۱)',
  ADJUSTMENT: 'سند تعدیل و انبارگردانی',
  CYCLE_COUNT_ADJUSTMENT: 'تعدیل مغایرت انبارگردانی',
  REVERSAL: 'سند ابطال معکوس',
  SHIPMENT: 'حواله ارسال به مشتری / ساپکو',
  DISPATCH: 'حواله خروج و ارسال به مشتری',
  SALES_DELIVERY: 'حواله تحویل به مشتری',
  SCRAP_WRITE_OFF: 'سند خروج ضایعات',
  QC_RELEASE: 'سند آزادسازی کیفی (۳۲۱)',
  QC_BLOCK: 'سند قرنطینه و توقیف کیفی (۳۲۲)',
};

const MO_STATUS_FA: Record<string, { label: string; tone: SystemChangeDocumentEntry['statusTone'] }> = {
  PLANNED: { label: 'برنامه‌ریزی‌شده', tone: 'neutral' },
  RELEASED: { label: 'ابلاغ‌شده', tone: 'brand' },
  IN_PROGRESS: { label: 'در حال تولید', tone: 'critical' },
  COMPLETED: { label: 'تکمیل‌شده', tone: 'positive' },
  CLOSED: { label: 'بسته‌شده', tone: 'neutral' },
  CANCELLED: { label: 'لغوشده', tone: 'negative' },
  ON_HOLD: { label: 'متوقف', tone: 'negative' },
};

const DOC_STATUS_FA: Record<string, { label: string; tone: SystemChangeDocumentEntry['statusTone'] }> = {
  POSTED: { label: 'قطعی‌شده', tone: 'positive' },
  CONFIRMED: { label: 'تاییدشده', tone: 'positive' },
  DRAFT: { label: 'پیش‌نویس', tone: 'neutral' },
  UNPOSTED: { label: 'ثبت‌نشده', tone: 'neutral' },
  REVERSED: { label: 'ابطال معکوس', tone: 'negative' },
  CANCELLED: { label: 'لغوشده', tone: 'negative' },
  APPROVED: { label: 'تاییدشده', tone: 'positive' },
  RECEIVED: { label: 'تحویل‌شده', tone: 'positive' },
  DISPATCHED: { label: 'ارسال‌شده', tone: 'brand' },
  REJECTED: { label: 'ردشده', tone: 'negative' },
  OPEN: { label: 'باز', tone: 'critical' },
  PENDING: { label: 'در انتظار', tone: 'critical' },
};

function toIsoDate(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

function toTimeStr(dt: Date): string {
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function safeDate(val: any): Date {
  if (val instanceof Date && !Number.isNaN(val.getTime())) return val;
  if (val) {
    const parsed = new Date(val);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function fmtNum(val: any): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return '0';
  return n.toLocaleString('fa-IR', { maximumFractionDigits: 3 });
}

function stripWtSnap(text: string): string {
  return String(text || '').replace(/\s*\[WT_SNAP:[0-9]+(?:\.[0-9]+)?\]/gi, '').trim();
}

function classifyAuditAction(actionRaw: string): ChangeActionType {
  const a = String(actionRaw || '').toUpperCase();
  if (a.includes('REVERSE') || a.includes('CANCEL') || a.includes('ROLLBACK')) return 'REVERSE';
  if (a.includes('DELETE') || a.includes('PURGE') || a.includes('REMOVE')) return 'DELETE';
  if (a.includes('POST') || a.includes('APPROVE') || a.includes('CONFIRM') || a.includes('COMMIT')) return 'POST';
  if (a.includes('REVISE') || a.includes('UPDATE') || a.includes('EDIT') || a.includes('MOVE') || a.includes('CASCADE') || a.includes('ADJUST')) return 'UPDATE';
  if (a.includes('STATUS') || a.includes('RELEASE') || a.includes('HOLD') || a.includes('BLOCK')) return 'STATUS_CHANGE';
  return 'CREATE';
}

function classifyAuditCategory(entityRaw: string, actionRaw: string): ChangeDocumentCategory {
  const e = String(entityRaw || '').toUpperCase();
  const a = String(actionRaw || '').toUpperCase();
  if (a.includes('ECN') || e.includes('PART') || e.includes('BOM') || e.includes('ROUT') || e.includes('DIE') || e.includes('MACHINE')) {
    return 'MASTER_DATA_ECN';
  }
  if (e.includes('INVENTORY') || e.includes('DOCUMENT') || e.includes('VOUCHER') || e.includes('RESERVATION') || e.includes('STOCK') || a.includes('VOUCHER')) {
    return 'INVENTORY_DOC';
  }
  if (e.includes('COIL') || e.includes('LOT')) {
    return 'COIL_MOVEMENT';
  }
  if (e.includes('MANUFACTURINGORDER') || a.includes('MO_')) {
    return a.includes('ECN') ? 'MASTER_DATA_ECN' : 'MANUFACTURING_ORDER';
  }
  if (e.includes('REPORT') || e.includes('PRODUCTION')) {
    return 'PRODUCTION_REPORT';
  }
  if (e.includes('TRANSFER') || e.includes('WIP')) {
    return 'WIP_TRANSFER';
  }
  if (e.includes('PLAN') || e.includes('ORDER') || e.includes('SAPCO') || e.includes('SCHEDULE')) {
    return 'PLANNING_SALES';
  }
  if (e.includes('QUALITY') || e.includes('NCR') || e.includes('INSPECTION') || e.includes('MAINTENANCE')) {
    return 'QUALITY_MAINTENANCE';
  }
  return 'SYSTEM_AUDIT';
}

function translateAuditActionTitle(actionRaw: string, entityRaw: string): string {
  const a = String(actionRaw || '').toUpperCase();
  if (a === 'REVISE_MO_TARGET_ECN') return 'اصلاح مهندسی تیراژ و وزن دستور ساخت (ECN)';
  if (a === 'CASCADE_DELETE_MO_ROLLBACK') return 'حذف دستور ساخت و بازگشت کامل موجودی';
  if (a.includes('VOUCHER_POST') || a === 'POST_DOCUMENT') return 'ثبت قطعی سند انبار';
  if (a.includes('VOUCHER_REVERSE') || a === 'REVERSE_DOCUMENT') return 'ابطال معکوس سند انبار';
  if (a.includes('VOUCHER_CREATE') || a === 'CREATE_DOCUMENT') return 'ایجاد پیش‌نویس سند انبار';
  if (a.includes('PART_CASCADE') || a.includes('PART_UPDATE')) return 'ویرایش مشخصات قطعه و همگام‌سازی سیستم';
  if (a.includes('SAPCO')) return 'اعمال ابلاغیه / برنامه ساپکو به MPS';
  if (a.includes('RESERVATION')) return 'مدیریت / آزادسازی رزرو انبار';
  if (a.includes('SCHEDULE') || a.includes('CAPACITY') || a.includes('MOVE')) return 'جابه‌جایی و بازچینش زمان‌بندی تولید';
  if (a.includes('DIE')) return 'تغییر وضعیت یا نگهداری قالب';
  if (a.includes('QC') || a.includes('QUALITY')) return 'ثبت تصمیم کنترل کیفیت';
  const entityFa: Record<string, string> = {
    InventoryDocument: 'سند انبار',
    ManufacturingOrder: 'دستور ساخت',
    Part: 'قطعه',
    BOM: 'درخت محصول (BOM)',
    Routing: 'مسیر تولید',
    ProductionPlan: 'برنامه تولید (MPS)',
    CustomerOrder: 'سفارش مشتری',
    PhysicalCoil: 'کلاف ورق',
    Machine: 'ماشین‌آلات',
    Die: 'قالب',
  };
  return `${ACTION_LABELS[classifyAuditAction(a)]} — ${entityFa[entityRaw] || entityRaw || 'رویداد سیستم'}`;
}

export interface FallbackStoresInput {
  auditLogsStore: any[];
  inventoryDocsStore: any[];
  manufacturingOrdersStore: any[];
  productionLogsStore: any[];
  wipTransfersStore: any[];
  customerOrdersStore?: any[];
  planSuggestionsStore?: any[];
  partsStore?: any[];
}

export interface ChangeLogQueryParams {
  category?: string;
  actionType?: string;
  actor?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
}

export async function buildSystemChangeDocumentLog(
  query: ChangeLogQueryParams,
  fallback: FallbackStoresInput,
): Promise<{
  source: 'POSTGRESQL' | 'IN_MEMORY_SNAPSHOT';
  totalCount: number;
  filteredCount: number;
  categoryCounts: Record<string, number>;
  actors: string[];
  data: SystemChangeDocumentEntry[];
}> {
  const entries: SystemChangeDocumentEntry[] = [];
  const useDb = isDatabaseUrlConfigured();
  const partMap = new Map<string, any>();
  for (const p of fallback.partsStore || []) {
    if (p?.id) partMap.set(p.id, p);
    if (p?.code) partMap.set(String(p.code).toUpperCase(), p);
  }

  if (useDb) {
    const prisma = getPrismaClient();
    const [
      dbAuditLogs,
      dbInvDocs,
      dbMos,
      dbReports,
      dbTransfers,
      dbCoils,
      dbInspections,
      dbNcrs,
      dbPlans,
      dbCustomerOrders,
    ] = await Promise.all([
      prisma.auditLog
        .findMany({
          include: { user: { select: { username: true, fullName: true } } },
          orderBy: { timestamp: 'desc' },
          take: 400,
        })
        .catch(() => []),
      prisma.inventoryDocument
        .findMany({
          include: {
            warehouse: { select: { name: true, code: true } },
            targetWarehouse: { select: { name: true, code: true } },
            createdByUser: { select: { fullName: true, username: true } },
            lines: {
              include: { part: { select: { partNumber: true, name: true } } },
              take: 6,
            },
          },
          orderBy: [{ updatedAt: 'desc' }, { documentDate: 'desc' }],
          take: 400,
        })
        .catch(() => []),
      prisma.manufacturingOrder
        .findMany({
          include: {
            part: { select: { partNumber: true, name: true } },
          },
          orderBy: { updatedAt: 'desc' },
          take: 300,
        })
        .catch(() => []),
      prisma.productionReport
        .findMany({
          include: {
            manufacturingOrder: {
              select: {
                id: true,
                moNumber: true,
                part: { select: { partNumber: true, name: true } },
              },
            },
            productionOperation: { select: { stepCode: true, stepName: true, stepNumber: true } },
            machine: { select: { name: true, code: true } },
            operatorUser: { select: { fullName: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { reportDate: 'desc' }],
          take: 350,
        })
        .catch(() => []),
      prisma.productionTransfer
        .findMany({
          include: {
            manufacturingOrder: { select: { id: true, moNumber: true } },
            part: { select: { partNumber: true, name: true } },
          },
          orderBy: { dispatchedAt: 'desc' },
          take: 250,
        })
        .catch(() => []),
      prisma.coilIssueReturnRecord
        .findMany({
          include: {
            coil: { select: { coilId: true } },
            part: { select: { partNumber: true, name: true } },
            manufacturingOrder: { select: { id: true, moNumber: true } },
          },
          orderBy: { issuedAt: 'desc' },
          take: 250,
        })
        .catch(() => []),
      prisma.qualityInspection
        .findMany({
          orderBy: { createdAt: 'desc' },
          take: 200,
        })
        .catch(() => []),
      prisma.qualityNonconformance
        .findMany({
          orderBy: { createdAt: 'desc' },
          take: 200,
        })
        .catch(() => []),
      prisma.productionPlan
        .findMany({
          include: { _count: { select: { planLines: true } } },
          orderBy: { updatedAt: 'desc' },
          take: 150,
        })
        .catch(() => []),
      prisma.customerOrder
        .findMany({
          include: {
            customer: { select: { name: true } },
            _count: { select: { orderLines: true } },
          },
          orderBy: { updatedAt: 'desc' },
          take: 150,
        })
        .catch(() => []),
    ]);

    // 1. Audit Logs
    for (const log of dbAuditLogs as any[]) {
      const dt = safeDate(log.timestamp);
      const actionType = classifyAuditAction(log.action);
      const sourceCategory = classifyAuditCategory(log.entityName, log.action);
      const nv = (log.newValues && typeof log.newValues === 'object' ? log.newValues : null) as Record<string, any> | null;
      const ov = (log.oldValues && typeof log.oldValues === 'object' ? log.oldValues : null) as Record<string, any> | null;

      const docNum = String(
        nv?.documentNumber ||
          nv?.postedDocument?.documentNumber ||
          nv?.draftDocument?.documentNumber ||
          nv?.moNumber ||
          ov?.moNumber ||
          nv?.partCode ||
          log.entityId ||
          log.id,
      );

      let desc =
        (typeof nv?.auditNote === 'string' && nv.auditNote) ||
        (typeof nv?.postedDocument?.auditNote === 'string' && nv.postedDocument.auditNote) ||
        (typeof nv?.draftDocument?.auditNote === 'string' && nv.draftDocument.auditNote) ||
        (typeof nv?.reason === 'string' && nv.reason) ||
        (typeof nv?.details === 'string' && nv.details) ||
        '';

      if (log.action === 'REVISE_MO_TARGET_ECN') {
        const oldT = ov?.targetQty !== undefined ? fmtNum(ov.targetQty) : '—';
        const newT = nv?.targetQty !== undefined ? fmtNum(nv.targetQty) : '—';
        const wtPart =
          ov?.unitWeightKg && nv?.unitWeightKg
            ? ` | اصلاح وزن خالص: ${ov.unitWeightKg} ← ${nv.unitWeightKg} کیلوگرم`
            : '';
        desc = `تیراژ هدف دستور ساخت از ${oldT} به ${newT} عدد اصلاح شد${wtPart}${nv?.reason ? ` | علت: ${nv.reason}` : ''}`;
      } else if (!desc) {
        desc = `${translateAuditActionTitle(log.action, log.entityName)} برای شناسه ${docNum}`;
      }

      entries.push({
        id: `AUD-${log.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory,
        categoryLabel: CATEGORY_LABELS[sourceCategory],
        actionType,
        actionLabel: ACTION_LABELS[actionType],
        documentNumber: docNum,
        title: translateAuditActionTitle(log.action, log.entityName),
        description: stripWtSnap(desc),
        actorName: log.user?.fullName || log.user?.username || 'کاربر سیستم',
        statusLabel: actionType === 'REVERSE' ? 'ابطال‌شده' : actionType === 'DELETE' ? 'حذف‌شده' : 'ثبت ممیزی',
        statusTone: actionType === 'REVERSE' || actionType === 'DELETE' ? 'negative' : actionType === 'UPDATE' ? 'critical' : 'brand',
        partCode: nv?.partCode || ov?.partCode || undefined,
        partName: nv?.partName || ov?.partName || undefined,
        moNumber: nv?.moNumber || ov?.moNumber || undefined,
        entityName: String(log.entityName || 'System'),
        entityId: String(log.entityId || log.id),
        oldValues: ov,
        newValues: nv,
        targetRoute:
          log.entityName === 'ManufacturingOrder'
            ? { tab: 'production', productionModuleTab: 'MANUFACTURING_ORDERS_LIST', docQuery: nv?.moNumber || log.entityId }
            : log.entityName === 'InventoryDocument'
            ? { tab: 'inventory', inventorySubTab: 'DOCUMENTS', docQuery: docNum }
            : log.entityName === 'Part'
            ? { tab: 'master_data', masterSubSection: 'PARTS', docQuery: nv?.partCode || log.entityId }
            : undefined,
      });
    }

    // 2. Inventory Documents
    for (const doc of dbInvDocs as any[]) {
      const dt = safeDate(doc.postedAt || doc.updatedAt || doc.documentDate || doc.createdAt);
      const docTypeLabel = DOC_TYPE_LABELS[String(doc.documentType || '').toUpperCase()] || `سند انبار (${doc.documentType})`;
      const isRev = Boolean(doc.isReversed) || doc.postingStatus === 'REVERSED' || doc.documentType === 'REVERSAL';
      const actionType: ChangeActionType = isRev
        ? 'REVERSE'
        : doc.postingStatus === 'POSTED'
        ? 'POST'
        : 'CREATE';
      const lineSummaries = (doc.lines || [])
        .slice(0, 3)
        .map((ln: any) => {
          const pName = ln.part?.name || ln.part?.partNumber || 'کالا';
          const qty = Number(ln.quantity || 0);
          const wt = Number(ln.weightKg || 0);
          const amt = wt > 0 && qty === 0 ? `${fmtNum(wt)} kg` : `${fmtNum(qty)}${wt > 0 ? ` (${fmtNum(wt)} kg)` : ''}`;
          return `${pName}: ${amt}`;
        })
        .join('، ');
      const firstPart = doc.lines?.[0]?.part;
      const statusKey = isRev ? 'REVERSED' : String(doc.postingStatus === 'POSTED' ? 'POSTED' : doc.documentStatus || 'DRAFT');
      const statusMeta = DOC_STATUS_FA[statusKey] || { label: statusKey, tone: 'neutral' as const };
      const whText = doc.targetWarehouse?.name
        ? `${doc.warehouse?.name || 'انبار مبدأ'} ← ${doc.targetWarehouse.name}`
        : doc.warehouse?.name || 'انبار';
      const refText = doc.referenceNumber ? ` | مرجع: ${doc.referenceNumber}` : '';
      const notesText = doc.notes ? ` | شرح: ${stripWtSnap(doc.notes)}` : '';

      entries.push({
        id: `INV-${doc.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'INVENTORY_DOC',
        categoryLabel: CATEGORY_LABELS.INVENTORY_DOC,
        actionType,
        actionLabel: ACTION_LABELS[actionType],
        documentNumber: String(doc.documentNumber || doc.id),
        title: docTypeLabel,
        description: `${whText}${refText}${lineSummaries ? ` | اقلام: ${lineSummaries}` : ''}${notesText}`,
        actorName: doc.createdByUser?.fullName || doc.createdByUser?.username || 'انباردار',
        statusLabel: statusMeta.label,
        statusTone: statusMeta.tone,
        partCode: firstPart?.partNumber || undefined,
        partName: firstPart?.name || undefined,
        moNumber: doc.referenceNumber && String(doc.referenceNumber).startsWith('MO-') ? doc.referenceNumber : undefined,
        quantitySummary: doc.lines?.length ? `${fmtNum(doc.lines.length)} ردیف قلم` : undefined,
        entityName: 'InventoryDocument',
        entityId: doc.id,
        newValues: {
          documentNumber: doc.documentNumber,
          documentType: docTypeLabel,
          warehouse: whText,
          referenceNumber: doc.referenceNumber || '—',
          postingStatus: statusMeta.label,
          linesCount: doc.lines?.length || 0,
          notes: doc.notes || '—',
        },
        targetRoute: {
          tab: 'inventory',
          inventorySubTab: 'DOCUMENTS',
          docQuery: doc.documentNumber,
        },
      });
    }

    // 3. Manufacturing Orders
    for (const mo of dbMos as any[]) {
      const dt = safeDate(mo.updatedAt || mo.createdAt);
      const st = MO_STATUS_FA[mo.status] || { label: mo.status, tone: 'neutral' as const };
      const hasEcn = String(mo.notes || '').includes('[ECN ');
      const actionType: ChangeActionType =
        mo.status === 'CANCELLED' ? 'REVERSE' : hasEcn || (mo.version || 1) > 1 ? 'UPDATE' : 'CREATE';
      const targetQty = Math.round(Number(mo.targetQty || 0));
      const completedQty = Math.round(Number(mo.completedQty || 0));
      const notesClean = stripWtSnap(mo.notes || '');

      entries.push({
        id: `MO-${mo.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: hasEcn ? 'MASTER_DATA_ECN' : 'MANUFACTURING_ORDER',
        categoryLabel: hasEcn ? CATEGORY_LABELS.MASTER_DATA_ECN : CATEGORY_LABELS.MANUFACTURING_ORDER,
        actionType,
        actionLabel: hasEcn ? 'اصلاح استاندارد (ECN)' : ACTION_LABELS[actionType],
        documentNumber: mo.moNumber,
        title: `دستور ساخت ${mo.part?.name || ''}`.trim(),
        description: `قطعه: ${mo.part?.name || '—'} (${mo.part?.partNumber || '—'}) | تیراژ هدف: ${fmtNum(targetQty)} عدد | تولید سالم: ${fmtNum(completedQty)} عدد${notesClean ? ` | شرح: ${notesClean.split('\n').slice(-1)[0]}` : ''}`,
        actorName: mo.createdByName || 'برنامه‌ریزی تولید',
        statusLabel: st.label,
        statusTone: st.tone,
        partCode: mo.part?.partNumber || undefined,
        partName: mo.part?.name || undefined,
        moNumber: mo.moNumber,
        quantitySummary: `${fmtNum(completedQty)} / ${fmtNum(targetQty)} عدد`,
        entityName: 'ManufacturingOrder',
        entityId: mo.id,
        newValues: {
          moNumber: mo.moNumber,
          partCode: mo.part?.partNumber,
          partName: mo.part?.name,
          targetQty,
          completedQty,
          status: st.label,
          notes: notesClean || '—',
        },
        targetRoute: {
          tab: 'production',
          productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
          docQuery: mo.moNumber,
          moId: mo.id,
        },
      });
    }

    // 4. Production Reports
    for (const r of dbReports as any[]) {
      const dt = safeDate(r.createdAt || r.reportDate);
      const good = Math.round(Number(r.goodQuantity || 0));
      const scrap = Math.round(Number(r.scrapQuantity || 0));
      const rework = Math.round(Number(r.reworkQuantity || 0));
      const pCode = r.manufacturingOrder?.part?.partNumber;
      const pName = r.manufacturingOrder?.part?.name;
      const opLabel = r.productionOperation?.stepName || r.productionOperation?.stepCode || `OP${r.productionOperation?.stepNumber || 10}`;
      const machineName = r.machine?.name || 'دستگاه خط';
      const notesClean = stripWtSnap(r.notes || '');

      entries.push({
        id: `PR-${r.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'PRODUCTION_REPORT',
        categoryLabel: CATEGORY_LABELS.PRODUCTION_REPORT,
        actionType: 'POST',
        actionLabel: 'ثبت گزارش تولید',
        documentNumber: r.reportNumber || `PR-${String(r.id).slice(-6)}`,
        title: `گزارش عملکرد ${opLabel} — ${machineName}`,
        description: `دستور ساخت: ${r.manufacturingOrder?.moNumber || '—'} | قطعه: ${pName || pCode || '—'} | سالم: ${fmtNum(good)} عدد${scrap > 0 ? `، ضایعات: ${fmtNum(scrap)} عدد` : ''}${rework > 0 ? `، دوباره‌کاری: ${fmtNum(rework)} عدد` : ''}${notesClean ? ` | شرح: ${notesClean}` : ''}`,
        actorName: r.operatorUser?.fullName || 'اپراتور تولید',
        statusLabel: 'ثبت قطعی',
        statusTone: scrap > 0 ? 'critical' : 'positive',
        partCode: pCode,
        partName: pName,
        moNumber: r.manufacturingOrder?.moNumber,
        quantitySummary: `${fmtNum(good)} سالم${scrap > 0 ? ` / ${fmtNum(scrap)} ضایعات` : ''}`,
        entityName: 'ProductionReport',
        entityId: r.id,
        newValues: {
          reportNumber: r.reportNumber,
          moNumber: r.manufacturingOrder?.moNumber,
          operation: opLabel,
          machine: machineName,
          goodQuantity: good,
          scrapQuantity: scrap,
          reworkQuantity: rework,
          notes: notesClean || '—',
        },
        targetRoute: {
          tab: 'reports',
          reportSubTab: 'production_log_report',
          docQuery: r.manufacturingOrder?.moNumber || r.reportNumber,
        },
      });
    }

    // 5. WIP Transfers
    for (const tr of dbTransfers as any[]) {
      const dt = safeDate(tr.receivedAt || tr.dispatchedAt);
      const qty = Math.round(Number(tr.quantity || 0));
      const stMeta = DOC_STATUS_FA[String(tr.status || 'DISPATCHED')] || { label: String(tr.status), tone: 'brand' as const };
      entries.push({
        id: `TRF-${tr.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'WIP_TRANSFER',
        categoryLabel: CATEGORY_LABELS.WIP_TRANSFER,
        actionType: tr.status === 'REJECTED' ? 'REVERSE' : 'POST',
        actionLabel: tr.status === 'REJECTED' ? 'رد جابه‌جایی WIP' : 'جابه‌جایی بین‌مرحله‌ای WIP',
        documentNumber: tr.transferNumber || `TRF-${String(tr.id).slice(-6)}`,
        title: `انتقال WIP: ${tr.fromStepName || `OP${tr.fromStepNumber || ''}`} ← ${tr.toStepName || `OP${tr.toStepNumber || ''}`}`,
        description: `دستور ساخت: ${tr.manufacturingOrder?.moNumber || '—'} | قطعه: ${tr.part?.name || '—'} | تعداد انتقالی: ${fmtNum(qty)} عدد${tr.notes ? ` | شرح: ${stripWtSnap(tr.notes)}` : ''}`,
        actorName: tr.receivedByName || tr.dispatchedByName || 'سرپرست خط',
        statusLabel: stMeta.label,
        statusTone: stMeta.tone,
        partCode: tr.part?.partNumber,
        partName: tr.part?.name,
        moNumber: tr.manufacturingOrder?.moNumber,
        quantitySummary: `${fmtNum(qty)} عدد`,
        entityName: 'ProductionTransfer',
        entityId: tr.id,
        targetRoute: {
          tab: 'wip',
          wipSubTab: 'UNIFIED_DIRECTORY',
          moId: tr.manufacturingOrderId,
        },
      });
    }

    // 6. Coil Issue/Return Records
    for (const c of dbCoils as any[]) {
      const dt = safeDate(c.returnedAt || c.issuedAt);
      const issued = Number(c.issuedWeightKg || 0);
      const returned = Number(c.returnedWeightKg || 0);
      const consumed = Number(c.consumedWeightKg || 0);
      entries.push({
        id: `COIL-${c.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'COIL_MOVEMENT',
        categoryLabel: CATEGORY_LABELS.COIL_MOVEMENT,
        actionType: returned > 0 ? 'UPDATE' : 'POST',
        actionLabel: returned > 0 ? 'تحویل و برگشت کلاف' : 'تحویل کلاف به خط',
        documentNumber: c.documentNumber || c.coil?.coilId || `COIL-${String(c.id).slice(-6)}`,
        title: `گردش کلاف ${c.coil?.coilId || ''}`.trim(),
        description: `دستور ساخت: ${c.manufacturingOrder?.moNumber || '—'} | تحویلی به خط: ${fmtNum(issued)} کیلوگرم${consumed > 0 ? ` | مصرفی: ${fmtNum(consumed)} کیلوگرم` : ''}${returned > 0 ? ` | برگشتی به انبار: ${fmtNum(returned)} کیلوگرم` : ''}`,
        actorName: 'انبار ورق / تولید',
        statusLabel: c.status === 'CONSUMED' ? 'مصرف کامل' : c.status === 'FULLY_RETURNED' ? 'برگشت کامل' : 'در گردش خط',
        statusTone: c.status === 'CONSUMED' ? 'positive' : 'brand',
        partCode: c.part?.partNumber,
        partName: c.part?.name,
        moNumber: c.manufacturingOrder?.moNumber,
        quantitySummary: `${fmtNum(issued)} kg`,
        entityName: 'CoilIssueReturnRecord',
        entityId: c.id,
        targetRoute: {
          tab: 'inventory',
          inventorySubTab: 'COILS',
          docQuery: c.coil?.coilId || c.documentNumber,
        },
      });
    }

    // 7. Quality Inspections & NCRs
    for (const q of dbInspections as any[]) {
      const dt = safeDate(q.updatedAt || q.createdAt);
      entries.push({
        id: `QC-${q.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'QUALITY_MAINTENANCE',
        categoryLabel: CATEGORY_LABELS.QUALITY_MAINTENANCE,
        actionType: q.decision === 'REJECT' ? 'STATUS_CHANGE' : 'POST',
        actionLabel: 'برگه بازرسی کنترل کیفیت (QC)',
        documentNumber: q.inspectionNumber || q.id,
        title: `بازرسی کیفی ${q.partName || q.partCode || ''}`.trim(),
        description: `نوع بازرسی: ${q.inspectionType} | قطعه: ${q.partName || '—'} (${q.partCode || '—'}) | نتیجه: ${q.decision || q.status}`,
        actorName: q.inspectorName || 'بازرس کنترل کیفیت',
        statusLabel: q.decision === 'ACCEPT' || q.decision === 'APPROVED' ? 'تایید کیفی' : q.decision === 'REJECT' ? 'مردود / قرنطینه' : 'در حال بررسی',
        statusTone: q.decision === 'ACCEPT' || q.decision === 'APPROVED' ? 'positive' : q.decision === 'REJECT' ? 'negative' : 'critical',
        partCode: q.partCode,
        partName: q.partName,
        entityName: 'QualityInspection',
        entityId: q.id,
      });
    }

    for (const ncr of dbNcrs as any[]) {
      const dt = safeDate(ncr.updatedAt || ncr.createdAt);
      entries.push({
        id: `NCR-${ncr.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'QUALITY_MAINTENANCE',
        categoryLabel: CATEGORY_LABELS.QUALITY_MAINTENANCE,
        actionType: 'CREATE',
        actionLabel: 'گزارش عدم انطباق (NCR)',
        documentNumber: ncr.ncrNumber || ncr.id,
        title: ncr.title || `عدم انطباق ${ncr.defectLabelFa || ''}`,
        description: `عیب: ${ncr.defectLabelFa || ncr.defectCode || '—'} | شدت: ${ncr.severity} | وضعیت تصمیم: ${ncr.disposition || ncr.status}`,
        actorName: 'کنترل کیفیت (QC)',
        statusLabel: ncr.status === 'CLOSED' ? 'بسته‌شده' : 'باز / پیگیری',
        statusTone: ncr.status === 'CLOSED' ? 'positive' : 'negative',
        entityName: 'QualityNonconformance',
        entityId: ncr.id,
      });
    }

    // 8. Production Plans & Customer Orders
    for (const pl of dbPlans as any[]) {
      const dt = safeDate(pl.updatedAt || pl.createdAt);
      entries.push({
        id: `PLN-${pl.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'PLANNING_SALES',
        categoryLabel: CATEGORY_LABELS.PLANNING_SALES,
        actionType: pl.status === 'APPROVED' ? 'POST' : 'CREATE',
        actionLabel: 'برنامه جامع تولید (MPS)',
        documentNumber: pl.planNumber || pl.id,
        title: pl.title || 'برنامه تولید',
        description: `شماره برنامه: ${pl.planNumber} | تعداد ردیف: ${fmtNum(pl._count?.planLines || 0)}${pl.notes ? ` | شرح: ${pl.notes}` : ''}`,
        actorName: 'برنامه‌ریزی تولید',
        statusLabel: pl.status === 'APPROVED' || pl.status === 'ACTIVE' ? 'تایید و فعال' : pl.status === 'COMPLETED' ? 'تکمیل‌شده' : 'پیش‌نویس',
        statusTone: pl.status === 'APPROVED' || pl.status === 'ACTIVE' || pl.status === 'COMPLETED' ? 'positive' : 'neutral',
        entityName: 'ProductionPlan',
        entityId: pl.id,
        targetRoute: { tab: 'planning', docQuery: pl.planNumber },
      });
    }

    for (const co of dbCustomerOrders as any[]) {
      const dt = safeDate(co.updatedAt || co.createdAt);
      entries.push({
        id: `CO-${co.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'PLANNING_SALES',
        categoryLabel: CATEGORY_LABELS.PLANNING_SALES,
        actionType: 'CREATE',
        actionLabel: 'سفارش مشتری / ابلاغیه',
        documentNumber: co.orderNumber || co.id,
        title: `سفارش ${co.customer?.name || 'مشتری'}`,
        description: `مشتری: ${co.customer?.name || '—'} | قرارداد/برنامه: ${co.customerContractNumber || '—'} | تعداد ردیف: ${fmtNum(co._count?.orderLines || 0)}${co.notes ? ` | شرح: ${co.notes}` : ''}`,
        actorName: 'فروش و برنامه‌ریزی',
        statusLabel: co.documentStatus === 'CONFIRMED' ? 'تاییدشده' : 'ثبت‌شده',
        statusTone: co.documentStatus === 'CONFIRMED' ? 'positive' : 'brand',
        entityName: 'CustomerOrder',
        entityId: co.id,
        targetRoute: { tab: 'contracts', docQuery: co.orderNumber },
      });
    }
  } else {
    // In-memory / durable-disk mode
    for (const log of fallback.auditLogsStore || []) {
      const dt = safeDate(log.timestamp);
      const actionType = classifyAuditAction(log.action);
      const sourceCategory = classifyAuditCategory(log.entityName, log.action);
      entries.push({
        id: `AUD-${log.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory,
        categoryLabel: CATEGORY_LABELS[sourceCategory],
        actionType,
        actionLabel: ACTION_LABELS[actionType],
        documentNumber: String(log.entityId || log.id),
        title: translateAuditActionTitle(log.action, log.entityName),
        description: stripWtSnap(String(log.details || `${log.action} — ${log.entityName}`)),
        actorName: log.user?.displayName || log.user?.uid || 'کاربر سیستم',
        statusLabel: 'ثبت ممیزی',
        statusTone: actionType === 'DELETE' || actionType === 'REVERSE' ? 'negative' : 'brand',
        entityName: String(log.entityName || 'System'),
        entityId: String(log.entityId || log.id),
      });
    }

    for (const doc of fallback.inventoryDocsStore || []) {
      const dt = safeDate(doc.postedAt || doc.updatedAt || doc.date || doc.createdAt);
      const docTypeLabel = DOC_TYPE_LABELS[String(doc.type || doc.documentType || '').toUpperCase()] || `سند انبار (${doc.type || doc.documentType})`;
      const isRev = doc.postingStatus === 'REVERSED' || doc.type === 'REVERSAL';
      const actionType: ChangeActionType = isRev ? 'REVERSE' : doc.postingStatus === 'POSTED' ? 'POST' : 'CREATE';
      const lines = Array.isArray(doc.lines) ? doc.lines : [];
      const firstLine = lines[0];
      const lineStr = lines
        .slice(0, 3)
        .map((ln: any) => `${ln.partName || ln.partCode || 'کالا'}: ${fmtNum(ln.quantity || ln.weightKg || 0)} ${ln.unit || ''}`)
        .join('، ');
      entries.push({
        id: `INV-${doc.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'INVENTORY_DOC',
        categoryLabel: CATEGORY_LABELS.INVENTORY_DOC,
        actionType,
        actionLabel: ACTION_LABELS[actionType],
        documentNumber: String(doc.documentNumber || doc.id),
        title: docTypeLabel,
        description: `${doc.warehouseName || doc.sourceWarehouseId || 'انبار'}${doc.referenceDoc ? ` | مرجع: ${doc.referenceDoc}` : ''}${lineStr ? ` | اقلام: ${lineStr}` : ''}${doc.notes || doc.auditNote ? ` | شرح: ${stripWtSnap(doc.notes || doc.auditNote)}` : ''}`,
        actorName: doc.createdBy?.displayName || doc.postedBy?.displayName || 'انباردار',
        statusLabel: isRev ? 'ابطال معکوس' : doc.postingStatus === 'POSTED' ? 'قطعی‌شده' : 'پیش‌نویس',
        statusTone: isRev ? 'negative' : doc.postingStatus === 'POSTED' ? 'positive' : 'neutral',
        partCode: firstLine?.partCode,
        partName: firstLine?.partName,
        quantitySummary: lines.length ? `${fmtNum(lines.length)} ردیف قلم` : undefined,
        entityName: 'InventoryDocument',
        entityId: doc.id,
        targetRoute: { tab: 'inventory', inventorySubTab: 'DOCUMENTS', docQuery: doc.documentNumber },
      });
    }

    for (const mo of fallback.manufacturingOrdersStore || []) {
      const dt = safeDate(mo.updatedAt || mo.createdAt);
      const st = MO_STATUS_FA[mo.status] || { label: mo.status, tone: 'neutral' as const };
      const hasEcn = String(mo.notes || '').includes('[ECN ');
      entries.push({
        id: `MO-${mo.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: hasEcn ? 'MASTER_DATA_ECN' : 'MANUFACTURING_ORDER',
        categoryLabel: hasEcn ? CATEGORY_LABELS.MASTER_DATA_ECN : CATEGORY_LABELS.MANUFACTURING_ORDER,
        actionType: hasEcn ? 'UPDATE' : 'CREATE',
        actionLabel: hasEcn ? 'اصلاح استاندارد (ECN)' : 'دستور ساخت',
        documentNumber: mo.moNumber,
        title: `دستور ساخت ${mo.partName || mo.partCode || ''}`.trim(),
        description: `قطعه: ${mo.partName} (${mo.partCode}) | تیراژ هدف: ${fmtNum(mo.targetQuantity)} عدد | تولید سالم: ${fmtNum(mo.completedQuantity || 0)} عدد${mo.notes ? ` | شرح: ${stripWtSnap(String(mo.notes)).split('\n').slice(-1)[0]}` : ''}`,
        actorName: mo.createdBy || 'برنامه‌ریزی تولید',
        statusLabel: st.label,
        statusTone: st.tone,
        partCode: mo.partCode,
        partName: mo.partName,
        moNumber: mo.moNumber,
        quantitySummary: `${fmtNum(mo.completedQuantity || 0)} / ${fmtNum(mo.targetQuantity)} عدد`,
        entityName: 'ManufacturingOrder',
        entityId: mo.id,
        targetRoute: { tab: 'production', productionModuleTab: 'MANUFACTURING_ORDERS_LIST', docQuery: mo.moNumber, moId: mo.id },
      });
    }

    for (const log of fallback.productionLogsStore || []) {
      const dt = safeDate(log.timestamp || log.createdAt);
      const part = partMap.get(log.partId) || (log.partCode ? partMap.get(String(log.partCode).toUpperCase()) : undefined);
      const good = Math.round(Number(log.goodQty ?? log.quantity ?? 0));
      const scrap = Math.round(Number(log.scrapQty ?? 0));
      entries.push({
        id: `PLOG-${log.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'PRODUCTION_REPORT',
        categoryLabel: CATEGORY_LABELS.PRODUCTION_REPORT,
        actionType: 'POST',
        actionLabel: 'ثبت گزارش تولید',
        documentNumber: String(log.reportNumber || log.id),
        title: `گزارش عملکرد ${log.stepName || `مرحله ${log.stepNumber || 10}`}`,
        description: `دستور ساخت: ${log.moNumber || '—'} | قطعه: ${part?.name || log.partCode || '—'} | سالم: ${fmtNum(good)} عدد${scrap > 0 ? `، ضایعات: ${fmtNum(scrap)} عدد` : ''}${log.notes ? ` | شرح: ${stripWtSnap(log.notes)}` : ''}`,
        actorName: log.operatorName || 'اپراتور تولید',
        statusLabel: 'ثبت قطعی',
        statusTone: scrap > 0 ? 'critical' : 'positive',
        partCode: log.partCode || part?.code,
        partName: part?.name,
        moNumber: log.moNumber,
        quantitySummary: `${fmtNum(good)} سالم${scrap > 0 ? ` / ${fmtNum(scrap)} ضایعات` : ''}`,
        entityName: 'ProductionReport',
        entityId: String(log.id),
        targetRoute: { tab: 'reports', reportSubTab: 'production_log_report', docQuery: log.moNumber || '' },
      });
    }

    for (const tr of fallback.wipTransfersStore || []) {
      const dt = safeDate(tr.receivedAt || tr.createdAt);
      entries.push({
        id: `TRF-${tr.id}`,
        timestamp: dt.toISOString(),
        gregorianDate: toIsoDate(dt),
        jalaliDate: formatToJalali(dt.toISOString()),
        timeStr: toTimeStr(dt),
        sourceCategory: 'WIP_TRANSFER',
        categoryLabel: CATEGORY_LABELS.WIP_TRANSFER,
        actionType: tr.status === 'REJECTED' ? 'REVERSE' : 'POST',
        actionLabel: 'جابه‌جایی WIP',
        documentNumber: tr.transferNumber || tr.id,
        title: `انتقال WIP: ${tr.fromStepName || ''} ← ${tr.toStepName || ''}`,
        description: `دستور ساخت: ${tr.moNumber || '—'} | قطعه: ${tr.partName || '—'} | تعداد: ${fmtNum(tr.quantity)} عدد`,
        actorName: tr.approvedBy || tr.createdBy || 'سرپرست خط',
        statusLabel: tr.status === 'APPROVED' || tr.status === 'AUTO_TRANSFERRED' ? 'تاییدشده' : 'ثبت‌شده',
        statusTone: tr.status === 'REJECTED' ? 'negative' : 'positive',
        partCode: tr.partCode,
        partName: tr.partName,
        moNumber: tr.moNumber,
        quantitySummary: `${fmtNum(tr.quantity)} عدد`,
        entityName: 'ProductionTransfer',
        entityId: tr.id,
        targetRoute: { tab: 'wip', wipSubTab: 'UNIFIED_DIRECTORY', moId: tr.moId },
      });
    }
  }

  // Sort newest first
  entries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  // Compute summary stats BEFORE filtering
  const categoryCounts: Record<string, number> = {};
  const actorsSet = new Set<string>();
  for (const item of entries) {
    categoryCounts[item.sourceCategory] = (categoryCounts[item.sourceCategory] || 0) + 1;
    if (item.actorName && item.actorName.trim()) {
      actorsSet.add(item.actorName.trim());
    }
  }

  // Apply filters
  const q = String(query.search || '').trim().toLowerCase();
  const cat = String(query.category || 'ALL').trim().toUpperCase();
  const act = String(query.actionType || 'ALL').trim().toUpperCase();
  const actorFilter = String(query.actor || 'ALL').trim();
  const startDay = String(query.startDate || '').trim();
  const endDay = String(query.endDate || '').trim();

  let filtered = entries.filter(item => {
    if (cat && cat !== 'ALL' && item.sourceCategory !== cat) return false;
    if (act && act !== 'ALL' && item.actionType !== act) return false;
    if (actorFilter && actorFilter !== 'ALL' && item.actorName !== actorFilter) return false;
    if (startDay && item.gregorianDate < startDay) return false;
    if (endDay && item.gregorianDate > endDay) return false;
    if (q) {
      const hay = [
        item.documentNumber,
        item.title,
        item.description,
        item.actorName,
        item.partCode,
        item.partName,
        item.moNumber,
        item.categoryLabel,
        item.actionLabel,
        item.jalaliDate,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const maxLimit = Math.min(2000, Math.max(50, Number(query.limit) || 500));
  const filteredCount = filtered.length;
  filtered = filtered.slice(0, maxLimit);

  return {
    source: useDb ? 'POSTGRESQL' : 'IN_MEMORY_SNAPSHOT',
    totalCount: entries.length,
    filteredCount,
    categoryCounts,
    actors: Array.from(actorsSet).sort((a, b) => a.localeCompare(b, 'fa')),
    data: filtered,
  };
}
