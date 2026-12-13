import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Cloud,
  CloudOff,
  Database,
  Edit3,
  HardDrive,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { ClearFiltersButton } from '../common/ClearFiltersButton';
import {
  useAllLocalTransactions,
  retryOfflineTransaction,
  retryAllOfflineTransactions,
  removeOfflineTransaction,
  clearFailedOfflineTransactions,
  clearSyncedLocalTransactions,
  updateOfflineTransactionPayload,
  type OfflineQueuedTransaction,
} from '../../utils/offlineTransactionQueue';
import {
  clearErpSnapshotsInIdb,
  getErpIdbCacheStats,
  type ErpIdbCacheStats,
} from '../../utils/erpIndexedDbCache';
import {
  getPrefetcherSummary,
  runSmartPrefetchCycle,
  type PrefetcherSummary,
} from '../../utils/backgroundPrefetcher';
import { useOnlineStatus } from '../../hooks/usePWAInstall';
import { toPersianDigits } from '../../utils/formatters';
import type { BackgroundCloudSyncStatus } from '../../types/dbSync';

type OutboxFilter = 'ALL' | 'PENDING' | 'FAILED' | 'SYNCED';

function formatDateTimeFa(iso?: string | number | null): string {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('fa-IR');
  } catch {
    return '—';
  }
}

