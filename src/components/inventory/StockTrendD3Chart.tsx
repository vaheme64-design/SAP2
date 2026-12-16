import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { TrendingDown, Plus, X, ArrowDownLeft, RefreshCw, AlertTriangle } from 'lucide-react';
import type { DetailedStockBalance } from '../../types/inventory';
import type { DashboardReorderAlert } from './InventoryDashboard';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';

export interface StockTrendPoint {
  date: string;
  stockQty: number;
  inboundQty: number;
  outboundQty: number;
  netChange: number;
}

export interface StockTrendSeries {
  partId: string;
  partCode: string;
  partName: string;
  unit: string;
  currentStock: number;
  currentAvailable: number;
  reorderPoint: number;
  safetyStock: number;
  avgDailyConsumption: number;
  estimatedDaysToReorder: number | null;
  belowReorderPoint: boolean;
  points: StockTrendPoint[];
}

interface StockTrendD3ChartProps {
  balances: DetailedStockBalance[];
  reorderAlerts?: DashboardReorderAlert[];
  selectedWarehouseId?: string;
  onOpenReceipt?: () => void;
}

const SERIES_COLORS = ['#007cc0', '#107e3e', '#e9730c', '#6c3fb5'];
const MAX_SELECTED_PARTS = 4;

export const StockTrendD3Chart: React.FC<StockTrendD3ChartProps> = ({
  balances,
  reorderAlerts = [],
  selectedWarehouseId,
  onOpenReceipt,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [chartWidth, setChartWidth] = useState(760);
  const [daysWindow, setDaysWindow] = useState<14 | 30 | 60>(30);
  const [series, setSeries] = useState<StockTrendSeries[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [partSearch, setPartSearch] = useState('');
  const [showPartPicker, setShowPartPicker] = useState(false);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);

  // Build deduplicated selectable part list from live balances & reorder alerts
  const availableParts = useMemo(() => {
    const map = new Map<
      string,
      { id: string; code: string; name: string; currentStock: number; isAlert: boolean; reorderPoint: number }
    >();
    for (const alert of reorderAlerts) {
      if (!alert?.part?.id && !alert?.part?.code) continue;
      const key = alert.part.id || alert.part.code;
      map.set(key, {
        id: alert.part.id || alert.part.code,
        code: alert.part.code,
        name: alert.part.name,
        currentStock: Number(alert.currentStock || 0),
        isAlert: true,
        reorderPoint: Number(alert.reorderPoint || 0),
      });
    }
    for (const bal of balances) {
      const key = bal.partId || bal.partCode;
      if (!key) continue;
      const existing = map.get(key);
      if (existing) {
        existing.currentStock += Number(bal.physicalQty || 0);
      } else {
        map.set(key, {
          id: bal.partId || bal.partCode,
          code: bal.partCode || bal.partId,
          name: bal.partName || bal.partCode || key,
          currentStock: Number(bal.physicalQty || 0),
          isAlert: false,
          reorderPoint: 0,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.isAlert !== b.isAlert) return a.isAlert ? -1 : 1;
      return b.currentStock - a.currentStock;
    });
  }, [balances, reorderAlerts]);

  const [selectedPartIds, setSelectedPartIds] = useState<string[]>([]);

  // Initialize default selected parts (prioritize reorder alerts, then highest-stock parts)
  useEffect(() => {
    if (selectedPartIds.length > 0 || availableParts.length === 0) return;
    const defaults = availableParts.slice(0, 3).map(p => p.id);
    if (defaults.length > 0) {
      setSelectedPartIds(defaults);
    }
  }, [availableParts, selectedPartIds.length]);

  // Responsive width measurement via ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        if (w > 240) setChartWidth(w);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Fetch 30-day stock trend history from backend
  useEffect(() => {
    let cancelled = false;
    const fetchTrends = async () => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const params = new URLSearchParams({ days: String(daysWindow) });
        if (selectedPartIds.length > 0) {
          params.set('partIds', selectedPartIds.join(','));
        }
        if (selectedWarehouseId && selectedWarehouseId !== 'ALL') {
          params.set('warehouseId', selectedWarehouseId);
        }
        const res = await fetch(`/api/inventory/stock-trends?${params.toString()}`);
        const json = await res.json();
        if (!cancelled) {
          if (res.ok && json?.success && Array.isArray(json.series)) {
            setSeries(json.series);
            if (selectedPartIds.length === 0 && json.series.length > 0) {
              setSelectedPartIds(json.series.slice(0, 3).map((s: StockTrendSeries) => s.partId));
            }
          } else {
            setErrorMsg(json?.error || 'خطا در دریافت روند موجودی');
          }
        }
      } catch {
        if (!cancelled) {
          setErrorMsg('امکان دریافت روند موجودی از سرور برقرار نشد.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void fetchTrends();
    return () => {
      cancelled = true;
    };
  }, [selectedPartIds, daysWindow, selectedWarehouseId]);

  const togglePartSelection = (partId: string) => {
    setSelectedPartIds(prev => {
      if (prev.includes(partId)) {
        return prev.length > 1 ? prev.filter(id => id !== partId) : prev;
      }
      if (prev.length >= MAX_SELECTED_PARTS) {
        return [...prev.slice(1), partId];
      }
      return [...prev, partId];
    });
  };

  const filteredPickerParts = useMemo(() => {
    const q = partSearch.trim().toLowerCase();
    if (!q) return availableParts.slice(0, 24);
    return availableParts
      .filter(p => p.code.toLowerCase().includes(q) || p.name.toLowerCase().includes(q))
      .slice(0, 24);
  }, [availableParts, partSearch]);

  // Render D3 multi-series line chart + ROP threshold line
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    if (series.length === 0 || series.every(s => s.points.length === 0)) {
      return;
    }

    const height = 250;
    const margin = { top: 16, right: 20, bottom: 32, left: 56 };
    const innerWidth = Math.max(200, chartWidth - margin.left - margin.right);
    const innerHeight = height - margin.top - margin.bottom;

    svg.attr('viewBox', `0 0 ${chartWidth} ${height}`).attr('width', chartWidth).attr('height', height);

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    const parseDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
    const allDates = series[0].points.map(p => parseDate(p.date));
    const dateExtent = d3.extent(allDates) as [Date, Date];

    const maxPointVal = d3.max(series, s => d3.max(s.points, p => p.stockQty) ?? 0) ?? 0;
    const maxRopVal = d3.max(series, s => s.reorderPoint || 0) ?? 0;
    const yMax = Math.max(10, Math.max(maxPointVal, maxRopVal) * 1.15);

    const xScale = d3.scaleTime().domain(dateExtent).range([0, innerWidth]);
    const yScale = d3.scaleLinear().domain([0, yMax]).nice().range([innerHeight, 0]);

    // Horizontal gridlines
    const yTicks = yScale.ticks(5);
    g.append('g')
      .attr('class', 'grid-lines')
      .selectAll('line')
      .data(yTicks)
      .enter()
      .append('line')
      .attr('x1', 0)
      .attr('x2', innerWidth)
      .attr('y1', d => yScale(d))
      .attr('y2', d => yScale(d))
      .attr('stroke', '#e5e7eb')
      .attr('stroke-dasharray', '2,3');

    // Y Axis
    const yAxis = d3
      .axisLeft(yScale)
      .ticks(5)
      .tickFormat(d => toPersianDigits(Number(d).toLocaleString('en-US')));
    const yAxisG = g.append('g').call(yAxis);
    yAxisG.selectAll('path, line').attr('stroke', '#d1d5db');
    yAxisG
      .selectAll('text')
      .attr('fill', '#6b7280')
      .attr('font-size', '10px')
      .attr('font-family', 'ui-monospace, SFMono-Regular, monospace');

    // X Axis with Jalali short labels
    const tickCount = Math.min(6, Math.max(3, Math.floor(innerWidth / 110)));
    const xAxis = d3
      .axisBottom<Date>(xScale)
      .ticks(tickCount)
      .tickFormat(d => {
        const iso = d.toISOString().slice(0, 10);
        const j = formatToJalali(iso);
        // Compact MM/DD Jalali format
        const parts = j.split('/');
        return parts.length === 3 ? toPersianDigits(`${parts[1]}/${parts[2]}`) : toPersianDigits(iso.slice(5));
      });
    const xAxisG = g.append('g').attr('transform', `translate(0,${innerHeight})`).call(xAxis);
    xAxisG.selectAll('path, line').attr('stroke', '#d1d5db');
    xAxisG.selectAll('text').attr('fill', '#6b7280').attr('font-size', '10px');

    // Reorder Point (ROP) dashed reference line for primary / single selected part
    const primarySeries = series.find(s => s.reorderPoint > 0);
    if (primarySeries && primarySeries.reorderPoint > 0) {
      const ropY = yScale(primarySeries.reorderPoint);
      g.append('line')
        .attr('x1', 0)
        .attr('x2', innerWidth)
        .attr('y1', ropY)
        .attr('y2', ropY)
        .attr('stroke', '#bb0000')
        .attr('stroke-width', 1.25)
        .attr('stroke-dasharray', '5,4')
        .attr('opacity', 0.85);

      g.append('text')
        .attr('x', 6)
        .attr('y', Math.max(12, ropY - 5))
        .attr('fill', '#bb0000')
        .attr('font-size', '10px')
        .attr('font-weight', '600')
        .text(`نقطه سفارش (${primarySeries.partCode}): ${formatNumber(primarySeries.reorderPoint)}`);
    }

    const lineGenerator = d3
      .line<StockTrendPoint>()
      .x(d => xScale(parseDate(d.date)))
      .y(d => yScale(d.stockQty))
      .curve(d3.curveMonotoneX);

    // Subtle area fill when viewing a single part
    if (series.length === 1) {
      const areaGenerator = d3
        .area<StockTrendPoint>()
        .x(d => xScale(parseDate(d.date)))
        .y0(innerHeight)
        .y1(d => yScale(d.stockQty))
        .curve(d3.curveMonotoneX);

      g.append('path')
        .datum(series[0].points)
        .attr('fill', SERIES_COLORS[0])
        .attr('fill-opacity', 0.08)
        .attr('d', areaGenerator);
    }

    // Draw each part's stock line
    series.forEach((s, idx) => {
      const color = SERIES_COLORS[idx % SERIES_COLORS.length];
      g.append('path')
        .datum(s.points)
        .attr('fill', 'none')
        .attr('stroke', color)
        .attr('stroke-width', 2)
        .attr('d', lineGenerator);

      // End-of-line current point dot
      const lastPt = s.points[s.points.length - 1];
      if (lastPt) {
        g.append('circle')
          .attr('cx', xScale(parseDate(lastPt.date)))
          .attr('cy', yScale(lastPt.stockQty))
          .attr('r', 3.5)
          .attr('fill', color)
          .attr('stroke', '#ffffff')
          .attr('stroke-width', 1.5);
      }
    });

    // Hover crosshair & bisector overlay
    const focusLine = g
      .append('line')
      .attr('y1', 0)
      .attr('y2', innerHeight)
      .attr('stroke', '#64748b')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3,3')
      .style('opacity', 0);

    const focusDots = series.map((_, idx) =>
      g
        .append('circle')
        .attr('r', 4)
        .attr('fill', SERIES_COLORS[idx % SERIES_COLORS.length])
        .attr('stroke', '#ffffff')
        .attr('stroke-width', 1.5)
        .style('opacity', 0),
    );

    const bisect = d3.bisector<StockTrendPoint, Date>(d => parseDate(d.date)).left;

    g.append('rect')
      .attr('width', innerWidth)
      .attr('height', innerHeight)
      .attr('fill', 'transparent')
      .style('cursor', 'crosshair')
      .on('mousemove', (event: MouseEvent) => {
        const [mx] = d3.pointer(event);
        const hoveredDt = xScale.invert(mx);
        const refPoints = series[0].points;
        const idx = Math.min(
          refPoints.length - 1,
          Math.max(0, bisect(refPoints, hoveredDt, 1) - 1),
        );
        const candidateNext = refPoints[Math.min(refPoints.length - 1, idx + 1)];
        const candidatePrev = refPoints[idx];
        const chosen =
          Math.abs(hoveredDt.getTime() - parseDate(candidateNext.date).getTime()) <
          Math.abs(hoveredDt.getTime() - parseDate(candidatePrev.date).getTime())
            ? candidateNext
            : candidatePrev;

        const cx = xScale(parseDate(chosen.date));
        focusLine.attr('x1', cx).attr('x2', cx).style('opacity', 1);

        series.forEach((s, sIdx) => {
          const pt = s.points.find(p => p.date === chosen.date);
          if (pt) {
            focusDots[sIdx]
              .attr('cx', cx)
              .attr('cy', yScale(pt.stockQty))
              .style('opacity', 1);
          }
        });

        setHoveredDate(chosen.date);
        setTooltipPos({ x: cx + margin.left, y: margin.top + 8 });
      })
      .on('mouseleave', () => {
        focusLine.style('opacity', 0);
        focusDots.forEach(dot => dot.style('opacity', 0));
        setHoveredDate(null);
        setTooltipPos(null);
      });
  }, [series, chartWidth]);

  const hoveredSnapshot = useMemo(() => {
    if (!hoveredDate) return null;
    return series.map((s, idx) => {
      const pt = s.points.find(p => p.date === hoveredDate);
      return {
        partId: s.partId,
        partCode: s.partCode,
        partName: s.partName,
        unit: s.unit,
        color: SERIES_COLORS[idx % SERIES_COLORS.length],
        stockQty: pt?.stockQty ?? s.currentStock,
        inboundQty: pt?.inboundQty ?? 0,
        outboundQty: pt?.outboundQty ?? 0,
        reorderPoint: s.reorderPoint,
      };
    });
  }, [hoveredDate, series]);

  return (
    <div className="fiori-horizon-card bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] overflow-hidden">
      {/* Section Header & Controls */}
      <div className="px-3.5 py-2.5 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/50 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div>
          <h3 className="text-xs font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
            <TrendingDown className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>روند تغییرات موجودی قطعات ({toPersianDigits(daysWindow)} روز گذشته — تحلیل سفارش‌گذاری پیشگیرانه)</span>
          </h3>
          <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
            مقایسه روند واقعی موجودی بر اساس تراکنش‌های کاردکس در برابر نقطه سفارش (ROP) جهت جلوگیری از توقف خط
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {([14, 30, 60] as const).map(w => (
            <button
              key={w}
              type="button"
              onClick={() => setDaysWindow(w)}
              className={`px-2 py-1 rounded-[var(--fiori-radius-sm)] border text-[11px] font-medium cursor-pointer transition ${
                daysWindow === w
                  ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                  : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
              }`}
            >
              {toPersianDigits(w)} روزه
            </button>
          ))}

          <div className="relative">
            <button
              type="button"
              onClick={() => setShowPartPicker(prev => !prev)}
              className="sap-btn-standard !px-2.5 !py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3 h-3 text-[var(--fiori-brand)]" />
              <span>انتخاب قطعات ({toPersianDigits(selectedPartIds.length)}/{toPersianDigits(MAX_SELECTED_PARTS)})</span>
            </button>

            {showPartPicker && (
              <div className="absolute left-0 top-full mt-1 z-30 w-72 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] shadow-lg p-2 space-y-2 text-right">
                <div className="flex items-center justify-between gap-1">
                  <input
                    type="text"
                    value={partSearch}
                    onChange={e => setPartSearch(e.target.value)}
                    placeholder="جستجوی کد یا نام قطعه..."
                    className="fiori-input w-full !py-1 !px-2 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPartPicker(false)}
                    className="p-1 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
                    aria-label="بستن انتخابگر قطعه"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="max-h-52 overflow-y-auto divide-y divide-[var(--fiori-border-subtle)]">
                  {filteredPickerParts.length === 0 ? (
                    <div className="py-3 text-center text-[11px] text-[var(--fiori-text-muted)]">
                      قطعه‌ای با این مشخصات یافت نشد.
                    </div>
                  ) : (
                    filteredPickerParts.map(p => {
                      const isSelected = selectedPartIds.includes(p.id);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => togglePartSelection(p.id)}
                          className={`w-full px-2 py-1.5 text-right flex items-center justify-between gap-2 text-[11px] cursor-pointer hover:bg-[var(--fiori-bg-hover)] ${
                            isSelected ? 'bg-[var(--fiori-brand-bg)] font-semibold' : ''
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[var(--fiori-text-primary)]">{p.name}</div>
                            <div className="font-mono text-[10px] text-[var(--fiori-text-secondary)] flex items-center gap-1.5">
                              <span>{p.code}</span>
                              {p.isAlert && (
                                <span className="text-[var(--fiori-negative)] font-sans">زیر ROP</span>
                              )}
                            </div>
                          </div>
                          <span className="font-mono text-[10px] text-[var(--fiori-text-secondary)] tabular-nums shrink-0">
                            {formatNumber(p.currentStock)}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {onOpenReceipt && (
            <button
              type="button"
              onClick={onOpenReceipt}
              className="sap-btn-emphasized !px-2.5 !py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
            >
              <ArrowDownLeft className="w-3 h-3" />
              <span>ثبت رسید جبرانی (۱۰۱)</span>
            </button>
          )}
        </div>
      </div>

      {/* Selected Series Legend Strip */}
      {series.length > 0 && (
        <div className="px-3.5 py-2 border-b border-[var(--fiori-border-subtle)] flex items-center gap-2 flex-wrap bg-[var(--fiori-bg-surface)]">
          {series.map((s, idx) => {
            const color = SERIES_COLORS[idx % SERIES_COLORS.length];
            return (
              <div
                key={s.partId}
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] text-[11px]"
              >
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: color }} />
                <span className="font-semibold text-[var(--fiori-text-primary)] max-w-[160px] truncate">
                  {s.partName}
                </span>
                <span className="font-mono text-[10px] text-[var(--fiori-text-secondary)]">
                  ({s.partCode})
                </span>
                {s.belowReorderPoint && (
                  <AlertTriangle className="w-3 h-3 text-[var(--fiori-negative)] shrink-0" />
                )}
                {series.length > 1 && (
                  <button
                    type="button"
                    onClick={() => togglePartSelection(s.partId)}
                    className="text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer"
                    aria-label={`حذف ${s.partName}`}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* D3 Chart Canvas */}
      <div ref={containerRef} className="relative px-3 py-2 bg-[var(--fiori-bg-surface)] min-h-[260px]">
        {loading && (
          <div className="absolute inset-0 z-10 bg-white/75 flex items-center justify-center gap-2 text-xs text-[var(--fiori-text-secondary)]">
            <RefreshCw className="w-4 h-4 animate-spin text-[var(--fiori-brand)]" />
            <span>در حال محاسبه روند موجودی {toPersianDigits(daysWindow)} روزه...</span>
          </div>
        )}

        {errorMsg ? (
          <div className="h-[240px] flex items-center justify-center text-xs text-[var(--fiori-negative)]">
            {errorMsg}
          </div>
        ) : series.length === 0 && !loading ? (
          <div className="h-[240px] flex items-center justify-center text-xs text-[var(--fiori-text-muted)]">
            قطعه‌ای برای نمایش روند موجودی انتخاب نشده است.
          </div>
        ) : (
          <svg ref={svgRef} className="w-full block overflow-visible" role="img" aria-label="نمودار روند موجودی ۳۰ روزه قطعات" />
        )}

        {/* Interactive Hover Tooltip */}
        {hoveredSnapshot && hoveredDate && tooltipPos && (
          <div
            className="pointer-events-none absolute z-20 w-60 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] shadow-md p-2.5 text-[11px] space-y-1.5"
            style={{
              left: Math.min(Math.max(12, tooltipPos.x + 12), Math.max(12, chartWidth - 255)),
              top: tooltipPos.y,
            }}
          >
            <div className="font-semibold text-[var(--fiori-text-primary)] border-b border-[var(--fiori-border-subtle)] pb-1 flex items-center justify-between">
              <span>تاریخ</span>
              <span className="font-mono tabular-nums">{toPersianDigits(formatToJalali(hoveredDate))}</span>
            </div>
            {hoveredSnapshot.map(item => (
              <div key={item.partId} className="space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 truncate text-[var(--fiori-text-primary)]">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: item.color }} />
                    <span className="truncate">{item.partCode}</span>
                  </span>
                  <strong className="font-mono tabular-nums text-[var(--fiori-text-primary)]">
                    {formatNumber(item.stockQty)}
                  </strong>
                </div>
                {(item.inboundQty > 0 || item.outboundQty > 0) && (
                  <div className="flex items-center justify-between text-[10px] text-[var(--fiori-text-secondary)] font-mono tabular-nums pr-3">
                    <span className="text-[var(--fiori-positive)]">+{formatNumber(item.inboundQty)}</span>
                    <span className="text-[var(--fiori-negative)]">-{formatNumber(item.outboundQty)}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Proactive Reordering Summary Strip */}
      {series.length > 0 && (
        <div className="border-t border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/40 px-3.5 py-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
          {series.map((s, idx) => {
            const color = SERIES_COLORS[idx % SERIES_COLORS.length];
            const daysLeft = s.estimatedDaysToReorder;
            const urgent = s.belowReorderPoint || (daysLeft !== null && daysLeft <= 7);
            return (
              <div
                key={s.partId}
                className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 flex flex-col gap-0.5"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: color }} />
                    <span className="font-semibold text-[var(--fiori-text-primary)] truncate">{s.partCode}</span>
                  </span>
                  <span
                    className={`font-mono text-[10px] font-semibold tabular-nums ${
                      urgent ? 'text-[var(--fiori-negative)]' : 'text-[var(--fiori-positive)]'
                    }`}
                  >
                    {s.belowReorderPoint
                      ? 'زیر نقطه سفارش'
                      : daysLeft !== null
                      ? `${toPersianDigits(daysLeft)} روز تا ROP`
                      : 'پایدار'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[10px] text-[var(--fiori-text-secondary)] tabular-nums">
                  <span>موجودی: {formatNumber(s.currentStock)}</span>
                  <span>مصرف روزانه: {formatNumber(s.avgDailyConsumption)}</span>
                </div>
                {s.reorderPoint > 0 && (
                  <div className="text-[10px] text-[var(--fiori-text-muted)] tabular-nums">
                    نقطه سفارش (ROP): {formatNumber(s.reorderPoint)}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
