import React from 'react';

interface FioriModuleSkeletonProps {
  title?: string;
}

/**
 * ENG-5: Fiori Horizon Skeleton Fallback for React.lazy Module Views.
 * Prevents white-screen flashes during route chunk loading using --fiori-* tokens.
 */
export const FioriModuleSkeleton: React.FC<FioriModuleSkeletonProps> = ({
  title = 'در حال بارگذاری ماژول...',
}) => {
  return (
    <div
      dir="rtl"
      role="status"
      aria-label={title}
      className="space-y-4 p-4 bg-[var(--fiori-bg-canvas)] animate-pulse"
    >
      {/* Header strip skeleton */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2 w-64">
          <div className="h-5 w-44 rounded bg-[var(--fiori-bg-hover)]" />
          <div className="h-3 w-64 rounded bg-[var(--fiori-bg-subtle)]" />
        </div>
        <div className="flex items-center gap-2">
          <div className="h-8 w-24 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-hover)]" />
          <div className="h-8 w-28 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)]" />
        </div>
      </div>

      {/* KPI cards row skeleton */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {Array.from({ length: 4 }).map((_, idx) => (
          <div
            key={idx}
            className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5 space-y-2.5"
          >
            <div className="h-3 w-24 rounded bg-[var(--fiori-bg-subtle)]" />
            <div className="h-6 w-20 rounded bg-[var(--fiori-bg-hover)]" />
            <div className="h-2.5 w-32 rounded bg-[var(--fiori-bg-subtle)]" />
          </div>
        ))}
      </div>

      {/* Table block skeleton */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
        <div className="px-4 py-3 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] flex items-center justify-between">
          <div className="h-4 w-40 rounded bg-[var(--fiori-bg-hover)]" />
          <div className="h-7 w-56 rounded bg-[var(--fiori-bg-surface)]" />
        </div>
        <div className="p-3 space-y-2.5">
          {Array.from({ length: 6 }).map((_, rIdx) => (
            <div key={rIdx} className="grid grid-cols-5 gap-3 py-1.5 border-b border-[var(--fiori-border-subtle)] last:border-b-0">
              <div className="h-3.5 rounded bg-[var(--fiori-bg-hover)]" />
              <div className="h-3.5 rounded bg-[var(--fiori-bg-subtle)] col-span-2" />
              <div className="h-3.5 rounded bg-[var(--fiori-bg-hover)]" />
              <div className="h-3.5 rounded bg-[var(--fiori-bg-subtle)]" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