export const OfflineOutboxManagerPanel: React.FC = () => {
  const isOnline = useOnlineStatus();
  const allTransactions = useAllLocalTransactions();

  const [filter, setFilter] = useState<OutboxFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [retryingAll, setRetryingAll] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Payload inspector & inline editor
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editQty, setEditQty] = useState('');
  const [editRef, setEditRef] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editJson, setEditJson] = useState('');
  const [rawMode, setRawMode] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // IndexedDB cache, Smart Prefetcher, and Server Background Cloud Sync status
  const [idbStats, setIdbStats] = useState<ErpIdbCacheStats | null>(null);
  const [prefetchInfo, setPrefetchInfo] = useState<PrefetcherSummary>(() => getPrefetcherSummary());
  const [prefetchBusy, setPrefetchBusy] = useState(false);
  const [bgSyncStatus, setBgSyncStatus] = useState<BackgroundCloudSyncStatus | null>(null);
  const [flushingCloud, setFlushingCloud] = useState(false);

  const refreshTelemetry = async () => {
    const stats = await getErpIdbCacheStats();
    setIdbStats(stats);
    setPrefetchInfo(getPrefetcherSummary());
    if (navigator.onLine) {
      try {
        const res = await fetch('/api/db/background-sync/status');
        const json = await res.json();
        if (json?.success && json.data) setBgSyncStatus(json.data);
      } catch {
        // ignore offline errors
      }
    }
  };

  useEffect(() => {
    void refreshTelemetry();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshTelemetry();
    }, 6000);
    return () => window.clearInterval(timer);
  }, [allTransactions.length]);

  const counts = useMemo(() => {
    let pending = 0;
    let failed = 0;
    let synced = 0;
    for (const tx of allTransactions) {
      if (tx.status === 'SYNCED') synced += 1;
      else if (tx.status === 'FAILED') failed += 1;
      else pending += 1;
    }
    return { total: allTransactions.length, pending, failed, synced };
  }, [allTransactions]);

  const filteredTransactions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allTransactions.filter(tx => {
      if (filter === 'PENDING' && tx.status !== 'PENDING' && tx.status !== 'RETRYING') return false;
      if (filter === 'FAILED' && tx.status !== 'FAILED') return false;
      if (filter === 'SYNCED' && tx.status !== 'SYNCED') return false;
      if (!q) return true;
      return (
        tx.labelFa.toLowerCase().includes(q) ||
        tx.url.toLowerCase().includes(q) ||
        (tx.referenceHint || '').toLowerCase().includes(q) ||
        (tx.serverDocumentNumber || '').toLowerCase().includes(q) ||
        (tx.lastError || '').toLowerCase().includes(q)
      );
    });
  }, [allTransactions, filter, searchQuery]);

  const openEditor = (tx: OfflineQueuedTransaction) => {
    setEditingId(tx.id);
    setExpandedId(tx.id);
    setEditError(null);
    setRawMode(false);
    const raw = tx.bodyText || '{}';
    setEditJson(raw);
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
      setRawMode(true);
    }
  };

  const buildEditedPayload = (): { ok: true; bodyText: string } | { ok: false; error: string } => {
    if (rawMode) {
      try {
        JSON.parse(editJson);
        return { ok: true, bodyText: editJson };
      } catch {
        return { ok: false, error: 'ساختار JSON معتبر نیست.' };
      }
    }
    try {
      const parsed = JSON.parse(editJson || '{}');
      if (Array.isArray(parsed.lines) && parsed.lines[0]) {
        if (editQty.trim() !== '') {
          const n = Number(editQty);
          if (!Number.isFinite(n) || n === 0) return { ok: false, error: 'مقدار باید عدد غیرصفر باشد.' };
          parsed.lines[0].quantity = n;
        }
        if (editNotes.trim()) parsed.lines[0].notes = editNotes.trim();
      } else if (editQty.trim() !== '') {
        const n = Number(editQty);
        if (!Number.isFinite(n) || n === 0) return { ok: false, error: 'مقدار باید عدد غیرصفر باشد.' };
        parsed.quantity = n;
      }
      if (editRef.trim()) parsed.referenceNumber = editRef.trim();
      if (editNotes.trim()) {
        parsed.auditNote = editNotes.trim();
        parsed.notes = editNotes.trim();
      }
      return { ok: true, bodyText: JSON.stringify(parsed, null, 2) };
    } catch {
      return { ok: false, error: 'خطا در پردازش فیلدهای تراکنش.' };
    }
  };

  const handleSaveEdit = async (tx: OfflineQueuedTransaction, andRetry: boolean) => {
    setEditError(null);
    const built = buildEditedPayload();
    if (!built.ok) {
      setEditError(built.error);
      return;
    }
    const upd = updateOfflineTransactionPayload(tx.id, built.bodyText);
    if (!upd.success) {
      setEditError(upd.error || 'خطا در ذخیره اصلاحات');
      return;
    }
    setEditingId(null);
    if (andRetry) {
      await handleRetryOne(tx);
    } else {
      setFeedback({ ok: true, text: `اصلاحات تراکنش «${tx.labelFa}» در IndexedDB ذخیره شد.` });
    }
  };

  const handleRetryOne = async (tx: OfflineQueuedTransaction) => {
    setRetryingId(tx.id);
    setFeedback(null);
    try {
      const res = await retryOfflineTransaction(tx.id);
      setFeedback({
        ok: res.success,
        text: res.success
          ? `تراکنش «${tx.labelFa}» با موفقیت ثبت و همگام‌سازی شد.${res.documentNumber ? ` (شماره سند: ${res.documentNumber})` : ''}`
          : res.error || 'ارسال مجدد ناموفق بود.',
      });
    } finally {
      setRetryingId(null);
    }
  };

  const handleRetryAll = async () => {
    if (!isOnline || retryingAll) return;
    setRetryingAll(true);
    setFeedback(null);
    try {
      const res = await retryAllOfflineTransactions();
      setFeedback({
        ok: res.failed === 0,
        text:
          res.failed === 0
            ? `همه ${toPersianDigits(res.succeeded)} تراکنش صف آفلاین با موفقیت همگام‌سازی شدند.`
            : `${toPersianDigits(res.succeeded)} تراکنش موفق و ${toPersianDigits(res.failed)} تراکنش ناموفق — موارد ناموفق را می‌توانید در زیر اصلاح و مجدد ارسال کنید.`,
      });
    } finally {
      setRetryingAll(false);
    }
  };

  const handleFlushCloud = async () => {
    if (!isOnline || flushingCloud) return;
    setFlushingCloud(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/db/background-sync/flush', { method: 'POST' });
      const json = await res.json().catch(() => ({}));
      if (json?.data) setBgSyncStatus(json.data);
      setFeedback({
        ok: Boolean(res.ok && json?.success),
        text: json?.message || json?.error || 'همگام‌سازی پس‌زمینه ابری آغاز شد.',
      });
    } catch {
      setFeedback({ ok: false, text: 'ارتباط با سرور برای همگام‌سازی پس‌زمینه برقرار نشد.' });
    } finally {
      setFlushingCloud(false);
    }
  };

  const handleRunPrefetch = async () => {
    if (!isOnline || prefetchBusy) return;
    setPrefetchBusy(true);
    try {
      const count = await runSmartPrefetchCycle(true);
      await refreshTelemetry();
      setFeedback({
        ok: true,
        text:
          count > 0
            ? `${toPersianDigits(count)} ماژول پرکاربرد در پس‌زمینه دریافت و در IndexedDB به‌روزرسانی شد.`
            : 'تمام ماژول‌های پرکاربرد هم‌اکنون در کش IndexedDB به‌روز هستند.',
      });
    } finally {
      setPrefetchBusy(false);
    }
  };

  const handleClearIdbCache = async () => {
    await clearErpSnapshotsInIdb();
    await refreshTelemetry();
    setFeedback({
      ok: true,
      text: 'اسنپ‌شات‌ها و کش پیش‌بارگذاری IndexedDB با موفقیت پاک‌سازی شدند (تراکنش‌های معلق صف آفلاین حفظ شدند).',
    });
  };

  return (
    <div className="space-y-4">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="sap-card p-3.5 border-r-4 border-r-[#e9730c]">
          <div className="flex items-center justify-between text-xs text-[#666666]">
            <span>در انتظار همگام‌سازی (Pending)</span>
            <Clock className="w-4 h-4 text-[#e9730c]" />
          </div>
          <div className="text-2xl font-bold text-[#333333] mt-1 tabular-nums">
            {toPersianDigits(counts.pending)}
          </div>
          <div className="text-[11px] text-[#666666] mt-0.5">
            {isOnline ? 'آماده ارسال خودکار یا دستی' : 'ذخیره‌شده در IndexedDB تا اتصال شبکه'}
          </div>
        </div>

        <div className="sap-card p-3.5 border-r-4 border-r-[#bb0000]">
          <div className="flex items-center justify-between text-xs text-[#666666]">
            <span>ناموفق (نیازمند بازبینی و اصلاح)</span>
            <AlertCircle className="w-4 h-4 text-[#bb0000]" />
          </div>
          <div className="text-2xl font-bold text-[#bb0000] mt-1 tabular-nums">
            {toPersianDigits(counts.failed)}
          </div>
          <div className="text-[11px] text-[#666666] mt-0.5">
            قابل ویرایش، ارسال مجدد یا لغو از جدول زیر
          </div>
        </div>

        <div className="sap-card p-3.5 border-r-4 border-r-[#107e3e]">
          <div className="flex items-center justify-between text-xs text-[#666666]">
            <span>همگام‌سازی‌شده (Synced)</span>
            <CheckCircle2 className="w-4 h-4 text-[#107e3e]" />
          </div>
          <div className="text-2xl font-bold text-[#107e3e] mt-1 tabular-nums">
            {toPersianDigits(counts.synced)}
          </div>
          <div className="text-[11px] text-[#666666] mt-0.5">
            تأییدشده توسط سرور با کلید یکتایی Idempotency
          </div>
        </div>

        <div className="sap-card p-3.5 border-r-4 border-r-[#007cc0]">
          <div className="flex items-center justify-between text-xs text-[#666666]">
            <span>کش IndexedDB و پیش‌بارگذاری هوشمند</span>
            <HardDrive className="w-4 h-4 text-[#007cc0]" />
          </div>
          <div className="text-2xl font-bold text-[#007cc0] mt-1 tabular-nums">
            {toPersianDigits(idbStats?.totalSnapshotRecords ?? 0)}{' '}
            <span className="text-xs font-normal text-[#666666]">رکورد</span>
          </div>
          <div className="text-[11px] text-[#666666] mt-0.5 tabular-nums">
            {toPersianDigits(idbStats?.prefetchedEndpoints ?? 0)} مسیر ماژول پیش‌بارگذاری‌شده
          </div>
        </div>
      </div>

      {/* Server Local-First Background Cloud Sync + Smart Prefetcher Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
        {/* Local-First Background Cloud Sync Card */}
        <div className="sap-card p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {isOnline ? (
                <Cloud className="w-4 h-4 text-[#007cc0]" />
              ) : (
                <CloudOff className="w-4 h-4 text-[#e9730c]" />
              )}
              <h3 className="text-xs font-bold text-[#333333]">
                وضعیت همگام‌سازی پس‌زمینه محلی ← Supabase (Local-First)
              </h3>
            </div>
            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded-sm border ${
                bgSyncStatus?.status === 'SYNCING'
                  ? 'bg-[#e5f3fa] text-[#007cc0] border-[#b3ddf2]'
                  : bgSyncStatus?.status === 'ERROR'
                  ? 'bg-[#ffecec] text-[#bb0000] border-[#f5b7b1]'
                  : bgSyncStatus?.status === 'SCHEDULED'
                  ? 'bg-[#fff4e5] text-[#b45309] border-[#f5cba7]'
                  : 'bg-[#ebf7ef] text-[#107e3e] border-[#a9dfbf]'
              }`}
            >
              {bgSyncStatus?.status === 'SYNCING'
                ? 'در حال ارسال به Supabase...'
                : bgSyncStatus?.status === 'SCHEDULED'
                ? `در صف (${toPersianDigits(bgSyncStatus.pendingChangesCount)} تغییر)`
                : bgSyncStatus?.status === 'ERROR'
                ? 'خطای موقت (تلاش مجدد خودکار)'
                : bgSyncStatus?.cloudConfigured
                ? 'همگام و آماده'
                : 'لینک ابری تنظیم‌نشده'}
            </span>
          </div>
          <p className="text-[11px] text-[#666666] leading-relaxed">
            در حالت اولویت محلی، ثبت اسناد (POST/PUT/DELETE) بدون هیچ‌گونه تأخیر اینترنتی در پایگاه داده محلی ثبت می‌شود و سپس در پس‌زمینه با Supabase همگام‌سازی می‌گردد.
          </p>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px]">
            <span className="text-[#555555]">
              آخرین سینک موفق: <strong>{formatDateTimeFa(bgSyncStatus?.lastSyncedAt)}</strong>
            </span>
            <button
              type="button"
              onClick={handleFlushCloud}
              disabled={!isOnline || flushingCloud || !bgSyncStatus?.cloudConfigured}
              className="sap-btn-standard text-[11px] px-3 py-1 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${flushingCloud ? 'animate-spin' : ''}`} />
              <span>همگام‌سازی فوری به Supabase</span>
            </button>
          </div>
          {bgSyncStatus?.lastError && (
            <div className="text-[11px] text-[#bb0000] bg-[#ffecec] border border-[#f5b7b1] rounded-sm px-2.5 py-1.5">
              {bgSyncStatus.lastError}
            </div>
          )}
        </div>

        {/* Smart Background Prefetcher & IndexedDB Cache Card */}
        <div className="sap-card p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#007cc0]" />
              <h3 className="text-xs font-bold text-[#333333]">
                پیش‌بارگذاری هوشمند (Background Prefetcher) و کش IndexedDB
              </h3>
            </div>
            <span className="text-[10px] font-semibold text-[#007cc0] bg-[#e5f3fa] border border-[#b3ddf2] px-2 py-0.5 rounded-sm">
              فعال در زمان بیکاری مرورگر
            </span>
          </div>
          <div className="text-[11px] text-[#555555] space-y-1">
            <div>ماژول‌های پرکاربرد پیش‌بینی‌شده برای پیش‌بارگذاری:</div>
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {prefetchInfo.topPredictedModules.map(mod => (
                <span
                  key={mod.tab}
                  className="px-2 py-0.5 rounded-sm bg-[#f4f8fc] border border-[#cde1f0] text-[#1d2d3e] text-[10px] font-semibold"
                >
                  {mod.labelFa}
                  {mod.visits > 0 ? ` (${toPersianDigits(mod.visits)} بازدید)` : ''}
                </span>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[10px] text-[#666666]">
              آخرین بروزرسانی اسنپ‌شات: {formatDateTimeFa(idbStats?.lastSnapshotUpdatedAt)}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleRunPrefetch}
                disabled={!isOnline || prefetchBusy}
                className="sap-btn-standard text-[11px] px-2.5 py-1 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${prefetchBusy ? 'animate-spin' : ''}`} />
                <span>پیش‌بارگذاری اکنون</span>
              </button>
              <button
                type="button"
                onClick={handleClearIdbCache}
                className="sap-btn-standard text-[11px] px-2.5 py-1 text-[#bb0000] hover:bg-[#ffecec] inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>پاک‌سازی کش</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={`text-xs px-3.5 py-2.5 rounded-sm border flex items-center justify-between gap-2 ${
            feedback.ok
              ? 'bg-[#ebf7ef] border-[#a9dfbf] text-[#107e3e]'
              : 'bg-[#ffecec] border-[#f5b7b1] text-[#bb0000]'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span className="font-semibold">{feedback.text}</span>
          </div>
          <button type="button" onClick={() => setFeedback(null)} className="cursor-pointer">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Offline Outbox Management Table Card */}
      <div className="sap-card overflow-hidden">
        <div className="p-4 border-b border-[#e5e5e5] bg-[#f7f9fb] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-[#007cc0]" />
            <div>
              <h3 className="text-sm font-bold text-[#333333]">
                پنل مدیریت صف تراکنش‌های معلق (Offline Outbox — IndexedDB)
              </h3>
              <p className="text-[11px] text-[#666666]">
                تمامی تراکنش‌های ثبت‌شده قبل از ارسال به سرور ابتدا در IndexedDB ذخیره می‌شوند؛ در صورت قطعی شبکه یا خطا، می‌توانید اینجا آن‌ها را بازبینی، اصلاح، ارسال مجدد یا لغو کنید.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRetryAll}
              disabled={!isOnline || retryingAll || counts.pending + counts.failed === 0}
              className="sap-btn-emphasized text-xs px-3.5 py-1.5 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${retryingAll ? 'animate-spin' : ''}`} />
              <span>ارسال همه معلق‌ها ({toPersianDigits(counts.pending + counts.failed)})</span>
            </button>
            {counts.failed > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearFailedOfflineTransactions();
                  setFeedback({ ok: true, text: 'تراکنش‌های ناموفق از صف حذف شدند.' });
                }}
                className="sap-btn-standard text-xs px-3 py-1.5 text-[#bb0000] cursor-pointer"
              >
                حذف ناموفق‌ها ({toPersianDigits(counts.failed)})
              </button>
            )}
            {counts.synced > 0 && (
              <button
                type="button"
                onClick={() => {
                  clearSyncedLocalTransactions();
                  setFeedback({ ok: true, text: 'تاریخچه تراکنش‌های همگام‌سازی‌شده پاک شد.' });
                }}
                className="sap-btn-standard text-xs px-3 py-1.5 cursor-pointer"
              >
                پاک‌سازی همگام‌شده‌ها
              </button>
            )}
          </div>
        </div>

        {/* Filters & Search Bar */}
        <div className="px-4 py-2.5 border-b border-[#e5e5e5] bg-white flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'ALL', label: `همه (${toPersianDigits(counts.total)})` },
                { id: 'PENDING', label: `در انتظار (${toPersianDigits(counts.pending)})` },
                { id: 'FAILED', label: `ناموفق (${toPersianDigits(counts.failed)})` },
                { id: 'SYNCED', label: `همگام‌سازی‌شده (${toPersianDigits(counts.synced)})` },
              ] as const
            ).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-2.5 py-1 rounded-sm text-xs font-semibold cursor-pointer border transition-colors ${
                  filter === tab.id
                    ? 'bg-[#007cc0] text-white border-[#007cc0]'
                    : 'bg-[#f7f7f7] text-[#555555] border-[#d9d9d9] hover:bg-[#e5f3fa]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-64">
              <Search className="w-3.5 h-3.5 text-[#888888] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="جستجو در عنوان، مرجع یا پیام خطا..."
                className="w-full pr-8 pl-2.5 py-1.5 text-xs bg-[#f9f9f9] border border-[#cccccc] rounded-sm focus:outline-none focus:border-[#007cc0]"
              />
            </div>
            <ClearFiltersButton
              size="xs"
              visible={Boolean(searchQuery.trim()) || filter !== 'ALL'}
              onClick={() => {
                setSearchQuery('');
                setFilter('ALL');
              }}
            />
          </div>
        </div>

        {/* Transactions List */}
        {filteredTransactions.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#666666] space-y-1.5">
            <CheckCircle2 className="w-6 h-6 mx-auto text-[#107e3e]" />
            <div className="font-bold text-[#333333]">هیچ تراکنشی در این فیلتر یافت نشد</div>
            <div>
              هنگام ثبت اسناد انبار یا تولید، تراکنش ابتدا در IndexedDB ذخیره می‌شود و وضعیت آن در همین پنل نمایش داده خواهد شد.
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[#e8e8e8]">
            {filteredTransactions.map(tx => {
              const isExpanded = expandedId === tx.id;
              const isEditing = editingId === tx.id;
              const isSynced = tx.status === 'SYNCED';
              const isFailed = tx.status === 'FAILED';
              const isRetrying = tx.status === 'RETRYING' || retryingId === tx.id;

              return (
                <div key={tx.id} className="p-3.5 bg-white hover:bg-[#fafcfe] space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-sm border ${
                            isSynced
                              ? 'bg-[#ebf7ef] text-[#107e3e] border-[#a9dfbf]'
                              : isFailed
                              ? 'bg-[#ffecec] text-[#bb0000] border-[#f5b7b1]'
                              : isRetrying
                              ? 'bg-[#e5f3fa] text-[#007cc0] border-[#b3ddf2]'
                              : 'bg-[#fff4e5] text-[#b45309] border-[#f5cba7]'
                          }`}
                        >
                          {isSynced
                            ? 'همگام‌سازی‌شده'
                            : isFailed
                            ? 'ناموفق'
                            : isRetrying
                            ? 'در حال ارسال...'
                            : 'در انتظار همگام‌سازی'}
                        </span>
                        <span className="text-xs font-bold text-[#333333]">{tx.labelFa}</span>
                        {tx.referenceHint && (
                          <span className="text-[11px] font-mono text-[#007cc0] bg-[#f4f8fc] px-1.5 py-0.5 rounded-sm border border-[#d9e7f3]">
                            {tx.referenceHint}
                          </span>
                        )}
                        {tx.serverDocumentNumber && (
                          <span className="text-[11px] font-mono text-[#107e3e] font-bold">
                            شماره سند: {tx.serverDocumentNumber}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#666666]">
                        <span className="font-mono text-[10px]" dir="ltr">
                          {tx.method} {tx.url}
                        </span>
                        <span>ثبت محلی: {formatDateTimeFa(tx.createdAt)}</span>
                        {tx.syncedAt && <span>تأیید سرور: {formatDateTimeFa(tx.syncedAt)}</span>}
                        {tx.attemptCount > 0 && (
                          <span className="tabular-nums">
                            تعداد تلاش: {toPersianDigits(tx.attemptCount)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : tx.id)}
                        className="sap-btn-standard text-[11px] px-2.5 py-1 cursor-pointer"
                      >
                        {isExpanded ? 'بستن جزئیات' : 'مشاهده جزئیات'}
                      </button>

                      {!isSynced && (
                        <>
                          <button
                            type="button"
                            onClick={() => (isEditing ? setEditingId(null) : openEditor(tx))}
                            className="sap-btn-standard text-[11px] px-2.5 py-1 text-[#007cc0] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            <span>بازبینی و اصلاح</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRetryOne(tx)}
                            disabled={!isOnline || isRetrying}
                            className="sap-btn-emphasized text-[11px] px-2.5 py-1 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${isRetrying ? 'animate-spin' : ''}`} />
                            <span>ارسال مجدد</span>
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          removeOfflineTransaction(tx.id);
                          setFeedback({ ok: true, text: `تراکنش «${tx.labelFa}» از صف حذف/لغو شد.` });
                        }}
                        disabled={isRetrying}
                        className="sap-btn-standard text-[11px] px-2 py-1 text-[#bb0000] hover:bg-[#ffecec] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        title={isSynced ? 'حذف از تاریخچه' : 'لغو این تراکنش از صف آفلاین'}
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>{isSynced ? 'حذف' : 'لغو'}</span>
                      </button>
                    </div>
                  </div>

                  {tx.lastError && !isSynced && (
                    <div className="text-[11px] text-[#bb0000] bg-[#ffecec] border border-[#f5b7b1] rounded-sm px-3 py-1.5">
                      <strong>علت خطا:</strong> {tx.lastError}
                    </div>
                  )}

                  {isExpanded && !isEditing && (
                    <div className="bg-[#f7f9fb] border border-[#d9e2ec] rounded-sm p-3 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] text-[#666666]">
                        <span className="font-mono" dir="ltr">
                          Idempotency-Key: {tx.idempotencyKey}
                        </span>
                        <span>محتوای ذخیره‌شده در IndexedDB</span>
                      </div>
                      <pre
                        dir="ltr"
                        className="text-[11px] font-mono bg-white border border-[#e0e0e0] rounded-sm p-2.5 max-h-48 overflow-auto text-[#333333]"
                      >
                        {(() => {
                          try {
                            return tx.bodyText ? JSON.stringify(JSON.parse(tx.bodyText), null, 2) : '(بدون بدنه)';
                          } catch {
                            return tx.bodyText || '(بدون بدنه)';
                          }
                        })()}
                      </pre>
                    </div>
                  )}

                  {isEditing && (
                    <div className="bg-[#f4f8fc] border border-[#b3ddf2] rounded-sm p-3.5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[#1d2d3e]">
                          اصلاح اطلاعات تراکنش پیش از ارسال مجدد
                        </span>
                        <button
                          type="button"
                          onClick={() => setRawMode(v => !v)}
                          className="text-[11px] font-semibold text-[#007cc0] hover:underline cursor-pointer"
                        >
                          {rawMode ? 'بازگشت به فرم ساده' : 'ویرایش پیشرفته JSON'}
                        </button>
                      </div>

                      {!rawMode ? (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <div>
                            <label className="text-[11px] font-semibold text-[#555555] block mb-1">
                              مقدار / تعداد:
                            </label>
                            <input
                              type="number"
                              step="any"
                              value={editQty}
                              onChange={e => setEditQty(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#bfbfbf] rounded-sm"
                            />
                          </div>
                          <div>
                            <label className="text-[11px] font-semibold text-[#555555] block mb-1">
                              شماره مرجع / سند:
                            </label>
                            <input
                              type="text"
                              value={editRef}
                              onChange={e => setEditRef(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#bfbfbf] rounded-sm"
                            />
                          </div>
                          <div>
                            <label className="text-[11px] font-semibold text-[#555555] block mb-1">
                              توضیحات:
                            </label>
                            <input
                              type="text"
                              value={editNotes}
                              onChange={e => setEditNotes(e.target.value)}
                              className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#bfbfbf] rounded-sm"
                            />
                          </div>
                        </div>
                      ) : (
                        <textarea
                          dir="ltr"
                          rows={7}
                          value={editJson}
                          onChange={e => setEditJson(e.target.value)}
                          className="w-full p-2.5 text-xs font-mono bg-white border border-[#bfbfbf] rounded-sm"
                        />
                      )}

                      {editError && (
                        <div className="text-xs text-[#bb0000] font-semibold">{editError}</div>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="sap-btn-standard text-xs px-3 py-1 cursor-pointer"
                        >
                          انصراف
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(tx, false)}
                          className="sap-btn-standard text-xs px-3 py-1 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Save className="w-3.5 h-3.5" />
                          <span>ذخیره در صف</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(tx, true)}
                          disabled={!isOnline}
                          className="sap-btn-emphasized text-xs px-3.5 py-1 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>ذخیره و ارسال مجدد</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
