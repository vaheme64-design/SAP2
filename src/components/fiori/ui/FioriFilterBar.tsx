import React, { useEffect, useState } from 'react';
import { FilterX, Loader2, Search, X } from 'lucide-react';
import { toPersianDigits } from '../../../utils/formatters';
import { useDebouncedValue } from '../../../hooks/useDebouncedValue';

export interface FioriFilterSegment {
  id: string;
  label: string;
  count?: number;
}

export interface FioriFilterBarProps {
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  /** UX-2: Debounce delay in ms before emitting search changes (default 300ms; set 0 to disable) */
  debounceMs?: number;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  segments?: FioriFilterSegment[];
  activeSegment?: string;
  onSegmentChange?: (segmentId: string) => void;
  extraControls?: React.ReactNode;
  hasActiveFilters?: boolean;
  onReset?: () => void;
  className?: string;
}

export const FioriFilterBar: React.FC<FioriFilterBarProps> = ({
  searchValue,
  onSearchChange,
  debounceMs = 300,
  searchPlaceholder = 'جستجو...',
  searchAriaLabel = 'جستجو در جدول',
  segments,
  activeSegment,
  onSegmentChange,
  extraControls,
  hasActiveFilters = false,
  onReset,
  className = '',
}) => {
  const [localInput, setLocalInput] = useState<string>(searchValue ?? '');
  const debouncedInput = useDebouncedValue(localInput, debounceMs);
  const isDebouncing = debounceMs > 0 && localInput !== debouncedInput;

  // Keep local input synced when parent resets or updates searchValue externally
  useEffect(() => {
    const incoming = searchValue ?? '';
    setLocalInput(prev => (prev !== incoming && incoming === '' ? '' : incoming !== debouncedInput ? incoming : prev));
  }, [searchValue]);

  // Emit debounced value upstream without blocking typing
  useEffect(() => {
    if (!onSearchChange) return;
    if (debouncedInput !== (searchValue ?? '')) {
      onSearchChange(debouncedInput);
    }
  }, [debouncedInput]);

  const handleClear = () => {
    setLocalInput('');
    onSearchChange?.('');
  };

  const defaultSegmentId = segments && segments.length > 0 ? segments[0].id : undefined;
  const hasNonDefaultSegment = Boolean(
    defaultSegmentId !== undefined &&
      activeSegment !== undefined &&
      activeSegment !== defaultSegmentId
  );
  const effectiveHasActiveFilters = Boolean(
    hasActiveFilters || localInput.trim().length > 0 || hasNonDefaultSegment
  );
  const canReset = Boolean(onReset || onSearchChange || onSegmentChange);

  const handleResetAll = () => {
    setLocalInput('');
    if (onReset) {
      onReset();
    } else {
      onSearchChange?.('');
      if (defaultSegmentId !== undefined && onSegmentChange) {
        onSegmentChange(defaultSegmentId);
      }
    }
  };

  return (
    <div
      dir="rtl"
      className={`flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between ${className}`}
    >
      <div className="flex flex-1 flex-wrap items-center gap-2 min-w-0">
        {onSearchChange !== undefined && (
          <div className="relative flex-1 min-w-[210px] max-w-md">
            <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={localInput}
              onChange={e => setLocalInput(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchAriaLabel}
              className="fiori-input w-full pr-8 pl-7 py-1.5"
            />
            {isDebouncing ? (
              <span
                aria-label="در حال اعمال فیلتر"
                className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--fiori-brand)]"
              >
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              </span>
            ) : localInput ? (
              <button
                type="button"
                onClick={handleClear}
                aria-label="پاک کردن متن جستجو"
                className="absolute left-2 top-1/2 -translate-y-1/2 p-0.5 rounded text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            ) : null}
          </div>
        )}

        {extraControls}
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {segments && segments.length > 0 && onSegmentChange && (
          <div
            role="group"
            aria-label="فیلتر وضعیت"
            className="inline-flex flex-wrap items-center bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-0.5 gap-0.5"
          >
            {segments.map(seg => {
              const isActive = activeSegment === seg.id;
              return (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => onSegmentChange(seg.id)}
                  aria-pressed={isActive}
                  className={`px-2.5 py-1 rounded-[3px] text-[11px] font-medium transition-colors cursor-pointer inline-flex items-center gap-1.5 whitespace-nowrap fiori-focus-ring ${
                    isActive
                      ? 'bg-[var(--fiori-brand)] text-white font-semibold'
                      : 'text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-hover)] hover:text-[var(--fiori-text-primary)]'
                  }`}
                >
                  <span>{seg.label}</span>
                  {typeof seg.count === 'number' && (
                    <span
                      className={`px-1 py-0.2 rounded-[2px] text-[10px] font-mono tabular-nums ${
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'bg-[var(--fiori-neutral-bg)] text-[var(--fiori-text-secondary)]'
                      }`}
                    >
                      {toPersianDigits(seg.count)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {effectiveHasActiveFilters && canReset && (
          <button
            type="button"
            onClick={handleResetAll}
            title="پاکسازی همه فیلترها و بازگشت سریع به حالت اولیه"
            className="no-print inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] text-[11px] font-semibold border border-[var(--fiori-critical-border)] bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] hover:brightness-95 transition-all cursor-pointer whitespace-nowrap"
          >
            <FilterX className="w-3.5 h-3.5" />
            <span>پاکسازی فیلتر</span>
          </button>
        )}
      </div>
    </div>
  );
};
