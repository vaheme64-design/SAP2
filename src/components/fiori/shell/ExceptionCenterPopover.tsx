import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowUpLeft,
  Bell,
  Check,
  CheckCheck,
  Database,
  Info,
  RefreshCw,
  ShieldAlert,
  Wrench,
  X,
} from 'lucide-react';
import { CloudSyncCheckResult } from '../../../types/dbSync';
import { RouteNavigateParams } from '../../../context/RouterContext';
import { toPersianDigits } from '../../../utils/formatters';
import { Code } from '../../ui/BasePrimitives';
import { useFocusTrap } from '../../../hooks/useFocusTrap';

export type ExceptionSeverity = 'CRITICAL' | 'WARNING' | 'INFO';
export type ExceptionCategory = 'SHORTAGE' | 'STOPPAGE' | 'QUALITY' | 'DELAY' | 'CAPACITY';

export interface ActiveExceptionItem {
  id: string;
  category: ExceptionCategory;
  severity: ExceptionSeverity;
  title: string;
  summary: string;
  objectCode: string;
  actionLabel: string;
  routeParams: RouteNavigateParams;
  detectedAt?: string;
}

const READ_STORAGE_KEY = 'kpims_exception_center_read_v1';

function loadReadIds(): Set<string> {
  try {
    const raw = localStorage.getItem(READ_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return new Set(parsed.map(String));
  } catch {
    // ignore storage errors
  }
  return new Set();
}

function saveReadIds(ids: Set<string>): void {
  try {
    localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(Array.from(ids).slice(-200)));
  } catch {
    // ignore storage errors
  }
}

export interface ExceptionCenterPopoverProps {
  isOpen: boolean;
  onClose: () => void;
  reorderAlertsCount?: number;
  cloudSyncCheck?: CloudSyncCheckResult | null;
  autoCheckCloudUpdates?: boolean;
  cloudSyncBusy?: 'CHECK' | 'PUSH' | 'PULL' | null;
  onToggleAutoCloudCheck?: (enabled: boolean) => Promise<void>;
  onCheckCloudUpdates?: (force?: boolean) => Promise<void>;
  onCloudPull?: () => Promise<void>;
  onCloudPush?: () => Promise<void>;
  onNavigateRoute: (params: RouteNavigateParams) => void;
  onUnreadCountChange?: (count: number) => void;
}

