import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ScrollText,
  RefreshCw,
  Search,
  Download,
  Eye,
  ExternalLink,
  X,
  Calendar,
  User,
  Filter,
  FileText,
  Layers,
  AlertTriangle,
  SlidersHorizontal,
} from 'lucide-react';
import { useErpRouter } from '../../context/RouterContext';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { exportToCsv } from '../../utils/csvExport';
import {
  FioriDataTable,
  FioriDialog,
  FioriKpiStrip,
  FioriMessageStrip,
  FioriObjectStatus,
  FioriToolbar,
  type FioriStatusTone,
  type FioriTableColumn,
} from '../fiori/ui';
import { EmptyState } from '../common/EmptyState';

type ChangeDocumentCategory =
  | 'INVENTORY_DOC'
  | 'MANUFACTURING_ORDER'
  | 'PRODUCTION_REPORT'
  | 'WIP_TRANSFER'
  | 'COIL_MOVEMENT'
  | 'MASTER_DATA_ECN'
  | 'PLANNING_SALES'
  | 'QUALITY_MAINTENANCE'
  | 'SYSTEM_AUDIT';

type ChangeActionType =
  | 'CREATE'
  | 'UPDATE'
  | 'POST'
  | 'REVERSE'
  | 'DELETE'
  | 'STATUS_CHANGE';

