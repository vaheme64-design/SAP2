import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Disc,
  Download,
  ExternalLink,
  Layers,
  Printer,
  QrCode,
  RefreshCw,
  Scale,
  Scissors,
  Search,
  Tag,
  TrendingDown,
} from 'lucide-react';
import { ManufacturingOrder } from '../../types/productionWip';
import { useErpRouter } from '../../context/RouterContext';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import {
  getPartShopFloorAlias,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';
import { PartDisplayModeToggle } from '../common/PartDisplayModeToggle';
import { EmptyState } from '../common/EmptyState';
import {
  CoilQrLabelData,
  CoilQrLabelPrintModal,
  MoTravelerPrintModal,
} from './MoTravelerPrintModal';

interface TraceCuttingRow {
  programId: string;
  cuttingNumber: string;
  programDateJalali: string;
  partId: string;
  partCode: string;
  partName: string;
  sheetCount: number;
  cutWeightKg: number;
  warehouseIssuedWeightKg: number;
  linkedMoId?: string | null;
  linkedMoNumber?: string | null;
}

interface TraceLinkedMo {
  moId: string;
  moNumber: string;
  partId: string;
  partCode: string;
  partName: string;
  status: string;
  startDate?: string;
  dueDate?: string;
  targetQuantity: number;
  completedQuantity: number;
  totalScrapQuantity: number;
  unitNetWeightKg: number;
  unitGrossWeightKg: number;
  issuedWeightKg: number;
  returnedWeightKg: number;
  netIssuedKg: number;
  goodOutputWeightKg: number;
  scrapWeightKg: number;
  yieldPercent: number;
  moSnapshot?: ManufacturingOrder;
}

interface TraceChainItem {
  id: string;
  kind: 'COIL' | 'MO_DIRECT';
  coilId: string;
  coilPackNumber: string;
  rawMaterialCode: string;
  rawMaterialName: string;
  materialGrade: string;
  heatNumber: string;
  thicknessMm: number;
  widthMm: number;
  originalWeightKg: number;
  remainingWeightKg: number;
  warehouseName: string;
  locationCode: string;
  ownership: string;
  physicalStatus: string;
  cuttingPrograms: TraceCuttingRow[];
  linkedMos: TraceLinkedMo[];
  totalIssuedKg: number;
  totalReturnedKg: number;
  netUsedKg: number;
  totalGoodOutputKg: number;
  totalScrapKg: number;
  totalScrapQty: number;
  yieldPercent: number;
}

interface TopScrapPart {
  partId: string;
  partCode: string;
  partName: string;
  moCount: number;
  goodQty: number;
  scrapQty: number;
  scrapWeightKg: number;
  scrapRatePercent: number;
  topReason: string;
  topReasonLabelFa: string;
}

interface ScrapReasonSummary {
  reason: string;
  reasonLabelFa: string;
  qty: number;
  weightKg: number;
  sharePercent: number;
}

interface TraceabilityPayload {
  summary: {
    totalCoilsTracked: number;
    activeCoilsCount: number;
    linkedChainsCount: number;
    totalOriginalCoilKg: number;
    totalRemainingCoilKg: number;
    totalIssuedToShopKg: number;
    totalReturnedToStoreKg: number;
    netConsumedKg: number;
    totalGoodOutputKg: number;
    totalScrapWeightKg: number;
    totalScrapPieces: number;
    overallYieldPercent: number;
    scrapLossPercent: number;
  };
  chains: TraceChainItem[];
  topScrapParts: TopScrapPart[];
  scrapByReason: ScrapReasonSummary[];
}

type ChainFilterScope = 'ALL' | 'LINKED' | 'WITH_SCRAP' | 'ACTIVE_STOCK';

const STEEL_PRICE_STORAGE_KEY = 'kpims_steel_price_toman_per_kg';

export const CoilTraceabilityScrapView: React.FC<{
  onRefreshData?: () => void;
}> = ({ onRefreshData }) => {
  const router = useErpRouter();
  const { mode: partDisplayMode } = usePartDisplayMode();

  const [data, setData] = useState<TraceabilityPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState<string>(router.route.docQuery || '');
  const [scope, setScope] = useState<ChainFilterScope>('ALL');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [steelPricePerKg, setSteelPricePerKg] = useState<number>(() => {
    try {
      const saved = Number(window.localStorage.getItem(STEEL_PRICE_STORAGE_KEY));
      return Number.isFinite(saved) && saved > 0 ? saved : 52000;
    } catch {
      return 52000;
    }
  });

  // Print modals
  const [coilLabelTarget, setCoilLabelTarget] = useState<CoilQrLabelData | null>(null);
  const [travelerOrder, setTravelerOrder] = useState<ManufacturingOrder | null>(null);

  useEffect(() => {
    if (router.route.docQuery) {
      setSearchQuery(router.route.docQuery);
    }
  }, [router.route.docQuery]);

  const fetchTraceability = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/traceability/coil-to-part');
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'خطا در دریافت داده‌های ردیابی کلاف و ضایعات');
      }
      setData(json.data);
      // Auto-expand the first linked chain so supervisor sees full genealogy immediately
      const firstInteresting = (json.data?.chains || []).find(
        (c: TraceChainItem) => c.linkedMos.length > 0 || c.cuttingPrograms.length > 0,
      );
      if (firstInteresting) {
        setExpandedIds(prev => (Object.keys(prev).length === 0 ? { [firstInteresting.id]: true } : prev));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت اطلاعات ردیابی');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchTraceability();
  }, [fetchTraceability]);

  const handleSteelPriceChange = (rawVal: string) => {
    const cleaned = Number(rawVal.replace(/[^\d.]/g, ''));
    const next = Number.isFinite(cleaned) && cleaned >= 0 ? cleaned : 0;
    setSteelPricePerKg(next);
    try {
      window.localStorage.setItem(STEEL_PRICE_STORAGE_KEY, String(next));
    } catch {
      // ignore storage quota errors
    }
  };

  const filteredChains = useMemo(() => {
    if (!data) return [];
    const q = searchQuery.trim().toLowerCase();
    return data.chains.filter(chain => {
      if (scope === 'LINKED' && chain.linkedMos.length === 0 && chain.cuttingPrograms.length === 0) {
        return false;
      }
      if (scope === 'WITH_SCRAP' && chain.totalScrapKg <= 0 && chain.totalScrapQty <= 0) {
        return false;
      }
      if (scope === 'ACTIVE_STOCK' && chain.remainingWeightKg <= 0) {
        return false;
      }
      if (!q) return true;

      const coilMatch =
        chain.coilPackNumber.toLowerCase().includes(q) ||
        chain.coilId.toLowerCase().includes(q) ||
        chain.heatNumber.toLowerCase().includes(q) ||
        chain.materialGrade.toLowerCase().includes(q) ||
        chain.rawMaterialCode.toLowerCase().includes(q) ||
        chain.warehouseName.toLowerCase().includes(q);
      if (coilMatch) return true;

      const cutMatch = chain.cuttingPrograms.some(
        c =>
          c.cuttingNumber.toLowerCase().includes(q) ||
          c.partName.toLowerCase().includes(q) ||
          c.partCode.toLowerCase().includes(q),
      );
      if (cutMatch) return true;

      return chain.linkedMos.some(m => {
        const alias = getPartShopFloorAlias({ partId: m.partId, partCode: m.partCode }) || '';
        return (
          m.moNumber.toLowerCase().includes(q) ||
          m.partCode.toLowerCase().includes(q) ||
          m.partName.toLowerCase().includes(q) ||
          alias.toLowerCase().includes(q)
        );
      });
    });
  }, [data, searchQuery, scope]);

  const exportCsv = () => {
    if (!filteredChains.length) return;
    const headers = [
      'سریال کلاف',
      'جنس ورق',
      'ضخامت×عرض',
      'شماره ذوب',
      'وزن اولیه (kg)',
      'مانده انبار (kg)',
      'خالص مصرف‌شده (kg)',
      'خروجی سالم (kg)',
      'ضایعات (kg)',
      'تعداد ضایعات',
      'بهره وزنی (%)',
      'زیان مالی ضایعات (تومان)',
      'دستورات ساخت متصل',
    ];
    const rows = filteredChains.map(c => [
      c.coilPackNumber,
      c.materialGrade || '—',
      c.thicknessMm ? `${c.thicknessMm}x${c.widthMm}` : '—',
      c.heatNumber || '—',
      Math.round(c.originalWeightKg),
      Math.round(c.remainingWeightKg),
      Math.round(c.netUsedKg),
      Math.round(c.totalGoodOutputKg),
      Math.round(c.totalScrapKg * 10) / 10,
      c.totalScrapQty,
      c.yieldPercent,
      Math.round(c.totalScrapKg * steelPricePerKg),
      c.linkedMos.map(m => `${m.moNumber} (${m.partCode})`).join(' | ') || '—',
    ]);
    const csv = '\uFEFF' + [headers, ...rows].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kpims-coil-traceability-scrap-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const summary = data?.summary;
  const totalFinancialScrapLossToman = Math.round((summary?.totalScrapWeightKg || 0) * steelPricePerKg);

  return (
    <div className="space-y-4 text-right font-sans printable-area" dir="rtl">
      {/* Header & Executive KPI Strip */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-4 py-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Scale className="w-5 h-5 text-[var(--fiori-brand)] shrink-0" />
              <h2 className="text-base sm:text-lg font-bold text-[var(--fiori-text-primary)]">
                ردیابی کلاف به قطعه نهایی و تحلیل زیان وزنی ضایعات
              </h2>
            </div>
            <p className="text-xs text-[var(--fiori-text-secondary)] mt-1">
              پایش زنجیره کامل مصرف ورق از سریال رول انبار و برنامه برشکاری (FR-023) تا دستور ساخت (MO)، تولید سالم و زیان وزنی و مالی ضایعات
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0 no-print">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-input)] bg-[var(--fiori-bg-subtle)] text-xs">
              <span className="text-[11px] text-[var(--fiori-text-secondary)] whitespace-nowrap">
                نرخ ورق (تومان/کیلو):
              </span>
              <input
                type="number"
                min={0}
                step={1000}
                value={steelPricePerKg}
                onChange={e => handleSteelPriceChange(e.target.value)}
                className="w-24 bg-white border border-[var(--fiori-border-default)] rounded-xs px-1.5 py-0.5 text-xs font-mono tabular-nums text-left focus:outline-none focus:border-[var(--fiori-border-focus)]"
                dir="ltr"
              />
            </div>

            <PartDisplayModeToggle compact size="xs" />

            <button
              type="button"
              onClick={exportCsv}
              disabled={filteredChains.length === 0}
              className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>خروجی CSV</span>
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>چاپ گزارش</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void fetchTraceability();
                onRefreshData?.();
              }}
              disabled={loading}
              className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>بروزرسانی</span>
            </button>
          </div>
        </div>

        {/* 4-Column Flat KPI Summary */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-[var(--fiori-border-subtle)] border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] overflow-hidden mt-3.5">
          <div className="bg-[var(--fiori-bg-surface)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">
              بهره وزنی ورق (Material Yield)
            </div>
            <div className="flex items-baseline gap-2 mt-1">
              <span
                className={`text-xl font-bold font-mono tabular-nums ${
                  (summary?.overallYieldPercent || 0) >= 80
                    ? 'text-[#16A34A]'
                    : (summary?.overallYieldPercent || 0) >= 60
                      ? 'text-[#D97706]'
                      : 'text-[var(--fiori-brand)]'
                }`}
              >
                {toPersianDigits(summary?.overallYieldPercent ?? 0)}٪
              </span>
              <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                {toPersianDigits(summary?.linkedChainsCount ?? 0)} زنجیره متصل به تولید
              </span>
            </div>
          </div>

          <div className="bg-[var(--fiori-bg-surface)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">
              خالص ورق مصرف‌شده / مانده کلاف‌ها
            </div>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="text-xl font-bold font-mono tabular-nums text-[var(--fiori-text-primary)]">
                {formatNumber(Math.round(summary?.netConsumedKg || 0))}
              </span>
              <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                کیلو مصرف · {formatNumber(Math.round(summary?.totalRemainingCoilKg || 0))} کیلو در انبار
              </span>
            </div>
          </div>

          <div className="bg-[var(--fiori-bg-surface)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">
              وزن خالص قطعات سالم تولیدی
            </div>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="text-xl font-bold font-mono tabular-nums text-[#16A34A]">
                {formatNumber(Math.round(summary?.totalGoodOutputKg || 0))}
              </span>
              <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                کیلوگرم · از {toPersianDigits(summary?.totalCoilsTracked ?? 0)} رول ردیابی‌شده
              </span>
            </div>
          </div>

          <div className="bg-[var(--fiori-bg-surface)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">
              ضایعات وزنی و زیان مالی برآوردی
            </div>
            <div className="flex items-baseline gap-2 mt-1 flex-wrap">
              <span
                className={`text-xl font-bold font-mono tabular-nums ${
                  (summary?.totalScrapWeightKg || 0) > 0 ? 'text-[#DC2626]' : 'text-[#16A34A]'
                }`}
              >
                {formatNumber(Math.round((summary?.totalScrapWeightKg || 0) * 10) / 10)} کیلو
              </span>
              <span className="text-[11px] font-mono tabular-nums text-[#991B1B]">
                ({formatNumber(totalFinancialScrapLossToman)} تومان · {formatNumber(summary?.totalScrapPieces || 0)} عدد)
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3.5 py-2.5 flex flex-col md:flex-row md:items-center justify-between gap-2.5 no-print">
        <div className="relative flex-1 max-w-md">
          <Search className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] absolute right-2.5 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="جستجوی سریال کلاف، شماره ذوب، جنس ورق، شماره MO، کد یا اسم مستعار قطعه..."
            className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] pr-8 pl-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
          />
        </div>

        <div className="inline-flex items-center p-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] flex-wrap">
          {(
            [
              { key: 'ALL' as ChainFilterScope, label: 'همه زنجیره‌ها' },
              { key: 'LINKED' as ChainFilterScope, label: 'متصل به برش / MO' },
              { key: 'WITH_SCRAP' as ChainFilterScope, label: 'دارای ضایعات' },
              { key: 'ACTIVE_STOCK' as ChainFilterScope, label: 'دارای مانده انبار' },
            ] as const
          ).map(item => (
            <button
              key={item.key}
              type="button"
              onClick={() => setScope(item.key)}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-[var(--fiori-radius-sm)] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                scope === item.key
                  ? 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-brand)] shadow-xs'
                  : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="bg-[#FEF2F2] border border-[#FCA5A5] rounded-[var(--fiori-radius-md)] px-4 py-3 text-xs text-[#991B1B] flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => void fetchTraceability()} className="underline font-semibold cursor-pointer">
            تلاش مجدد
          </button>
        </div>
      )}

      {/* Main Content Grid: Left Traceability Table (8 cols) + Right Scrap Analytics (4 cols) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div className="xl:col-span-8 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/60 flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[var(--fiori-text-primary)]">
              جدول ردیابی شجره‌نامه رول ورق تا محصول نهایی ({toPersianDigits(filteredChains.length)} زنجیره)
            </span>
            <span className="text-[11px] text-[var(--fiori-text-secondary)]">
              برای مشاهده جزئیات برشکاری و دستورات ساخت متصل، روی هر ردیف کلیک کنید
            </span>
          </div>

          {loading && !data ? (
            <div className="p-5 space-y-2.5">
              {[1, 2, 3, 4].map(i => (
                <div key={i} className="h-11 bg-[var(--fiori-bg-subtle)] rounded-[var(--fiori-radius-sm)] animate-pulse" />
              ))}
            </div>
          ) : filteredChains.length === 0 ? (
            <div className="p-8">
              <EmptyState
                variant={searchQuery || scope !== 'ALL' ? 'FILTER_NO_MATCH' : 'NO_DATA'}
                title="زنجیره ردیابی مطابق فیلتر یافت نشد"
                description="پس از ثبت رول ورق، صدور برنامه برشکاری (FR-023) یا بارگذاری مواد در دستورات ساخت (MO)، شجره‌نامه کامل مصرف و ضایعات در اینجا نمایش داده می‌شود."
                actionLabel={searchQuery || scope !== 'ALL' ? 'پاکسازی فیلترها' : 'باز کردن برنامه برشکاری'}
                onAction={() => {
                  if (searchQuery || scope !== 'ALL') {
                    setSearchQuery('');
                    setScope('ALL');
                  } else {
                    router.navigate({
                      tab: 'production',
                      productionViewMode: 'ERP_WORKBENCH',
                      productionModuleTab: 'COIL_CUTTING_PROGRAM',
                    });
                  }
                }}
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right border-collapse">
                <thead>
                  <tr>
                    <th className="w-8 no-print" />
                    <th>سریال کلاف / مشخصات ورق</th>
                    <th className="text-left">مصرف / مانده (kg)</th>
                    <th className="text-left">خروجی سالم (kg)</th>
                    <th className="text-left">ضایعات و زیان</th>
                    <th className="text-left">بهره</th>
                    <th className="text-center no-print">عملیات</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredChains.map(chain => {
                    const isExpanded = Boolean(expandedIds[chain.id]);
                    const scrapLossToman = Math.round(chain.totalScrapKg * steelPricePerKg);
                    return (
                      <React.Fragment key={chain.id}>
                        <tr
                          onClick={() =>
                            setExpandedIds(prev => ({ ...prev, [chain.id]: !prev[chain.id] }))
                          }
                          className="cursor-pointer"
                        >
                          <td className="text-center no-print">
                            {isExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5 text-[var(--fiori-brand)] inline" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] inline" />
                            )}
                          </td>
                          <td>
                            <div className="flex items-center gap-1.5">
                              <Disc
                                className={`w-3.5 h-3.5 shrink-0 ${
                                  chain.kind === 'COIL' ? 'text-[var(--fiori-brand)]' : 'text-[var(--fiori-text-secondary)]'
                                }`}
                              />
                              <span className="font-mono font-bold text-[var(--fiori-text-primary)]" dir="ltr">
                                {chain.coilPackNumber}
                              </span>
                              {chain.materialGrade && (
                                <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                                  · {chain.materialGrade}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                              {chain.thicknessMm > 0
                                ? `${toPersianDigits(chain.thicknessMm)}×${toPersianDigits(chain.widthMm)} mm · `
                                : ''}
                              {chain.cuttingPrograms.length > 0
                                ? `${toPersianDigits(chain.cuttingPrograms.length)} برش · `
                                : ''}
                              {toPersianDigits(chain.linkedMos.length)} دستور ساخت متصل
                            </div>
                          </td>
                          <td className="text-left font-mono tabular-nums">
                            <div className="font-semibold text-[var(--fiori-text-primary)]">
                              {formatNumber(Math.round(chain.netUsedKg))}
                            </div>
                            <div className="text-[10.5px] text-[var(--fiori-text-secondary)]">
                              مانده: {formatNumber(Math.round(chain.remainingWeightKg))}
                            </div>
                          </td>
                          <td className="text-left font-mono tabular-nums font-semibold text-[#16A34A]">
                            {formatNumber(Math.round(chain.totalGoodOutputKg))}
                          </td>
                          <td className="text-left font-mono tabular-nums">
                            <div
                              className={`font-bold ${
                                chain.totalScrapKg > 0 ? 'text-[#DC2626]' : 'text-[var(--fiori-text-secondary)]'
                              }`}
                            >
                              {formatNumber(Math.round(chain.totalScrapKg * 10) / 10)} kg
                            </div>
                            {scrapLossToman > 0 && (
                              <div className="text-[10px] text-[#991B1B]">
                                {formatNumber(scrapLossToman)} ت
                              </div>
                            )}
                          </td>
                          <td className="text-left font-mono tabular-nums">
                            <span
                              className={`font-bold ${
                                chain.yieldPercent >= 80
                                  ? 'text-[#16A34A]'
                                  : chain.yieldPercent >= 55
                                    ? 'text-[#D97706]'
                                    : 'text-[var(--fiori-text-secondary)]'
                              }`}
                            >
                              {chain.yieldPercent > 0 ? `${toPersianDigits(chain.yieldPercent)}٪` : '—'}
                            </span>
                          </td>
                          <td
                            className="text-center no-print"
                            onClick={e => e.stopPropagation()}
                          >
                            {chain.kind === 'COIL' && (
                              <button
                                type="button"
                                onClick={() =>
                                  setCoilLabelTarget({
                                    coilId: chain.coilId,
                                    coilPackNumber: chain.coilPackNumber,
                                    rawMaterialCode: chain.rawMaterialCode,
                                    materialGrade: chain.materialGrade,
                                    heatNumber: chain.heatNumber,
                                    thicknessMm: chain.thicknessMm,
                                    widthMm: chain.widthMm,
                                    originalWeightKg: chain.originalWeightKg,
                                    remainingWeightKg: chain.remainingWeightKg,
                                    warehouseName: chain.warehouseName,
                                    locationCode: chain.locationCode,
                                    ownership: chain.ownership,
                                  })
                                }
                                className="sap-btn-standard p-1 text-[var(--fiori-brand)] cursor-pointer"
                                title="چاپ برچسب QR رول ورق"
                              >
                                <Tag className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>

                        {/* Expanded End-to-End Genealogy Flow */}
                        {isExpanded && (
                          <tr className="bg-[var(--fiori-bg-subtle)]/50 hover:bg-[var(--fiori-bg-subtle)]/50">
                            <td colSpan={7} className="p-3.5">
                              <div className="space-y-3">
                                {/* Visual Chain Breadcrumb */}
                                <div className="flex items-center gap-2 flex-wrap text-[11px] text-[var(--fiori-text-secondary)]">
                                  <span className="font-bold text-[var(--fiori-text-primary)]">
                                    ۱. رول ورق ({chain.coilPackNumber})
                                  </span>
                                  <ArrowLeft className="w-3 h-3" />
                                  <span className="font-semibold text-[#B45309]">
                                    ۲. برشکاری ({toPersianDigits(chain.cuttingPrograms.length)} ردیف)
                                  </span>
                                  <ArrowLeft className="w-3 h-3" />
                                  <span className="font-semibold text-[var(--fiori-brand)]">
                                    ۳. دستورات ساخت ({toPersianDigits(chain.linkedMos.length)} MO)
                                  </span>
                                  <ArrowLeft className="w-3 h-3" />
                                  <span className="font-semibold text-[#16A34A]">
                                    ۴. خروجی سالم {formatNumber(Math.round(chain.totalGoodOutputKg))} کیلو / ضایعات{' '}
                                    {formatNumber(Math.round(chain.totalScrapKg * 10) / 10)} کیلو
                                  </span>
                                </div>

                                {/* Cutting Rows */}
                                {chain.cuttingPrograms.length > 0 && (
                                  <div className="border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] bg-white p-2.5">
                                    <div className="text-[11px] font-bold text-[#B45309] flex items-center gap-1.5 mb-1.5">
                                      <Scissors className="w-3.5 h-3.5" />
                                      <span>برنامه‌های برشکاری (FR-023) صادرشده از این رول</span>
                                    </div>
                                    <div className="space-y-1">
                                      {chain.cuttingPrograms.map((cut, idx) => (
                                        <div
                                          key={`${cut.programId}-${idx}`}
                                          className="flex items-center justify-between gap-2 text-[11px] py-1 border-b last:border-b-0 border-[var(--fiori-border-subtle)]"
                                        >
                                          <div className="min-w-0 truncate">
                                            <span className="font-mono font-bold text-[var(--fiori-text-primary)]">
                                              برش {toPersianDigits(cut.cuttingNumber)}
                                            </span>
                                            <span className="mx-1.5 text-[var(--fiori-text-muted)]">·</span>
                                            <span>
                                              {resolvePartDisplayName(
                                                {
                                                  partId: cut.partId,
                                                  partCode: cut.partCode,
                                                  partName: cut.partName,
                                                },
                                                partDisplayMode,
                                              )}
                                            </span>
                                            {cut.linkedMoNumber && (
                                              <span className="mr-1.5 font-mono text-[var(--fiori-brand)]">
                                                ({cut.linkedMoNumber})
                                              </span>
                                            )}
                                          </div>
                                          <div className="font-mono tabular-nums text-[var(--fiori-text-secondary)] shrink-0">
                                            {formatNumber(cut.sheetCount)} برگ · {formatNumber(Math.round(cut.cutWeightKg))} kg
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )}

                                {/* Linked Manufacturing Orders */}
                                {chain.linkedMos.length > 0 ? (
                                  <div className="border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] bg-white p-2.5">
                                    <div className="text-[11px] font-bold text-[var(--fiori-brand)] flex items-center gap-1.5 mb-1.5">
                                      <Layers className="w-3.5 h-3.5" />
                                      <span>دستورات ساخت (MO) و تراز وزنی تولید و ضایعات</span>
                                    </div>
                                    <div className="space-y-1.5">
                                      {chain.linkedMos.map(m => (
                                        <div
                                          key={m.moId}
                                          className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 py-1.5 border-b last:border-b-0 border-[var(--fiori-border-subtle)] text-[11px]"
                                        >
                                          <div className="min-w-0">
                                            <div className="flex items-center gap-1.5 flex-wrap">
                                              <span className="font-mono font-bold text-[var(--fiori-brand)]">
                                                {m.moNumber}
                                              </span>
                                              <span className="font-semibold text-[var(--fiori-text-primary)]">
                                                {resolvePartDisplayName(
                                                  {
                                                    partId: m.partId,
                                                    partCode: m.partCode,
                                                    partName: m.partName,
                                                  },
                                                  partDisplayMode,
                                                )}
                                              </span>
                                              <span className="font-mono text-[10px] text-[var(--fiori-text-secondary)]">
                                                ({m.partCode})
                                              </span>
                                            </div>
                                            <div className="text-[10.5px] font-mono tabular-nums text-[var(--fiori-text-secondary)] mt-0.5">
                                              سالم: {formatNumber(m.completedQuantity)}/{formatNumber(m.targetQuantity)} عدد ({formatNumber(Math.round(m.goodOutputWeightKg))} kg) · ضایعات:{' '}
                                              <span className={m.totalScrapQuantity > 0 ? 'text-[#DC2626] font-bold' : ''}>
                                                {formatNumber(m.totalScrapQuantity)} عدد ({formatNumber(Math.round(m.scrapWeightKg * 10) / 10)} kg)
                                              </span>
                                              {m.startDate ? ` · شروع ${formatToJalali(m.startDate)}` : ''}
                                            </div>
                                          </div>

                                          <div className="flex items-center gap-1.5 shrink-0 no-print">
                                            {m.moSnapshot && (
                                              <button
                                                type="button"
                                                onClick={() => setTravelerOrder(m.moSnapshot!)}
                                                className="sap-btn-standard px-2 py-1 text-[10.5px] inline-flex items-center gap-1 text-[var(--fiori-brand)] cursor-pointer whitespace-nowrap"
                                              >
                                                <QrCode className="w-3 h-3" />
                                                <span>کارت همراه</span>
                                              </button>
                                            )}
                                            <button
                                              type="button"
                                              onClick={() =>
                                                router.navigate({
                                                  tab: 'production',
                                                  productionViewMode: 'ERP_WORKBENCH',
                                                  productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
                                                  moId: m.moId,
                                                })
                                              }
                                              className="sap-btn-standard px-2 py-1 text-[10.5px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                            >
                                              <ExternalLink className="w-3 h-3" />
                                              <span>پرونده MO</span>
                                            </button>
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                ) : (
                                  <div className="text-[11px] text-[var(--fiori-text-secondary)] bg-white border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] px-3 py-2">
                                    این رول هنوز به دستور ساخت (MO) تخصیص داده نشده است — مانده آماده مصرف در انبار:{' '}
                                    <span className="font-mono font-bold text-[#16A34A]">
                                      {formatNumber(Math.round(chain.remainingWeightKg))} کیلوگرم
                                    </span>
                                  </div>
                                )}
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

        {/* Right Analytics Column: Top Scrap Loss Parts & Root Causes */}
        <div className="xl:col-span-4 space-y-4">
          {/* Top Scrap-Loss Parts */}
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/60 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--fiori-text-primary)]">
                <TrendingDown className="w-4 h-4 text-[#DC2626]" />
                <span>پرضایعات‌ترین قطعات (بر اساس وزن ضایعات)</span>
              </div>
            </div>

            <div className="p-3.5 space-y-2.5">
              {!data || data.topScrapParts.length === 0 ? (
                <div className="text-xs text-[var(--fiori-text-secondary)] text-center py-4">
                  تا این لحظه ضایعاتی در گزارش‌های تولید ثبت نشده است.
                </div>
              ) : (
                data.topScrapParts.map(item => {
                  const maxKg = Math.max(1, data.topScrapParts[0]?.scrapWeightKg || 1);
                  const barPct = Math.max(8, Math.round((item.scrapWeightKg / maxKg) * 100));
                  const lossToman = Math.round(item.scrapWeightKg * steelPricePerKg);
                  return (
                    <div
                      key={item.partId || item.partCode}
                      className="pb-2.5 border-b last:border-b-0 border-[var(--fiori-border-subtle)] space-y-1"
                    >
                      <div className="flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--fiori-text-primary)] truncate">
                            {resolvePartDisplayName(
                              {
                                partId: item.partId,
                                partCode: item.partCode,
                                partName: item.partName,
                              },
                              partDisplayMode,
                            )}
                          </div>
                          <div className="text-[10.5px] text-[var(--fiori-text-secondary)]">
                            {item.partCode} · علت غالب: {item.topReasonLabelFa}
                          </div>
                        </div>
                        <div className="text-left font-mono tabular-nums shrink-0">
                          <div className="font-bold text-[#DC2626]">
                            {formatNumber(Math.round(item.scrapWeightKg * 10) / 10)} kg
                          </div>
                          <div className="text-[10px] text-[var(--fiori-text-secondary)]">
                            {formatNumber(item.scrapQty)} عدد ({toPersianDigits(item.scrapRatePercent)}٪)
                          </div>
                        </div>
                      </div>
                      <div className="h-1.5 w-full bg-[var(--fiori-bg-subtle)] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#DC2626] rounded-full"
                          style={{ width: `${barPct}%` }}
                        />
                      </div>
                      {lossToman > 0 && (
                        <div className="text-[10px] font-mono tabular-nums text-[#991B1B]">
                          زیان مالی برآوردی: {formatNumber(lossToman)} تومان
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Root Causes of Scrap */}
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/60 flex items-center gap-1.5 text-xs font-bold text-[var(--fiori-text-primary)]">
              <AlertTriangle className="w-4 h-4 text-[#D97706]" />
              <span>تفکیک علل ریشه‌ای ضایعات کارگاه</span>
            </div>

            <div className="p-3.5 space-y-2.5">
              {!data || data.scrapByReason.length === 0 ? (
                <div className="text-xs text-[var(--fiori-text-secondary)] text-center py-4">
                  داده علت ضایعات ثبت نشده است.
                </div>
              ) : (
                data.scrapByReason.map(row => (
                  <div key={row.reason} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--fiori-text-primary)] truncate">
                        {row.reasonLabelFa}
                      </span>
                      <span className="font-mono tabular-nums text-[11px] font-semibold text-[var(--fiori-text-primary)] shrink-0">
                        {formatNumber(Math.round(row.weightKg * 10) / 10)} kg · {toPersianDigits(row.sharePercent)}٪
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-[var(--fiori-bg-subtle)] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#D97706] rounded-full"
                        style={{ width: `${Math.max(5, Math.min(100, row.sharePercent))}%` }}
                      />
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Companion Print Modals */}
      <CoilQrLabelPrintModal
        isOpen={Boolean(coilLabelTarget)}
        onClose={() => setCoilLabelTarget(null)}
        coil={coilLabelTarget}
      />
      <MoTravelerPrintModal
        isOpen={Boolean(travelerOrder)}
        onClose={() => setTravelerOrder(null)}
        order={travelerOrder}
      />
    </div>
  );
};
