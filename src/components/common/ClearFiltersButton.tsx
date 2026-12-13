import React from 'react';
import { FilterX } from 'lucide-react';

export interface ClearFiltersButtonProps {
  onClick: () => void;
  visible?: boolean;
  label?: string;
  size?: 'xs' | 'sm';
  className?: string;
}

export const ClearFiltersButton: React.FC<ClearFiltersButtonProps> = ({
  onClick,
  visible = true,
  label = 'پاکسازی فیلتر',
  size = 'sm',
  className = '',
}) => {
  if (!visible) return null;

  const sizeCls =
    size === 'xs' ? 'px-2 py-1 text-[11px] gap-1' : 'px-2.5 py-1.5 text-xs gap-1.5';

  return (
    <button
      type="button"
      onClick={onClick}
      title="پاکسازی همه فیلترها و بازگشت سریع به حالت اولیه"
      className={`no-print inline-flex items-center justify-center rounded-[var(--fiori-radius-sm)] font-semibold border border-[var(--fiori-critical-border)] bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] hover:brightness-95 transition-all cursor-pointer whitespace-nowrap shrink-0 ${sizeCls} ${className}`}
    >
      <FilterX className={size === 'xs' ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
      <span>{label}</span>
    </button>
  );
};
