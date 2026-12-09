import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Calendar, ChevronRight, ChevronLeft, Clock, Check, X } from 'lucide-react';
import {
  getCurrentJalaliDate,
  gregorianToJalali,
  jalaliToGregorian,
  getJalaliMonthDays,
  parseJalaliString,
  JALALI_MONTH_NAMES,
} from '../../utils/jalali';
import { toPersianDigits } from '../../utils/formatters';

export interface JalaliDatePickerProps {
  value?: string;
  onChange: (jalaliDate: string, gregorianDate: string) => void;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  popupDirection?: 'auto' | 'up' | 'down';
  className?: string;
}

const PERSIAN_WEEK_DAYS = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];

export const JalaliDatePicker: React.FC<JalaliDatePickerProps> = ({
  value,
  onChange,
  label,
  placeholder = 'انتخاب تاریخ شمسی...',
  disabled = false,
  required = false,
  popupDirection = 'auto',
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [resolvedDirection, setResolvedDirection] = useState<'up' | 'down'>('down');
  const [popupStyle, setPopupStyle] = useState<React.CSSProperties>({});

  // Parse initial or fallback to current Jalali date
  const today = useMemo(() => getCurrentJalaliDate(), []);
  
  const parsedValue = useMemo(() => {
    if (!value) return null;
    const direct = parseJalaliString(value);
    if (direct) return direct;

    // Check if ISO YYYY-MM-DD date passed (avoid UTC midnight day shift)
    const trimmed = value.trim();
    const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (isoMatch) {
      const gy = parseInt(isoMatch[1], 10);
      const gm = parseInt(isoMatch[2], 10);
      const gd = parseInt(isoMatch[3], 10);
      const { jy, jm, jd } = gregorianToJalali(gy, gm, gd);
      return { year: jy, month: jm, day: jd };
    }

    const gDate = new Date(trimmed);
    if (!isNaN(gDate.getTime())) {
      const { jy, jm, jd } = gregorianToJalali(
        gDate.getFullYear(),
        gDate.getMonth() + 1,
        gDate.getDate()
      );
      return { year: jy, month: jm, day: jd };
    }
    return null;
  }, [value]);

  const [viewYear, setViewYear] = useState<number>(parsedValue?.year || today.year);
  const [viewMonth, setViewMonth] = useState<number>(parsedValue?.month || today.month);
  const [manualText, setManualText] = useState<string>(
    parsedValue
      ? `${parsedValue.year}/${String(parsedValue.month).padStart(2, '0')}/${String(
          parsedValue.day
        ).padStart(2, '0')}`
      : ''
  );

  // Sync when prop value changes
  useEffect(() => {
    if (parsedValue) {
      setViewYear(parsedValue.year);
      setViewMonth(parsedValue.month);
      setManualText(
        `${parsedValue.year}/${String(parsedValue.month).padStart(2, '0')}/${String(
          parsedValue.day
        ).padStart(2, '0')}`
      );
    } else if (!value) {
      setManualText('');
    }
  }, [parsedValue, value]);

  const updatePopupPosition = useCallback(() => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const panelWidth = Math.min(288, viewportW - 16);
    const estimatedHeight = 350;
    const spaceBelow = viewportH - rect.bottom;
    const spaceAbove = rect.top;

    const dir: 'up' | 'down' =
      popupDirection === 'up' || popupDirection === 'down'
        ? popupDirection
        : spaceBelow < estimatedHeight && spaceAbove > spaceBelow
        ? 'up'
        : 'down';
    setResolvedDirection(dir);

    let left = rect.right - panelWidth;
    if (left < 8) left = Math.max(8, rect.left);
    if (left + panelWidth > viewportW - 8) {
      left = Math.max(8, viewportW - panelWidth - 8);
    }

    setPopupStyle({
      position: 'fixed',
      left,
      width: panelWidth,
      zIndex: 9999,
      ...(dir === 'up'
        ? { bottom: Math.max(8, viewportH - rect.top + 6) }
        : { top: Math.min(viewportH - 80, rect.bottom + 6) }),
    });
  }, [popupDirection]);

  // Reposition portal on scroll/resize while open
  useEffect(() => {
    if (!isOpen) return;
    updatePopupPosition();
    const handleReposition = () => updatePopupPosition();
    window.addEventListener('scroll', handleReposition, true);
    window.addEventListener('resize', handleReposition);
    return () => {
      window.removeEventListener('scroll', handleReposition, true);
      window.removeEventListener('resize', handleReposition);
    };
  }, [isOpen, updatePopupPosition]);

  // Click outside listener (handles both trigger container and portaled popup)
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      const inContainer = containerRef.current?.contains(target);
      const inPopup = popupRef.current?.contains(target);
      if (!inContainer && !inPopup) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  // Month navigation
  const handlePrevMonth = () => {
    if (viewMonth === 1) {
      setViewMonth(12);
      setViewYear(prev => prev - 1);
    } else {
      setViewMonth(prev => prev - 1);
    }
  };

  const handleNextMonth = () => {
    if (viewMonth === 12) {
      setViewMonth(1);
      setViewYear(prev => prev + 1);
    } else {
      setViewMonth(prev => prev + 1);
    }
  };

  // Calculate day cells
  const monthDaysCount = useMemo(() => {
    return getJalaliMonthDays(viewYear, viewMonth);
  }, [viewYear, viewMonth]);

  // Determine starting weekday of the 1st of this Jalali month
  const firstDayWeekdayIndex = useMemo(() => {
    const { gy, gm, gd } = jalaliToGregorian(viewYear, viewMonth, 1);
    const gDate = new Date(gy, gm - 1, gd, 12, 0, 0);
    const jsDay = gDate.getDay(); // 0: Sun, 1: Mon, ... 6: Sat
    // In Persian: Sat=0, Sun=1, Mon=2, Tue=3, Wed=4, Thu=5, Fri=6
    return (jsDay + 1) % 7;
  }, [viewYear, viewMonth]);

  const selectDate = (year: number, month: number, day: number) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    const jalaliStr = `${year}/${pad(month)}/${pad(day)}`;
    const { gy, gm, gd } = jalaliToGregorian(year, month, day);
    const isoStr = `${gy}-${pad(gm)}-${pad(gd)}`;

    setManualText(jalaliStr);
    onChange(jalaliStr, isoStr);
    setIsOpen(false);
  };

  const handleSelectToday = () => {
    selectDate(today.year, today.month, today.day);
  };

  const handleQuickOffset = (daysOffset: number) => {
    const target = new Date();
    target.setDate(target.getDate() + daysOffset);
    const { jy, jm, jd } = gregorianToJalali(
      target.getFullYear(),
      target.getMonth() + 1,
      target.getDate()
    );
    selectDate(jy, jm, jd);
  };

  const handleManualInputBlur = () => {
    if (!manualText.trim()) {
      if (!required) onChange('', '');
      return;
    }
    const parsed = parseJalaliString(manualText);
    if (parsed) {
      selectDate(parsed.year, parsed.month, parsed.day);
    } else {
      // Revert to current selected or today
      if (parsedValue) {
        setManualText(
          `${parsedValue.year}/${String(parsedValue.month).padStart(2, '0')}/${String(
            parsedValue.day
          ).padStart(2, '0')}`
        );
      } else {
        setManualText('');
      }
    }
  };

  // Year options list around viewYear
  const yearOptions = useMemo(() => {
    const list: number[] = [];
    for (let y = today.year - 6; y <= today.year + 6; y++) {
      list.push(y);
    }
    return list;
  }, [today.year]);

  const handleToggleOpen = () => {
    if (disabled) return;
    if (!isOpen) {
      updatePopupPosition();
    }
    setIsOpen(prev => !prev);
  };

  return (
    <div className={`relative ${className}`} ref={containerRef}>
      {label && (
        <label className="block text-xs font-semibold text-[var(--fiori-text-primary)] mb-1">
          {label} {required && <span className="text-[var(--fiori-negative)]">*</span>}
        </label>
      )}

      {/* Input Box */}
      <div className="relative">
        <button
          type="button"
          disabled={disabled}
          onClick={handleToggleOpen}
          className={`w-full flex items-center justify-between bg-[var(--fiori-bg-surface)] border rounded-[var(--fiori-radius-sm)] px-3 py-1.5 text-xs text-[var(--fiori-text-primary)] transition cursor-pointer text-right ${
            isOpen
              ? 'border-[var(--fiori-border-focus)] ring-1 ring-[var(--fiori-brand)]/30'
              : 'border-[var(--fiori-border-input)] hover:border-[var(--fiori-brand)]'
          } ${disabled ? 'opacity-60 cursor-not-allowed bg-[var(--fiori-bg-subtle)]' : ''}`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Calendar className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
            <span
              className={`truncate ${
                manualText
                  ? 'font-mono font-bold text-[var(--fiori-text-primary)] tracking-wide'
                  : 'text-[var(--fiori-text-muted)]'
              }`}
              dir={manualText ? 'ltr' : 'rtl'}
            >
              {manualText ? toPersianDigits(manualText) : placeholder}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {manualText && !disabled && !required && (
              <span
                onClick={e => {
                  e.stopPropagation();
                  setManualText('');
                  onChange('', '');
                }}
                className="text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-negative)] p-0.5 rounded cursor-pointer"
                title="پاک کردن تاریخ"
              >
                <X className="w-3.5 h-3.5" />
              </span>
            )}
            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border border-[var(--fiori-brand-border)]">
              شمسی
            </span>
          </div>
        </button>
      </div>

      {/* Popup Calendar rendered via Portal so it is never clipped or hidden behind parent containers */}
      {isOpen &&
        !disabled &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popupRef}
            dir="rtl"
            style={popupStyle}
            data-direction={resolvedDirection}
            className="max-w-[calc(100vw-1rem)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-dialog)] p-3 space-y-2.5"
          >
          {/* Header Month / Year Selectors */}
          <div className="flex items-center justify-between pb-2 border-b border-[var(--fiori-border-subtle)]">
            <button
              type="button"
              onClick={handlePrevMonth}
              className="p-1 hover:bg-[var(--fiori-brand-bg)] rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-primary)] transition cursor-pointer"
              title="ماه قبل"
            >
              <ChevronRight className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-1.5">
              <select
                value={viewMonth}
                onChange={e => setViewMonth(Number(e.target.value))}
                className="text-xs font-bold text-[var(--fiori-text-primary)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1 focus:outline-none focus:border-[var(--fiori-border-focus)] cursor-pointer"
              >
                {JALALI_MONTH_NAMES.map((name, i) => (
                  <option key={name} value={i + 1}>
                    {name}
                  </option>
                ))}
              </select>

              <select
                value={viewYear}
                onChange={e => setViewYear(Number(e.target.value))}
                className="text-xs font-bold text-[var(--fiori-text-primary)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1 font-mono focus:outline-none focus:border-[var(--fiori-border-focus)] cursor-pointer"
              >
                {yearOptions.map(y => (
                  <option key={y} value={y}>
                    {toPersianDigits(y)}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={handleNextMonth}
              className="p-1 hover:bg-[var(--fiori-brand-bg)] rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-primary)] transition cursor-pointer"
              title="ماه بعد"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>

          {/* Quick Shortcuts */}
          <div className="flex items-center gap-1 overflow-x-auto pb-1 text-[11px]">
            <button
              type="button"
              onClick={handleSelectToday}
              className="px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-positive-bg)] hover:opacity-90 text-[var(--fiori-positive)] font-bold border border-[var(--fiori-positive-border)] transition cursor-pointer shrink-0"
            >
              امروز
            </button>
            <button
              type="button"
              onClick={() => handleQuickOffset(1)}
              className="px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-brand-bg)] text-[var(--fiori-text-primary)] border border-[var(--fiori-border-default)] font-medium transition cursor-pointer shrink-0"
            >
              فردا (+۱)
            </button>
            <button
              type="button"
              onClick={() => handleQuickOffset(7)}
              className="px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-brand-bg)] text-[var(--fiori-text-primary)] border border-[var(--fiori-border-default)] font-medium transition cursor-pointer shrink-0"
            >
              یک هفته (+۷)
            </button>
            <button
              type="button"
              onClick={() => handleQuickOffset(30)}
              className="px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-brand-bg)] text-[var(--fiori-text-primary)] border border-[var(--fiori-border-default)] font-medium transition cursor-pointer shrink-0"
            >
              یک ماه (+۳۰)
            </button>
          </div>

          {/* Weekday Labels */}
          <div className="grid grid-cols-7 text-center text-[10px] font-bold text-[var(--fiori-text-secondary)]">
            {PERSIAN_WEEK_DAYS.map((wd, idx) => (
              <div key={wd} className={idx === 6 ? 'text-[var(--fiori-negative)]' : ''}>
                {wd}
              </div>
            ))}
          </div>

          {/* Day Cells Grid */}
          <div className="grid grid-cols-7 gap-1 text-center">
            {/* Empty slots for month start weekday offset */}
            {Array.from({ length: firstDayWeekdayIndex }).map((_, i) => (
              <div key={`empty-${i}`} className="h-7 w-7" />
            ))}

            {/* Days */}
            {Array.from({ length: monthDaysCount }).map((_, i) => {
              const day = i + 1;
              const isSelected =
                parsedValue &&
                parsedValue.year === viewYear &&
                parsedValue.month === viewMonth &&
                parsedValue.day === day;
              const isCurrentToday =
                today.year === viewYear && today.month === viewMonth && today.day === day;
              const isFriday = (firstDayWeekdayIndex + i) % 7 === 6;

              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => selectDate(viewYear, viewMonth, day)}
                  className={`h-7 w-7 rounded-[var(--fiori-radius-sm)] text-xs font-mono font-medium transition flex items-center justify-center cursor-pointer ${
                    isSelected
                      ? 'bg-[var(--fiori-brand)] text-white font-bold'
                      : isCurrentToday
                      ? 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] font-bold border border-[var(--fiori-critical-border)]'
                      : isFriday
                      ? 'text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)]'
                      : 'text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-brand-bg)]'
                  }`}
                >
                  {toPersianDigits(day)}
                </button>
              );
            })}
          </div>

          {/* Manual Input Footer */}
          <div className="pt-2 border-t border-[var(--fiori-border-subtle)] flex items-center gap-2">
            <span className="text-[10px] text-[var(--fiori-text-secondary)] shrink-0">ورود دستی:</span>
            <input
              type="text"
              placeholder="1404/02/20"
              value={manualText}
              onChange={e => setManualText(e.target.value)}
              onBlur={handleManualInputBlur}
              className="w-full text-xs font-mono bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1 text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)] text-left"
              dir="ltr"
            />
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};
