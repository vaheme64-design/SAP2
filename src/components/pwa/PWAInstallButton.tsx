import React, { useState } from 'react';
import {
  Download,
  WifiOff,
  Wifi,
  CheckCircle2,
  RefreshCw,
  Trash2,
  ChevronUp,
  ChevronDown,
  AlertCircle,
  Clock,
  X,
} from 'lucide-react';
import { usePWAInstall, useOnlineStatus } from '../../hooks/usePWAInstall';
import {
  useOfflineTransactionQueue,
  retryOfflineTransaction,
  retryAllOfflineTransactions,
  removeOfflineTransaction,
  clearFailedOfflineTransactions,
  type OfflineQueuedTransaction,
} from '../../utils/offlineTransactionQueue';
import { toPersianDigits } from '../../utils/formatters';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const isOnline = useOnlineStatus();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  return (
    <>
      {!isOnline && (
        <span
          title="حالت آفلاین کارگاه فعال است — داده‌ها از حافظه محلی و سرویس‌ورکر خوانده می‌شوند"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#fff5eb] border border-[#f5d0a9] text-[#e9730c] text-[11px] font-semibold"
        >
          <WifiOff className="w-3.5 h-3.5 text-[#e9730c]" />
          <span>آفلاین (کارگاه)</span>
        </span>
      )}

      {!isInstalled && isInstallable && (
        <button
          type="button"
          onClick={install}
          className="sap-btn-standard inline-flex items-center gap-1.5 !py-1 text-xs"
          title="نصب اپلیکیشن کارگاه برای استفاده آفلاین"
        >
          <Download className="w-3.5 h-3.5 text-[#007cc0]" />
          <span className="hidden sm:inline">نصب نسخه آفلاین</span>
        </button>
      )}

      {!isInstalled && !isInstallable && isIOS && (
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="sap-btn-standard inline-flex items-center gap-1.5 !py-1 text-xs"
        >
          <Download className="w-3.5 h-3.5 text-[#007cc0]" />
          <span className="hidden sm:inline">نصب در iOS</span>
        </button>
      )}

      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#333333]/40 backdrop-blur-[1px] p-4"
          dir="rtl"
        >
          <div className="w-full max-w-sm rounded-md bg-white p-5 shadow-lg border border-[#d9d9d9] text-right space-y-3">
            <h3 className="text-sm font-bold text-[#333333]">نصب نسخه آفلاین کارگاه روی آیفون / آیپد</h3>
            <p className="text-xs text-[#666666] leading-relaxed">
              ۱. دکمه <strong>Share</strong> در نوار پایین مرورگر Safari را لمس کنید.
              <br />
              ۲. گزینه <strong>Add to Home Screen</strong> را انتخاب نمایید تا برنامه در حالت آفلاین کارگاه نصب شود.
            </p>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="sap-btn-emphasized w-full text-xs"
            >
              متوجه شدم
            </button>
          </div>
        </div>
      )}
    </>
  );
};

function formatShortTimeFa(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return toPersianDigits(`${hh}:${mm}`);
  } catch {
    return '—';
  }
}

