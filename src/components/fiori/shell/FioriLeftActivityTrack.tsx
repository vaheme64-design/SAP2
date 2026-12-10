import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Copy,
  Filter,
  Flag,
  History,
  Pin,
  PinOff,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useActivityTrack } from '../../../context/ActivityTrackContext';
import {
  ActivityTrackEntry,
  extractCopyableCode,
  formatActivityHeadline,
  openCopilotForActivity,
  openGlobalQuickSwitcher,
} from '../../../utils/activityTrackBridge';
import { toPersianDigits } from '../../../utils/formatters';

interface FioriLeftActivityTrackProps {
  pinned: boolean;
  onTogglePin: () => void;
}

type TrackFilterMode = 'ALL' | 'SENSITIVE' | 'FOLLOW_UP';

interface QuickSummaryMetric {
  label: string;
  value: string;
  tone?: 'neutral' | 'positive' | 'warning' | 'negative';
}

interface QuickSummaryPayload {
  title: string;
  subtitle: string;
  statusText: string;
  metrics: QuickSummaryMetric[];
  lines: string[];
  fetchedAt: number;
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

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    return true;
  } catch {
    return false;
  }
}

export const FioriLeftActivityTrack: React.FC<FioriLeftActivityTrackProps> = ({
  pinned,
  onTogglePin,
}) => {
  const {
    entries,
    visibleEntries,
    followUpEntries,
    activeIndex,
    activeEntry,
    canGoBack,
    canGoForward,
    goBackActivity,
    goForwardActivity,
    jumpToActivity,
    toggleFollowUp,
    clearHistory,
  } = useActivityTrack();

  const [hovered, setHovered] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [filterMode, setFilterMode] = useState<TrackFilterMode>('ALL');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [compareTarget, setCompareTarget] = useState<{
    entry: ActivityTrackEntry;
    absoluteIndex: number;
  } | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareData, setCompareData] = useState<QuickSummaryPayload | null>(null);
  const [activeCompareData, setActiveCompareData] = useState<QuickSummaryPayload | null>(null);
  const [, setTick] = useState(0);
  const leaveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setTick(t => t + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (compareTarget) setCompareTarget(null);
        else if (mobileOpen) setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen, compareTarget]);

  // Fetch live quick summaries whenever user opens Side-by-Side Quick Compare
  useEffect(() => {
    if (!compareTarget) {
      setCompareData(null);
      setActiveCompareData(null);
      return;
    }

    let cancelled = false;
    setCompareLoading(true);

    const fetchSummary = async (entry: ActivityTrackEntry): Promise<QuickSummaryPayload | null> => {
      try {
        const key = extractCopyableCode(entry);
        const res = await fetch(
          `/api/activity/quick-summary?key=${encodeURIComponent(key)}&entityType=${encodeURIComponent(entry.entityType)}`,
        );
        const json = await res.json();
        if (res.ok && json.success && json.data) {
          return json.data as QuickSummaryPayload;
        }
      } catch {
        // non-fatal
      }
      return null;
    };

    const isSameAsActive = activeEntry && activeEntry.id === compareTarget.entry.id;

    Promise.all([
      fetchSummary(compareTarget.entry),
      activeEntry && !isSameAsActive ? fetchSummary(activeEntry) : Promise.resolve(null),
    ])
      .then(([targetSum, activeSum]) => {
        if (cancelled) return;
        setCompareData(targetSum);
        setActiveCompareData(activeSum);
      })
      .finally(() => {
        if (!cancelled) setCompareLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [compareTarget, activeEntry]);

  const handleMouseEnter = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setHovered(true);
  };

  const handleMouseLeave = () => {
    if (pinned || compareTarget) return;
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
    }
    leaveTimerRef.current = window.setTimeout(() => {
      setHovered(false);
      leaveTimerRef.current = null;
    }, 180);
  };

  const isExpanded = pinned || hovered || Boolean(compareTarget);

  const sensitiveEntries = useMemo(
    () =>
      entries
        .map((entry, absoluteIndex) => ({ entry, absoluteIndex }))
        .filter(
          item => item.entry.severity !== 'normal' || Boolean(item.entry.deltaSummary),
        ),
    [entries],
  );

  const displayedList = useMemo(() => {
    if (filterMode === 'SENSITIVE') return sensitiveEntries.slice(0, 7);
    if (filterMode === 'FOLLOW_UP') return followUpEntries.slice(0, 7);
    return visibleEntries;
  }, [filterMode, sensitiveEntries, followUpEntries, visibleEntries]);

  const hasShortageInTrack = useMemo(
    () => sensitiveEntries.some(v => v.entry.severity === 'shortage'),
    [sensitiveEntries],
  );
  const hasDelayInTrack = useMemo(
    () => sensitiveEntries.some(v => v.entry.severity === 'delay'),
    [sensitiveEntries],
  );

  const handleCopilotLaunch = (targetEntry?: ActivityTrackEntry | null) => {
    setCompareTarget(null);
    setMobileOpen(false);
    openCopilotForActivity(targetEntry ?? activeEntry, false);
  };

  const handleQuickSwitcherLaunch = () => {
    setCompareTarget(null);
    setMobileOpen(false);
    openGlobalQuickSwitcher();
  };

  const handleCopyCode = async (e: React.MouseEvent, entry: ActivityTrackEntry) => {
    e.stopPropagation();
    const code = extractCopyableCode(entry);
    const ok = await copyTextSafe(code);
    if (ok) {
      setCopiedId(entry.id);
      window.setTimeout(() => {
        setCopiedId(prev => (prev === entry.id ? null : prev));
      }, 1500);
    }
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

  const renderCompareMetricsBlock = (
    headingLabel: string,
    entry: ActivityTrackEntry,
    summary: QuickSummaryPayload | null,
    isAccent = false,
  ) => (
    <div
      className={`rounded-xl p-3 space-y-2 border ${
        isAccent
          ? 'bg-[#f4f8ff] border-[#c8dfff]'
          : 'bg-[#f8fafc] border-[#e4e9f0]'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[10px] font-medium text-[var(--fiori-text-muted)]">
            {headingLabel}
          </div>
          <div className="text-xs font-semibold text-[var(--fiori-text-primary)] truncate mt-0.5">
            {summary?.title || entry.keyIdentifier}
            {(summary?.subtitle || entry.subject) && (
              <span className="font-normal text-[var(--fiori-text-secondary)]">
                {' '}
                ({summary?.subtitle || entry.subject})
              </span>
            )}
          </div>
        </div>
        {entry.severity !== 'normal' && renderSeverityDot(entry)}
      </div>

      {summary && summary.metrics.length > 0 ? (
        <div className="grid grid-cols-2 gap-1.5 pt-0.5">
          {summary.metrics.map((m, idx) => (
            <div
              key={idx}
              className="bg-white/90 rounded-lg px-2 py-1.5 border border-[#e6ecf2]"
            >
              <div className="text-[9.5px] text-[var(--fiori-text-muted)] truncate">
                {m.label}
              </div>
              <div
                className={`text-[11px] font-semibold tabular-nums font-mono truncate mt-0.5 ${
                  m.tone === 'negative'
                    ? 'text-[#cc1919]'
                    : m.tone === 'warning'
                    ? 'text-[#b45309]'
                    : m.tone === 'positive'
                    ? 'text-[#188918]'
                    : 'text-[var(--fiori-text-primary)]'
                }`}
              >
                {m.value}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed">
          {entry.actionContext}
          {entry.copilotHint?.metricSummary ? ` · ${entry.copilotHint.metricSummary}` : ''}
        </div>
      )}

      {summary && summary.lines.length > 0 && (
        <div className="pt-1 border-t border-[#e6ecf2] space-y-1">
          {summary.lines.slice(0, 3).map((ln, idx) => (
            <div
              key={idx}
              className="text-[10.5px] text-[var(--fiori-text-secondary)] truncate font-mono tabular-nums"
              title={ln}
            >
              {ln}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const renderExpandedBody = (isMobileDrawer = false) => (
    <div
      dir="rtl"
      className="h-full flex flex-col bg-white/95 backdrop-blur-md text-[var(--fiori-text-primary)]"
    >
      {/* Horizon Header */}
      <div className="px-4 py-3 border-b border-[#e8edf2] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#edf4ff] text-[#0070f2] flex items-center justify-center shrink-0">
            <History className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-[12.5px] font-semibold text-[#1d2d3e] truncate">
              ترک فعالیت‌های اخیر
            </h2>
            <p className="text-[10px] text-[#6a7c8f] truncate">
              {pinned ? 'سنجاق‌شده سمت چپ' : 'مخفی‌شونده خودکار'}
              {entries.length > 0 ? ` · ${toPersianDigits(entries.length)} وضعیت` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {entries.length > 1 && (
            <button
              type="button"
              onClick={clearHistory}
              title="پاک‌سازی تاریخچه (موارد پیگیری حفظ می‌شوند)"
              aria-label="پاک‌سازی تاریخچه"
              className="p-1.5 rounded-lg text-[#708294] hover:text-[#cc1919] hover:bg-[#ffefef] transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          {isMobileDrawer ? (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              aria-label="بستن پنل ترک فعالیت‌ها"
              className="p-1.5 rounded-lg text-[#556b82] hover:bg-[#eff2f5] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onTogglePin}
              title={pinned ? 'بازگشت به حالت Auto-Hide' : 'سنجاق کردن پنل به صورت ثابت'}
              aria-label={pinned ? 'لغو سنجاق پنل' : 'سنجاق کردن پنل'}
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                pinned
                  ? 'bg-[#ebf4ff] text-[#0070f2]'
                  : 'text-[#556b82] hover:text-[#0070f2] hover:bg-[#eff2f5]'
              }`}
            >
              {pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>

      {/* Top Navigation & Quick Filter Strip */}
      <div className="px-3 py-2.5 border-b border-[#edf1f5] bg-[#f8fafc]/80 space-y-2 shrink-0">
        {/* Back (Alt+[) / Forward (Alt+]) + Position Counter */}
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={goBackActivity}
              disabled={!canGoBack}
              title="بازگشت به وضعیت قبلی (Alt + [)"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#dce3eb] bg-white text-[11px] font-medium text-[#1d2d3e] hover:border-[#0070f2] hover:text-[#0070f2] hover:bg-[#f0f7ff] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shadow-[0_1px_2px_rgba(29,45,62,0.03)]"
            >
              <ChevronRight className="w-3.5 h-3.5" />
              <span>عقب</span>
              <span dir="ltr" className="text-[9px] font-mono text-[#7a8c9e] mr-0.5">
                Alt+[
              </span>
            </button>

            <button
              type="button"
              onClick={goForwardActivity}
              disabled={!canGoForward}
              title="رفتن به وضعیت بعدی (Alt + ])"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#dce3eb] bg-white text-[11px] font-medium text-[#1d2d3e] hover:border-[#0070f2] hover:text-[#0070f2] hover:bg-[#f0f7ff] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap shadow-[0_1px_2px_rgba(29,45,62,0.03)]"
            >
              <span dir="ltr" className="text-[9px] font-mono text-[#7a8c9e] ml-0.5">
                Alt+]
              </span>
              <span>جلو</span>
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
          </div>

          {entries.length > 0 && (
            <span className="text-[10px] font-mono tabular-nums text-[#708294] whitespace-nowrap">
              {toPersianDigits(activeIndex + 1)} / {toPersianDigits(entries.length)}
            </span>
          )}
        </div>

        {/* Quick Filter Segmented Control: همه / موارد حساس / پیگیری */}
        <div
          role="tablist"
          aria-label="فیلتر سریع ترک فعالیت‌ها"
          className="grid grid-cols-3 gap-1 p-0.5 rounded-lg bg-[#eaeff5]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={filterMode === 'ALL'}
            onClick={() => setFilterMode('ALL')}
            className={`px-2 py-1 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer whitespace-nowrap ${
              filterMode === 'ALL'
                ? 'bg-white text-[#1d2d3e] shadow-[0_1px_3px_rgba(29,45,62,0.08)]'
                : 'text-[#556b82] hover:text-[#1d2d3e]'
            }`}
          >
            همه
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={filterMode === 'SENSITIVE'}
            onClick={() => setFilterMode('SENSITIVE')}
            className={`px-2 py-1 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer whitespace-nowrap flex items-center justify-center gap-1 ${
              filterMode === 'SENSITIVE'
                ? 'bg-white text-[#cc1919] shadow-[0_1px_3px_rgba(29,45,62,0.08)]'
                : 'text-[#556b82] hover:text-[#1d2d3e]'
            }`}
          >
            <span>حساس</span>
            {sensitiveEntries.length > 0 && (
              <span className="tabular-nums font-mono text-[9.5px] opacity-80">
                ({toPersianDigits(sensitiveEntries.length)})
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={filterMode === 'FOLLOW_UP'}
            onClick={() => setFilterMode('FOLLOW_UP')}
            className={`px-2 py-1 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer whitespace-nowrap flex items-center justify-center gap-1 ${
              filterMode === 'FOLLOW_UP'
                ? 'bg-white text-[#0070f2] shadow-[0_1px_3px_rgba(29,45,62,0.08)]'
                : 'text-[#556b82] hover:text-[#1d2d3e]'
            }`}
          >
            <span>پیگیری</span>
            {followUpEntries.length > 0 && (
              <span className="tabular-nums font-mono text-[9.5px] opacity-80">
                ({toPersianDigits(followUpEntries.length)})
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Middle Section: Activity Trail List (max 5–7 items) */}
      <div className="flex-1 overflow-y-auto px-2.5 py-2.5 space-y-1.5">
        {displayedList.length === 0 ? (
          <div className="px-3 py-8 text-center text-[11px] text-[#708294] leading-relaxed">
            {filterMode === 'SENSITIVE'
              ? 'مورد حساس (کسری، تأخیر یا توقف) در مسیر اخیر ثبت نشده است.'
              : filterMode === 'FOLLOW_UP'
              ? 'هنوز موردی را برای پیگیری علامت‌گذاری نکرده‌اید. با آیکون پرچم کنار هر رکورد آن را پین کنید.'
              : 'با باز کردن دستورات ساخت، بررسی کسری سهمیه یا ثبت توقف ایستگاه‌ها، مسیر فعالیت‌های شما اینجا ثبت می‌شود.'}
          </div>
        ) : (
          displayedList.map(({ entry, absoluteIndex }) => {
            const isCurrent = absoluteIndex === activeIndex;
            const isComparing = compareTarget?.entry.id === entry.id;
            const isCopied = copiedId === entry.id;
            const hasFilters =
              entry.filtersSnapshot && Object.keys(entry.filtersSnapshot).length > 0;
            const fullHeadline = formatActivityHeadline(entry);
            const copyableCode = extractCopyableCode(entry);

            return (
              <div
                key={entry.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  jumpToActivity(absoluteIndex);
                  if (isMobileDrawer) setMobileOpen(false);
                }}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    jumpToActivity(absoluteIndex);
                    if (isMobileDrawer) setMobileOpen(false);
                  }
                }}
                title={fullHeadline}
                aria-current={isCurrent ? 'step' : undefined}
                className={`group relative w-full text-right rounded-xl pr-3.5 pl-2.5 py-2.5 transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0070f2] ${
                  isCurrent
                    ? 'bg-[#edf5ff] shadow-[inset_0_0_0_1px_rgba(0,112,242,0.18)]'
                    : isComparing
                    ? 'bg-[#f4f8ff] shadow-[inset_0_0_0_1px_rgba(0,112,242,0.22)]'
                    : 'bg-transparent hover:bg-[#f4f7fb]'
                }`}
              >
                {/* SAP Blue Vertical Indicator Bar for Current Active Item */}
                <span
                  aria-hidden="true"
                  className={`absolute right-1.5 top-2.5 bottom-2.5 w-[3px] rounded-full transition-opacity ${
                    isCurrent
                      ? 'bg-[#0070f2] opacity-100'
                      : 'bg-[#c2ccd6] opacity-0 group-hover:opacity-60'
                  }`}
                />

                {/* Line 1: Key Identifier (Subject) — Action + Sensitive Dot */}
                <div className="flex items-start justify-between gap-1.5">
                  <div className="min-w-0 flex-1 text-[11.5px] leading-snug">
                    <span
                      className={`font-semibold ${
                        isCurrent ? 'text-[#0057d2]' : 'text-[#1d2d3e]'
                      }`}
                    >
                      {entry.keyIdentifier}
                    </span>
                    {entry.subject && (
                      <span className="text-[#556b82]"> ({entry.subject})</span>
                    )}
                    {entry.actionContext && (
                      <span className="text-[#556b82]"> — {entry.actionContext}</span>
                    )}
                  </div>

                  {entry.severity !== 'normal' && (
                    <div className="pt-1 shrink-0">{renderSeverityDot(entry)}</div>
                  )}
                </div>

                {/* Line 2 (Optional): Live Delta Change since Last Visit */}
                {entry.deltaSummary && (
                  <div
                    className={`mt-1 text-[10.5px] font-medium truncate ${
                      entry.deltaTone === 'negative'
                        ? 'text-[#cc1919]'
                        : entry.deltaTone === 'warning'
                        ? 'text-[#b45309]'
                        : entry.deltaTone === 'positive'
                        ? 'text-[#188918]'
                        : 'text-[#0057d2]'
                    }`}
                  >
                    تغییر جدید: {entry.deltaSummary}
                  </div>
                )}

                {/* Line 3: Quiet Unboxed Metadata + 1-Click Action Icons (Follow-up / Compare / Copy) */}
                <div className="mt-1.5 flex items-center justify-between gap-1.5">
                  <div className="min-w-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-[#708294]">
                    <span className="truncate max-w-[96px]">{entry.moduleLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums font-mono">
                      {formatRelativeClock(entry.timestamp)}
                    </span>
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
                        <span
                          className="inline-flex items-center gap-0.5 text-[#0070f2]"
                          title="فیلترهای صفحه همراه این مورد بازیابی می‌شوند"
                        >
                          <Filter className="w-2.5 h-2.5" />
                        </span>
                      </>
                    )}
                  </div>

                  {/* Quick Decision Actions: Flag / Side-by-Side Compare / Copy Code */}
                  <div
                    className={`flex items-center gap-0.5 shrink-0 transition-opacity ${
                      entry.isFollowUp || isComparing || isCopied
                        ? 'opacity-100'
                        : 'opacity-70 group-hover:opacity-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation();
                        toggleFollowUp(entry.id);
                      }}
                      title={
                        entry.isFollowUp
                          ? 'برداشتن علامت پیگیری'
                          : 'علامت‌گذاری به عنوان مورد نیازمند پیگیری / تصمیم'
                      }
                      aria-label={entry.isFollowUp ? 'برداشتن پیگیری' : 'علامت‌گذاری پیگیری'}
                      className={`p-1 rounded-md transition-colors cursor-pointer ${
                        entry.isFollowUp
                          ? 'text-[#c35500] bg-[#fff3e3]'
                          : 'text-[#7a8c9e] hover:text-[#c35500] hover:bg-white'
                      }`}
                    >
                      <Flag
                        className="w-3 h-3"
                        fill={entry.isFollowUp ? 'currentColor' : 'none'}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation();
                        setCompareTarget(prev =>
                          prev?.entry.id === entry.id ? null : { entry, absoluteIndex },
                        );
                      }}
                      title="مقایسه سریع و مشاهده خلاصه در کنار صفحه فعلی"
                      aria-label="مقایسه سریع"
                      className={`p-1 rounded-md transition-colors cursor-pointer ${
                        isComparing
                          ? 'text-[#0070f2] bg-[#dbeafe]'
                          : 'text-[#7a8c9e] hover:text-[#0070f2] hover:bg-white'
                      }`}
                    >
                      <Columns2 className="w-3 h-3" />
                    </button>

                    <button
                      type="button"
                      onClick={e => handleCopyCode(e, entry)}
                      title={`کپی سریع شناسه: ${copyableCode}`}
                      aria-label={`کپی شناسه ${copyableCode}`}
                      className={`p-1 rounded-md transition-colors cursor-pointer ${
                        isCopied
                          ? 'text-[#188918] bg-[#eef8f0]'
                          : 'text-[#7a8c9e] hover:text-[#1d2d3e] hover:bg-white'
                      }`}
                    >
                      {isCopied ? (
                        <Check className="w-3 h-3" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Bottom Sticky Smart Footer: Quick Switcher (Ctrl+K) + Context-Aware Copilot */}
      <div className="p-3 border-t border-[#e6ecf2] bg-[#f8fafc]/90 space-y-2 shrink-0">
        {activeEntry && (
          <div className="px-0.5 flex items-center justify-between gap-1.5 text-[10px] text-[#556b82]">
            <span className="truncate">
              تمرکز دستیار:{' '}
              <strong className="text-[#1d2d3e] font-semibold">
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

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleQuickSwitcherLaunch}
            title="جستجوی سریع و پرش مستقیم به دستور ساخت، قطعه یا ماژول (Ctrl+K)"
            className="flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl border border-[#dce3eb] bg-white hover:border-[#0070f2] hover:bg-[#f0f7ff] text-[#1d2d3e] hover:text-[#0070f2] transition-colors cursor-pointer whitespace-nowrap shadow-[0_1px_2px_rgba(29,45,62,0.04)]"
          >
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium truncate">
              <Search className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">سوئیچر</span>
            </span>
            <kbd
              dir="ltr"
              className="text-[9px] font-mono text-[#708294] shrink-0"
            >
              Ctrl+K
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => handleCopilotLaunch(activeEntry)}
            title={
              activeEntry
                ? `تحلیل هوشمند و رفع گلوگاه برای: ${formatActivityHeadline(activeEntry)}`
                : 'باز کردن دستیار هوشمند (Copilot)'
            }
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-xl bg-[#0070f2] hover:bg-[#0057d2] text-white text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shadow-[0_2px_8px_rgba(0,112,242,0.28)]"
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
      {/* DESKTOP LEFT AUTO-HIDE RAIL + MODERN HORIZON EXPANDING PANEL */}
      <aside
        aria-label="ترک فعالیت‌های اخیر"
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className="hidden md:block fixed left-0 top-12 bottom-0 z-30 select-none"
      >
        {/* Slim Collapsed Auto-Hide Rail (44px wide) */}
        <div
          className={`h-full w-11 bg-white/95 backdrop-blur-sm border-r border-[#e2e8f0] flex flex-col items-center justify-between py-3 transition-opacity duration-150 ${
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
              className="relative w-8 h-8 rounded-lg flex items-center justify-center text-[#0070f2] hover:bg-[#edf5ff] transition-colors cursor-pointer"
            >
              <History className="w-4 h-4" />
              {sensitiveEntries.length > 0 && (
                <span
                  aria-hidden="true"
                  className={`absolute top-1 right-1 w-2 h-2 rounded-full ${
                    hasShortageInTrack ? 'bg-[#cc1919]' : 'bg-[#d97706]'
                  }`}
                />
              )}
              {followUpEntries.length > 0 && sensitiveEntries.length === 0 && (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#0070f2]"
                />
              )}
            </button>

            <div className="w-5 h-px bg-[#e8edf2] my-0.5" />

            <button
              type="button"
              onClick={goBackActivity}
              disabled={!canGoBack}
              title="فعالیت قبلی (Alt + [)"
              aria-label="فعالیت قبلی"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#556b82] hover:text-[#0070f2] hover:bg-[#edf5ff] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={goForwardActivity}
              disabled={!canGoForward}
              title="فعالیت بعدی (Alt + ])"
              aria-label="فعالیت بعدی"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#556b82] hover:text-[#0070f2] hover:bg-[#edf5ff] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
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
                        : entry.isFollowUp
                        ? 'w-2 h-2 bg-[#c35500]'
                        : 'w-1.5 h-1.5 bg-[#c2ccd6] group-hover:bg-[#0070f2]'
                    }`}
                  />
                </button>
              );
            })}
          </div>

          {/* Bottom: Compact Smart Footer Triggers (Ctrl+K & Copilot) */}
          <div className="flex flex-col items-center gap-1.5">
            <div className="w-5 h-px bg-[#e8edf2] mb-0.5" />
            <button
              type="button"
              onClick={handleQuickSwitcherLaunch}
              title="جستجوی سریع / سوئیچر (Ctrl+K)"
              aria-label="جستجوی سریع (Ctrl+K)"
              className="w-8 h-8 rounded-lg border border-[#dce3eb] bg-[#f8fafc] hover:bg-[#edf5ff] hover:border-[#0070f2] text-[#556b82] hover:text-[#0070f2] flex items-center justify-center transition-colors cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleCopilotLaunch(activeEntry)}
              title={
                activeEntry
                  ? `Copilot — تحلیل: ${activeEntry.keyIdentifier}`
                  : 'دستیار هوشمند (Copilot)'
              }
              aria-label="دستیار هوشمند Copilot"
              className="w-8 h-8 rounded-lg bg-[#0070f2] hover:bg-[#0057d2] text-white flex items-center justify-center transition-colors cursor-pointer shadow-[0_2px_6px_rgba(0,112,242,0.28)]"
            >
              <Sparkles className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Full Horizon Sliding Panel (Soft rounded floating card on Auto-Hide, crisp rail when Pinned) */}
        <div
          className={`fixed overflow-hidden transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
            pinned
              ? 'left-0 top-12 bottom-0 w-[320px] border-r border-[#dde3ea] shadow-[4px_0_24px_-8px_rgba(29,45,62,0.10)]'
              : 'left-2 top-14 bottom-2 w-[324px] rounded-2xl border border-[#dde3ea]/95 shadow-[0_18px_42px_-10px_rgba(29,45,62,0.18),0_2px_8px_rgba(29,45,62,0.06)]'
          } ${
            isExpanded
              ? 'translate-x-0 pointer-events-auto'
              : '-translate-x-[350px] pointer-events-none'
          }`}
        >
          {renderExpandedBody(false)}
        </div>

        {/* Side-by-Side Quick Compare Floating Card (SAP Fiori Horizon) */}
        {compareTarget && (
          <div
            dir="rtl"
            className="fixed left-[340px] top-16 w-[380px] max-w-[calc(100vw-360px)] max-h-[calc(100vh-88px)] z-40 rounded-2xl border border-[#d6e0eb] bg-white/98 backdrop-blur-md shadow-[0_20px_48px_-12px_rgba(29,45,62,0.22),0_4px_12px_rgba(29,45,62,0.08)] overflow-hidden flex flex-col"
          >
            <div className="px-4 py-3 border-b border-[#e8edf2] flex items-center justify-between gap-2 bg-[#f8fafc]/90">
              <div className="flex items-center gap-2 min-w-0">
                <Columns2 className="w-4 h-4 text-[#0070f2] shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#1d2d3e] truncate">
                    مقایسه سریع و مشاهده در کنار صفحه فعلی
                  </div>
                  <div className="text-[10px] text-[#6a7c8f] truncate">
                    بدون خروج از صفحه فعلی، خلاصه زنده رکورد را بررسی کنید
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCompareTarget(null)}
                aria-label="بستن مقایسه سریع"
                className="p-1.5 rounded-lg text-[#556b82] hover:bg-[#eaeff5] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 overflow-y-auto space-y-2.5">
              {compareLoading ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-[#556b82]">
                  <RefreshCw className="w-4 h-4 animate-spin text-[#0070f2]" />
                  <span>در حال دریافت آمار زنده از پایگاه داده ERP...</span>
                </div>
              ) : (
                <>
                  {renderCompareMetricsBlock(
                    'رکورد انتخابی برای مقایسه',
                    compareTarget.entry,
                    compareData,
                    true,
                  )}

                  {activeEntry && activeEntry.id !== compareTarget.entry.id &&
                    renderCompareMetricsBlock(
                      'وضعیت فعلی صفحه شما',
                      activeEntry,
                      activeCompareData,
                      false,
                    )}
                </>
              )}
            </div>

            <div className="px-3.5 py-2.5 border-t border-[#e8edf2] bg-[#f8fafc] flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  const idx = compareTarget.absoluteIndex;
                  setCompareTarget(null);
                  jumpToActivity(idx);
                }}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#dce3eb] bg-white hover:border-[#0070f2] hover:text-[#0070f2] text-[11px] font-medium text-[#1d2d3e] transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>باز کردن کامل رکورد</span>
              </button>

              <button
                type="button"
                onClick={() => handleCopilotLaunch(compareTarget.entry)}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0070f2] hover:bg-[#0057d2] text-white text-[11px] font-semibold transition-colors cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>تحلیل با Copilot</span>
              </button>
            </div>
          </div>
        )}
      </aside>

      {/* MOBILE EDGE HANDLE + SLIDE-OVER DRAWER */}
      <button
        type="button"
        onClick={() => setMobileOpen(true)}
        aria-label="باز کردن ترک فعالیت‌های اخیر"
        className="md:hidden fixed left-0 top-1/2 -translate-y-1/2 z-30 bg-white/95 border border-l-0 border-[#dce3eb] rounded-r-xl shadow-[0_6px_18px_rgba(29,45,62,0.14)] px-1.5 py-2.5 flex flex-col items-center gap-1.5 text-[#0070f2] cursor-pointer"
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
          <div className="w-[316px] max-w-[88vw] h-full border-r border-[#dde3ea] shadow-[0_20px_48px_rgba(29,45,62,0.25)] overflow-hidden">
            {renderExpandedBody(true)}
          </div>
          <div
            className="flex-1 bg-black/30 backdrop-blur-[1px]"
            onClick={() => setMobileOpen(false)}
            aria-hidden="true"
          />
        </div>
      )}
    </>
  );
};