interface SystemChangeDocumentEntry {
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
  statusTone?: FioriStatusTone;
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

const CATEGORY_OPTIONS: Array<{ id: 'ALL' | ChangeDocumentCategory; label: string; shortLabel: string }> = [
  { id: 'ALL', label: 'همه اسناد و تغییرات سیستم', shortLabel: 'همه موارد' },
  { id: 'INVENTORY_DOC', label: 'اسناد انبار (رسید / حواله / انتقال)', shortLabel: 'اسناد انبار' },
  { id: 'MANUFACTURING_ORDER', label: 'دستورات ساخت (MO)', shortLabel: 'دستورات ساخت' },
  { id: 'PRODUCTION_REPORT', label: 'گزارش تولید و کارکرد کارگاه', shortLabel: 'گزارش تولید' },
  { id: 'WIP_TRANSFER', label: 'انتقال بین‌مرحله‌ای (WIP)', shortLabel: 'انتقال WIP' },
  { id: 'COIL_MOVEMENT', label: 'تحویل و برگشت کلاف / ورق', shortLabel: 'گردش کلاف' },
  { id: 'MASTER_DATA_ECN', label: 'تغییرات مهندسی (ECN) و اطلاعات پایه', shortLabel: 'تغییرات ECN / پایه' },
  { id: 'PLANNING_SALES', label: 'برنامه‌ریزی (MPS) و سفارش مشتری', shortLabel: 'برنامه‌ریزی و فروش' },
  { id: 'QUALITY_MAINTENANCE', label: 'کنترل کیفیت (QC) و نت', shortLabel: 'کیفیت و نت' },
  { id: 'SYSTEM_AUDIT', label: 'سایر تغییرات و ممیزی سیستم', shortLabel: 'سایر ممیزی‌ها' },
];

const ACTION_OPTIONS: Array<{ id: 'ALL' | ChangeActionType; label: string }> = [
  { id: 'ALL', label: 'همه نوع عملیات‌ها' },
  { id: 'CREATE', label: 'ثبت سند جدید / ایجاد' },
  { id: 'POST', label: 'ثبت قطعی / تایید' },
  { id: 'UPDATE', label: 'ویرایش / اصلاح استاندارد (ECN)' },
  { id: 'REVERSE', label: 'ابطال معکوس / لغو' },
  { id: 'DELETE', label: 'حذف و بازگشت موجودی' },
  { id: 'STATUS_CHANGE', label: 'تغییر وضعیت' },
];

const FIELD_LABEL_FA: Record<string, string> = {
  documentNumber: 'شماره سند',
  documentType: 'نوع سند',
  warehouse: 'انبار',
  referenceNumber: 'شماره مرجع',
  postingStatus: 'وضعیت ثبت',
  linesCount: 'تعداد ردیف اقلام',
  moNumber: 'شماره دستور ساخت',
  partCode: 'کد قطعه',
  partName: 'نام قطعه',
  targetQty: 'تیراژ هدف (عدد)',
  completedQty: 'تعداد تکمیل‌شده (عدد)',
  unitWeightKg: 'وزن خالص واحد (کیلوگرم)',
  planLineQty: 'تیراژ ردیف برنامه (MPS)',
  updatePartMasterWeight: 'بروزرسانی وزن در کاتالوگ پایه',
  syncLinkedMpsPlanLine: 'هماهنگ‌سازی با برنامه تولید (MPS)',
  preserveHistoricalReports: 'حفظ سوابق ثبت‌شده قبلی',
  recalculateMoHistoricalWeights: 'بازمحاسبه وزن گزارش‌های همین MO',
  reportNumber: 'شماره گزارش',
  operation: 'ایستگاه عملیاتی',
  machine: 'دستگاه / پرس',
  goodQuantity: 'تعداد سالم',
  scrapQuantity: 'تعداد ضایعات',
  reworkQuantity: 'تعداد دوباره‌کاری',
  status: 'وضعیت',
  reason: 'علت ثبت / اصلاح',
  notes: 'شرح و یادداشت',
  auditNote: 'یادداشت ممیزی',
};

function formatFieldVal(val: any): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'بله' : 'خیر';
  if (typeof val === 'number') return formatNumber(val);
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function getCategoryTone(cat: ChangeDocumentCategory): FioriStatusTone {
  switch (cat) {
    case 'INVENTORY_DOC':
      return 'brand';
    case 'MANUFACTURING_ORDER':
      return 'positive';
    case 'PRODUCTION_REPORT':
      return 'positive';
    case 'MASTER_DATA_ECN':
      return 'critical';
    case 'WIP_TRANSFER':
    case 'COIL_MOVEMENT':
      return 'brand';
    case 'QUALITY_MAINTENANCE':
      return 'negative';
    default:
      return 'neutral';
  }
}

export const SystemChangeLogView: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const router = useErpRouter();
  const [entries, setEntries] = useState<SystemChangeDocumentEntry[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [filteredCount, setFilteredCount] = useState(0);
  const [categoryCounts, setCategoryCounts] = useState<Record<string, number>>({});
  const [actors, setActors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState(() => router.route.docQuery || '');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | ChangeDocumentCategory>('ALL');
  const [actionFilter, setActionFilter] = useState<'ALL' | ChangeActionType>('ALL');
  const [actorFilter, setActorFilter] = useState<string>('ALL');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [datePreset, setDatePreset] = useState<'ALL' | 'TODAY' | '7D' | '30D' | 'CUSTOM'>('ALL');

  // Detail Modal
  const [selectedEntry, setSelectedEntry] = useState<SystemChangeDocumentEntry | null>(null);

  useEffect(() => {
    if (router.route.docQuery && router.route.docQuery !== searchQuery) {
      setSearchQuery(router.route.docQuery);
    }
  }, [router.route.docQuery]);

  const fetchChangeLog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);
      if (actionFilter !== 'ALL') qs.set('actionType', actionFilter);
      if (actorFilter !== 'ALL') qs.set('actor', actorFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());
      if (startDate) qs.set('startDate', startDate);
      if (endDate) qs.set('endDate', endDate);
      qs.set('limit', '600');

      const res = await fetch(`/api/system/change-document-log?${qs.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در دریافت لیست تغییرات و اسناد سیستم');
      }
      setEntries(Array.isArray(json.data) ? json.data : []);
      setTotalCount(Number(json.totalCount || 0));
      setFilteredCount(Number(json.filteredCount || 0));
      setCategoryCounts(json.categoryCounts || {});
      setActors(Array.isArray(json.actors) ? json.actors : []);
    } catch (err: any) {
      setError(err?.message || 'خطا در ارتباط با سرور هنگام بارگذاری دفتر تغییرات و اسناد');
    } finally {
      setLoading(false);
    }
  }, [categoryFilter, actionFilter, actorFilter, searchQuery, startDate, endDate]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      fetchChangeLog();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [fetchChangeLog]);

  useEffect(() => {
    const onMasterUpdate = () => {
      fetchChangeLog();
    };
    window.addEventListener('kpims-master-data-updated', onMasterUpdate);
    return () => window.removeEventListener('kpims-master-data-updated', onMasterUpdate);
  }, [fetchChangeLog]);

  const applyDatePreset = (preset: 'ALL' | 'TODAY' | '7D' | '30D') => {
    setDatePreset(preset);
    if (preset === 'ALL') {
      setStartDate('');
      setEndDate('');
      return;
    }
    const now = new Date();
    const endIso = now.toISOString().slice(0, 10);
    const start = new Date(now);
    if (preset === '7D') start.setDate(start.getDate() - 6);
    if (preset === '30D') start.setDate(start.getDate() - 29);
    setStartDate(start.toISOString().slice(0, 10));
    setEndDate(endIso);
  };

  const handleResetFilters = () => {
    setSearchQuery('');
    setCategoryFilter('ALL');
    setActionFilter('ALL');
    setActorFilter('ALL');
    setStartDate('');
    setEndDate('');
    setDatePreset('ALL');
  };

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    categoryFilter !== 'ALL' ||
    actionFilter !== 'ALL' ||
    actorFilter !== 'ALL' ||
    Boolean(startDate) ||
    Boolean(endDate);

  const navigateToTarget = useCallback(
    (entry: SystemChangeDocumentEntry) => {
      if (!entry.targetRoute) return;
      router.navigate({
        tab: entry.targetRoute.tab as any,
        ...(entry.targetRoute.inventorySubTab ? { inventorySubTab: entry.targetRoute.inventorySubTab as any } : {}),
        ...(entry.targetRoute.productionModuleTab
          ? { productionModuleTab: entry.targetRoute.productionModuleTab as any }
          : {}),
        ...(entry.targetRoute.wipSubTab ? { wipSubTab: entry.targetRoute.wipSubTab as any } : {}),
        ...(entry.targetRoute.planningSubTab ? { planningSubTab: entry.targetRoute.planningSubTab as any } : {}),
        ...(entry.targetRoute.masterSubSection ? { masterSubSection: entry.targetRoute.masterSubSection as any } : {}),
        ...(entry.targetRoute.reportSubTab ? { reportSubTab: entry.targetRoute.reportSubTab as any } : {}),
        ...(entry.targetRoute.docQuery ? { docQuery: entry.targetRoute.docQuery } : {}),
        ...(entry.targetRoute.moId ? { moId: entry.targetRoute.moId } : {}),
      });
    },
    [router],
  );

  const handleExportCsv = () => {
    const headers = [
      'تاریخ شمسی',
      'ساعت',
      'حوزه سند',
      'نوع عملیات',
      'شماره سند',
      'عنوان',
      'شرح کامل',
      'کد قطعه',
      'نام قطعه',
      'شماره دستور ساخت',
      'مقدار خلاصه',
      'کاربر مسئول',
      'وضعیت',
    ];
    const rows = entries.map(item => [
      item.jalaliDate,
      item.timeStr,
      item.categoryLabel,
      item.actionLabel,
      item.documentNumber,
      item.title,
      item.description,
      item.partCode || '',
      item.partName || '',
      item.moNumber || '',
      item.quantitySummary || '',
      item.actorName,
      item.statusLabel || '',
    ]);
    exportToCsv(`system-change-document-log-${new Date().toISOString().slice(0, 10)}`, headers, rows);
  };

  const reversedOrDeletedCount = useMemo(
    () => entries.filter(e => e.actionType === 'REVERSE' || e.actionType === 'DELETE').length,
    [entries],
  );

  const kpiItems = useMemo(
    () => [
      {
        id: 'total',
        label: 'کل اسناد و تغییرات ثبت‌شده',
        value: formatNumber(totalCount),
        unit: hasActiveFilters ? `(${formatNumber(filteredCount)} منطبق با فیلتر)` : 'رکورد کل سیستم',
        tone: 'brand' as const,
        icon: <ScrollText className="w-4 h-4" />,
      },
      {
        id: 'inv',
        label: 'اسناد انبار (رسید / حواله / انتقال)',
        value: formatNumber(categoryCounts.INVENTORY_DOC || 0),
        unit: 'سند انبارداری',
        tone: 'neutral' as const,
        icon: <FileText className="w-4 h-4" />,
        onClick: () => setCategoryFilter(prev => (prev === 'INVENTORY_DOC' ? 'ALL' : 'INVENTORY_DOC')),
      },
      {
        id: 'prod',
        label: 'دستورات ساخت و گزارش‌های تولید',
        value: formatNumber(
          (categoryCounts.MANUFACTURING_ORDER || 0) + (categoryCounts.PRODUCTION_REPORT || 0),
        ),
        unit: 'MO و کارکرد خط',
        tone: 'positive' as const,
        icon: <Layers className="w-4 h-4" />,
        onClick: () => setCategoryFilter(prev => (prev === 'PRODUCTION_REPORT' ? 'ALL' : 'PRODUCTION_REPORT')),
      },
      {
        id: 'ecn',
        label: 'تغییرات مهندسی (ECN) و اطلاعات پایه',
        value: formatNumber(categoryCounts.MASTER_DATA_ECN || 0),
        unit: 'اصلاح وزن/تیراژ/پایه',
        tone: 'critical' as const,
        icon: <SlidersHorizontal className="w-4 h-4" />,
        onClick: () => setCategoryFilter(prev => (prev === 'MASTER_DATA_ECN' ? 'ALL' : 'MASTER_DATA_ECN')),
      },
      {
        id: 'rev',
        label: 'ابطال معکوس و حذف‌ها (در نمای فعلی)',
        value: formatNumber(reversedOrDeletedCount),
        unit: 'مورد کنترلی ممیزی',
        tone: reversedOrDeletedCount > 0 ? ('negative' as const) : ('neutral' as const),
        icon: <AlertTriangle className="w-4 h-4" />,
        onClick: () => setActionFilter(prev => (prev === 'REVERSE' ? 'ALL' : 'REVERSE')),
      },
    ],
    [totalCount, filteredCount, hasActiveFilters, categoryCounts, reversedOrDeletedCount],
  );

  const columns = useMemo<FioriTableColumn<SystemChangeDocumentEntry>[]>(
    () => [
      {
        key: 'timestamp',
        header: 'تاریخ و ساعت',
        sortable: true,
        sortValue: row => row.timestamp,
        width: '7.5rem',
        nowrap: true,
        render: row => (
          <div className="font-mono tabular-nums text-[11px]">
            <div className="font-semibold text-[var(--fiori-text-primary)]">
              {toPersianDigits(row.jalaliDate)}
            </div>
            <div className="text-[10px] text-[var(--fiori-text-muted)]">
              ساعت {toPersianDigits(row.timeStr)}
            </div>
          </div>
        ),
      },
      {
        key: 'category',
        header: 'حوزه و نوع عملیات',
        sortable: true,
        sortValue: row => row.categoryLabel,
        width: '10.5rem',
        render: row => (
          <div className="space-y-1">
            <FioriObjectStatus tone={getCategoryTone(row.sourceCategory)} label={row.categoryLabel} size="sm" />
            <div className="text-[10px] text-[var(--fiori-text-secondary)] font-medium">
              {row.actionLabel}
            </div>
          </div>
        ),
      },
      {
        key: 'documentNumber',
        header: 'شماره سند / مرجع',
        sortable: true,
        sortValue: row => row.documentNumber,
        width: '9.5rem',
        nowrap: true,
        render: row => (
          <div className="space-y-0.5">
            {row.targetRoute ? (
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  navigateToTarget(row);
                }}
                className="sap-doc-link font-mono text-[11px] font-bold fiori-ltr-code inline-flex items-center gap-1 cursor-pointer"
                title="مشاهده در صفحه مربوطه"
              >
                <span>{row.documentNumber}</span>
                <ExternalLink className="w-3 h-3 shrink-0" />
              </button>
            ) : (
              <span className="font-mono text-[11px] font-bold text-[var(--fiori-text-primary)] fiori-ltr-code">
                {row.documentNumber}
              </span>
            )}
            {row.moNumber && row.moNumber !== row.documentNumber && (
              <div className="text-[10px] text-[var(--fiori-text-muted)] font-mono fiori-ltr-code">
                {row.moNumber}
              </div>
            )}
          </div>
        ),
      },
      {
        key: 'description',
        header: 'عنوان و شرح کامل تغییر / سند',
        render: row => (
          <div className="space-y-0.5 min-w-[240px] max-w-[460px]">
            <div className="font-semibold text-xs text-[var(--fiori-text-primary)]">
              {row.title}
            </div>
            <div className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed line-clamp-2">
              {row.description}
            </div>
            {(row.partCode || row.quantitySummary) && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[10px] text-[var(--fiori-text-muted)]">
                {row.partCode && (
                  <span className="font-mono fiori-ltr-code px-1.5 py-0.2 rounded bg-[var(--fiori-surface-subtle)] border border-[var(--fiori-border-subtle)] text-[var(--fiori-text-secondary)]">
                    {row.partCode}
                  </span>
                )}
                {row.quantitySummary && (
                  <span className="font-semibold text-[var(--fiori-brand)]">
                    {row.quantitySummary}
                  </span>
                )}
              </div>
            )}
          </div>
        ),
      },
      {
        key: 'actorName',
        header: 'کاربر / مسئول',
        sortable: true,
        sortValue: row => row.actorName,
        width: '8rem',
        hideBelow: 'md',
        render: row => (
          <span className="text-[11px] font-medium text-[var(--fiori-text-primary)]">
            {row.actorName}
          </span>
        ),
      },
      {
        key: 'statusLabel',
        header: 'وضعیت',
        width: '6.5rem',
        nowrap: true,
        render: row => (
          <FioriObjectStatus
            tone={row.statusTone || 'neutral'}
            label={row.statusLabel || 'ثبت‌شده'}
            size="sm"
          />
        ),
      },
      {
        key: 'actions',
        header: 'جزئیات',
        align: 'center',
        width: '4.5rem',
        nowrap: true,
        render: row => (
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              setSelectedEntry(row);
            }}
            className="sap-btn-standard p-1.5 text-[var(--fiori-brand)] cursor-pointer inline-flex items-center"
            title="مشاهده شرح کامل و مقایسه مقادیر قبل و بعد"
            aria-label="مشاهده جزئیات"
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
        ),
      },
    ],
    [navigateToTarget],
  );

  // Build unified diff keys for detail dialog
  const detailDiffRows = useMemo(() => {
    if (!selectedEntry) return [];
    const oldObj = selectedEntry.oldValues && typeof selectedEntry.oldValues === 'object' ? selectedEntry.oldValues : {};
    const newObj = selectedEntry.newValues && typeof selectedEntry.newValues === 'object' ? selectedEntry.newValues : {};
    const keys = Array.from(new Set([...Object.keys(oldObj), ...Object.keys(newObj)]));
    return keys.map(k => ({
      key: k,
      label: FIELD_LABEL_FA[k] || k,
      before: k in oldObj ? formatFieldVal(oldObj[k]) : '—',
      after: k in newObj ? formatFieldVal(newObj[k]) : '—',
      changed:
        k in oldObj && k in newObj && formatFieldVal(oldObj[k]) !== formatFieldVal(newObj[k]),
    }));
  }, [selectedEntry]);

  return (
    <div className="space-y-4" dir="rtl">
      {!embedded && (
        <div className="fiori-surface-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] flex items-center justify-center shrink-0">
              <ScrollText className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm lg:text-base font-semibold text-[var(--fiori-text-primary)]">
                دفتر جامع تغییرات و اسناد سیستم (System Audit & Document Ledger)
              </h2>
              <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
                ردیابی یکپارچه کلیه اسناد انبار، دستورات ساخت، گزارش‌های تولید، انتقال‌های WIP، اصلاحات مهندسی (ECN) و تغییرات سیستم با شرح کامل
              </p>
            </div>
          </div>
        </div>
      )}

      {/* KPI Strip */}
      <FioriKpiStrip items={kpiItems} />

      {/* Dedicated Filter Bar */}
      <div className="fiori-surface-card p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--fiori-text-primary)]">
            <Filter className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>فیلترهای تخصصی دفتر تغییرات و اسناد</span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: 'همه زمان‌ها' },
                { id: 'TODAY', label: 'امروز' },
                { id: '7D', label: '۷ روز اخیر' },
                { id: '30D', label: '۳۰ روز اخیر' },
              ] as const
            ).map(p => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyDatePreset(p.id)}
                className={`px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border text-[11px] cursor-pointer transition-colors ${
                  datePreset === p.id
                    ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border-[var(--fiori-brand)] font-semibold'
                    : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-[var(--fiori-border-default)] hover:border-[var(--fiori-brand)]'
                }`}
              >
                {p.label}
              </button>
            ))}

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 text-[var(--fiori-negative)] cursor-pointer"
              >
                <X className="w-3 h-3" />
                <span>پاک‌کردن فیلترها</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={entries.length === 0}
              className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>خروجی اکسل</span>
            </button>

            <button
              type="button"
              onClick={fetchChangeLog}
              disabled={loading}
              className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>بروزرسانی</span>
            </button>
          </div>
        </div>

        {/* Filter Controls Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
          {/* Free-text search */}
          <div className="lg:col-span-2 relative">
            <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="جستجو در شماره سند، MO، کد/نام قطعه، کاربر یا شرح..."
              className="fiori-input w-full pr-8 pl-2.5 py-1.5 text-xs"
            />
          </div>

          {/* Domain / Document Category */}
          <select
            value={categoryFilter}
            onChange={e => setCategoryFilter(e.target.value as 'ALL' | ChangeDocumentCategory)}
            aria-label="فیلتر حوزه سند"
            className="fiori-input px-2.5 py-1.5 text-xs cursor-pointer"
          >
            {CATEGORY_OPTIONS.map(opt => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
                {opt.id !== 'ALL' && categoryCounts[opt.id]
                  ? ` (${toPersianDigits(categoryCounts[opt.id])})`
                  : ''}
              </option>
            ))}
          </select>

          {/* Action Type */}
          <select
            value={actionFilter}
            onChange={e => setActionFilter(e.target.value as 'ALL' | ChangeActionType)}
            aria-label="فیلتر نوع عملیات"
            className="fiori-input px-2.5 py-1.5 text-xs cursor-pointer"
          >
            {ACTION_OPTIONS.map(opt => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          {/* Actor / User */}
          <div className="relative">
            <User className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              value={actorFilter}
              onChange={e => setActorFilter(e.target.value)}
              aria-label="فیلتر کاربر مسئول"
              className="fiori-input w-full pr-8 pl-2 py-1.5 text-xs cursor-pointer"
            >
              <option value="ALL">همه کاربران / مسئولین</option>
              {actors.map(actor => (
                <option key={actor} value={actor}>
                  {actor}
                </option>
              ))}
            </select>
          </div>

          {/* Date Range */}
          <div className="flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] shrink-0 hidden sm:block" />
            <input
              type="date"
              value={startDate}
              onChange={e => {
                setDatePreset('CUSTOM');
                setStartDate(e.target.value);
              }}
              aria-label="از تاریخ"
              title="از تاریخ"
              className="fiori-input w-full px-1.5 py-1 text-[11px] font-mono"
            />
            <span className="text-[var(--fiori-text-muted)] text-[10px]">تا</span>
            <input
              type="date"
              value={endDate}
              onChange={e => {
                setDatePreset('CUSTOM');
                setEndDate(e.target.value);
              }}
              aria-label="تا تاریخ"
              title="تا تاریخ"
              className="fiori-input w-full px-1.5 py-1 text-[11px] font-mono"
            />
          </div>
        </div>

        {/* Quick Category Bar */}
        <div className="pt-2 border-t border-[var(--fiori-border-subtle)] flex flex-wrap items-center gap-1.5">
          {CATEGORY_OPTIONS.map(cat => {
            const count = cat.id === 'ALL' ? totalCount : categoryCounts[cat.id] || 0;
            const active = categoryFilter === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategoryFilter(cat.id)}
                className={`px-2 py-0.5 rounded-[var(--fiori-radius-sm)] text-[11px] border transition-colors cursor-pointer inline-flex items-center gap-1 ${
                  active
                    ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)] font-semibold'
                    : 'bg-[var(--fiori-surface)] text-[var(--fiori-text-secondary)] border-[var(--fiori-border)] hover:border-[var(--fiori-brand)]'
                }`}
              >
                <span>{cat.shortLabel}</span>
                <span
                  className={`font-mono text-[10px] tabular-nums ${
                    active ? 'text-white/85' : 'text-[var(--fiori-text-muted)]'
                  }`}
                >
                  ({toPersianDigits(count)})
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <FioriMessageStrip tone="error" title="خطا در دریافت داده‌ها" compact>
          {error}
        </FioriMessageStrip>
      )}

      {/* Main Data Table */}
      <div className="sap-card overflow-hidden">
        <FioriToolbar
          variant="table"
          title="فهرست یکپارچه اسناد ثبت‌شده و تغییرات سیستم"
          count={filteredCount}
          countLabel="رویداد / سند"
          endContent={
            <span className="text-[11px] text-[var(--fiori-text-muted)]">
              برای مشاهده شرح کامل و مقایسه مقادیر قبل و بعد روی هر ردیف کلیک کنید
            </span>
          }
        />

        {!loading && entries.length === 0 ? (
          <div className="p-6">
            <EmptyState
              compact
              variant={hasActiveFilters ? 'SEARCH_NO_MATCH' : 'NO_DATA'}
              title={
                hasActiveFilters
                  ? 'سند یا تغییری مطابق با فیلترهای انتخاب‌شده یافت نشد'
                  : 'هنوز سند یا تغییری در سیستم ثبت نشده است'
              }
              description={
                hasActiveFilters
                  ? 'فیلتر حوزه، نوع عملیات، کاربر یا بازه تاریخ را تغییر دهید.'
                  : 'با ثبت هر سند انبار، دستور ساخت، گزارش تولید یا تغییر اطلاعات پایه، سابقه آن بلافاصله در اینجا نمایش داده می‌شود.'
              }
              actionLabel={hasActiveFilters ? 'پاک‌کردن همه فیلترها' : undefined}
              onAction={hasActiveFilters ? handleResetFilters : undefined}
            />
          </div>
        ) : (
          <FioriDataTable
            columns={columns}
            data={entries}
            rowKey={row => row.id}
            loading={loading}
            onRowClick={row => setSelectedEntry(row)}
          />
        )}
      </div>

      {/* Full Change & Document Detail Dialog */}
      <FioriDialog
        isOpen={Boolean(selectedEntry)}
        onClose={() => setSelectedEntry(null)}
        title={selectedEntry ? selectedEntry.title : 'جزئیات سند و تغییر'}
        subtitle={
          selectedEntry ? (
            <span>
              شماره سند/مرجع:{' '}
              <span className="fiori-ltr-code font-mono font-bold">
                {selectedEntry.documentNumber}
              </span>{' '}
              — {toPersianDigits(selectedEntry.jalaliDate)} ساعت{' '}
              {toPersianDigits(selectedEntry.timeStr)}
            </span>
          ) : undefined
        }
        icon={<ScrollText className="w-4 h-4" />}
        size="lg"
        footer={
          <>
            {selectedEntry?.targetRoute && (
              <button
                type="button"
                onClick={() => {
                  const target = selectedEntry;
                  setSelectedEntry(null);
                  navigateToTarget(target);
                }}
                className="sap-btn-emphasized px-4 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>باز کردن سند در صفحه مربوطه</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setSelectedEntry(null)}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
            >
              بستن
            </button>
          </>
        }
      >
        {selectedEntry && (
          <div className="space-y-4 text-xs">
            {/* Metadata Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-surface-subtle)] border border-[var(--fiori-border-subtle)]">
              <div>
                <div className="text-[10px] text-[var(--fiori-text-muted)]">حوزه سند</div>
                <div className="font-semibold text-[var(--fiori-text-primary)] mt-0.5">
                  {selectedEntry.categoryLabel}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[var(--fiori-text-muted)]">نوع عملیات</div>
                <div className="font-semibold text-[var(--fiori-brand)] mt-0.5">
                  {selectedEntry.actionLabel}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[var(--fiori-text-muted)]">مسئول / کاربر ثبت‌کننده</div>
                <div className="font-semibold text-[var(--fiori-text-primary)] mt-0.5">
                  {selectedEntry.actorName}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[var(--fiori-text-muted)]">وضعیت</div>
                <div className="mt-0.5">
                  <FioriObjectStatus
                    tone={selectedEntry.statusTone || 'neutral'}
                    label={selectedEntry.statusLabel || 'ثبت‌شده'}
                    size="sm"
                  />
                </div>
              </div>
            </div>

            {/* Full Persian Description */}
            <div className="p-3 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border)] bg-[var(--fiori-surface)] space-y-1">
              <div className="text-[11px] font-semibold text-[var(--fiori-text-secondary)]">
                شرح کامل سند / تغییر ثبت‌شده:
              </div>
              <p className="text-xs text-[var(--fiori-text-primary)] leading-relaxed whitespace-pre-wrap">
                {selectedEntry.description}
              </p>
            </div>

            {/* Before / After Comparison Table if structured values exist */}
            {detailDiffRows.length > 0 && (
              <div className="border border-[var(--fiori-border)] rounded-[var(--fiori-radius-sm)] overflow-hidden">
                <div className="px-3 py-2 bg-[var(--fiori-surface-subtle)] border-b border-[var(--fiori-border-subtle)] font-semibold text-[11px] text-[var(--fiori-text-primary)]">
                  جزئیات فیلدها و مقایسه مقادیر قبل و بعد از تغییر
                </div>
                <table className="sap-table-compact w-full text-right text-xs">
                  <thead>
                    <tr>
                      <th>فیلد</th>
                      {selectedEntry.oldValues && <th>مقدار قبلی</th>}
                      <th>مقدار ثبت‌شده / جدید</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                    {detailDiffRows.map(r => (
                      <tr
                        key={r.key}
                        className={r.changed ? 'bg-[var(--fiori-critical-bg)]/40' : ''}
                      >
                        <td className="font-medium text-[var(--fiori-text-secondary)]">
                          {r.label}
                        </td>
                        {selectedEntry.oldValues && (
                          <td className="font-mono text-[var(--fiori-text-muted)]">
                            {r.before}
                          </td>
                        )}
                        <td className="font-mono font-semibold text-[var(--fiori-text-primary)]">
                          {r.after}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </FioriDialog>
    </div>
  );
};