export const OfflineIndicator: React.FC<{ pendingSyncCount?: number }> = ({
  pendingSyncCount = 0,
}) => {
  const isOnline = useOnlineStatus();
  const queue = useOfflineTransactionQueue();
  const [expanded, setExpanded] = useState(false);
  const [isRetryingAll, setIsRetryingAll] = useState(false);
  const [retryNotice, setRetryNotice] = useState<string | null>(null);

  const totalPending = queue.length + pendingSyncCount;
  const failedCount = queue.filter(item => item.status === 'FAILED').length;
  const pendingCount = queue.filter(item => item.status === 'PENDING' || item.status === 'RETRYING').length;

  if (isOnline && totalPending === 0) return null;

  const handleRetryOne = async (tx: OfflineQueuedTransaction) => {
    setRetryNotice(null);
    const res = await retryOfflineTransaction(tx.id);
    if (res.success) {
      setRetryNotice(`تراکنش «${tx.labelFa}» با موفقیت ثبت و از صف حذف شد.`);
    } else if (res.error) {
      setRetryNotice(res.error);
    }
  };

  const handleRetryAll = async () => {
    if (!isOnline || isRetryingAll || queue.length === 0) return;
    setIsRetryingAll(true);
    setRetryNotice(null);
    try {
      const result = await retryAllOfflineTransactions();
      if (result.succeeded > 0 && result.failed === 0) {
        setRetryNotice(`همه ${toPersianDigits(result.succeeded)} تراکنش صف آفلاین با موفقیت همگام‌سازی شدند.`);
      } else {
        setRetryNotice(
          `${toPersianDigits(result.succeeded)} موفق، ${toPersianDigits(result.failed)} ناموفق — موارد ناموفق برای بررسی در صف باقی ماندند.`,
        );
      }
    } finally {
      setIsRetryingAll(false);
    }
  };

  return (
    <div
      dir="rtl"
      className="fixed bottom-4 left-4 z-40 w-[min(410px,calc(100vw-2rem))] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] shadow-md text-right"
    >
      {/* Compact Header Bar */}
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded(prev => !prev)}
          className="flex items-center gap-2 min-w-0 flex-1 text-right cursor-pointer"
        >
          {!isOnline ? (
            <WifiOff className="w-4 h-4 text-[var(--fiori-critical)] shrink-0" />
          ) : failedCount > 0 ? (
            <AlertCircle className="w-4 h-4 text-[var(--fiori-negative)] shrink-0" />
          ) : (
            <Wifi className="w-4 h-4 text-[var(--fiori-positive)] shrink-0" />
          )}
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold text-[var(--fiori-text-primary)] truncate">
              {!isOnline
                ? 'حالت آفلاین کارگاه فعال است'
                : totalPending > 0
                ? 'اتصال برقرار شد — صف تراکنش‌های معوق'
                : 'آنلاین'}
            </div>
            <div className="text-[11px] text-[var(--fiori-text-secondary)] truncate tabular-nums">
              {totalPending > 0 ? (
                <>
                  {toPersianDigits(totalPending)} تراکنش در صف
                  {failedCount > 0 ? ` · ${toPersianDigits(failedCount)} خطا` : ''}
                  {pendingCount > 0 ? ` · ${toPersianDigits(pendingCount)} در انتظار ارسال` : ''}
                </>
              ) : (
                'تراکنش‌های جدید هنگام قطعی در این صف ذخیره می‌شوند'
              )}
            </div>
          </div>
          {expanded ? (
            <ChevronDown className="w-4 h-4 text-[var(--fiori-text-secondary)] shrink-0" />
          ) : (
            <ChevronUp className="w-4 h-4 text-[var(--fiori-text-secondary)] shrink-0" />
          )}
        </button>

        {isOnline && queue.length > 0 && (
          <button
            type="button"
            onClick={handleRetryAll}
            disabled={isRetryingAll}
            className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
            title="ارسال مجدد همه تراکنش‌های صف"
          >
            <RefreshCw className={`w-3 h-3 ${isRetryingAll ? 'animate-spin' : ''}`} />
            <span>ارسال همه</span>
          </button>
        )}
      </div>

      {/* Expandable Visual Queue Drawer */}
      {expanded && (
        <div className="border-t border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)]">
          {retryNotice && (
            <div className="px-3 py-1.5 text-[11px] bg-[var(--fiori-bg-surface)] border-b border-[var(--fiori-border-subtle)] text-[var(--fiori-text-primary)] flex items-center justify-between gap-2">
              <span className="truncate">{retryNotice}</span>
              <button
                type="button"
                onClick={() => setRetryNotice(null)}
                className="text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
                aria-label="بستن اعلان"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {queue.length === 0 ? (
            <div className="px-3 py-4 text-center text-[11px] text-[var(--fiori-text-secondary)]">
              <CheckCircle2 className="w-4 h-4 mx-auto mb-1 text-[var(--fiori-positive)]" />
              هیچ تراکنش معوقی در صف آفلاین وجود ندارد.
            </div>
          ) : (
            <>
              <div className="max-h-60 overflow-y-auto divide-y divide-[var(--fiori-border-subtle)]">
                {queue.map(tx => {
                  const isRetrying = tx.status === 'RETRYING';
                  const isFailed = tx.status === 'FAILED';
                  return (
                    <div
                      key={tx.id}
                      className="px-3 py-2 bg-[var(--fiori-bg-surface)] hover:bg-[var(--fiori-bg-hover)] transition-colors space-y-1"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                                isFailed
                                  ? 'bg-[var(--fiori-negative)]'
                                  : isRetrying
                                  ? 'bg-[var(--fiori-brand)] animate-pulse'
                                  : 'bg-[var(--fiori-critical)]'
                              }`}
                            />
                            <span className="text-xs font-semibold text-[var(--fiori-text-primary)] truncate">
                              {tx.labelFa}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 text-[10px] text-[var(--fiori-text-secondary)] mt-0.5 flex-wrap">
                            <span className="font-mono uppercase">{tx.method}</span>
                            {tx.referenceHint && (
                              <span className="font-mono text-[var(--fiori-brand)]">{tx.referenceHint}</span>
                            )}
                            <span className="inline-flex items-center gap-0.5 tabular-nums">
                              <Clock className="w-2.5 h-2.5" />
                              {formatShortTimeFa(tx.createdAt)}
                            </span>
                            {tx.attemptCount > 0 && (
                              <span className="tabular-nums">
                                ({toPersianDigits(tx.attemptCount)} تلاش)
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleRetryOne(tx)}
                            disabled={!isOnline || isRetrying}
                            className="sap-btn-standard !px-2 !py-1 text-[10px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                            title={isOnline ? 'ارسال مجدد این تراکنش' : 'ابتدا باید آنلاین شوید'}
                          >
                            <RefreshCw className={`w-3 h-3 ${isRetrying ? 'animate-spin' : ''}`} />
                            <span>تلاش مجدد</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => removeOfflineTransaction(tx.id)}
                            disabled={isRetrying}
                            className="p-1 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] cursor-pointer disabled:opacity-40"
                            title="حذف این مورد از صف"
                            aria-label="حذف تراکنش از صف"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {tx.lastError && (
                        <div className="text-[10px] text-[var(--fiori-negative)] bg-[var(--fiori-negative-bg)] px-2 py-1 rounded-[var(--fiori-radius-sm)] leading-relaxed">
                          {tx.lastError}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Footer Actions */}
              <div className="px-3 py-2 border-t border-[var(--fiori-border-default)] flex items-center justify-between gap-2 bg-[var(--fiori-bg-subtle)]">
                <span className="text-[10px] text-[var(--fiori-text-secondary)]">
                  {isOnline
                    ? 'کلید یکتایی (Idempotency) از ثبت تکراری جلوگیری می‌کند.'
                    : 'پس از اتصال به شبکه دکمه ارسال مجدد فعال می‌شود.'}
                </span>
                {failedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      clearFailedOfflineTransactions();
                      setRetryNotice('موارد ناموفق از صف آفلاین پاک شدند.');
                    }}
                    className="text-[11px] font-medium text-[var(--fiori-negative)] hover:underline inline-flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>پاک‌سازی خطاها ({toPersianDigits(failedCount)})</span>
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
