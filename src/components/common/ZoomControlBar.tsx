import React, { useState, useCallback, useEffect } from 'react';
import { ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';
import { toPersianDigits } from '../../utils/formatters';

export interface ZoomControlBarProps {
  zoom: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (nextZoom: number) => void;
  size?: 'xs' | 'sm';
  label?: string;
  showLabel?: boolean;
  className?: string;
}

export function clampZoom(value: number, min = 70, max = 140): number {
  if (!Number.isFinite(value)) return 100;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function usePersistedZoom(
  storageKey: string,
  defaultZoom = 100,
  min = 70,
  max = 140
): [number, (next: number) => void] {
  const [zoom, setZoomState] = useState<number>(() => {
    if (typeof window === 'undefined' || !storageKey) return defaultZoom;
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return defaultZoom;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? clampZoom(parsed, min, max) : defaultZoom;
    } catch {
      return defaultZoom;
    }
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !storageKey) return;
    try {
      if (zoom === defaultZoom) {
        localStorage.removeItem(storageKey);
      } else {
        localStorage.setItem(storageKey, String(zoom));
      }
    } catch {
      // ignore quota errors
    }
  }, [storageKey, zoom, defaultZoom]);

  const setZoom = useCallback(
    (next: number) => {
      setZoomState(clampZoom(next, min, max));
    },
    [min, max]
  );

  return [zoom, setZoom];
}

export const ZoomControlBar: React.FC<ZoomControlBarProps> = ({
  zoom,
  min = 70,
  max = 140,
  step = 10,
  onChange,
  size = 'xs',
  label = 'بزرگ‌نمایی',
  showLabel = false,
  className = '',
}) => {
  const isModified = zoom !== 100;
  const canZoomOut = zoom > min;
  const canZoomIn = zoom < max;

  const btnPadding = size === 'sm' ? 'px-1.5 py-1' : 'px-1 py-0.5';
  const iconCls = size === 'sm' ? 'w-3.5 h-3.5' : 'w-3 h-3';
  const textCls = size === 'sm' ? 'text-[11px] min-w-[40px]' : 'text-[10px] min-w-[34px]';

  const handleZoomOut = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canZoomOut) return;
    onChange(clampZoom(zoom - step, min, max));
  };

  const handleZoomIn = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canZoomIn) return;
    onChange(clampZoom(zoom + step, min, max));
  };

  const handleReset = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (zoom !== 100) onChange(100);
  };

  return (
    <div
      dir="rtl"
      role="group"
      aria-label={label}
      className={`no-print inline-flex items-center rounded-[var(--fiori-radius-sm)] border transition-colors select-none ${
        isModified
          ? 'border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)]/70'
          : 'border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)]'
      } ${className}`}
    >
      {showLabel && (
        <span className="px-1.5 text-[10px] font-medium text-[var(--fiori-text-secondary)] border-l border-[var(--fiori-border-subtle)] whitespace-nowrap hidden sm:inline">
          {label}
        </span>
      )}

      <button
        type="button"
        onClick={handleZoomOut}
        disabled={!canZoomOut}
        title={`کوچک‌نمایی ${label} (${toPersianDigits(Math.max(min, zoom - step))}٪)`}
        aria-label={`کوچک‌نمایی ${label}`}
        className={`${btnPadding} inline-flex items-center justify-center text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] hover:bg-[var(--fiori-bg-subtle)] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors rounded-r-[var(--fiori-radius-sm)]`}
      >
        <ZoomOut className={iconCls} />
      </button>

      <button
        type="button"
        onClick={handleReset}
        title={
          isModified
            ? `بازنشانی ${label} به ۱۰۰٪`
            : `${label}: ۱۰۰٪ (برای تغییر از + و - استفاده کنید)`
        }
        aria-label={`بازنشانی ${label} به ۱۰۰ درصد`}
        className={`${btnPadding} ${textCls} inline-flex items-center justify-center gap-0.5 font-mono font-semibold tabular-nums border-x border-[var(--fiori-border-subtle)] transition-colors ${
          isModified
            ? 'text-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)] cursor-pointer'
            : 'text-[var(--fiori-text-secondary)] cursor-default'
        }`}
      >
        <span>{toPersianDigits(zoom)}٪</span>
        {isModified && <RotateCcw className="w-2.5 h-2.5 opacity-80" />}
      </button>

      <button
        type="button"
        onClick={handleZoomIn}
        disabled={!canZoomIn}
        title={`بزرگ‌نمایی ${label} (${toPersianDigits(Math.min(max, zoom + step))}٪)`}
        aria-label={`بزرگ‌نمایی ${label}`}
        className={`${btnPadding} inline-flex items-center justify-center text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] hover:bg-[var(--fiori-bg-subtle)] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors rounded-l-[var(--fiori-radius-sm)]`}
      >
        <ZoomIn className={iconCls} />
      </button>
    </div>
  );
};
