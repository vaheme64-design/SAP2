import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Cell,
} from 'recharts';
import {
  Gauge,
  RefreshCw,
  ArrowUpLeft,
  Activity,
  ShieldCheck,
  Zap,
  TrendingUp,
  BarChart3,
  Clock,
  SlidersHorizontal,
} from 'lucide-react';
import type { OeeAnalyticsResponse, OeeAnalyticsMachineRow } from '../../types/oeeAndConsumables';
import type { Machine } from '../../types/inventory';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { useErpRouter } from '../../context/RouterContext';

export interface MachineOeeRechartsWidgetProps {
  machines?: Machine[];
  compact?: boolean;
  externalData?: OeeAnalyticsResponse | null;
  className?: string;
}

type MachineCategoryFilter = 'ALL' | 'PRESS' | 'WELDING';
type ChartViewMode = 'MACHINES' | 'DAILY_TREND';

function classifyMachineCategory(
  machineType?: string | null,
  machineName?: string | null,
  machineCode?: string | null,
  hallLocation?: string | null,
): 'PRESS' | 'WELDING' | 'OTHER' {
  const combined = `${machineType || ''} ${machineName || ''} ${machineCode || ''} ${hallLocation || ''}`.toUpperCase();
  if (
    combined.includes('WELD') ||
    combined.includes('SPOT') ||
    combined.includes('CO2') ||
    combined.includes('ASSEMBLY') ||
    combined.includes('جوش') ||
    combined.includes('مونتاژ') ||
    combined.includes('نقطه‌جوش') ||
    combined.includes('نقطه جوش') ||
    combined.includes('WLD') ||
    combined.includes('ASM')
  ) {
    return 'WELDING';
  }
  if (
    combined.includes('PRESS') ||
    combined.includes('STAMP') ||
    combined.includes('HYDRAULIC') ||
    combined.includes('MECHANICAL') ||
    combined.includes('BRAKE') ||
    combined.includes('SHEAR') ||
    combined.includes('SLIT') ||
    combined.includes('پرس') ||
    combined.includes('خم') ||
    combined.includes('برش') ||
    combined.includes('PRS') ||
    combined.includes('BRK')
  ) {
    return 'PRESS';
  }
  return 'OTHER';
}

function getOeeBarColor(oee: number | null): string {
  if (oee === null) return '#cbd5e1';
  if (oee >= 85) return '#256f3a';
  if (oee >= 70) return '#0070f2';
  if (oee >= 50) return '#e76500';
  return '#aa0808';
}

function formatPct(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  return `${toPersianDigits(val.toFixed(1))}٪`;
}

interface MachineChartDatum {
  machineId: string;
  code: string;
  shortLabel: string;
  name: string;
  hall: string;
  category: 'PRESS' | 'WELDING' | 'OTHER';
  status: string;
  oee: number | null;
  availability: number | null;
  performance: number | null;
  quality: number | null;
  goodQty: number;
  scrapQty: number;
  reportsCount: number;
  downtimeMinutes: number;
  calculable: boolean;
}

interface DailyChartDatum {
  date: string;
  label: string;
  oee: number | null;
  availability: number | null;
  performance: number | null;
  quality: number | null;
  goodQty: number;
  activeMachinesCount: number;
}

const MachineTooltip: React.FC<{ active?: boolean; payload?: any[] }> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload as MachineChartDatum | undefined;
  if (!row) return null;

  return (
    <div
      dir="rtl"
      className="bg-white/98 border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-lg p-2.5 text-right text-[11px] min-w-[205px]"
    >
      <div className="flex items-center justify-between gap-2 pb-1.5 mb-1.5 border-b border-[var(--fiori-border-subtle)]">
        <span className="font-bold text-[var(--fiori-text-primary)] truncate">{row.name}</span>
        <span className="fiori-ltr-code font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)]">
          {row.code}
        </span>
      </div>
      <div className="space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[var(--fiori-text-secondary)]">OEE کل (هدف ۸۵٪):</span>
          <span
            className="font-mono font-bold text-xs"
            style={{ color: getOeeBarColor(row.oee) }}
          >
            {formatPct(row.oee)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[var(--fiori-text-secondary)]">دسترس‌پذیری (A):</span>
          <span className="font-mono font-semibold text-[#0070f2]">{formatPct(row.availability)}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[var(--fiori-text-secondary)]">عملکرد و سرعت (P):</span>
          <span className="font-mono font-semibold text-[#e76500]">{formatPct(row.performance)}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[var(--fiori-text-secondary)]">کیفیت تولید (Q):</span>
          <span className="font-mono font-semibold text-[#256f3a]">{formatPct(row.quality)}</span>
        </div>
      </div>
      <div className="mt-1.5 pt-1.5 border-t border-[var(--fiori-border-subtle)] flex items-center justify-between text-[10px] text-[var(--fiori-text-muted)] tabular-nums">
        <span>سالم: {formatNumber(row.goodQty)} · ضایعات: {formatNumber(row.scrapQty)}</span>
        <span>{toPersianDigits(row.reportsCount)} گزارش</span>
      </div>
    </div>
  );
};

