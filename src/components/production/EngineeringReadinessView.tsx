import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ClipboardCheck,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  GitBranch,
  ListTree,
  Play,
  Scissors,
  RefreshCw,
  Search,
  ChevronDown,
  ChevronLeft,
  Warehouse,
  ExternalLink,
  Download,
  Layers,
  Wrench,
  Sparkles,
  ArrowUpLeft,
  Info,
} from 'lucide-react';
import { useErpRouter } from '../../context/RouterContext';
import { formatNumber, toPersianDigits, exportToCsv } from '../../utils/formatters';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { FioriDialog, FioriMessageStrip } from '../fiori/ui';
import { EmptyState } from '../common/EmptyState';
import { getActiveFactoryUser } from '../../utils/userDirectoryStorage';
import {
  CUTTING_PREFILL_STORAGE_KEY,
  type CuttingProgramPrefillPayload,
} from './CoilCuttingProgramView';

export interface EngineeringReadinessViewProps {
  onRefreshData?: () => void;
}

type ReadinessStatus = 'READY' | 'MISSING_BOM' | 'MISSING_ROUTING' | 'INCOMPLETE';

interface ReadinessOperationPreview {
  stepNumber: string;
  operationName: string;
  processType?: string;
  machineName?: string;
  isCoProductSplit?: boolean;
}

interface ReadinessBomItem {
  componentPartId: string;
  componentPartCode: string;
  componentPartName: string;
  componentCategory: string;
  componentType: string;
  quantityPerAssembly: number;
  unit: string;
  grossWeightKg: number;
  netWeightKg: number;
  subMoRequired: boolean;
  hasSubRouting: boolean;
  isRawMaterial: boolean;
}

interface ReadinessPrimaryRawMaterial {
  partId: string;
  partCode: string;
  partName: string;
  materialGrade: string;
  thicknessMm: number;
  widthMm: number;
  grossWeightPerUnitKg: number;
  activeCoilsCount: number;
  activeCoilsRemainingKg: number;
}

interface ReadinessOpenMo {
  id: string;
  moNumber: string;
  partId: string;
  partCode: string;
  status: string;
  targetQuantity: number;
}

interface ReadinessPartItem {
  partId: string;
  partCode: string;
  partName: string;
  category: string;
  carModel: string;
  unit: string;
  weightNetKg: number;
  weightGrossKg: number;
  readinessStatus: ReadinessStatus;
  missingReasons: string[];
  hasRouting: boolean;
  routingId: string | null;
  routingCode: string | null;
  routingName: string | null;
  operationsCount: number;
  operationsPreview: ReadinessOperationPreview[];
  hasBom: boolean;
  bomId: string | null;
  bomVersion: string | null;
  bomItemsCount: number;
  bomTotalGrossWeightKg: number;
  bomTotalNetWeightKg: number;
  bomItems: ReadinessBomItem[];
  primaryRawMaterial: ReadinessPrimaryRawMaterial | null;
  openMosCount: number;
  openMos: ReadinessOpenMo[];
  hasCuttingSpec: boolean;
  defaultCutDimensionMm: number | null;
  piecesPerStrip: number | null;
}

interface ReadinessSummary {
  totalParts: number;
  readyCount: number;
  missingBomCount: number;
  missingRoutingCount: number;
  incompleteCount: number;
  readyWithCoilStockCount: number;
  completionPercent: number;
}

const STATUS_BADGE: Record<
  ReadinessStatus,
  { label: string; shortLabel: string; cls: string; icon: React.FC<{ className?: string }> }
> = {
  READY: {
    label: 'آماده تولید (مسیر + BOM تکمیل)',
    shortLabel: 'آماده تولید',
    cls: 'bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border-[var(--fiori-positive-border)]',
    icon: CheckCircle2,
  },
  MISSING_BOM: {
    label: 'دارای مسیر — بدون BOM',
    shortLabel: 'بدون BOM',
    cls: 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border-[var(--fiori-critical-border)]',
    icon: AlertTriangle,
  },
  MISSING_ROUTING: {
    label: 'دارای BOM — بدون مسیر تولید',
    shortLabel: 'بدون مسیر',
    cls: 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border-[var(--fiori-critical-border)]',
    icon: AlertTriangle,
  },
  INCOMPLETE: {
    label: 'ناقص (بدون مسیر و بدون BOM)',
    shortLabel: 'ناقص',
    cls: 'bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] border-[var(--fiori-negative-border)]',
    icon: XCircle,
  },
};

const CATEGORY_LABEL: Record<string, string> = {
  FINISHED_GOOD: 'محصول نهایی (FG)',
  WIP_PART: 'نیمه‌ساخته (WIP)',
  SUB_ASSEMBLY: 'زیرمجموعه مونتاژی',
};

