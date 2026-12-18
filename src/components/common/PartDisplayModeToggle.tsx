import React from 'react';
import { Tag } from 'lucide-react';
import { PartDisplayNameMode, usePartDisplayMode } from '../../utils/partNameDisplay';

interface PartDisplayModeToggleProps {
  size?: 'xs' | 'sm';
  compact?: boolean;
  className?: string;
  value?: PartDisplayNameMode;
  onChange?: (mode: PartDisplayNameMode) => void;
  showLabel?: boolean;
}

const OPTIONS: Array<{ value: PartDisplayNameMode; label: string; shortLabel: string; title: string }> = [
  {
    value: 'OFFICIAL',
    label: 'نام رسمی',
    shortLabel: 'رسمی',
    title: 'نمایش نام رسمی قطعات مطابق کاتالوگ مهندسی',
  },
  {
    value: 'ALIAS',
    label: 'اسم مستعار',
    shortLabel: 'مستعار',
    title: 'نمایش اسم مستعار کف کارخانه (در صورت ثبت برای قطعه)',
  },
  {
    value: 'BOTH',
    label: 'هر دو',
    shortLabel: 'هر دو',
    title: 'نمایش هم‌زمان اسم مستعار کارگاهی و نام رسمی قطعه',
  },
];

export const PartDisplayModeToggle: React.FC<PartDisplayModeToggleProps> = ({
  size = 'xs',
  compact = false,
  className = '',
  value,
  onChange,
  showLabel = false,
}) => {
  const globalCtx = usePartDisplayMode();
  const activeMode = value ?? globalCtx.mode;
  const handleSelect = (next: PartDisplayNameMode) => {
    if (onChange) {
      onChange(next);
    } else {
      globalCtx.setMode(next);
    }
  };

  return (
    <div
      dir="rtl"
      className={`inline-flex items-center gap-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] p-0.5 shrink-0 ${className}`}
      role="group"
      aria-label="نحوه نمایش نام قطعات (نام رسمی یا اسم مستعار کف کارخانه)"
      title="تغییر نمایش نام قطعات در جداول، دستورات تولید، گزارش‌ها و چاپ‌ها (نام رسمی / اسم مستعار کف کارخانه / هر دو)"
    >
      {showLabel && (
        <span className="inline-flex items-center gap-1 px-1.5 text-[10px] font-semibold text-[var(--fiori-text-secondary)] whitespace-nowrap">
          <Tag className="w-3 h-3 text-[var(--fiori-brand)]" />
          نام قطعه:
        </span>
      )}
      {!showLabel && (
        <span className="pr-1 pl-0.5 text-[var(--fiori-brand)] flex items-center" title="نمایش نام قطعات">
          <Tag className="w-3 h-3" />
        </span>
      )}
      {OPTIONS.map(opt => {
        const active = activeMode === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => handleSelect(opt.value)}
            title={opt.title}
            aria-pressed={active}
            className={`cursor-pointer rounded-[3px] font-semibold transition-all whitespace-nowrap ${
              size === 'sm' ? 'px-2 py-1 text-[11px]' : 'px-1.5 py-0.5 text-[10px]'
            } ${
              active
                ? 'bg-[var(--fiori-brand)] text-white shadow-xs'
                : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-surface)]'
            }`}
          >
            {compact ? opt.shortLabel : opt.label}
          </button>
        );
      })}
    </div>
  );
};