export const ExceptionCenterPopover: React.FC<ExceptionCenterPopoverProps> = ({
  isOpen,
  onClose,
  reorderAlertsCount = 0,
  cloudSyncCheck,
  autoCheckCloudUpdates = false,
  cloudSyncBusy = null,
  onToggleAutoCloudCheck,
  onCheckCloudUpdates,
  onCloudPull,
  onCloudPush,
  onNavigateRoute,
  onUnreadCountChange,
}) => {
  const [items, setItems] = useState<ActiveExceptionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [severityFilter, setSeverityFilter] = useState<'ALL' | ExceptionSeverity>('ALL');
  const [readIds, setReadIds] = useState<Set<string>>(() => loadReadIds());
  const dialogRef = useRef<HTMLDivElement>(null);

  useFocusTrap(dialogRef, isOpen, onClose);

  const fetchExceptions = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/planning-control/exceptions');
      const json = await res.json().catch(() => null);
      if (json?.success && Array.isArray(json.data?.items)) {
        setItems(json.data.items);
      }
    } catch {
      // keep existing items when offline
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchExceptions();
    const timer = window.setInterval(() => {
      if (!document.hidden && navigator.onLine) {
        void fetchExceptions();
      }
    }, 45_000);
    return () => window.clearInterval(timer);
  }, [fetchExceptions]);

  useEffect(() => {
    if (isOpen) {
      void fetchExceptions();
    }
  }, [isOpen, fetchExceptions]);

  // Merge live backend exceptions with immediate reorder alert fallback if backend hasn't populated shortages
  const activeExceptions = useMemo<ActiveExceptionItem[]>(() => {
    const list = [...items];
    const hasShortage = list.some(it => it.category === 'SHORTAGE');
    if (!hasShortage && reorderAlertsCount > 0) {
      list.unshift({
        id: `local-rop-${reorderAlertsCount}`,
        category: 'SHORTAGE',
        severity: 'CRITICAL',
        title: `کسری موجودی زیر نقطه سفارش (${toPersianDigits(reorderAlertsCount)} قلم)`,
        summary: 'برخی اقلام به زیر حداقل موجودی رسیده‌اند و نیازمند صدور سفارش خرید یا ساخت هستند.',
        objectCode: `ROP-${reorderAlertsCount}`,
        actionLabel: 'بررسی کسری‌ها',
        routeParams: { tab: 'inventory', inventorySubTab: 'ALERTS', docQuery: null },
      });
    }
    return list;
  }, [items, reorderAlertsCount]);

  const unreadCount = useMemo(() => {
    const unreadExceptions = activeExceptions.filter(item => !readIds.has(item.id)).length;
    const syncAlert =
      cloudSyncCheck?.state === 'REMOTE_AHEAD' || cloudSyncCheck?.state === 'DIVERGED' ? 1 : 0;
    return unreadExceptions + syncAlert;
  }, [activeExceptions, readIds, cloudSyncCheck?.state]);

  useEffect(() => {
    onUnreadCountChange?.(unreadCount);
  }, [unreadCount, onUnreadCountChange]);

  const filteredItems = useMemo(() => {
    if (severityFilter === 'ALL') return activeExceptions;
    return activeExceptions.filter(item => item.severity === severityFilter);
  }, [activeExceptions, severityFilter]);

  const markAsRead = (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setReadIds(prev => {
      const next = new Set(prev);
      next.add(id);
      saveReadIds(next);
      return next;
    });
  };

  const markAllRead = () => {
    setReadIds(prev => {
      const next = new Set(prev);
      activeExceptions.forEach(item => next.add(item.id));
      saveReadIds(next);
      return next;
    });
  };

  if (!isOpen) return null;

  const getCategoryIcon = (cat: ExceptionCategory, sev: ExceptionSeverity) => {
    if (cat === 'STOPPAGE') return Wrench;
    if (cat === 'QUALITY') return ShieldAlert;
    if (sev === 'CRITICAL') return AlertOctagon;
    if (sev === 'WARNING') return AlertTriangle;
    return Info;
  };

  const getSeverityBadge = (sev: ExceptionSeverity) => {
    if (sev === 'CRITICAL') {
      return {
        label: 'بحرانی',
        cls: 'bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] border-[var(--fiori-negative-border)]',
      };
    }
    if (sev === 'WARNING') {
      return {
        label: 'هشدار',
        cls: 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border-[var(--fiori-critical-border)]',
      };
    }
    return {
      label: 'اطلاع',
      cls: 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border-[var(--fiori-brand-border)]',
    };
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-label="مرکز استثناها و اعلان‌های زنده کارخانه"
      dir="rtl"
      className="absolute left-0 top-full mt-2 w-[340px] sm:w-[410px] max-w-[calc(100vw-1.5rem)] bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-popover)] z-50 text-xs overflow-hidden"
    >
      {/* Header */}
      <div className="px-3.5 py-2.5 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Bell className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold text-[var(--fiori-text-primary)] truncate">
              مرکز استثناهای فعال کارخانه
            </div>
            <div className="text-[10px] text-[var(--fiori-text-secondary)] tabular-nums">
              {toPersianDigits(activeExceptions.length)} مورد فعال · {toPersianDigits(unreadCount)} خوانده‌نشده
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void fetchExceptions()}
            disabled={loading}
            title="بروزرسانی فهرست استثناها"
            className="p-1 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {activeExceptions.length > 0 && (
            <button
              type="button"
              onClick={markAllRead}
              title="علامت‌گذاری همه به عنوان خوانده‌شده"
              className="p-1 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-positive)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="بستن مرکز استثناها"
            className="p-1 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Severity Filter Bar */}
      <div className="px-3 py-1.5 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-surface)] flex items-center gap-1.5 overflow-x-auto">
        {(
          [
            { id: 'ALL', label: `همه (${toPersianDigits(activeExceptions.length)})` },
            {
              id: 'CRITICAL',
              label: `بحرانی (${toPersianDigits(activeExceptions.filter(i => i.severity === 'CRITICAL').length)})`,
            },
            {
              id: 'WARNING',
              label: `هشدار (${toPersianDigits(activeExceptions.filter(i => i.severity === 'WARNING').length)})`,
            },
          ] as const
        ).map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSeverityFilter(tab.id)}
            className={`px-2 py-0.5 rounded-[var(--fiori-radius-sm)] text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              severityFilter === tab.id
                ? 'bg-[var(--fiori-brand)] text-white'
                : 'text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-hover)]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Active Cloud Sync Alert (only when action is needed) */}
      {(cloudSyncCheck?.state === 'REMOTE_AHEAD' || cloudSyncCheck?.state === 'DIVERGED') && (
        <div className="p-2.5 bg-[var(--fiori-critical-bg)] border-b border-[var(--fiori-critical-border)] space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--fiori-critical)] flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 shrink-0" />
              <span>
                {cloudSyncCheck.state === 'REMOTE_AHEAD'
                  ? 'بروزرسانی جدید در پایگاه داده ابری موجود است'
                  : 'تغییر همزمان محلی و ابری نیازمند هماهنگی'}
              </span>
            </span>
          </div>
          {cloudSyncCheck.messageFa && (
            <div className="text-[11px] text-[var(--fiori-text-primary)] leading-snug">
              {cloudSyncCheck.messageFa}
            </div>
          )}
          <div className="flex items-center gap-1.5">
            {onCloudPull && (
              <button
                type="button"
                disabled={Boolean(cloudSyncBusy)}
                onClick={async () => {
                  await onCloudPull();
                  onClose();
                }}
                className="px-2 py-1 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)] text-white text-[10px] font-semibold cursor-pointer disabled:opacity-50"
              >
                دریافت (Pull)
              </button>
            )}
            {onCloudPush && (
              <button
                type="button"
                disabled={Boolean(cloudSyncBusy)}
                onClick={async () => {
                  await onCloudPush();
                  onClose();
                }}
                className="px-2 py-1 rounded-[var(--fiori-radius-sm)] bg-white border border-[var(--fiori-brand)] text-[var(--fiori-brand)] text-[10px] font-semibold cursor-pointer disabled:opacity-50"
              >
                ارسال (Push)
              </button>
            )}
          </div>
        </div>
      )}

      {/* Active Exceptions List */}
      <div className="max-h-80 overflow-y-auto divide-y divide-[var(--fiori-border-subtle)]">
        {filteredItems.length === 0 ? (
          <div className="px-4 py-8 text-center space-y-1.5">
            <Check className="w-6 h-6 mx-auto text-[var(--fiori-positive)]" />
            <div className="font-semibold text-[var(--fiori-text-primary)]">
              هیچ استثنای فعالی وجود ندارد
            </div>
            <p className="text-[11px] text-[var(--fiori-text-secondary)]">
              وضعیت موجودی، توقف دستگاه‌ها، کنترل کیفیت و موعد سفارشات پایدار است.
            </p>
          </div>
        ) : (
          filteredItems.map(item => {
            const isRead = readIds.has(item.id);
            const Icon = getCategoryIcon(item.category, item.severity);
            const sevBadge = getSeverityBadge(item.severity);

            return (
              <div
                key={item.id}
                className={`p-3 transition-colors space-y-2 ${
                  isRead ? 'bg-[var(--fiori-bg-surface)] opacity-75' : 'bg-[var(--fiori-brand-bg)]/25'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0">
                    <div
                      className={`w-6 h-6 rounded-[var(--fiori-radius-sm)] border flex items-center justify-center shrink-0 mt-0.5 ${sevBadge.cls}`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-semibold text-[var(--fiori-text-primary)] leading-snug">
                          {item.title}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed">
                        {item.summary}
                      </p>
                    </div>
                  </div>
                  <span
                    className={`px-1.5 py-0.5 rounded-[var(--fiori-radius-sm)] border text-[10px] font-semibold whitespace-nowrap shrink-0 ${sevBadge.cls}`}
                  >
                    {sevBadge.label}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <Code>{item.objectCode}</Code>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!isRead && (
                      <button
                        type="button"
                        onClick={e => markAsRead(item.id, e)}
                        title="خوانده شد"
                        className="px-1.5 py-1 rounded-[var(--fiori-radius-sm)] text-[10px] text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer whitespace-nowrap"
                      >
                        خوانده شد
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        markAsRead(item.id);
                        onNavigateRoute(item.routeParams);
                        onClose();
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-hover)] text-white text-[10px] font-semibold cursor-pointer whitespace-nowrap"
                    >
                      <span>{item.actionLabel}</span>
                      <ArrowUpLeft className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer Sync Controls */}
      <div className="px-3.5 py-2 border-t border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between gap-2 text-[10px]">
        {onToggleAutoCloudCheck ? (
          <label className="inline-flex items-center gap-1.5 text-[var(--fiori-text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoCheckCloudUpdates}
              onChange={e => onToggleAutoCloudCheck(e.target.checked)}
              className="w-3 h-3 accent-[var(--fiori-brand)] cursor-pointer"
            />
            <span>بررسی خودکار آنلاین</span>
          </label>
        ) : (
          <span className="text-[var(--fiori-text-secondary)]">پایش لحظه‌ای استثناها</span>
        )}
        {onCheckCloudUpdates && (
          <button
            type="button"
            disabled={Boolean(cloudSyncBusy)}
            onClick={() => onCheckCloudUpdates(true)}
            className="text-[var(--fiori-brand)] font-semibold hover:underline cursor-pointer disabled:opacity-50 whitespace-nowrap"
          >
            {cloudSyncBusy === 'CHECK' ? 'در حال بررسی...' : 'بررسی وضعیت آنلاین'}
          </button>
        )}
      </div>
    </div>
  );
};