export const EngineeringReadinessView: React.FC<EngineeringReadinessViewProps> = ({
  onRefreshData,
}) => {
  const router = useErpRouter();
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<ReadinessPartItem[]>([]);
  const [summary, setSummary] = useState<ReadinessSummary>({
    totalParts: 0,
    readyCount: 0,
    missingBomCount: 0,
    missingRoutingCount: 0,
    incompleteCount: 0,
    readyWithCoilStockCount: 0,
    completionPercent: 0,
  });

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | ReadinessStatus | 'NEEDS_ROUTING'>('ALL');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');
  const [onlyWithActiveCoils, setOnlyWithActiveCoils] = useState(false);
  const [expandedPartIds, setExpandedPartIds] = useState<Record<string, boolean>>({});

  // Quick Launch MO Modal
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const [launchTarget, setLaunchTarget] = useState<ReadinessPartItem | null>(null);
  const [targetQty, setTargetQty] = useState<string>('1000');
  const [startDateIso, setStartDateIso] = useState<string>(todayIso);
  const [dueDateIso, setDueDateIso] = useState<string>('');
  const [moNotes, setMoNotes] = useState<string>('');
  const [creatingMo, setCreatingMo] = useState(false);

  // Page feedback banner
  const [notice, setNotice] = useState<{
    tone: 'success' | 'warning' | 'error' | 'info';
    title: string;
    detail?: string;
    createdMoId?: string;
    createdMoNumber?: string;
    launchedPart?: ReadinessPartItem;
    launchedQty?: number;
  } | null>(null);

  const loadReadiness = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/engineering/readiness');
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.message || 'بارگذاری گزارش آمادگی مسیر تولید و BOM ناموفق بود');
      }
      setSummary(json.data.summary);
      setItems(Array.isArray(json.data.items) ? json.data.items : []);
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در دریافت وضعیت آمادگی تولید',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadReadiness();
  }, [loadReadiness]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter(item => {
      if (statusFilter === 'NEEDS_ROUTING') {
        if (item.readinessStatus !== 'MISSING_ROUTING' && item.readinessStatus !== 'INCOMPLETE') {
          return false;
        }
      } else if (statusFilter !== 'ALL' && item.readinessStatus !== statusFilter) {
        return false;
      }

      if (categoryFilter !== 'ALL' && item.category !== categoryFilter) {
        return false;
      }

      if (onlyWithActiveCoils && !(item.primaryRawMaterial && item.primaryRawMaterial.activeCoilsCount > 0)) {
        return false;
      }

      if (!q) return true;
      const hay = [
        item.partCode,
        item.partName,
        item.carModel,
        item.routingCode || '',
        item.routingName || '',
        item.primaryRawMaterial?.partCode || '',
        item.primaryRawMaterial?.partName || '',
        item.primaryRawMaterial?.materialGrade || '',
        ...item.openMos.map(m => m.moNumber),
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [items, searchQuery, statusFilter, categoryFilter, onlyWithActiveCoils]);

  const toggleExpand = (partId: string) => {
    setExpandedPartIds(prev => ({ ...prev, [partId]: !prev[partId] }));
  };

  const handleOpenLaunchMoModal = (item: ReadinessPartItem) => {
    setLaunchTarget(item);
    setTargetQty('1000');
    setStartDateIso(todayIso);
    setDueDateIso('');
    setMoNotes('');
  };

  const handleNavigateToCuttingProgram = (item: ReadinessPartItem, suggestedQty?: number) => {
    const payload: CuttingProgramPrefillPayload = {
      partId: item.partId,
      partCode: item.partCode,
      partName: item.partName,
      rawMaterialPartId: item.primaryRawMaterial?.partId || null,
      rawMaterialCode: item.primaryRawMaterial?.partCode || '',
      rawMaterialName: item.primaryRawMaterial?.partName || '',
      thicknessMm: item.primaryRawMaterial?.thicknessMm || 0,
      coilWidthMm: item.primaryRawMaterial?.widthMm || 1000,
      materialGrade: item.primaryRawMaterial?.materialGrade || '',
      cutDimensionMm: item.defaultCutDimensionMm,
      piecesPerStrip: item.piecesPerStrip,
      targetQty: suggestedQty || null,
    };
    try {
      window.sessionStorage.setItem(CUTTING_PREFILL_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
    router.navigate({
      tab: 'production',
      productionViewMode: 'ERP_WORKBENCH',
      productionModuleTab: 'COIL_CUTTING_PROGRAM',
    });
  };

  const handleConfirmCreateMo = async () => {
    if (!launchTarget) return;
    const qty = Math.round(Number(targetQty) || 0);
    if (qty <= 0) {
      setNotice({
        tone: 'warning',
        title: 'تیراژ دستور تولید (MO) باید عددی بزرگ‌تر از صفر باشد',
      });
      return;
    }

    setCreatingMo(true);
    setNotice(null);
    try {
      const user = getActiveFactoryUser();
      const res = await fetch('/api/wip/manufacturing-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partId: launchTarget.partId,
          partCode: launchTarget.partCode,
          partName: launchTarget.partName,
          routingId: launchTarget.routingId || undefined,
          bomId: launchTarget.bomId || undefined,
          targetQuantity: qty,
          startDate: startDateIso || undefined,
          dueDate: dueDateIso || undefined,
          notes:
            moNotes.trim() ||
            `ایجاد مستقیم از میز آمادگی تولید (مسیر ${launchTarget.operationsCount} مرحله‌ای + BOM)`,
          createdBy: user?.displayName || 'برنامه‌ریزی تولید',
          createdByUserId: user?.uid || undefined,
          allowCompatibilityWarnings: true,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.message || 'ایجاد دستور ساخت (MO) ناموفق بود');
      }

      const created = json.data;
      const launched = launchTarget;
      setLaunchTarget(null);
      setNotice({
        tone: 'success',
        title: `دستور ساخت ${created?.moNumber || ''} برای «${launched.partName}» به تیراژ ${formatNumber(qty)} عدد ثبت شد`,
        detail:
          'مسیر تولید (OP) و BOM به‌طور کامل متصل شده‌اند. اکنون می‌توانید مستقیم به دستور ساخت بروید یا برگه برشکاری ورق (FR-023) همین قطعه را صادر کنید.',
        createdMoId: created?.id,
        createdMoNumber: created?.moNumber,
        launchedPart: launched,
        launchedQty: qty,
      });
      onRefreshData?.();
      await loadReadiness();
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در شروع تولید و ثبت دستور ساخت (MO)',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCreatingMo(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'کد قطعه',
      'نام قطعه',
      'دسته',
      'خودرو',
      'وضعیت آمادگی',
      'تعداد مراحل مسیر تولید',
      'زنجیره عملیات',
      'تعداد اقلام BOM',
      'کد ورق ماده اولیه',
      'نام ورق ماده اولیه',
      'تعداد کویل‌پک فعال',
      'مانده ورق در انبار (kg)',
      'تعداد MO باز',
    ];
    const rowsToExport: (string | number)[][] = filteredItems.map(item => [
      item.partCode,
      item.partName,
      CATEGORY_LABEL[item.category] || item.category,
      item.carModel || '—',
      STATUS_BADGE[item.readinessStatus].label,
      item.operationsCount,
      item.operationsPreview.map(o => `${o.stepNumber}:${o.operationName}`).join(' -> ') || '—',
      item.bomItemsCount,
      item.primaryRawMaterial?.partCode || '—',
      item.primaryRawMaterial?.partName || '—',
      item.primaryRawMaterial?.activeCoilsCount ?? 0,
      item.primaryRawMaterial?.activeCoilsRemainingKg ?? 0,
      item.openMosCount,
    ]);
    exportToCsv(`engineering-readiness-${todayIso}`, headers, rowsToExport);
  };

  // Compute live material requirement inside the Quick Launch MO dialog
  const launchMaterialEstimate = useMemo(() => {
    if (!launchTarget) return null;
    const qty = Math.max(0, Math.round(Number(targetQty) || 0));
    const unitGrossKg =
      launchTarget.primaryRawMaterial?.grossWeightPerUnitKg ||
      launchTarget.bomTotalGrossWeightKg ||
      launchTarget.weightGrossKg ||
      0;
    const requiredKg = Math.round(qty * unitGrossKg * 100) / 100;
    const availableCoilKg = launchTarget.primaryRawMaterial?.activeCoilsRemainingKg ?? 0;
    const hasShortage = Boolean(
      launchTarget.primaryRawMaterial && requiredKg > 0 && requiredKg > availableCoilKg,
    );
    return {
      qty,
      unitGrossKg,
      requiredKg,
      availableCoilKg,
      hasShortage,
      shortageKg: Math.max(0, Math.round((requiredKg - availableCoilKg) * 100) / 100),
    };
  }, [launchTarget, targetQty]);

  const needsRoutingCount = summary.missingRoutingCount + summary.incompleteCount;

  return (
    <div dir="rtl" className="space-y-3 text-right">
      {/* Top SAP Fiori Horizon Header */}
      <div className="fiori-horizon-card bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-positive-bg)] border border-[var(--fiori-positive-border)] flex items-center justify-center shrink-0">
            <ClipboardCheck className="w-4 h-4 text-[var(--fiori-positive)]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                آمادگی تولید — پایش مسیر تولید (Routing) و درخت محصول (BOM)
              </h2>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-subtle)] text-[var(--fiori-text-secondary)] tabular-nums">
                تکمیل مهندسی: {toPersianDigits(summary.completionPercent)}%
              </span>
            </div>
            <p className="text-[11px] text-[var(--fiori-text-secondary)] truncate">
              تشخیص دقیق قطعات دارای مسیر و BOM کامل، اتصال زنده به موجودی کویل‌پک ورق و شروع مستقیم دستور تولید (MO) یا برشکاری (FR-023)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          <button
            type="button"
            onClick={() =>
              router.navigate({
                tab: 'production',
                productionViewMode: 'ERP_WORKBENCH',
                productionModuleTab: 'COIL_CUTTING_PROGRAM',
              })
            }
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            <Scissors className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>برنامه برشکاری (FR-023)</span>
          </button>
          <button
            type="button"
            onClick={() =>
              router.navigate({
                tab: 'production',
                productionViewMode: 'ERP_WORKBENCH',
                productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
              })
            }
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>فهرست MOها</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
            title="خروجی اکسل (CSV) گزارش آمادگی مسیر و BOM"
          >
            <Download className="w-3.5 h-3.5" />
            <span>اکسل</span>
          </button>
          <button
            type="button"
            onClick={loadReadiness}
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>به‌روزرسانی</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {notice && (
        <FioriMessageStrip
          tone={notice.tone}
          title={notice.title}
          onClose={() => setNotice(null)}
        >
          <div className="space-y-2">
            {notice.detail && <div>{notice.detail}</div>}
            {(notice.createdMoId || notice.launchedPart) && (
              <div className="flex items-center gap-2 flex-wrap pt-1">
                {notice.createdMoId && (
                  <button
                    type="button"
                    onClick={() =>
                      router.navigate({
                        tab: 'production',
                        productionViewMode: 'ERP_WORKBENCH',
                        productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
                        moId: notice.createdMoId || null,
                      })
                    }
                    className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>مشاهده دستور ساخت {notice.createdMoNumber || 'MO'}</span>
                  </button>
                )}
                {notice.launchedPart && (
                  <button
                    type="button"
                    onClick={() =>
                      handleNavigateToCuttingProgram(notice.launchedPart!, notice.launchedQty)
                    }
                    className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Scissors className="w-3 h-3 text-[var(--fiori-brand)]" />
                    <span>صدور برگه برشکاری ورق (FR-023) همین قطعه</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </FioriMessageStrip>
      )}

      {/* 4 Clickable SAP Fiori Horizon KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
        <button
          type="button"
          onClick={() => setStatusFilter('ALL')}
          className={`fiori-kpi-hover text-right rounded-[var(--fiori-radius-md)] border p-3.5 bg-[var(--fiori-bg-surface)] cursor-pointer transition-all ${
            statusFilter === 'ALL'
              ? 'border-[var(--fiori-brand)] ring-1 ring-[var(--fiori-brand)]/20'
              : 'border-[var(--fiori-border-default)]'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span className="font-semibold">کل قطعات تولیدی</span>
            <Layers className="w-4 h-4 text-[var(--fiori-brand)]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono text-[var(--fiori-text-primary)]">
              {formatNumber(summary.totalParts)}
            </span>
            <span className="text-[11px] font-semibold text-[var(--fiori-brand)]">
              {toPersianDigits(summary.completionPercent)}% تکمیل
            </span>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--fiori-positive)] transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(0, summary.completionPercent))}%` }}
            />
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('READY')}
          className={`fiori-kpi-hover text-right rounded-[var(--fiori-radius-md)] border p-3.5 bg-[var(--fiori-bg-surface)] cursor-pointer transition-all ${
            statusFilter === 'READY'
              ? 'border-[var(--fiori-positive)] ring-1 ring-[var(--fiori-positive)]/20'
              : 'border-[var(--fiori-border-default)]'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span className="font-semibold">آماده تولید (مسیر + BOM تکمیل)</span>
            <CheckCircle2 className="w-4 h-4 text-[var(--fiori-positive)]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono text-[var(--fiori-positive)]">
              {formatNumber(summary.readyCount)}
            </span>
            <span className="text-[11px] text-[var(--fiori-text-muted)]">
              {formatNumber(summary.readyWithCoilStockCount)} قلم دارای رول فعال
            </span>
          </div>
          <div className="mt-2 text-[10px] text-[var(--fiori-positive)] font-medium">
            آماده شروع مستقیم MO و برشکاری
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('MISSING_BOM')}
          className={`fiori-kpi-hover text-right rounded-[var(--fiori-radius-md)] border p-3.5 bg-[var(--fiori-bg-surface)] cursor-pointer transition-all ${
            statusFilter === 'MISSING_BOM'
              ? 'border-[var(--fiori-critical)] ring-1 ring-[var(--fiori-critical)]/20'
              : 'border-[var(--fiori-border-default)]'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span className="font-semibold">دارای مسیر — بدون BOM</span>
            <ListTree className="w-4 h-4 text-[var(--fiori-critical)]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono text-[var(--fiori-critical)]">
              {formatNumber(summary.missingBomCount)}
            </span>
            <span className="text-[11px] text-[var(--fiori-text-muted)]">نیازمند ثبت درخت محصول</span>
          </div>
          <div className="mt-2 text-[10px] text-[var(--fiori-text-muted)]">
            مسیر تولید ثبت شده ولی ماده اولیه BOM ندارد
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('NEEDS_ROUTING')}
          className={`fiori-kpi-hover text-right rounded-[var(--fiori-radius-md)] border p-3.5 bg-[var(--fiori-bg-surface)] cursor-pointer transition-all ${
            statusFilter === 'NEEDS_ROUTING'
              ? 'border-[var(--fiori-negative)] ring-1 ring-[var(--fiori-negative)]/20'
              : 'border-[var(--fiori-border-default)]'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span className="font-semibold">بدون مسیر تولید / ناقص</span>
            <GitBranch className="w-4 h-4 text-[var(--fiori-negative)]" />
          </div>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono text-[var(--fiori-negative)]">
              {formatNumber(needsRoutingCount)}
            </span>
            <span className="text-[11px] text-[var(--fiori-text-muted)]">
              {formatNumber(summary.missingRoutingCount)} فقط بدون مسیر
            </span>
          </div>
          <div className="mt-2 text-[10px] text-[var(--fiori-text-muted)]">
            {formatNumber(summary.incompleteCount)} قلم فاقد هر دو (مسیر و BOM)
          </div>
        </button>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-2.5 shadow-[var(--fiori-shadow-card)]">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-center text-xs">
          <div className="lg:col-span-4 relative">
            <Search className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] absolute right-2.5 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="جستجوی کد/نام قطعه، خودرو، کد ورق ماده اولیه (مثل 110033) یا شماره MO..."
              className="fiori-input w-full pr-8"
            />
          </div>

          <div className="lg:col-span-3">
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value as any)}
              className="fiori-input w-full cursor-pointer"
            >
              <option value="ALL">همه وضعیت‌های آمادگی ({formatNumber(summary.totalParts)})</option>
              <option value="READY">فقط آماده تولید — مسیر + BOM ({formatNumber(summary.readyCount)})</option>
              <option value="MISSING_BOM">دارای مسیر — بدون BOM ({formatNumber(summary.missingBomCount)})</option>
              <option value="MISSING_ROUTING">دارای BOM — بدون مسیر ({formatNumber(summary.missingRoutingCount)})</option>
              <option value="INCOMPLETE">ناقص — بدون مسیر و BOM ({formatNumber(summary.incompleteCount)})</option>
              <option value="NEEDS_ROUTING">تمام موارد فاقد مسیر ({formatNumber(needsRoutingCount)})</option>
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              value={categoryFilter}
              onChange={e => setCategoryFilter(e.target.value)}
              className="fiori-input w-full cursor-pointer"
            >
              <option value="ALL">همه دسته‌های قطعه</option>
              <option value="FINISHED_GOOD">محصول نهایی (FG)</option>
              <option value="WIP_PART">نیمه‌ساخته (WIP)</option>
            </select>
          </div>

          <div className="lg:col-span-3 flex items-center justify-between gap-2">
            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--fiori-text-primary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={onlyWithActiveCoils}
                onChange={e => setOnlyWithActiveCoils(e.target.checked)}
                className="accent-[var(--fiori-brand)] w-3.5 h-3.5 cursor-pointer"
              />
              <span>فقط دارای رول فعال در انبار</span>
            </label>
            {(searchQuery || statusFilter !== 'ALL' || categoryFilter !== 'ALL' || onlyWithActiveCoils) && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setStatusFilter('ALL');
                  setCategoryFilter('ALL');
                  setOnlyWithActiveCoils(false);
                }}
                className="text-[11px] text-[var(--fiori-brand)] hover:underline cursor-pointer shrink-0"
              >
                پاکسازی فیلتر
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Engineering Readiness Table */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] overflow-hidden">
        <div className="px-3.5 py-2 border-b border-[var(--fiori-border-subtle)] bg-[#fafbfc] flex items-center justify-between gap-2 text-xs">
          <div className="font-bold text-[var(--fiori-text-primary)]">
            فهرست قطعات و وضعیت تکمیل مهندسی ({formatNumber(filteredItems.length)} قلم)
          </div>
          <div className="text-[11px] text-[var(--fiori-text-muted)]">
            روی فلش کنار هر ردیف کلیک کنید تا جزئیات کامل مراحل مسیر (OP) و اقلام BOM نمایش داده شود
          </div>
        </div>

        {loading && items.length === 0 ? (
          <div className="p-10 text-center text-xs text-[var(--fiori-text-secondary)]">
            در حال بررسی مسیرهای تولید (Routing)، درخت محصولات (BOM) و موجودی رول‌های انبار...
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="p-8">
            <EmptyState
              variant={searchQuery || statusFilter !== 'ALL' ? 'FILTER_NO_MATCH' : 'NO_DATA'}
              title="قطعه‌ای مطابق فیلترهای انتخاب‌شده یافت نشد"
              description="فیلتر وضعیت آمادگی یا جستجو را تغییر دهید تا کل قطعات نمایش داده شوند."
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs border-collapse min-w-[1080px]">
              <thead>
                <tr className="bg-[#f3f6f9] border-b border-[var(--fiori-border-default)] text-[11px] font-semibold text-[var(--fiori-text-secondary)]">
                  <th className="px-2 py-2.5 w-8 text-center" />
                  <th className="px-3 py-2.5 min-w-[215px]">کد و نام قطعه</th>
                  <th className="px-2.5 py-2.5 w-32 text-center">وضعیت آمادگی</th>
                  <th className="px-3 py-2.5 min-w-[210px]">مسیر تولید (Routing)</th>
                  <th className="px-3 py-2.5 min-w-[225px]">درخت محصول (BOM) و ورق ماده اولیه</th>
                  <th className="px-2.5 py-2.5 w-32 text-center">دستورات باز (MO)</th>
                  <th className="px-3 py-2.5 min-w-[215px] text-center">شروع تولید / اقدام مستقیم</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-subtle)] tabular-nums">
                {filteredItems.map(item => {
                  const badge = STATUS_BADGE[item.readinessStatus];
                  const BadgeIcon = badge.icon;
                  const isExpanded = Boolean(expandedPartIds[item.partId]);
                  const raw = item.primaryRawMaterial;

                  return (
                    <React.Fragment key={item.partId}>
                      <tr className="hover:bg-[#f8fbff]/70 align-middle transition-colors">
                        {/* Expand Chevron */}
                        <td className="px-2 py-2.5 text-center">
                          <button
                            type="button"
                            onClick={() => toggleExpand(item.partId)}
                            className="p-1 rounded hover:bg-slate-100 text-[var(--fiori-text-secondary)] cursor-pointer"
                            title="نمایش جزئیات مراحل مسیر و اقلام BOM"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4 text-[var(--fiori-brand)]" />
                            ) : (
                              <ChevronLeft className="w-4 h-4" />
                            )}
                          </button>
                        </td>

                        {/* Part Info */}
                        <td className="px-3 py-2.5">
                          <div className="font-semibold text-[var(--fiori-text-primary)] leading-snug">
                            {item.partName}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--fiori-text-muted)] flex-wrap">
                            <span className="fiori-ltr-code font-mono font-semibold text-[var(--fiori-brand)]">
                              {item.partCode}
                            </span>
                            <span>·</span>
                            <span>{CATEGORY_LABEL[item.category] || item.category}</span>
                            {item.carModel && (
                              <>
                                <span>·</span>
                                <span>{item.carModel}</span>
                              </>
                            )}
                          </div>
                        </td>

                        {/* Readiness Status */}
                        <td className="px-2.5 py-2.5 text-center">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-[var(--fiori-radius-sm)] border text-[11px] font-semibold whitespace-nowrap ${badge.cls}`}
                            title={badge.label}
                          >
                            <BadgeIcon className="w-3.5 h-3.5 shrink-0" />
                            <span>{badge.shortLabel}</span>
                          </span>
                        </td>

                        {/* Routing Summary */}
                        <td className="px-3 py-2.5">
                          {item.hasRouting ? (
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--fiori-text-primary)]">
                                <GitBranch className="w-3.5 h-3.5 text-[var(--fiori-positive)] shrink-0" />
                                <span>{toPersianDigits(item.operationsCount)} مرحله عملیات</span>
                                {item.routingCode && (
                                  <span className="fiori-ltr-code font-mono text-[10px] text-[var(--fiori-text-muted)]">
                                    ({item.routingCode})
                                  </span>
                                )}
                              </div>
                              <div className="text-[10px] text-[var(--fiori-text-secondary)] truncate max-w-[260px]">
                                {item.operationsPreview
                                  .slice(0, 4)
                                  .map(op => op.stepNumber)
                                  .join(' ← ')}
                                {item.operationsPreview.length > 4
                                  ? ` ← +${toPersianDigits(item.operationsPreview.length - 4)}`
                                  : ''}
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--fiori-negative)]">
                              <span>مسیر تولید تعریف نشده</span>
                              <button
                                type="button"
                                onClick={() =>
                                  router.navigate({
                                    tab: 'master_data',
                                    masterSubSection: 'ROUTINGS',
                                  })
                                }
                                className="text-[10px] text-[var(--fiori-brand)] hover:underline inline-flex items-center gap-0.5 cursor-pointer shrink-0"
                              >
                                <span>تعریف مسیر</span>
                                <ArrowUpLeft className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </td>

                        {/* BOM + Primary Sheet & Live Warehouse Coils */}
                        <td className="px-3 py-2.5">
                          {item.hasBom ? (
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--fiori-text-primary)]">
                                <ListTree className="w-3.5 h-3.5 text-[var(--fiori-positive)] shrink-0" />
                                <span>{toPersianDigits(item.bomItemsCount)} قلم در BOM</span>
                                {item.bomTotalGrossWeightKg > 0 && (
                                  <span className="text-[10px] font-mono text-[var(--fiori-text-muted)]">
                                    · ناخالص {toPersianDigits(item.bomTotalGrossWeightKg.toFixed(3))} kg
                                  </span>
                                )}
                              </div>
                              {raw ? (
                                <div className="flex items-center gap-1.5 text-[10px] flex-wrap">
                                  <Warehouse className="w-3 h-3 text-[var(--fiori-brand)] shrink-0" />
                                  <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">
                                    {raw.partCode}
                                  </span>
                                  <span className="text-[var(--fiori-text-secondary)] truncate max-w-[130px]">
                                    {raw.partName}
                                  </span>
                                  <span
                                    className={`font-mono font-semibold ${
                                      raw.activeCoilsCount > 0
                                        ? 'text-[var(--fiori-positive)]'
                                        : 'text-[var(--fiori-critical)]'
                                    }`}
                                  >
                                    ({toPersianDigits(raw.activeCoilsCount)} رول ·{' '}
                                    {formatNumber(Math.round(raw.activeCoilsRemainingKg))} kg)
                                  </span>
                                </div>
                              ) : (
                                <div className="text-[10px] text-[var(--fiori-text-muted)]">
                                  قطعه مونتاژی / بدون ورق رول مستقیم در BOM
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--fiori-critical)]">
                              <span>درخت محصول (BOM) ثبت نشده</span>
                              <button
                                type="button"
                                onClick={() =>
                                  router.navigate({
                                    tab: 'master_data',
                                    masterSubSection: 'BOM',
                                  })
                                }
                                className="text-[10px] text-[var(--fiori-brand)] hover:underline inline-flex items-center gap-0.5 cursor-pointer shrink-0"
                              >
                                <span>ثبت BOM</span>
                                <ArrowUpLeft className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </td>

                        {/* Open MOs */}
                        <td className="px-2.5 py-2.5 text-center">
                          {item.openMos.length > 0 ? (
                            <div className="flex flex-col items-center gap-1">
                              {item.openMos.slice(0, 2).map(mo => (
                                <button
                                  key={mo.id}
                                  type="button"
                                  onClick={() =>
                                    router.navigate({
                                      tab: 'production',
                                      productionViewMode: 'ERP_WORKBENCH',
                                      productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
                                      moId: mo.id,
                                    })
                                  }
                                  className="px-2 py-0.5 rounded bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] text-[10px] font-mono font-semibold inline-flex items-center gap-1 hover:bg-[#dceeff] cursor-pointer"
                                  title={`تیراژ: ${formatNumber(mo.targetQuantity)} عدد`}
                                >
                                  <span>{mo.moNumber}</span>
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </button>
                              ))}
                              {item.openMosCount > 2 && (
                                <span className="text-[10px] text-[var(--fiori-text-muted)]">
                                  +{toPersianDigits(item.openMosCount - 2)} مورد دیگر
                                </span>
                              )}
                            </div>
                          ) : (
                            <span className="text-[11px] text-[var(--fiori-text-muted)]">—</span>
                          )}
                        </td>

                        {/* Direct Contextual Actions */}
                        <td className="px-3 py-2.5">
                          {item.readinessStatus === 'READY' ? (
                            <div className="flex items-center justify-center gap-1.5 flex-wrap">
                              <button
                                type="button"
                                onClick={() => handleOpenLaunchMoModal(item)}
                                className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                title="شروع تولید و ثبت مستقیم دستور ساخت (MO) با همین مسیر تولید و BOM"
                              >
                                <Play className="w-3 h-3" />
                                <span>شروع تولید (MO)</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleNavigateToCuttingProgram(item)}
                                className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                title="انتقال مستقیم این قطعه و ورق BOM آن به فرم برنامه برشکاری (FR-023)"
                              >
                                <Scissors className="w-3 h-3 text-[var(--fiori-brand)]" />
                                <span>برشکاری</span>
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center justify-center gap-1.5 flex-wrap">
                              {!item.hasRouting && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    router.navigate({
                                      tab: 'master_data',
                                      masterSubSection: 'ROUTINGS',
                                    })
                                  }
                                  className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <GitBranch className="w-3 h-3 text-[var(--fiori-brand)]" />
                                  <span>تعریف مسیر</span>
                                </button>
                              )}
                              {!item.hasBom && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    router.navigate({
                                      tab: 'master_data',
                                      masterSubSection: 'BOM',
                                    })
                                  }
                                  className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <ListTree className="w-3 h-3 text-[var(--fiori-critical)]" />
                                  <span>تکمیل BOM</span>
                                </button>
                              )}
                              {item.hasRouting && !item.hasBom && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenLaunchMoModal(item)}
                                  className="px-2 py-1 rounded border border-[var(--fiori-border-default)] text-[10px] text-[var(--fiori-text-secondary)] hover:border-[var(--fiori-brand)] hover:text-[var(--fiori-brand)] cursor-pointer"
                                  title="صدور MO فقط با مسیر تولید (بدون BOM)"
                                >
                                  MO بدون BOM
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>

                      {/* Expanded Engineering Detail Drawer */}
                      {isExpanded && (
                        <tr className="bg-[#f8fafc]">
                          <td colSpan={7} className="px-4 py-3 border-t border-[var(--fiori-border-subtle)]">
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
                              {/* Routing Steps Panel */}
                              <div className="bg-white border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3 space-y-2">
                                <div className="flex items-center justify-between border-b border-[var(--fiori-border-subtle)] pb-1.5">
                                  <div className="font-bold text-[var(--fiori-text-primary)] inline-flex items-center gap-1.5">
                                    <GitBranch className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                                    <span>مراحل مسیر تولید (Routing)</span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      router.navigate({
                                        tab: 'master_data',
                                        masterSubSection: 'ROUTINGS',
                                      })
                                    }
                                    className="text-[11px] text-[var(--fiori-brand)] hover:underline cursor-pointer"
                                  >
                                    ویرایش در اطلاعات پایه
                                  </button>
                                </div>
                                {item.operationsPreview.length > 0 ? (
                                  <div className="space-y-1.5">
                                    {item.operationsPreview.map((op, i) => (
                                      <div
                                        key={`${item.partId}-op-${i}`}
                                        className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-subtle)] text-[11px]"
                                      >
                                        <div className="flex items-center gap-2 min-w-0">
                                          <span className="fiori-ltr-code font-mono font-bold text-[var(--fiori-brand)] shrink-0">
                                            {op.stepNumber}
                                          </span>
                                          <span className="font-medium text-[var(--fiori-text-primary)] truncate">
                                            {op.operationName}
                                          </span>
                                          {op.isCoProductSplit && (
                                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] font-semibold shrink-0">
                                              قالب مشترک چپ/راست
                                            </span>
                                          )}
                                        </div>
                                        <span className="text-[10px] text-[var(--fiori-text-muted)] shrink-0">
                                          {op.machineName || op.processType || '—'}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="text-[11px] text-[var(--fiori-text-muted)] py-2">
                                    هنوز هیچ مرحله‌ای در مسیر تولید این قطعه ثبت نشده است.
                                  </div>
                                )}
                              </div>

                              {/* BOM Components Panel */}
                              <div className="bg-white border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3 space-y-2">
                                <div className="flex items-center justify-between border-b border-[var(--fiori-border-subtle)] pb-1.5">
                                  <div className="font-bold text-[var(--fiori-text-primary)] inline-flex items-center gap-1.5">
                                    <ListTree className="w-3.5 h-3.5 text-[var(--fiori-positive)]" />
                                    <span>اقلام درخت محصول (BOM)</span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      router.navigate({
                                        tab: 'master_data',
                                        masterSubSection: 'BOM',
                                      })
                                    }
                                    className="text-[11px] text-[var(--fiori-brand)] hover:underline cursor-pointer"
                                  >
                                    ویرایش در اطلاعات پایه
                                  </button>
                                </div>
                                {item.bomItems.length > 0 ? (
                                  <div className="space-y-1.5">
                                    {item.bomItems.map((bi, i) => (
                                      <div
                                        key={`${item.partId}-bom-${i}`}
                                        className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-subtle)] text-[11px]"
                                      >
                                        <div className="min-w-0">
                                          <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className="fiori-ltr-code font-mono font-semibold text-[var(--fiori-text-primary)]">
                                              {bi.componentPartCode}
                                            </span>
                                            <span className="text-[var(--fiori-text-primary)] truncate">
                                              {bi.componentPartName}
                                            </span>
                                            {bi.isRawMaterial && (
                                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] font-semibold">
                                                ورق اصلی
                                              </span>
                                            )}
                                            {bi.subMoRequired && (
                                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] font-semibold">
                                                مسیر فرعی {bi.hasSubRouting ? '✓' : '⚠'}
                                              </span>
                                            )}
                                          </div>
                                        </div>
                                        <div className="text-[10px] font-mono text-[var(--fiori-text-secondary)] shrink-0">
                                          {toPersianDigits(bi.quantityPerAssembly)} {bi.unit}
                                          {bi.grossWeightKg > 0
                                            ? ` · ${toPersianDigits(bi.grossWeightKg.toFixed(3))} kg`
                                            : ''}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                ) : (
                                  <div className="text-[11px] text-[var(--fiori-text-muted)] py-2">
                                    هیچ ماده اولیه یا زیرمجموعه‌ای در BOM این قطعه ثبت نشده است.
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Quick Launch Production (MO) Modal */}
      <FioriDialog
        isOpen={Boolean(launchTarget)}
        onClose={() => {
          if (!creatingMo) setLaunchTarget(null);
        }}
        title={
          launchTarget
            ? `شروع تولید و ثبت دستور ساخت (MO) — ${launchTarget.partName}`
            : 'شروع تولید (MO)'
        }
        subtitle={
          launchTarget
            ? `کد قطعه: ${launchTarget.partCode} · مسیر ${toPersianDigits(launchTarget.operationsCount)} مرحله‌ای${launchTarget.hasBom ? ` · BOM تکمیل (${toPersianDigits(launchTarget.bomItemsCount)} قلم)` : ' · بدون BOM'}`
            : undefined
        }
        size="lg"
        footer={
          launchTarget ? (
            <div className="flex items-center justify-between w-full gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  const target = launchTarget;
                  const qty = Math.round(Number(targetQty) || 0);
                  setLaunchTarget(null);
                  handleNavigateToCuttingProgram(target, qty > 0 ? qty : undefined);
                }}
                className="sap-btn-standard px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Scissors className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                <span>ابتدا صدور برنامه برشکاری (FR-023)</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={creatingMo}
                  onClick={() => setLaunchTarget(null)}
                  className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="button"
                  disabled={creatingMo}
                  onClick={handleConfirmCreateMo}
                  className="sap-btn-emphasized px-4 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{creatingMo ? 'در حال ثبت دستور ساخت...' : 'تایید و شروع تولید (ثبت MO)'}</span>
                </button>
              </div>
            </div>
          ) : null
        }
      >
        {launchTarget && launchMaterialEstimate && (
          <div className="space-y-4 text-xs" dir="rtl">
            {/* Routing Preview Strip */}
            <div className="rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] p-2.5">
              <div className="text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1.5 flex items-center gap-1.5">
                <GitBranch className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                <span>مسیر تولید متصل‌شده به این دستور ساخت:</span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {launchTarget.operationsPreview.map((op, i) => (
                  <React.Fragment key={i}>
                    <span className="px-2 py-0.5 rounded bg-white border border-[var(--fiori-border-default)] text-[11px] font-medium text-[var(--fiori-text-primary)]">
                      <span className="fiori-ltr-code font-mono font-bold text-[var(--fiori-brand)] ml-1">
                        {op.stepNumber}
                      </span>
                      {op.operationName}
                    </span>
                    {i < launchTarget.operationsPreview.length - 1 && (
                      <span className="text-[var(--fiori-text-muted)]">←</span>
                    )}
                  </React.Fragment>
                ))}
              </div>
            </div>

            {/* MO Inputs */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  تیراژ هدف تولید ({launchTarget.unit || 'عدد'}) *
                </label>
                <input
                  type="number"
                  min="1"
                  step="1"
                  dir="ltr"
                  value={targetQty}
                  onChange={e => setTargetQty(e.target.value)}
                  className="fiori-input w-full font-mono font-bold text-center text-sm"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  تاریخ شروع تولید
                </label>
                <JalaliDatePicker value={startDateIso} onChange={setStartDateIso} />
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  تاریخ تحویل هدف (اختیاری)
                </label>
                <JalaliDatePicker value={dueDateIso} onChange={setDueDateIso} placeholder="انتخاب تاریخ تحویل..." />
              </div>
            </div>

            {/* Live BOM Raw Material & Warehouse Coil Adequacy Box */}
            {launchTarget.primaryRawMaterial ? (
              <div
                className={`rounded-[var(--fiori-radius-sm)] border p-3 space-y-2 tabular-nums ${
                  launchMaterialEstimate.hasShortage
                    ? 'bg-[var(--fiori-critical-bg)] border-[var(--fiori-critical-border)]'
                    : 'bg-[var(--fiori-positive-bg)] border-[var(--fiori-positive-border)]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="font-bold text-[var(--fiori-text-primary)] inline-flex items-center gap-1.5">
                    <Warehouse className="w-4 h-4 text-[var(--fiori-brand)]" />
                    <span>
                      ورق ماده اولیه BOM: {launchTarget.primaryRawMaterial.partCode} —{' '}
                      {launchTarget.primaryRawMaterial.partName}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-[var(--fiori-text-secondary)]">
                    {toPersianDigits(launchTarget.primaryRawMaterial.activeCoilsCount)} کویل‌پک فعال در انبار
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="bg-white/90 rounded p-2 border border-[var(--fiori-border-subtle)]">
                    <div className="text-[10px] text-[var(--fiori-text-muted)]">وزن ناخالص هر قطعه</div>
                    <div className="font-mono font-bold text-[var(--fiori-text-primary)]">
                      {launchMaterialEstimate.unitGrossKg > 0
                        ? `${toPersianDigits(launchMaterialEstimate.unitGrossKg.toFixed(3))} kg`
                        : '—'}
                    </div>
                  </div>
                  <div className="bg-white/90 rounded p-2 border border-[var(--fiori-border-subtle)]">
                    <div className="text-[10px] text-[var(--fiori-text-muted)]">وزن ورق مورد نیاز</div>
                    <div className="font-mono font-bold text-[var(--fiori-brand)]">
                      {formatNumber(Math.round(launchMaterialEstimate.requiredKg))} kg
                    </div>
                  </div>
                  <div className="bg-white/90 rounded p-2 border border-[var(--fiori-border-subtle)]">
                    <div className="text-[10px] text-[var(--fiori-text-muted)]">مانده کویل‌پک‌های فعال</div>
                    <div
                      className={`font-mono font-bold ${
                        launchMaterialEstimate.hasShortage
                          ? 'text-[var(--fiori-negative)]'
                          : 'text-[var(--fiori-positive)]'
                      }`}
                    >
                      {formatNumber(Math.round(launchMaterialEstimate.availableCoilKg))} kg
                    </div>
                  </div>
                </div>

                {launchMaterialEstimate.hasShortage && (
                  <div className="text-[11px] text-[var(--fiori-critical)] flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      کمبود برآوردی ورق برای این تیراژ: حدود{' '}
                      <strong>{formatNumber(Math.round(launchMaterialEstimate.shortageKg))} کیلوگرم</strong> — همچنان می‌توانید MO را ثبت کرده و پس از رسید رول جدید برشکاری کنید.
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] p-2.5 text-[11px] text-[var(--fiori-text-secondary)] flex items-center gap-2">
                <Info className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
                <span>
                  این قطعه ورق رول مستقیم در BOM ندارد (احتمالاً مجموعه مونتاژی یا زیرمجموعه‌ای است). دستور ساخت با مسیر تولید و BOM موجود ثبت می‌شود.
                </span>
              </div>
            )}

            <div>
              <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                توضیحات دستور تولید (اختیاری)
              </label>
              <input
                type="text"
                value={moNotes}
                onChange={e => setMoNotes(e.target.value)}
                placeholder="مثلاً: اولویت تحویل هفته جاری / همزمان با قطعه مکمل..."
                className="fiori-input w-full"
              />
            </div>
          </div>
        )}
      </FioriDialog>
    </div>
  );
};