const DailyTooltip: React.FC<{ active?: boolean; payload?: any[] }> = ({ active, payload }) => {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload as DailyChartDatum | undefined;
  if (!row) return null;

  return (
    <div
      dir="rtl"
      className="bg-white/98 border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-lg p-2.5 text-right text-[11px] min-w-[190px]"
    >
      <div className="font-bold text-[var(--fiori-text-primary)] pb-1 mb-1.5 border-b border-[var(--fiori-border-subtle)]">
        تاریخ {row.label}
      </div>
      <div className="space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[var(--fiori-text-secondary)]">OEE روزانه:</span>
          <span className="font-mono font-bold" style={{ color: getOeeBarColor(row.oee) }}>
            {formatPct(row.oee)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[var(--fiori-text-secondary)]">دسترس‌پذیری (A):</span>
          <span className="font-mono font-semibold text-[#0070f2]">{formatPct(row.availability)}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[var(--fiori-text-secondary)]">عملکرد (P):</span>
          <span className="font-mono font-semibold text-[#e76500]">{formatPct(row.performance)}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-[var(--fiori-text-secondary)]">کیفیت (Q):</span>
          <span className="font-mono font-semibold text-[#256f3a]">{formatPct(row.quality)}</span>
        </div>
      </div>
      <div className="mt-1.5 pt-1 border-t border-[var(--fiori-border-subtle)] text-[10px] text-[var(--fiori-text-muted)] tabular-nums">
        تولید سالم: {formatNumber(row.goodQty)} عدد · {toPersianDigits(row.activeMachinesCount)} دستگاه فعال
      </div>
    </div>
  );
};

export const MachineOeeRechartsWidget: React.FC<MachineOeeRechartsWidgetProps> = ({
  machines = [],
  compact = false,
  externalData = null,
  className = '',
}) => {
  const router = useErpRouter();
  const [data, setData] = useState<OeeAnalyticsResponse | null>(externalData);
  const [loading, setLoading] = useState<boolean>(!externalData);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<MachineCategoryFilter>('ALL');
  const [viewMode, setViewMode] = useState<ChartViewMode>('MACHINES');
  const [livePolling, setLivePolling] = useState<boolean>(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(externalData ? new Date() : null);

  useEffect(() => {
    if (externalData) {
      setData(externalData);
      setLoading(false);
      setLastUpdatedAt(new Date());
    }
  }, [externalData]);

  const fetchOee = useCallback(
    async (silent = false) => {
      if (externalData && silent) return;
      if (silent) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetch('/api/oee/analytics');
        if (!res.ok) throw new Error('دریافت داده‌های OEE ناموفق بود');
        const json = await res.json();
        if (json?.success && json?.data) {
          setData(json.data as OeeAnalyticsResponse);
          setLastUpdatedAt(new Date());
        } else if (json?.summary) {
          setData(json as OeeAnalyticsResponse);
          setLastUpdatedAt(new Date());
        } else {
          setError(json?.message || 'پاسخ معتبر از سرویس OEE دریافت نشد');
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'خطا در اتصال به سرویس OEE');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [externalData],
  );

  useEffect(() => {
    if (!externalData) {
      fetchOee(false);
    }
  }, [externalData, fetchOee]);

  useEffect(() => {
    if (!livePolling) return;
    const timer = window.setInterval(() => {
      fetchOee(true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [livePolling, fetchOee]);

  // Build unified Press & Welding machine dataset from /api/oee/analytics
  const allMachineData = useMemo<MachineChartDatum[]>(() => {
    const analyticsRows: OeeAnalyticsMachineRow[] = data?.machines || [];
    const seenIds = new Set<string>();
    const rows: MachineChartDatum[] = [];

    for (const m of analyticsRows) {
      seenIds.add(m.machineId);
      const category = classifyMachineCategory(
        m.machineType,
        m.machineName,
        m.machineCode,
        m.hallLocation,
      );
      rows.push({
        machineId: m.machineId,
        code: m.machineCode,
        shortLabel: m.machineCode.length > 10 ? m.machineCode.slice(0, 10) : m.machineCode,
        name: m.machineName,
        hall: m.hallLocation || 'کارگاه تولید',
        category,
        status: m.status || 'ACTIVE',
        oee: m.oeePercent,
        availability: m.availabilityPercent,
        performance: m.performancePercent,
        quality: m.qualityPercent,
        goodQty: m.goodQty || 0,
        scrapQty: m.scrapQty || 0,
        reportsCount: m.reportsCount || 0,
        downtimeMinutes: m.time?.availabilityLossMinutes || 0,
        calculable: Boolean(m.oeeCalculable && m.oeePercent !== null),
      });
    }

    // Include registered press/welding machines not present in analyticsRows
    for (const m of machines) {
      if (seenIds.has(m.id)) continue;
      const category = classifyMachineCategory(
        (m as any).machineType || (m as any).processType,
        m.name,
        m.code,
        (m as any).hallName || (m as any).location,
      );
      rows.push({
        machineId: m.id,
        code: m.code,
        shortLabel: m.code.length > 10 ? m.code.slice(0, 10) : m.code,
        name: m.name,
        hall: (m as any).hallName || 'کارگاه تولید',
        category,
        status: m.status || 'ACTIVE',
        oee: null,
        availability: null,
        performance: null,
        quality: null,
        goodQty: 0,
        scrapQty: 0,
        reportsCount: 0,
        downtimeMinutes: 0,
        calculable: false,
      });
    }

    // Prioritize machines with calculated OEE, then by reports count, then active status
    return rows.sort((a, b) => {
      if (a.calculable !== b.calculable) return a.calculable ? -1 : 1;
      if (a.reportsCount !== b.reportsCount) return b.reportsCount - a.reportsCount;
      return (b.oee ?? -1) - (a.oee ?? -1);
    });
  }, [data, machines]);

  const filteredMachines = useMemo(() => {
    const base =
      categoryFilter === 'ALL'
        ? allMachineData
        : allMachineData.filter(m => m.category === categoryFilter);
    return base.slice(0, 14);
  }, [allMachineData, categoryFilter]);

  const chartMachines = useMemo(() => {
    const withMetrics = filteredMachines.filter(
      m => m.oee !== null || m.availability !== null || m.performance !== null || m.quality !== null,
    );
    return withMetrics.length > 0 ? withMetrics : filteredMachines.slice(0, 8);
  }, [filteredMachines]);

  const hasCalculableMachineMetrics = useMemo(
    () => chartMachines.some(m => m.oee !== null || m.availability !== null || m.quality !== null),
    [chartMachines],
  );

  const dailyData = useMemo<DailyChartDatum[]>(() => {
    const rows = data?.byDate || [];
    return rows.slice(-14).map(d => ({
      date: d.date,
      label: toPersianDigits(formatToJalali(d.date).slice(5)),
      oee: d.oeePercent,
      availability: d.availabilityPercent,
      performance: d.performancePercent,
      quality: d.qualityPercent,
      goodQty: d.goodQty || 0,
      activeMachinesCount: d.activeMachinesCount || 0,
    }));
  }, [data]);

  const categoryCounts = useMemo(() => {
    let press = 0;
    let welding = 0;
    for (const m of allMachineData) {
      if (m.category === 'PRESS') press += 1;
      else if (m.category === 'WELDING') welding += 1;
    }
    return { total: allMachineData.length, press, welding };
  }, [allMachineData]);

  // Filtered KPI averages
  const kpiSummary = useMemo(() => {
    if (categoryFilter === 'ALL' && data?.summary) {
      return {
        oee: data.summary.oeePercent,
        availability: data.summary.availabilityPercent,
        performance: data.summary.performancePercent,
        quality: data.summary.qualityPercent,
        goodQty: data.summary.goodQty,
        reportsCount: data.summary.totalReportsCount ?? 0,
      };
    }
    const pool =
      categoryFilter === 'ALL'
        ? allMachineData
        : allMachineData.filter(m => m.category === categoryFilter);
    const avgOf = (getter: (m: MachineChartDatum) => number | null) => {
      const vals = pool.map(getter).filter((v): v is number => v !== null && !Number.isNaN(v));
      if (vals.length === 0) return null;
      return Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10;
    };
    return {
      oee: avgOf(m => m.oee),
      availability: avgOf(m => m.availability),
      performance: avgOf(m => m.performance),
      quality: avgOf(m => m.quality),
      goodQty: pool.reduce((s, m) => s + m.goodQty, 0),
      reportsCount: pool.reduce((s, m) => s + m.reportsCount, 0),
    };
  }, [categoryFilter, data, allMachineData]);

  return (
    <section
      dir="rtl"
      className={`fiori-horizon-card fiori-enter bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] overflow-hidden ${className}`}
    >
      {/* Header Bar */}
      <div className="px-3.5 py-2.5 border-b border-[var(--fiori-border-subtle)] flex flex-col lg:flex-row lg:items-center justify-between gap-2 bg-[var(--fiori-bg-surface)]">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] flex items-center justify-center shrink-0">
            <Gauge className="w-4 h-4 text-[var(--fiori-brand)]" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-xs sm:text-sm font-bold text-[var(--fiori-text-primary)] truncate">
                پایش تحلیلی راندمان و OEE لحظه‌ای ماشین‌آلات پرس و جوشکاری
              </h3>
              {livePolling && (
                <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border border-[var(--fiori-positive-border)]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--fiori-positive)] animate-pulse" />
                  زنده
                </span>
              )}
            </div>
            <p className="text-[10px] text-[var(--fiori-text-muted)] truncate tabular-nums">
              شاخص‌های دسترس‌پذیری (A)، عملکرد (P)، کیفیت (Q) و خط هدف جهانی ۸۵٪
              {lastUpdatedAt
                ? ` · آخرین بروزرسانی: ${toPersianDigits(
                    lastUpdatedAt.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
                  )}`
                : ''}
            </p>
          </div>
        </div>

        {/* Controls */}
        <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          {/* Machine Category Filter */}
          <div className="inline-flex items-center bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] p-0.5 text-[11px]">
            {(
              [
                { id: 'ALL', label: `همه (${toPersianDigits(categoryCounts.total)})` },
                { id: 'PRESS', label: `پرس (${toPersianDigits(categoryCounts.press)})` },
                { id: 'WELDING', label: `جوشکاری (${toPersianDigits(categoryCounts.welding)})` },
              ] as const
            ).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategoryFilter(tab.id)}
                className={`px-2 py-0.5 rounded-[var(--fiori-radius-xs)] font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  categoryFilter === tab.id
                    ? 'bg-white text-[var(--fiori-brand)] shadow-xs font-semibold'
                    : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Chart Mode Switcher */}
          <div className="inline-flex items-center bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setViewMode('MACHINES')}
              className={`px-2 py-0.5 rounded-[var(--fiori-radius-xs)] inline-flex items-center gap-1 cursor-pointer transition-colors ${
                viewMode === 'MACHINES'
                  ? 'bg-white text-[var(--fiori-brand)] shadow-xs font-semibold'
                  : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
              }`}
            >
              <BarChart3 className="w-3 h-3" />
              <span>ماشین‌آلات</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('DAILY_TREND')}
              className={`px-2 py-0.5 rounded-[var(--fiori-radius-xs)] inline-flex items-center gap-1 cursor-pointer transition-colors ${
                viewMode === 'DAILY_TREND'
                  ? 'bg-white text-[var(--fiori-brand)] shadow-xs font-semibold'
                  : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
              }`}
            >
              <TrendingUp className="w-3 h-3" />
              <span>روند روزانه</span>
            </button>
          </div>

          {/* Live Polling Toggle */}
          <button
            type="button"
            onClick={() => setLivePolling(prev => !prev)}
            title="بروزرسانی خودکار هر ۶۰ ثانیه"
            className={`px-2 py-1 text-[11px] rounded-[var(--fiori-radius-sm)] border inline-flex items-center gap-1 cursor-pointer transition-colors ${
              livePolling
                ? 'bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border-[var(--fiori-positive-border)] font-semibold'
                : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-secondary)] border-[var(--fiori-border-default)] hover:border-[var(--fiori-brand)] hover:text-[var(--fiori-brand)]'
            }`}
          >
            <Clock className="w-3 h-3" />
            <span className="hidden sm:inline">خودکار</span>
          </button>

          {/* Manual Refresh */}
          <button
            type="button"
            onClick={() => fetchOee(true)}
            disabled={refreshing}
            className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
            title="بروزرسانی داده‌های OEE"
          >
            <RefreshCw className={`w-3 h-3 text-[var(--fiori-brand)] ${refreshing ? 'animate-spin' : ''}`} />
          </button>

          {!externalData && (
            <button
              type="button"
              onClick={() => router.navigate({ tab: 'reports', reportSubTab: 'oee_analytics' })}
              className="sap-btn-standard px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>گزارش جامع OEE</span>
              <ArrowUpLeft className="w-3 h-3 text-[var(--fiori-brand)]" />
            </button>
          )}
        </div>
      </div>

      {/* Compact 4-KPI Horizon Strip */}
      <div className="px-3.5 pt-2.5 pb-1 grid grid-cols-2 lg:grid-cols-4 gap-2 tabular-nums">
        <div className="fiori-kpi-hover group bg-[var(--fiori-bg-subtle)]/75 hover:bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-subtle)] hover:border-[var(--fiori-brand)] rounded-[var(--fiori-radius-md)] px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span>میانگین OEE</span>
            <Gauge className="w-3.5 h-3.5 text-[var(--fiori-brand)] transition-transform duration-150 group-hover:scale-110" />
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-1">
            <span
              className="text-base font-bold font-mono leading-none"
              style={{ color: getOeeBarColor(kpiSummary.oee) }}
            >
              {loading ? '—' : formatPct(kpiSummary.oee)}
            </span>
            <span className="text-[10px] text-[var(--fiori-text-muted)]">هدف: ۸۵٪</span>
          </div>
        </div>

        <div className="fiori-kpi-hover group bg-[var(--fiori-bg-subtle)]/75 hover:bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-subtle)] hover:border-[#0070f2] rounded-[var(--fiori-radius-md)] px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span>دسترس‌پذیری (A)</span>
            <Activity className="w-3.5 h-3.5 text-[#0070f2] transition-transform duration-150 group-hover:scale-110" />
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-1">
            <span className="text-base font-bold font-mono text-[#0070f2] leading-none">
              {loading ? '—' : formatPct(kpiSummary.availability)}
            </span>
            <span className="text-[10px] text-[var(--fiori-text-muted)]">آماده‌بکاری خط</span>
          </div>
        </div>

        <div className="fiori-kpi-hover group bg-[var(--fiori-bg-subtle)]/75 hover:bg-[#fffbf5] border border-[var(--fiori-border-subtle)] hover:border-[#e76500] rounded-[var(--fiori-radius-md)] px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span>عملکرد و سرعت (P)</span>
            <Zap className="w-3.5 h-3.5 text-[#e76500] transition-transform duration-150 group-hover:scale-110" />
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-1">
            <span className="text-base font-bold font-mono text-[#e76500] leading-none">
              {loading ? '—' : formatPct(kpiSummary.performance)}
            </span>
            <span className="text-[10px] text-[var(--fiori-text-muted)]">سرعت ضرب / سیکل</span>
          </div>
        </div>

        <div className="fiori-kpi-hover group bg-[var(--fiori-bg-subtle)]/75 hover:bg-[#f5fbf7] border border-[var(--fiori-border-subtle)] hover:border-[#256f3a] rounded-[var(--fiori-radius-md)] px-3 py-2">
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span>نرخ کیفیت (Q)</span>
            <ShieldCheck className="w-3.5 h-3.5 text-[#256f3a] transition-transform duration-150 group-hover:scale-110" />
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-1">
            <span className="text-base font-bold font-mono text-[#256f3a] leading-none">
              {loading ? '—' : formatPct(kpiSummary.quality)}
            </span>
            <span className="text-[10px] text-[var(--fiori-text-muted)]">
              {formatNumber(kpiSummary.goodQty)} قطعه سالم
            </span>
          </div>
        </div>
      </div>

      {/* Main Recharts Area */}
      <div className="px-3.5 pb-3 pt-1.5">
        {loading ? (
          <div className="h-[230px] rounded bg-[var(--fiori-bg-subtle)]/70 animate-pulse flex items-center justify-center text-xs text-[var(--fiori-text-muted)]">
            در حال بارگذاری نمودار تحلیلی راندمان و OEE ماشین‌آلات...
          </div>
        ) : error ? (
          <div className="h-[140px] rounded border border-[var(--fiori-negative-border)] bg-[var(--fiori-negative-bg)]/40 flex flex-col items-center justify-center gap-2 text-xs text-[var(--fiori-negative)]">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => fetchOee(false)}
              className="sap-btn-standard px-3 py-1 text-[11px] cursor-pointer"
            >
              تلاش مجدد
            </button>
          </div>
        ) : viewMode === 'MACHINES' ? (
          hasCalculableMachineMetrics ? (
            <div>
              <div className={compact ? 'h-[225px] w-full' : 'h-[265px] w-full'} dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={chartMachines}
                    margin={{ top: 14, right: 16, left: -12, bottom: 8 }}
                    barGap={4}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#e5ebf1" vertical={false} />
                    <XAxis
                      dataKey="shortLabel"
                      tick={{ fontSize: 10, fill: '#475b70', fontFamily: 'monospace' }}
                      axisLine={{ stroke: '#d5dde5' }}
                      tickLine={false}
                      interval={0}
                      angle={chartMachines.length > 8 ? -20 : 0}
                      textAnchor={chartMachines.length > 8 ? 'end' : 'middle'}
                      height={chartMachines.length > 8 ? 44 : 28}
                    />
                    <YAxis
                      domain={[0, 100]}
                      tickFormatter={v => `${toPersianDigits(v)}٪`}
                      tick={{ fontSize: 10, fill: '#556b82' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip content={<MachineTooltip />} cursor={{ fill: 'rgba(0, 112, 242, 0.06)' }} />
                    <ReferenceLine
                      y={85}
                      stroke="#256f3a"
                      strokeDasharray="4 4"
                      strokeWidth={1.25}
                      label={{
                        value: 'هدف جهانی ۸۵٪',
                        position: 'insideTopRight',
                        fill: '#256f3a',
                        fontSize: 10,
                      }}
                    />
                    <Bar
                      dataKey="oee"
                      name="OEE کل"
                      barSize={chartMachines.length > 10 ? 18 : 26}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={true}
                      animationDuration={450}
                    >
                      {chartMachines.map(entry => (
                        <Cell key={entry.machineId} fill={getOeeBarColor(entry.oee)} />
                      ))}
                    </Bar>
                    <Line
                      type="monotone"
                      dataKey="availability"
                      name="دسترس‌پذیری (A)"
                      stroke="#0070f2"
                      strokeWidth={2}
                      dot={{ r: 3, fill: '#ffffff', stroke: '#0070f2', strokeWidth: 1.8 }}
                      activeDot={{ r: 5 }}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="performance"
                      name="عملکرد (P)"
                      stroke="#e76500"
                      strokeWidth={1.8}
                      strokeDasharray="4 2"
                      dot={{ r: 2.5, fill: '#ffffff', stroke: '#e76500', strokeWidth: 1.5 }}
                      connectNulls
                    />
                    <Line
                      type="monotone"
                      dataKey="quality"
                      name="کیفیت (Q)"
                      stroke="#256f3a"
                      strokeWidth={1.8}
                      dot={{ r: 2.5, fill: '#ffffff', stroke: '#256f3a', strokeWidth: 1.5 }}
                      connectNulls
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              {/* Crisp RTL Legend */}
              <div className="mt-1.5 pt-2 border-t border-[var(--fiori-border-subtle)] flex flex-wrap items-center justify-between gap-2 text-[10px] text-[var(--fiori-text-secondary)]">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#0070f2] inline-block" />
                    ستون OEE (سبز ≥۸۵٪ · آبی ≥۷۰٪ · نارنجی ≥۵۰٪ · قرمز &lt;۵۰٪)
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-3 h-0.5 bg-[#0070f2] inline-block" />
                    دسترس‌پذیری (A)
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-3 h-0.5 bg-[#e76500] inline-block" />
                    عملکرد (P)
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-3 h-0.5 bg-[#256f3a] inline-block" />
                    کیفیت (Q)
                  </span>
                </div>
                <span className="text-[var(--fiori-text-muted)] tabular-nums">
                  {toPersianDigits(chartMachines.length)} دستگاه نمایش‌داده‌شده
                </span>
              </div>
            </div>
          ) : (
            <div className="rounded-[var(--fiori-radius-sm)] border border-dashed border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)]/40 p-4 flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-right">
                <SlidersHorizontal className="w-4 h-4 text-[var(--fiori-brand)] shrink-0 mt-0.5" />
                <div>
                  <div className="text-xs font-semibold text-[var(--fiori-text-primary)]">
                    هنوز گزارش تولید شیفتی برای محاسبه OEE ماشین‌آلات در این گروه ثبت نشده است
                  </div>
                  <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                    {toPersianDigits(filteredMachines.length)} دستگاه ثبت‌شده آماده پایش هستند. با ثبت اولین گزارش تولید در کنسول کارگاه، نمودار OEE و راندمان به‌صورت لحظه‌ای ترسیم می‌شود.
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  router.navigate({
                    tab: 'production',
                    productionViewMode: 'ERP_WORKBENCH',
                    productionModuleTab: 'SHOP_FLOOR_EXECUTION',
                  })
                }
                className="sap-btn-emphasized px-3 py-1.5 text-xs shrink-0 cursor-pointer"
              >
                ثبت گزارش در کارگاه
              </button>
            </div>
          )
        ) : dailyData.length > 0 ? (
          <div>
            <div className={compact ? 'h-[225px] w-full' : 'h-[265px] w-full'} dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={dailyData} margin={{ top: 14, right: 16, left: -12, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e5ebf1" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 10, fill: '#475b70' }}
                    axisLine={{ stroke: '#d5dde5' }}
                    tickLine={false}
                  />
                  <YAxis
                    domain={[0, 100]}
                    tickFormatter={v => `${toPersianDigits(v)}٪`}
                    tick={{ fontSize: 10, fill: '#556b82' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip content={<DailyTooltip />} />
                  <ReferenceLine y={85} stroke="#256f3a" strokeDasharray="4 4" strokeWidth={1.25} />
                  <Bar
                    dataKey="oee"
                    name="OEE روزانه"
                    barSize={22}
                    radius={[4, 4, 0, 0]}
                    fill="#0070f2"
                  >
                    {dailyData.map(entry => (
                      <Cell key={entry.date} fill={getOeeBarColor(entry.oee)} />
                    ))}
                  </Bar>
                  <Line
                    type="monotone"
                    dataKey="availability"
                    name="دسترس‌پذیری"
                    stroke="#0070f2"
                    strokeWidth={2}
                    dot={{ r: 3 }}
                    connectNulls
                  />
                  <Line
                    type="monotone"
                    dataKey="performance"
                    name="عملکرد"
                    stroke="#e76500"
                    strokeWidth={1.8}
                    dot={{ r: 2.5 }}
                    connectNulls
                  />
                  <Line
                    type="monotone"
                    dataKey="quality"
                    name="کیفیت"
                    stroke="#256f3a"
                    strokeWidth={1.8}
                    dot={{ r: 2.5 }}
                    connectNulls
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <div className="mt-1.5 pt-2 border-t border-[var(--fiori-border-subtle)] flex items-center justify-between text-[10px] text-[var(--fiori-text-muted)]">
              <span>روند روزانه OEE، دسترس‌پذیری، عملکرد و کیفیت در روزهای دارای گزارش تولید</span>
              <span className="tabular-nums">{toPersianDigits(dailyData.length)} روز کاری</span>
            </div>
          </div>
        ) : (
          <div className="h-[130px] rounded-[var(--fiori-radius-sm)] border border-dashed border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)]/40 flex items-center justify-center text-xs text-[var(--fiori-text-muted)]">
            داده‌ای برای ترسیم روند روزانه OEE ثبت نشده است.
          </div>
        )}
      </div>
    </section>
  );
};
