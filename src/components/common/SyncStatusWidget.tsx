import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Cloud,
  CloudOff,
  Edit3,
  RefreshCw,
  Save,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import {
  useAllLocalTransactions,
  retryOfflineTransaction,
  retryAllOfflineTransactions,
  removeOfflineTransaction,
  updateOfflineTransactionPayload,
  type OfflineQueuedTransaction,
} from '../../utils/offlineTransactionQueue';
import { useOnlineStatus } from '../../hooks/usePWAInstall';
import { toPersianDigits } from '../../utils/formatters';
import type { BackgroundCloudSyncStatus } from '../../types/dbSync';

interface SyncStatusWidgetProps {
  onOpenOutboxSettings?: () => void;
}

function formatClockFa(iso?: string): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return toPersianDigits(
      `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
    );
  } catch {
    return '—';
  }
}

export const SyncStatusWidget: React.FC<SyncStatusWidgetProps> = ({
  onOpenOutboxSettings,
}) => {
  const isOnline = useOnlineStatus();
  const allTransactions = useAllLocalTransactions();
  const [open, setOpen] = useState(false);
  const [showSyncedTab, setShowSyncedTab] = useState(false);
  const [retryingAll, setRetryingAll] = useState(false);
  const [flushingCloud, setFlushingCloud] = useState(false);
  const [bgSyncStatus, setBgSyncStatus] = useState<BackgroundCloudSyncStatus | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  // Inline review & edit state for a failed/pending transaction
  const [editingTxId, setEditingTxId] = useState<string | null>(null);
  const [editQty, setEditQty] = useState<string>('');
  const [editRef, setEditRef] = useState<string>('');
  const [editNotes, setEditNotes] = useState<string>('');
  const [editRawJson, setEditRawJson] = useState<string>('');
  const [showRawJson, setShowRawJson] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);

  const pendingItems = useMemo(
    () => allTransactions.filter(t => t.status === 'PENDING' || t.status === 'RETRYING'),
    [allTransactions],
  );
  const failedItems = useMemo(
    () => allTransactions.filter(t => t.status === 'FAILED'),
    [allTransactions],
  );
  const syncedItems = useMemo(
    () => allTransactions.filter(t => t.status === 'SYNCED'),
    [allTransactions],
  );

  const unresolvedCount = pendingItems.length + failedItems.length;

  const fetchBgSyncStatus = async () => {
    if (!isOnline) return;
    try {
      const res = await fetch('/api/db/background-sync/status');
      const json = await res.json();
      if (json?.success && json.data) {
        setBgSyncStatus(json.data);
      }
    } catch {
      // keep silent during offline/transient states
    }
  };

  useEffect(() => {
    void fetchBgSyncStatus();
    const timer = window.setInterval(() => {
      if (!document.hidden && navigator.onLine) {
        void fetchBgSyncStatus();
      }
    }, open ? 4000 : 25_000);
    return () => window.clearInterval(timer);
  }, [open, isOnline, allTransactions.length]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const startEditingTx = (tx: OfflineQueuedTransaction) => {
    setEditingTxId(tx.id);
    setEditError(null);
    setShowRawJson(false);
    const raw = tx.bodyText || '{}';
    setEditRawJson(raw);
    try {
      const parsed = JSON.parse(raw);
      const firstLine = Array.isArray(parsed.lines) && parsed.lines[0] ? parsed.lines[0] : null;
      setEditQty(
        firstLine?.quantity !== undefined
          ? String(firstLine.quantity)
          : parsed.quantity !== undefined
          ? String(parsed.quantity)
          : '',
      );
      setEditRef(String(parsed.referenceNumber || parsed.referenceDoc || ''));
      setEditNotes(String(parsed.auditNote || parsed.notes || firstLine?.notes || ''));
    } catch {
      setEditQty('');
      setEditRef('');
      setEditNotes('');
      setShowRawJson(true);
    }
  };

  const buildUpdatedBodyText = (): { ok: true; bodyText: string } | { ok: false; error: string } => {
    if (showRawJson) {
      try {
        JSON.parse(editRawJson);
        return { ok: true, bodyText: editRawJson };
      } catch {
        return { ok: false, error: 'فرمت JSON واردشده معتبر نیست.' };
      }
    }
    try {
      const parsed = JSON.parse(editRawJson || '{}');
      if (Array.isArray(parsed.lines) && parsed.lines[0]) {
        if (editQty.trim() !== '') {
          const n = Number(editQty);
          if (!Number.isFinite(n) || n === 0) {
            return { ok: false, error: 'مقدار عددی معتبر نیست.' };
          }
          parsed.lines[0].quantity = n;
        }
        if (editNotes.trim()) {
          parsed.lines[0].notes = editNotes.trim();
        }
      } else if (editQty.trim() !== '') {
        const n = Number(editQty);
        if (!Number.isFinite(n) || n === 0) {
          return { ok: false, error: 'مقدار عددی معتبر نیست.' };
        }
        parsed.quantity = n;
      }
      if (editRef.trim()) {
        parsed.referenceNumber = editRef.trim();
      }
      if (editNotes.trim()) {
        parsed.auditNote = editNotes.trim();
        parsed.notes = editNotes.trim();
      }
      return { ok: true, bodyText: JSON.stringify(parsed) };
    } catch {
      return { ok: false, error: 'خطا در خواندن ساختار تراکنش.' };
    }
  };

  const handleSaveAndRetry = async (tx: OfflineQueuedTransaction) => {
    setEditError(null);
    const built = buildUpdatedBodyText();
    if (!built.ok) {
      setEditError(built.error);
      return;
    }
    const upd = updateOfflineTransactionPayload(tx.id, built.bodyText);
    if (!upd.success) {
      setEditError(upd.error || 'ذخیره اصلاحات ناموفق بود.');
      return;
    }
    setEditingTxId(null);
    const res = await retryOfflineTransaction(tx.id);
    if (res.success) {
      setNotice({
        ok: true,
        text: `تراکنش «${tx.labelFa}» پس از اصلاح با موفقیت همگام‌سازی شد.`,
      });
    } else {
      setNotice({
        ok: false,
        text: res.error || 'ارسال مجدد تراکنش ناموفق بود.',
      });
    }
  };

  const handleRetryOne = async (tx: OfflineQueuedTransaction) => {
    setNotice(null);
    const res = await retryOfflineTransaction(tx.id);
    if (res.success) {
      setNotice({ ok: true, text: `تراکنش «${tx.labelFa}» با موفقیت همگام‌سازی شد.` });
    } else {
      setNotice({ ok: false, text: res.error || 'ارسال مجدد ناموفق بود.' });
    }
  };

  const handleRetryAll = async () => {
    if (!isOnline || retryingAll || unresolvedCount === 0) return;
    setRetryingAll(true);
    setNotice(null);
    try {
      const result = await retryAllOfflineTransactions();
      setNotice({
        ok: result.failed === 0,
        text:
          result.failed === 0
            ? `${toPersianDigits(result.succeeded)} تراکنش معلق با موفقیت همگام‌سازی شد.`
            : `${toPersianDigits(result.succeeded)} موفق، ${toPersianDigits(result.failed)} ناموفق — موارد ناموفق قابل اصلاح هستند.`,
      });
    } finally {
      setRetryingAll(false);
    }
  };

  const handleFlushCloudBg = async () => {
    if (!isOnline || flushingCloud) return;
    setFlushingCloud(true);
    setNotice(null);
    try {
      const res = await fetch('/api/db/background-sync/flush', { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (json?.data) setBgSyncStatus(json.data);
      setNotice({
        ok: Boolean(res.ok && json?.success),
        text: json?.message || json?.error || 'درخواست همگام‌سازی پس‌زمینه ارسال شد.',
      });
    } catch {
      setNotice({ ok: false, text: 'خطا در فراخوانی همگام‌سازی پس‌زمینه ابری.' });
    } finally {
      setFlushingCloud(false);
    }
  };

  const isCloudBusy = bgSyncStatus?.status === 'SYNCING' || bgSyncStatus?.status === 'SCHEDULED';
  const badgeTone =
    failedItems.length > 0
      ? 'bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] border-[var(--fiori-negative-border)]'
      : !isOnline || pendingItems.length > 0
      ? 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border-[var(--fiori-critical-border)]'
      : isCloudBusy
      ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border-[var(--fiori-brand-border)]'
      : 'bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border-[var(--fiori-positive-border)]';

  const displayedItems = showSyncedTab ? syncedItems : [...failedItems, ...pendingItems];

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen(prev => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="وضعیت همگام‌سازی، صف تراکنش‌های معلق و بازبینی موارد ناموفق"
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] font-semibold border transition-colors cursor-pointer whitespace-nowrap fiori-focus-ring ${badgeTone}`}
      >
        {!isOnline ? (
          <CloudOff className="w-3.5 h-3.5 shrink-0" />
        ) : failedItems.length > 0 ? (
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        ) : isCloudBusy || pendingItems.length > 0 ? (
          <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin" />
        ) : (
          <Cloud className="w-3.5 h-3.5 shrink-0" />
        )}

        <span className="hidden md:inline">وضعیت همگام‌سازی</span>

        {unresolvedCount > 0 ? (
          <span
            className={`px-1.5 py-0.2 rounded-sm font-mono text-[10px] font-bold tabular-nums ${
              failedItems.length > 0
                ? 'bg-[var(--fiori-negative)] text-white'
                : 'bg-[var(--fiori-critical)] text-white'
            }`}
          >
            {toPersianDigits(unresolvedCount)}
          </span>
        ) : isCloudBusy ? (
          <span className="text-[10px] hidden xl:inline font-medium">در حال سینک ابری...</span>
        ) : (
          <span className="text-[10px] hidden xl:inline font-medium">همگام</span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="وضعیت همگام‌سازی و صف تراکنش‌های معلق"
          dir="rtl"
          className="absolute left-0 top-full mt-2 w-[360px] sm:w-[430px] max-w-[calc(100vw-1.5rem)] bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-popover)] z-50 text-xs overflow-hidden"
        >
          {/* Header */}
          <div className="px-3.5 py-2.5 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Cloud className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
              <div className="min-w-0">
                <div className="font-bold text-[var(--fiori-text-primary)] truncate">
                  وضعیت همگام‌سازی (Local-First + IndexedDB)
                </div>
                <div className="text-[10px] text-[var(--fiori-text-secondary)]">
                  {isOnline
                    ? bgSyncStatus?.localFirstPriority
                      ? 'ثبت آنی محلی فعال · سینک پس‌زمینه با Supabase'
                      : 'اتصال شبکه برقرار است'
                    : 'حالت آفلاین — تغییرات در IndexedDB ذخیره می‌شوند'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
              aria-label="بستن"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* KPI Strip */}
          <div className="grid grid-cols-3 divide-x divide-x-reverse divide-[var(--fiori-border-subtle)] border-b border-[var(--fiori-border-subtle)] bg-white text-center">
            <div className="py-2 px-2">
              <div className="text-[10px] text-[var(--fiori-text-secondary)]">در انتظار (Pending)</div>
              <div className="text-sm font-bold text-[var(--fiori-critical)] tabular-nums">
                {toPersianDigits(pendingItems.length)}
              </div>
            </div>
            <div className="py-2 px-2">
              <div className="text-[10px] text-[var(--fiori-text-secondary)]">ناموفق (خطا)</div>
              <div className="text-sm font-bold text-[var(--fiori-negative)] tabular-nums">
                {toPersianDigits(failedItems.length)}
              </div>
            </div>
            <div className="py-2 px-2">
              <div className="text-[10px] text-[var(--fiori-text-secondary)]">همگام‌سازی‌شده</div>
              <div className="text-sm font-bold text-[var(--fiori-positive)] tabular-nums">
                {toPersianDigits(syncedItems.length)}
              </div>
            </div>
          </div>

          {/* Server Background Cloud Sync Status Bar */}
          {bgSyncStatus && bgSyncStatus.cloudConfigured && (
            <div className="px-3.5 py-2 bg-[#f4f8fc] border-b border-[#d9e7f3] flex items-center justify-between gap-2">
              <div className="min-w-0 text-[11px]">
                <div className="font-semibold text-[#1d2d3e] flex items-center gap-1.5">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      bgSyncStatus.status === 'SYNCING'
                        ? 'bg-[#007cc0] animate-pulse'
                        : bgSyncStatus.status === 'SCHEDULED'
                        ? 'bg-[#e9730c]'
                        : bgSyncStatus.status === 'ERROR'
                        ? 'bg-[#bb0000]'
                        : 'bg-[#107e3e]'
                    }`}
                  />
                  <span className="truncate">
                    {bgSyncStatus.status === 'SYNCING'
                      ? 'در حال سینک پس‌زمینه با Supabase...'
                      : bgSyncStatus.status === 'SCHEDULED'
                      ? `${toPersianDigits(bgSyncStatus.pendingChangesCount)} تغییر محلی در نوبت سینک ابری`
                      : bgSyncStatus.status === 'ERROR'
                      ? 'خطا در آخرین سینک پس‌زمینه ابری'
                      : 'همگام‌سازی پس‌زمینه ابری آماده و همگام'}
                  </span>
                </div>
                {bgSyncStatus.lastError && (
                  <div className="text-[10px] text-[#bb0000] truncate mt-0.5">
                    {bgSyncStatus.lastError}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={handleFlushCloudBg}
                disabled={!isOnline || flushingCloud || bgSyncStatus.status === 'SYNCING'}
                className="sap-btn-standard !px-2 !py-1 text-[10px] inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                title="اجرای فوری همگام‌سازی پس‌زمینه به Supabase"
              >
                <RefreshCw
                  className={`w-3 h-3 ${flushingCloud || bgSyncStatus.status === 'SYNCING' ? 'animate-spin' : ''}`}
                />
                <span>سینک ابری</span>
              </button>
            </div>
          )}

          {notice && (
            <div
              className={`px-3.5 py-2 text-[11px] flex items-center justify-between gap-2 border-b ${
                notice.ok
                  ? 'bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border-[var(--fiori-positive-border)]'
                  : 'bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] border-[var(--fiori-negative-border)]'
              }`}
            >
              <span className="leading-snug">{notice.text}</span>
              <button type="button" onClick={() => setNotice(null)} className="cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Filter Tabs + Sync All */}
          <div className="px-3.5 py-2 border-b border-[var(--fiori-border-subtle)] flex items-center justify-between gap-2 bg-[var(--fiori-bg-subtle)]">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setShowSyncedTab(false)}
                className={`px-2 py-1 rounded-sm text-[11px] font-semibold cursor-pointer ${
                  !showSyncedTab
                    ? 'bg-[var(--fiori-brand)] text-white'
                    : 'bg-white border border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]'
                }`}
              >
                معلق و ناموفق ({toPersianDigits(unresolvedCount)})
              </button>
              <button
                type="button"
                onClick={() => setShowSyncedTab(true)}
                className={`px-2 py-1 rounded-sm text-[11px] font-semibold cursor-pointer ${
                  showSyncedTab
                    ? 'bg-[var(--fiori-positive)] text-white'
                    : 'bg-white border border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]'
                }`}
              >
                همگام‌شده ({toPersianDigits(syncedItems.length)})
              </button>
            </div>

            {unresolvedCount > 0 && isOnline && (
              <button
                type="button"
                onClick={handleRetryAll}
                disabled={retryingAll}
                className="sap-btn-emphasized !px-2.5 !py-1 text-[10px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${retryingAll ? 'animate-spin' : ''}`} />
                <span>ارسال همه</span>
              </button>
            )}
          </div>

          {/* Transaction List */}
          <div className="max-h-72 overflow-y-auto divide-y divide-[var(--fiori-border-subtle)]">
            {displayedItems.length === 0 ? (
              <div className="px-4 py-6 text-center text-[11px] text-[var(--fiori-text-secondary)] space-y-1">
                <CheckCircle2 className="w-5 h-5 mx-auto text-[var(--fiori-positive)]" />
                <div className="font-semibold text-[var(--fiori-text-primary)]">
                  {showSyncedTab
                    ? 'هنوز سابقه همگام‌سازی‌شده‌ای در این نشست ثبت نشده است.'
                    : 'هیچ تراکنش معلق یا ناموفقی در صف آفلاین وجود ندارد.'}
                </div>
              </div>
            ) : (
              displayedItems.map(tx => {
                const isEditing = editingTxId === tx.id;
                const isFailed = tx.status === 'FAILED';
                const isSynced = tx.status === 'SYNCED';
                const isRetrying = tx.status === 'RETRYING';

                return (
                  <div key={tx.id} className="p-3 bg-white hover:bg-[#f9fbfd] space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              isSynced
                                ? 'bg-[var(--fiori-positive)]'
                                : isFailed
                                ? 'bg-[var(--fiori-negative)]'
                                : isRetrying
                                ? 'bg-[var(--fiori-brand)] animate-pulse'
                                : 'bg-[var(--fiori-critical)]'
                            }`}
                          />
                          <span className="font-semibold text-[var(--fiori-text-primary)] truncate">
                            {tx.labelFa}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-[10px] text-[var(--fiori-text-secondary)] mt-0.5 flex-wrap">
                          <span className="font-mono">{tx.method}</span>
                          {tx.serverDocumentNumber && (
                            <span className="font-mono text-[var(--fiori-positive)] font-bold">
                              سند: {tx.serverDocumentNumber}
                            </span>
                          )}
                          {tx.referenceHint && (
                            <span className="font-mono text-[var(--fiori-brand)] truncate max-w-[160px]">
                              {tx.referenceHint}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-0.5 tabular-nums">
                            <Clock className="w-2.5 h-2.5" />
                            {formatClockFa(tx.syncedAt || tx.createdAt)}
                          </span>
                        </div>
                      </div>

                      {!isSynced && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => (isEditing ? setEditingTxId(null) : startEditingTx(tx))}
                            className="p-1 rounded-sm border border-[var(--fiori-border-default)] hover:bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] cursor-pointer"
                            title="بازبینی و اصلاح تراکنش"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRetryOne(tx)}
                            disabled={!isOnline || isRetrying}
                            className="p-1 rounded-sm border border-[var(--fiori-border-default)] hover:bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] cursor-pointer disabled:opacity-40"
                            title="ارسال مجدد"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} />
                          </button>
                          <button
                            type="button"
                            onClick={() => removeOfflineTransaction(tx.id)}
                            disabled={isRetrying}
                            className="p-1 rounded-sm border border-[var(--fiori-border-default)] hover:bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] cursor-pointer disabled:opacity-40"
                            title="لغو و حذف از صف"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {tx.lastError && !isSynced && (
                      <div className="text-[10px] text-[var(--fiori-negative)] bg-[var(--fiori-negative-bg)] border border-[var(--fiori-negative-border)] px-2 py-1 rounded-sm leading-relaxed">
                        {tx.lastError}
                      </div>
                    )}

                    {/* Inline Review & Fix Form */}
                    {isEditing && (
                      <div className="p-2.5 rounded-sm bg-[#f7f9fb] border border-[#cde1f0] space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-[#1d2d3e]">
                            بازبینی و اصلاح مقادیر تراکنش
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowRawJson(v => !v)}
                            className="text-[10px] text-[#007cc0] hover:underline cursor-pointer"
                          >
                            {showRawJson ? 'نمایش فرم ساده' : 'ویرایش JSON خام'}
                          </button>
                        </div>

                        {!showRawJson ? (
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="text-[10px] text-[#555555] block mb-0.5">مقدار / تعداد:</label>
                              <input
                                type="number"
                                step="any"
                                value={editQty}
                                onChange={e => setEditQty(e.target.value)}
                                className="w-full px-2 py-1 text-xs bg-white border border-[#bfbfbf] rounded-sm"
                              />
                            </div>
                            <div>
                              <label className="text-[10px] text-[#555555] block mb-0.5">شماره مرجع:</label>
                              <input
                                type="text"
                                value={editRef}
                                onChange={e => setEditRef(e.target.value)}
                                className="w-full px-2 py-1 text-xs bg-white border border-[#bfbfbf] rounded-sm"
                              />
                            </div>
                            <div className="col-span-2">
                              <label className="text-[10px] text-[#555555] block mb-0.5">توضیحات:</label>
                              <input
                                type="text"
                                value={editNotes}
                                onChange={e => setEditNotes(e.target.value)}
                                className="w-full px-2 py-1 text-xs bg-white border border-[#bfbfbf] rounded-sm"
                              />
                            </div>
                          </div>
                        ) : (
                          <textarea
                            dir="ltr"
                            rows={5}
                            value={editRawJson}
                            onChange={e => setEditRawJson(e.target.value)}
                            className="w-full p-2 text-[11px] font-mono bg-white border border-[#bfbfbf] rounded-sm"
                          />
                        )}

                        {editError && (
                          <div className="text-[10px] text-[#bb0000] font-semibold">{editError}</div>
                        )}

                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingTxId(null)}
                            className="sap-btn-standard !px-2 !py-1 text-[10px] cursor-pointer"
                          >
                            انصراف
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveAndRetry(tx)}
                            className="sap-btn-emphasized !px-2.5 !py-1 text-[10px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Save className="w-3 h-3" />
                            <span>ذخیره و ارسال مجدد</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Footer Link to Settings Outbox Panel */}
          {onOpenOutboxSettings && (
            <div className="px-3.5 py-2 border-t border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between">
              <span className="text-[10px] text-[var(--fiori-text-secondary)]">
                ذخیره‌سازی پایدار در IndexedDB مرورگر
              </span>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onOpenOutboxSettings();
                }}
                className="text-[11px] font-semibold text-[var(--fiori-brand)] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <Settings className="w-3 h-3" />
                <span>مدیریت صف در تنظیمات</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
