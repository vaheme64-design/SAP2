import React from 'react';
import { toPersianDigits } from '../../../utils/formatters';

export interface FioriDonutSlice {
  key: string;
  label: string;
  value: number;
  displayValue: string;
  color: string;
}

export interface FioriDonutChartProps {
  slices: FioriDonutSlice[];
  centerValue?: string;
  centerLabel?: string;
  size?: number;
  strokeWidth?: number;
  activeKey?: string | null;
  onSelectKey?: (key: string) => void;
  emptyLabel?: string;
}

/**
 * High-density SAP Fiori Horizon Donut Micro-Chart (pure SVG, RTL-native, interactive filter slices).
 */
export const FioriDonutChart: React.FC<FioriDonutChartProps> = ({
  slices,
  centerValue,
  centerLabel,
  size = 94,
  strokeWidth = 13,
  activeKey = null,
  onSelectKey,
  emptyLabel = 'داده‌ای ثبت نشده',
}) => {
  const positiveSlices = slices.filter(s => s.value > 0);
  const total = positiveSlices.reduce((sum, s) => sum + s.value, 0);
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  let cumulativeFraction = 0;

  return (
    <div className="flex items-center gap-3 min-w-0">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="-rotate-90"
          role="img"
          aria-label={centerLabel || 'نمودار دایره‌ای'}
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--fiori-border-subtle)"
            strokeWidth={strokeWidth}
          />
          {total > 0 &&
            positiveSlices.map(slice => {
              const fraction = slice.value / total;
              const dashLength = Math.max(0.5, fraction * circumference);
              const dashOffset = -cumulativeFraction * circumference;
              cumulativeFraction += fraction;
              const isSelected = activeKey === slice.key;
              const isDimmed = Boolean(activeKey) && !isSelected;

              return (
                <circle
                  key={slice.key}
                  cx={size / 2}
                  cy={size / 2}
                  r={radius}
                  fill="none"
                  stroke={slice.color}
                  strokeWidth={isSelected ? strokeWidth + 2 : strokeWidth}
                  strokeDasharray={`${dashLength} ${circumference}`}
                  strokeDashoffset={dashOffset}
                  opacity={isDimmed ? 0.35 : 1}
                  className={`transition-all duration-150 ${onSelectKey ? 'cursor-pointer' : ''}`}
                  onClick={() => onSelectKey?.(slice.key)}
                >
                  <title>{`${slice.label}: ${slice.displayValue} (${Math.round(fraction * 100)}٪)`}</title>
                </circle>
              );
            })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center px-1">
          {centerValue && (
            <span className="text-[11px] font-bold font-mono tabular-nums text-[var(--fiori-text-primary)] leading-tight truncate max-w-full">
              {centerValue}
            </span>
          )}
          {centerLabel && (
            <span className="text-[9px] text-[var(--fiori-text-muted)] leading-tight truncate max-w-full">
              {centerLabel}
            </span>
          )}
        </div>
      </div>

      {/* Crisp Tabular Legend */}
      <div className="flex-1 min-w-0 space-y-1">
        {slices.length === 0 || total === 0 ? (
          <div className="text-[11px] text-[var(--fiori-text-muted)]">{emptyLabel}</div>
        ) : (
          slices.map(slice => {
            const pct = total > 0 ? Math.round((slice.value / total) * 100) : 0;
            const isSelected = activeKey === slice.key;
            const isDimmed = Boolean(activeKey) && !isSelected;
            return (
              <button
                key={slice.key}
                type="button"
                disabled={!onSelectKey}
                onClick={() => onSelectKey?.(slice.key)}
                className={`w-full flex items-center justify-between gap-1.5 text-[11px] rounded-[3px] px-1.5 py-0.5 transition-colors text-right ${
                  onSelectKey ? 'cursor-pointer hover:bg-[var(--fiori-bg-hover)]' : 'cursor-default'
                } ${
                  isSelected
                    ? 'bg-[var(--fiori-bg-selected)] font-semibold text-[var(--fiori-brand)]'
                    : isDimmed
                    ? 'opacity-45 text-[var(--fiori-text-secondary)]'
                    : 'text-[var(--fiori-text-primary)]'
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: slice.color }}
                  />
                  <span className="truncate">{slice.label}</span>
                </span>
                <span className="font-mono tabular-nums text-[10px] text-[var(--fiori-text-secondary)] shrink-0">
                  {slice.displayValue} ({toPersianDigits(pct)}٪)
                </span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};

export interface FioriGroupedBarDatum {
  key: string;
  label: string;
  primaryValue: number;
  secondaryValue: number;
  primaryDisplay?: string;
  secondaryDisplay?: string;
}

export interface FioriGroupedBarChartProps {
  data: FioriGroupedBarDatum[];
  primaryLabel: string;
  secondaryLabel: string;
  primaryColor?: string;
  secondaryColor?: string;
  height?: number;
  emptyLabel?: string;
}

/**
 * Compact SAP Fiori Horizon Grouped Bar Micro-Chart (e.g. Goods Receipt 101 vs Goods Issue 261).
 */
export const FioriGroupedBarChart: React.FC<FioriGroupedBarChartProps> = ({
  data,
  primaryLabel,
  secondaryLabel,
  primaryColor = 'var(--fiori-positive)',
  secondaryColor = 'var(--fiori-brand)',
  height = 84,
  emptyLabel = 'هنوز سند قطعی ثبت نشده است',
}) => {
  const maxVal = Math.max(
    1,
    ...data.map(d => Math.max(d.primaryValue || 0, d.secondaryValue || 0))
  );
  const hasAny = data.some(d => d.primaryValue > 0 || d.secondaryValue > 0);

  if (!hasAny) {
    return (
      <div className="flex flex-col items-center justify-center h-[104px] text-[11px] text-[var(--fiori-text-muted)] text-center">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-3 text-[10px] text-[var(--fiori-text-secondary)]">
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-2 rounded-[2px] inline-block" style={{ backgroundColor: primaryColor }} />
          <span>{primaryLabel}</span>
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-2 rounded-[2px] inline-block" style={{ backgroundColor: secondaryColor }} />
          <span>{secondaryLabel}</span>
        </span>
      </div>

      <div
        className="flex items-end justify-between gap-1.5 pt-2 border-b border-[var(--fiori-border-subtle)]"
        style={{ height }}
      >
        {data.map(d => {
          const h1 = d.primaryValue > 0 ? Math.max(6, Math.round((d.primaryValue / maxVal) * (height - 14))) : 2;
          const h2 = d.secondaryValue > 0 ? Math.max(6, Math.round((d.secondaryValue / maxVal) * (height - 14))) : 2;
          return (
            <div
              key={d.key}
              className="flex-1 flex flex-col items-center justify-end gap-1 min-w-0 group"
              title={`${d.label}\n${primaryLabel}: ${d.primaryDisplay || toPersianDigits(d.primaryValue)}\n${secondaryLabel}: ${d.secondaryDisplay || toPersianDigits(d.secondaryValue)}`}
            >
              <div className="flex items-end gap-0.5 w-full justify-center">
                <div
                  className="w-2.5 sm:w-3 rounded-t-[2px] transition-all opacity-90 group-hover:opacity-100"
                  style={{
                    height: `${h1}px`,
                    backgroundColor: d.primaryValue > 0 ? primaryColor : 'var(--fiori-border-subtle)',
                  }}
                />
                <div
                  className="w-2.5 sm:w-3 rounded-t-[2px] transition-all opacity-90 group-hover:opacity-100"
                  style={{
                    height: `${h2}px`,
                    backgroundColor: d.secondaryValue > 0 ? secondaryColor : 'var(--fiori-border-subtle)',
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-1 text-[9px] font-mono tabular-nums text-[var(--fiori-text-muted)]">
        {data.map(d => (
          <span key={d.key} className="flex-1 text-center truncate" title={d.label}>
            {d.label}
          </span>
        ))}
      </div>
    </div>
  );
};

export interface FioriHorizontalBarItem {
  key: string;
  label: string;
  sublabel?: string;
  value: number;
  maxValue?: number;
  displayValue: string;
  color?: string;
}

export interface FioriHorizontalBarListProps {
  items: FioriHorizontalBarItem[];
  activeKey?: string | null;
  onSelectKey?: (key: string) => void;
  emptyLabel?: string;
}

/**
 * Compact SAP Fiori ALP Clickable Horizontal Bar List (used for Visual Filters & Top-N Shortage Alerts).
 */
export const FioriHorizontalBarList: React.FC<FioriHorizontalBarListProps> = ({
  items,
  activeKey = null,
  onSelectKey,
  emptyLabel = 'موردی یافت نشد',
}) => {
  if (items.length === 0) {
    return (
      <div className="py-5 text-center text-[11px] text-[var(--fiori-text-muted)]">
        {emptyLabel}
      </div>
    );
  }

  const globalMax = Math.max(1, ...items.map(i => i.maxValue ?? i.value));

  return (
    <div className="space-y-1.5">
      {items.map(item => {
        const denom = item.maxValue && item.maxValue > 0 ? item.maxValue : globalMax;
        const pct = Math.min(100, Math.max(item.value > 0 ? 5 : 0, Math.round((item.value / denom) * 100)));
        const isSelected = activeKey === item.key;
        const isDimmed = Boolean(activeKey) && !isSelected;

        return (
          <button
            key={item.key}
            type="button"
            disabled={!onSelectKey}
            onClick={() => onSelectKey?.(item.key)}
            className={`w-full text-right rounded-[var(--fiori-radius-sm)] px-1.5 py-1 transition-colors ${
              onSelectKey ? 'cursor-pointer hover:bg-[var(--fiori-bg-hover)]' : 'cursor-default'
            } ${
              isSelected
                ? 'bg-[var(--fiori-bg-selected)] ring-1 ring-[var(--fiori-brand)]/40'
                : isDimmed
                ? 'opacity-45'
                : ''
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="truncate font-medium text-[var(--fiori-text-primary)]">
                {item.label}
                {item.sublabel && (
                  <span className="text-[10px] text-[var(--fiori-text-muted)] mr-1 font-normal">
                    ({item.sublabel})
                  </span>
                )}
              </span>
              <span className="font-mono tabular-nums text-[10px] font-semibold text-[var(--fiori-text-secondary)] shrink-0">
                {item.displayValue}
              </span>
            </div>
            <div className="mt-1 h-1.5 w-full bg-[var(--fiori-border-subtle)] rounded-[2px] overflow-hidden">
              <div
                className="h-full rounded-[2px] transition-all duration-150"
                style={{
                  width: `${pct}%`,
                  backgroundColor: item.color || 'var(--fiori-brand)',
                }}
              />
            </div>
          </button>
        );
      })}
    </div>
  );
};
