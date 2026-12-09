import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  History,
  Pin,
  PinOff,
  Search,
  Sparkles,
  Trash2,
  X,
  Filter,
} from 'lucide-react';
import { useActivityTrack } from '../../../context/ActivityTrackContext';
import {
  ActivityTrackEntry,
  formatActivityHeadline,
  openCopilotForActivity,
  openGlobalQuickSwitcher,
} from '../../../utils/activityTrackBridge';
import { toPersianDigits } from '../../../utils/formatters';

interface FioriLeftActivityTrackProps {
  pinned: boolean;
  onTogglePin: () => void;
}

function formatRelativeClock(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'هم‌اکنون';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${toPersianDigits(diffMin)} دقیقه پیش`;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return toPersianDigits(`${hh}:${mm}`);
}

export const FioriLeftActivityTrack: React.FC<FioriLeftActivityTrackProps> = ({
  pinned,
  onTogglePin,
}) => {
  const {
    entries,
    visibleEntries,
    activeIndex,
    activeEntry,
    canGoBack,
    canGoForward,
    goBackActivity,
    goForwardActivity,
    jumpToActivity,
    clearHistory,
  } = useActivityTrack();

  const [hovered, setHovered] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [, setTick] = useState(0);
  const leaveTimerRef = useRef<number | null>(null);

  // Refresh relative timestamps once a minute
  useEffect(() => {
    const id = window.setInterval(() => setTick(t => t + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);

  // Close mobile drawer on Escape
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen]);

  const handleMouseEnter = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setHovered(true);
  };

  const handleMouseLeave = () => {
    if (pinned) return;
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
    }
    leaveTimerRef.current = window.setTimeout(() => {
      setHovered(false);
      leaveTimerRef.current = null;
    }, 160);
  };

  const isExpanded = pinned || hovered;

  const sensitiveCount = useMemo(
    () => visibleEntries.filter(v => v.entry.severity !== 'normal').length,
    [visibleEntries],
  );
  const hasShortageInTrack = useMemo(
    () => visibleEntries.some(v => v.entry.severity === 'shortage'),
    [visibleEntries],
  );
  const hasDelayInTrack = useMemo(
    () => visibleEntries.some(v => v.entry.severity === 'delay'),
    [visibleEntries],
  );

  const handleCopilotLaunch = () => {
    setMobileOpen(false);
    openCopilotForActivity(activeEntry, false);
  };

  const handleQuickSwitcherLaunch = () => {
    setMobileOpen(false);
    openGlobalQuickSwitcher();
  };

  const renderSeverityDot = (entry: ActivityTrackEntry) => {
    if (entry.severity === 'shortage') {
      return (
        <span
          className="inline-block w-2 h-2 rounded-full bg-[#cc1919] shrink-0 ring-2 ring-[#ffefef]"
          title={entry.severityLabel || 'مورد حساس: کسری موجودی یا سهمیه'}
          aria-label={entry.severityLabel || 'کسری'}
        />
      );
    }
    if (entry.severity === 'delay') {
      return (
        <span
          className="inline-block w-2 h-2 rounded-full bg-[#d97706] shrink-0 ring-2 ring-[#fff5ea]"
          title={entry.severityLabel || 'مورد حساس: تأخیر یا توقف خط'}
          aria-label={entry.severityLabel || 'تأخیر'}
        />
      );
    }
    return null;
  };

  const renderExpandedBody = (isMobileDrawer = false) => (
    <div dir="rtl" className="h-full flex flex-col bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)]">
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-[var(--fiori-border-subtle)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <History className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
          <div className="min-w-0">
            <h2 className="text-xs font-semibold text-[var(--fiori-text-primary)] truncate">
              ترک فعالیت‌های اخیر
            </h2>
            <p className="text-[10px] text-[var(--fiori-text-muted)] truncate">
              {pinned ? 'سنجاق‌شده در سمت چپ' : 'مخفی‌شونده خودکار (Auto-Hide)'}
              {entries.length > 0 ? ` · ${toPersianDigits(visibleEntries.length)} مورد اخیر` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {entries.length > 1 && (
            <button
              type="button"
              onClick={clearHistory}
              title="پاک‌سازی تاریخچه قبلی"
              aria-label="پاک‌سازی تاریخچه قبلی"
              className="p-1.5 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          {isMobileDrawer ? (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="بستن پنل ترک فعالیت‌ها"
              className="p-1.5 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-hover)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onTogglePin}
              title={pinned ? 'بازگشت به حالت Auto-Hide' : 'سنجاق کردن پنل به صورت ثابت'}
              aria-label={pinned ? 'لغو سنجاق پنل' : 'سنجاق کردن پنل'}
              className={`p-1.5 rounded-[var(--fiori-radius-sm)] transition-colors cursor-pointer ${
                pinned
                  ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)]'
                  : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] hover:bg-[var(--fiori-bg-hover)]'
              }`}
            >
              {pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>

      {/* Middle Section: Back / Forward Controls + Semantic Recent Trail (5–7 items) */}
      <div className="flex-1 min-h-0 flex flex-col">
        {/* Compact Back (Alt + [) & Forward (Alt + ]) Bar */}
        <div className="px-3 py-2 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={goBackActivity}
              disabled={!canGoBack}
              title="بازگشت به وضعیت قبلی (Alt + [)"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)] text-[11px] font-medium text-[var(--fiori-text-primary)] hover:border-[var(--fiori-brand)] hover:text-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
            >
              <ChevronRight className="w-3.5 h-3.5" />
              <span>عقب</span>
              <span dir="ltr" className="text-[9px] font-mono text-[var(--fiori-text-muted)] mr-0.5">
                Alt+[
              </span>
            </button>

            <button
              type="button"
              onClick={goForwardActivity}
              disabled={!canGoForward}
              title="رفتن به وضعیت بعدی (Alt + ])"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)] text-[11px] font-medium text-[var(--fiori-text-primary)] hover:border-[var(--fiori-brand)] hover:text-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
            >
              <span dir="ltr" className="text-[9px] font-mono text-[var(--fiori-text-muted)] ml-0.5">
                Alt+]
              </span>
              <span>جلو</span>
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
          </div>

          {entries.length > 0 && (
            <span className="text-[10px] font-mono tabular-nums text-[var(--fiori-text-muted)] whitespace-nowrap">
              {toPersianDigits(activeIndex + 1)} / {toPersianDigits(entries.length)}
            </span>
          )}
        </div>

        {/* Recent 5–7 Activity Items */}
        <div className="flex-1 overflow-y-auto px-2 py-2 space-y-1">
          {visibleEntries.length === 0 ? (
            <div className="px-3 py-8 text-center text-[11px] text-[var(--fiori-text-muted)] leading-relaxed">
              با باز کردن دستورات ساخت (MO)، بررسی کسری سهمیه یا ثبت توقف ایستگاه‌ها، مسیر دقیق فعالیت‌های شما اینجا ثبت می‌شود.
            </div>
          ) : (
            visibleEntries.map(({ entry, absoluteIndex }) => {
              const isCurrent = absoluteIndex === activeIndex;
              const hasFilters =
                entry.filtersSnapshot && Object.keys(entry.filtersSnapshot).length > 0;
              const fullHeadline = formatActivityHeadline(entry);

              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    jumpToActivity(absoluteIndex);
                    if (isMobileDrawer) setMobileOpen(false);
                  }}
                  title={fullHeadline}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`group relative w-full text-right rounded-[var(--fiori-radius-sm)] pr-3 pl-2.5 py-2 transition-colors cursor-pointer block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fiori-brand)] ${
                    isCurrent
                      ? 'bg-[#ebf4ff] text-[var(--fiori-text-primary)]'
                      : 'hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)]'
                  }`}
                >
                  {/* SAP Blue Vertical Indicator Bar for Current Active Item */}
                  <span
                    aria-hidden="true"
                    className={`absolute right-1 top-2 bottom-2 w-[3px] rounded-full transition-opacity ${
                      isCurrent
                        ? 'bg-[#0070f2] opacity-100'
                        : 'bg-[var(--fiori-border-strong)] opacity-0 group-hover:opacity-60'
                    }`}
                  />

                  {/* Primary Semantic Line: Key Identifier (Subject) — Action */}
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0 flex-1 text-[11.5px] leading-snug">
                      <span
                        className={`font-semibold ${
                          isCurrent ? 'text-[#0057d2]' : 'text-[var(--fiori-text-primary)]'
                        }`}
                      >
                        {entry.keyIdentifier}
                      </span>
                      {entry.subject && (
                        <span className="text-[var(--fiori-text-secondary)]">
                          {' '}
                          ({entry.subject})
                        </span>
                      )}
                      {entry.actionContext && (
                        <span className="text-[var(--fiori-text-secondary)]">
                          {' '}
                          — {entry.actionContext}
                        </span>
                      )}
                    </div>

                    {/* Sensitive Case Indicator Dot (Red = Shortage, Amber/Yellow = Delay) */}
                    {entry.severity !== 'normal' && (
                      <div className="pt-1 shrink-0">{renderSeverityDot(entry)}</div>
                    )}
                  </div>

                  {/* Quiet Unboxed Metadata Line (Zero Pills) */}
                  <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-[var(--fiori-text-muted)]">
                    <span className="truncate max-w-[125px]">{entry.moduleLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums font-mono">{formatRelativeClock(entry.timestamp)}</span>
                    {entry.severity !== 'normal' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            entry.severity === 'shortage'
                              ? 'text-[#cc1919] font-medium'
                              : 'text-[#b45309] font-medium'
                          }
                        >
                          {entry.severityLabel || (entry.severity === 'shortage' ? 'کسری' : 'تأخیر')}
                        </span>
                      </>
                    )}
                    {hasFilters && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-0.5 text-[var(--fiori-brand)]">
                          <Filter className="w-2.5 h-2.5" />
                          <span>فیلتر فعال</span>
                        </span>
                      </>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Bottom Sticky Smart Footer: Quick Switcher (Ctrl+K) + Context-Aware Copilot */}
      <div className="p-2.5 border-t border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] space-y-2 shrink-0">
        {activeEntry && (
          <div className="px-1 flex items-center justify-between gap-1.5 text-[10px] text-[var(--fiori-text-secondary)]">
            <span className="truncate">
              تمرکز دستیار:{' '}
              <strong className="text-[var(--fiori-text-primary)] font-semibold">
                {activeEntry.keyIdentifier}
              </strong>
            </span>
            {activeEntry.severity !== 'normal' && (
              <span
                className={`shrink-0 font-medium ${
                  activeEntry.severity === 'shortage' ? 'text-[#cc1919]' : 'text-[#b45309]'
                }`}
              >
                {activeEntry.severity === 'shortage' ? 'نیازمند تأمین' : 'گلوگاه / تأخیر'}
              </span>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={handleQuickSwitcherLaunch}
            title="جستجوی سریع و پرش مستقیم به دستور ساخت، قطعه یا ماژول (Ctrl+K)"
            className="flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)] hover:border-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)] text-[var(--fiori-text-primary)] hover:text-[var(--fiori-brand)] transition-colors cursor-pointer whitespace-nowrap"
          >
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium truncate">
              <Search className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">سوئیچر</span>
            </span>
            <kbd
              dir="ltr"
              className="text-[9px] font-mono text-[var(--fiori-text-muted)] shrink-0"
            >
              Ctrl+K
            </kbd>
          </button>

          <button
            type="button"
            onClick={handleCopilotLaunch}
            title={
              activeEntry
                ? `تحلیل هوشمند و رفع گلوگاه برای: ${formatActivityHeadline(activeEntry)}`
                : 'باز کردن دستیار هوشمند (Copilot)'
            }
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-[var(--fiori-radius-sm)] bg-[#0070f2] hover:bg-[#0057d2] text-white text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>Copilot</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* DESKTOP LEFT AUTO-HIDE RAIL + EXPANDING PANEL */}
      <aside
        aria-label="ترک فعالیت‌های اخیر"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className="hidden md:block fixed left-0 top-12 bottom-0 z-30 select-none"
      >
        {/* Slim Collapsed Auto-Hide Rail (always visible at left edge, 44px wide) */}
        <div
          className={`h-full w-11 bg-[var(--fiori-bg-surface)] border-r border-[var(--fiori-border-default)] flex flex-col items-center justify-between py-2.5 transition-opacity duration-150 ${
            isExpanded ? 'opacity-0 pointer-events-none' : 'opacity-100'
          }`}
        >
          {/* Top: Activity Track Icon + Quick Back/Forward without opening panel */}
          <div className="flex flex-col items-center gap-1.5">
            <button
              type="button"
              onClick={() => setHovered(true)}
              title="ترک فعالیت‌های اخیر (برای باز شدن ماوس را نگه دارید)"
              aria-label="باز کردن ترک فعالیت‌های اخیر"
              className="relative w-8 h-8 rounded-[var(--fiori-radius-sm)] flex items-center justify-center text-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)] transition-colors cursor-pointer"
            >
              <History className="w-4 h-4" />
              {sensitiveCount > 0 && (
                <span
                  aria-hidden="true"
                  className={`absolute top-1 right-1 w-2 h-2 rounded-full ${
                    hasShortageInTrack ? 'bg-[#cc1919]' : 'bg-[#d97706]'
                  }`}
                />
              )}
            </button>

            <div className="w-6 h-px bg-[var(--fiori-border-subtle)] my-0.5" />

            <button
              type="button"
              onClick={goBackActivity}
              disabled={!canGoBack}
              title="فعالیت قبلی (Alt + [)"
              aria-label="فعالیت قبلی"
              className="w-7 h-7 rounded-[var(--fiori-radius-sm)] flex items-center justify-center text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={goForwardActivity}
              disabled={!canGoForward}
              title="فعالیت بعدی (Alt + ])"
              aria-label="فعالیت بعدی"
              className="w-7 h-7 rounded-[var(--fiori-radius-sm)] flex items-center justify-center text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Middle: Vertical Activity Markers (5–7 recent steps) */}
          <div className="flex flex-col items-center gap-2 my-2">
            {visibleEntries.map(({ entry, absoluteIndex }) => {
              const isCurrent = absoluteIndex === activeIndex;
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => jumpToActivity(absoluteIndex)}
                  title={formatActivityHeadline(entry)}
                  aria-label={formatActivityHeadline(entry)}
                  className="relative w-7 h-5 flex items-center justify-center cursor-pointer group"
                >
                  <span
                    className={`rounded-full transition-all ${
                      isCurrent
                        ? 'w-[3px] h-4 bg-[#0070f2]'
                        : entry.severity === 'shortage'
                        ? 'w-2 h-2 bg-[#cc1919]'
                        : entry.severity === 'delay'
                        ? 'w-2 h-2 bg-[#d97706]'
                        : 'w-1.5 h-1.5 bg-[var(--fiori-border-strong)] group-hover:bg-[var(--fiori-brand)]'
                    }`}
                  />
                </button>
              );
            })}
          </div>

          {/* Bottom: Compact Smart Footer Triggers (Ctrl+K & Copilot) */}
          <div className="flex flex-col items-center gap-1.5">
            <div className="w-6 h-px bg-[var(--fiori-border-subtle)] mb-0.5" />
            <button
              type="button"
              onClick={handleQuickSwitcherLaunch}
              title="جستجوی سریع / سوئیچر (Ctrl+K)"
              aria-label="جستجوی سریع (Ctrl+K)"
              className="w-8 h-8 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-brand-bg)] hover:border-[var(--fiori-brand)] text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] flex items-center justify-center transition-colors cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleCopilotLaunch}
              title={
                activeEntry
                  ? `Copilot — تحلیل: ${activeEntry.keyIdentifier}`
                  : 'دستیار هوشمند (Copilot)'
              }
              aria-label="دستیار هوشمند Copilot"
              className="w-8 h-8 rounded-[var(--fiori-radius-sm)] bg-[#0070f2] hover:bg-[#0057d2] text-white flex items-center justify-center transition-colors cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Full Sliding Panel (Transform-only compositor animation) */}
        <div
          className={`fixed left-0 top-12 bottom-0 w-[312px] border-r border-[var(--fiori-border-default)] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            isExpanded
              ? 'translate-x-0 pointer-events-auto shadow-[var(--fiori-shadow-popover)]'
              : '-translate-x-full pointer-events-none shadow-none'
          }`}
        >
          {renderExpandedBody(false)}
        </div>
      </aside>

      {/* MOBILE EDGE HANDLE + SLIDE-OVER DRAWER */}
      <button
        type="button"
        onClick={() => setMobileOpen(true)}
        aria-label="باز کردن ترک فعالیت‌های اخیر"
        className="md:hidden fixed left-0 top-1/2 -translate-y-1/2 z-30 bg-[var(--fiori-bg-surface)] border border-l-0 border-[var(--fiori-border-default)] rounded-r-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-popover)] px-1.5 py-2.5 flex flex-col items-center gap-1.5 text-[var(--fiori-brand)] cursor-pointer"
      >
        <History className="w-4 h-4" />
        {(hasShortageInTrack || hasDelayInTrack) && (
          <span
            aria-hidden="true"
            className={`w-2 h-2 rounded-full ${
              hasShortageInTrack ? 'bg-[#cc1919]' : 'bg-[#d97706]'
            }`}
          />
        )}
      </button>

      {mobileOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          <div className="w-[300px] max-w-[85vw] h-full border-r border-[var(--fiori-border-default)] shadow-[var(--fiori-shadow-dialog)]">
            {renderExpandedBody(true)}
          </div>
          <div
            className="flex-1 bg-black/30"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
        </div>
      )}
    </>
  );
};
