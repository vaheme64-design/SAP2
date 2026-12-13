import React, { useState } from 'react';
import { ChevronDown, ChevronUp, FilterX, SlidersHorizontal } from 'lucide-react';
import { toPersianDigits } from '../../../utils/formatters';

export interface FioriBreadcrumbItem {
  label: string;
  onClick?: () => void;
}

export interface FioriDynamicPageProps {
  title: string;
  subtitle?: string;
  breadcrumbs?: FioriBreadcrumbItem[];
  status?: React.ReactNode;
  headerActions?: React.ReactNode;
  kpiStrip?: React.ReactNode;
  filterBar?: React.ReactNode;
  tabs?: React.ReactNode;
  collapsibleFilters?: boolean;
  filterCollapsedDefault?: boolean;
  activeFiltersCount?: number;
  onResetFilters?: () => void;
  toolbar?: React.ReactNode;
  footer?: React.ReactNode;
  embedded?: boolean;
  children: React.ReactNode;
  className?: string;
}

export const FioriDynamicPage: React.FC<FioriDynamicPageProps> = ({
  title,
  subtitle,
  breadcrumbs,
  status,
  headerActions,
  kpiStrip,
  filterBar,
  tabs,
  collapsibleFilters = true,
  filterCollapsedDefault = false,
  activeFiltersCount = 0,
  onResetFilters,
  toolbar,
  footer,
  embedded = false,
  children,
  className = '',
}) => {
  const [filtersCollapsed, setFiltersCollapsed] = useState(filterCollapsedDefault);
  const hasHeaderContent = Boolean(kpiStrip || filterBar);
  const showTopBar =
    !embedded ||
    Boolean(status) ||
    Boolean(headerActions) ||
    (collapsibleFilters && hasHeaderContent) ||
    (activeFiltersCount > 0 && Boolean(onResetFilters));

  return (
    <div dir="rtl" className={`space-y-3 ${className}`}>
      {/* Dynamic Page Header + Snapping/Collapsible Header Content */}
      {(showTopBar || hasHeaderContent || tabs) && (
        <section className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] overflow-hidden">
          {/* Title Bar (Full when standalone; compact contextual command bar when embedded) */}
          {showTopBar && (
            <div
              className={`${embedded ? 'px-3.5 py-2.5' : 'px-4 py-3'} flex flex-col xl:flex-row xl:items-center justify-between gap-2.5 ${
                (hasHeaderContent && !filtersCollapsed) || tabs
                  ? 'border-b border-[var(--fiori-border-subtle)]'
                  : ''
              }`}
            >
              <div className="min-w-0 space-y-1">
                {!embedded && breadcrumbs && breadcrumbs.length > 0 && (
                  <nav
                    aria-label="مسیر صفحه"
                    className="flex flex-wrap items-center gap-1 text-[11px] text-[var(--fiori-text-secondary)]"
                  >
                    {breadcrumbs.map((bc, idx) => (
                      <React.Fragment key={`${bc.label}-${idx}`}>
                        {idx > 0 && <span className="text-[var(--fiori-text-muted)]">/</span>}
                        {bc.onClick ? (
                          <button
                            type="button"
                            onClick={bc.onClick}
                            className="hover:text-[var(--fiori-brand)] hover:underline cursor-pointer transition"
                          >
                            {bc.label}
                          </button>
                        ) : (
                          <span className="font-medium text-[var(--fiori-text-primary)]">
                            {bc.label}
                          </span>
                        )}
                      </React.Fragment>
                    ))}
                  </nav>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  {!embedded && (
                    <h2 className="text-[15px] sm:text-base font-semibold text-[var(--fiori-text-primary)] leading-snug break-words">
                      {title}
                    </h2>
                  )}
                  {status}
                </div>

                {!embedded && subtitle && (
                  <p className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed">
                    {subtitle}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {collapsibleFilters && hasHeaderContent && (
                  <button
                    type="button"
                    onClick={() => setFiltersCollapsed(prev => !prev)}
                    aria-expanded={!filtersCollapsed}
                    className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)]" />
                    <span>{filtersCollapsed ? 'نمایش فیلترها' : 'جمع‌کردن فیلترها'}</span>
                    {activeFiltersCount > 0 && (
                      <span className="px-1.5 py-0.2 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] font-mono text-[10px]">
                        {toPersianDigits(activeFiltersCount)}
                      </span>
                    )}
                    {filtersCollapsed ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronUp className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}

                {activeFiltersCount > 0 && onResetFilters && (
                  <button
                    type="button"
                    onClick={onResetFilters}
                    title="پاکسازی همه فیلترها و بازگشت به حالت اولیه"
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] text-xs font-semibold border border-[var(--fiori-critical-border)] bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] hover:brightness-95 transition-all cursor-pointer whitespace-nowrap"
                  >
                    <FilterX className="w-3.5 h-3.5" />
                    <span>پاکسازی فیلتر</span>
                  </button>
                )}

                {headerActions}
              </div>
            </div>
          )}

          {/* Expandable Dynamic Header Content (KPIs + FilterBar) */}
          {hasHeaderContent && !filtersCollapsed && (
            <div className="px-4 py-3 space-y-3 bg-[var(--fiori-bg-subtle)]/75">
              {kpiStrip}
              {filterBar}
            </div>
          )}

          {/* Optional Dynamic Page IconTabBar */}
          {tabs}
        </section>
      )}

      {/* Optional Mid-Page Toolbar */}
      {toolbar}

      {/* Main Content Area */}
      <div className="space-y-3">{children}</div>

      {/* Optional Anchored Page Footer */}
      {footer && (
        <div className="px-4 py-2.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] flex flex-wrap items-center justify-between gap-2">
          {footer}
        </div>
      )}
    </div>
  );
};
