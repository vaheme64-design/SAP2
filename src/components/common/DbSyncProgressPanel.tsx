import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  XCircle,
  RefreshCw,
  Clock,
  ChevronDown,
  ChevronUp,
  X,
} from 'lucide-react';
import { DbSyncJobProgress, DbSyncJobStep } from '../../types/dbSync';
import { toPersianDigits } from '../../utils/formatters';

interface DbSyncProgressPanelProps {
  job: DbSyncJobProgress | null;
  onDismiss?: () => void;
  compact?: boolean;
}

function formatElapsedFa(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return toPersianDigits(`${pad(mins)}:${pad(secs)}`);
}

function getKindTitle(kind: DbSyncJobProgress['kind']): string {
  switch (kind) {
    case 'PUSH':
      return 'آپلود داده‌های سیستم به دیتابیس آنلاین (Push ↑)';
    case 'PULL':
      return 'دریافت نسخه از دیتابیس آنلاین به محلی (Pull ↓)';
    case 'ACTIVE_SYNC':
      return 'ذخیره و همگام‌سازی در پایگاه داده فعال';
  }
}

export const DbSyncProgressPanel: React.FC<DbSyncProgressPanelProps> = ({
  job,
  onDismiss,
  compact = false,
}) => {
  const [showLogs, setShowLogs] = useState(false);
  const [liveTickMs, setLiveTickMs] = useState<number>(0);

  useEffect(() => {
    if (!job) return;
    setLiveTickMs(job.elapsedMs || 0);
    if (job.status !== 'RUNNING') return;

    const startedAtMs = new Date(job.startedAt).getTime();
    const timer = window.setInterval(() => {
      if (Number.isFinite(startedAtMs)) {
        setLiveTickMs(Math.max(0, Date.now() - startedAtMs));
      } else {
        setLiveTickMs(prev => prev + 1000);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [job]);

  if (!job) return null;

  const isRunning = job.status === 'RUNNING';
  const isSuccess = job.status === 'SUCCEEDED';
  const isFailed = job.status === 'FAILED';
  const hasWarnings = Array.isArray(job.warnings) && job.warnings.length > 0;
  const percent = Math.max(0, Math.min(100, Math.round(job.progressPercent || 0)));

  const containerStyle = isFailed
    ? 'bg-[#fff5f5] border-[#f5b7b1]'
    : isSuccess
      ? hasWarnings
        ? 'bg-[#fffaf0] border-[#f5cba7]'
        : 'bg-[#f2fbf5] border-[#a9dfbf]'
      : 'bg-white border-[#8bc3e8]';

  const barColor = isFailed
    ? 'bg-[#bb0000]'
    : isSuccess
      ? hasWarnings
        ? 'bg-[#e9730c]'
        : 'bg-[#107e3e]'
      : 'bg-[#007cc0]';

  const renderStepIcon = (step: DbSyncJobStep) => {
    switch (step.status) {
      case 'DONE':
        return <CheckCircle2 className="w-3.5 h-3.5 text-[#107e3e] shrink-0" />;
      case 'WARNING':
        return <AlertTriangle className="w-3.5 h-3.5 text-[#e9730c] shrink-0" />;
      case 'FAILED':
        return <XCircle className="w-3.5 h-3.5 text-[#bb0000] shrink-0" />;
      case 'RUNNING':
        return <RefreshCw className="w-3.5 h-3.5 text-[#007cc0] animate-spin shrink-0" />;
      default:
        return <Clock className="w-3.5 h-3.5 text-[#9ca3af] shrink-0" />;
    }
  };

  return (
    <div className={`rounded-sm border p-3.5 space-y-2.5 text-xs ${containerStyle}`} dir="rtl">
      {/* Header Row */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isRunning && <RefreshCw className="w-4 h-4 text-[#007cc0] animate-spin shrink-0" />}
          {isSuccess && !hasWarnings && <CheckCircle2 className="w-4 h-4 text-[#107e3e] shrink-0" />}
          {isSuccess && hasWarnings && <AlertTriangle className="w-4 h-4 text-[#e9730c] shrink-0" />}
          {isFailed && <XCircle className="w-4 h-4 text-[#bb0000] shrink-0" />}
          <div className="min-w-0">
            <div className="font-bold text-[#1d2d3e] truncate">{getKindTitle(job.kind)}</div>
            <div className="text-[11px] text-[#475569] mt-0.5">
              {isFailed ? (
                <span className="text-[#bb0000] font-semibold">
                  متوقف‌شده در مرحله: {job.failedStage || job.currentStageLabel}
                </span>
              ) : (
                <span>
                  مرحله فعلی: <strong className="text-[#0f172a]">{job.currentStageLabel}</strong>
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] font-mono text-[#475569] bg-white/80 border border-[#d9d9d9] px-2 py-0.5 rounded-sm">
            {formatElapsedFa(isRunning ? liveTickMs : job.elapsedMs)}
          </span>
          <span
            className={`text-xs font-bold tabular-nums px-2 py-0.5 rounded-sm border ${
              isFailed
                ? 'bg-[#ffecec] text-[#bb0000] border-[#f5b7b1]'
                : isSuccess
                  ? 'bg-[#ebf7ef] text-[#107e3e] border-[#a9dfbf]'
                  : 'bg-[#e5f3fa] text-[#007cc0] border-[#b3ddf2]'
            }`}
          >
            {toPersianDigits(percent)}٪
          </span>
          {!isRunning && onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="text-[#666666] hover:text-[#111111] p-0.5 rounded hover:bg-black/5 cursor-pointer"
              title="بستن گزارش پیشرفت"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Progress Bar */}
      <div className="w-full h-2.5 bg-[#e5e7eb] rounded-sm overflow-hidden">
        <div
          className={`h-full transition-all duration-300 ${barColor} ${isRunning ? 'animate-pulse' : ''}`}
          style={{ width: `${percent}%` }}
        />
      </div>

      {/* Current Live Detail or Exact Error */}
      {job.currentDetail && !isFailed && (
        <div className="text-[11px] text-[#334155] bg-white/80 border border-[#e2e8f0] rounded-sm px-2.5 py-1.5 leading-relaxed">
          {job.currentDetail}
        </div>
      )}

      {isFailed && job.error && (
        <div className="text-[11px] text-[#991b1b] bg-[#fee2e2] border border-[#fca5a5] rounded-sm px-2.5 py-2 leading-relaxed">
          <div className="font-bold mb-0.5">علت دقیق خطا ({job.failedStage || 'نامشخص'}):</div>
          <div>{job.error}</div>
        </div>
      )}

      {hasWarnings && (
        <div className="text-[11px] text-[#92400e] bg-[#fef3c7] border border-[#fcd34d] rounded-sm px-2.5 py-1.5 space-y-0.5">
          <div className="font-bold">هشدارهای جزئی ثبت‌شده:</div>
          {job.warnings.slice(0, 3).map((w, idx) => (
            <div key={idx} className="truncate" title={w}>
              • {w}
            </div>
          ))}
        </div>
      )}

      {/* Step-by-Step Timeline */}
      {Array.isArray(job.steps) && job.steps.length > 0 && (
        <div className={`grid gap-1.5 ${compact ? 'grid-cols-1' : 'grid-cols-1 md:grid-cols-2'}`}>
          {job.steps.map((step, index) => (
            <div
              key={step.key}
              className={`flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-sm border text-[11px] ${
                step.status === 'RUNNING'
                  ? 'bg-[#eff8ff] border-[#93c5fd] text-[#0c4a6e]'
                  : step.status === 'FAILED'
                    ? 'bg-[#fff1f2] border-[#fda4af] text-[#881337]'
                    : step.status === 'DONE'
                      ? 'bg-white border-[#d1fae5] text-[#14532d]'
                      : step.status === 'WARNING'
                        ? 'bg-[#fffbeb] border-[#fde68a] text-[#78350f]'
                        : 'bg-[#f8fafc] border-[#e2e8f0] text-[#64748b]'
              }`}
            >
              <div className="flex items-start gap-1.5 min-w-0">
                <div className="mt-0.5">{renderStepIcon(step)}</div>
                <div className="min-w-0">
                  <div className="font-semibold truncate">
                    {toPersianDigits(index + 1)}. {step.title}
                  </div>
                  {step.detail && (
                    <div className="text-[10px] opacity-85 truncate" title={step.detail}>
                      {step.detail}
                    </div>
                  )}
                </div>
              </div>
              <div className="shrink-0 text-[10px] font-mono opacity-80">
                {step.durationMs != null
                  ? `${toPersianDigits((step.durationMs / 1000).toFixed(1))}ث`
                  : step.totalItems
                    ? `${toPersianDigits(step.completedItems || 0)}/${toPersianDigits(step.totalItems)}`
                    : ''}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Expandable Live Logs */}
      {Array.isArray(job.logs) && job.logs.length > 0 && (
        <div>
          <button
            type="button"
            onClick={() => setShowLogs(v => !v)}
            className="text-[11px] text-[#007cc0] hover:underline flex items-center gap-1 cursor-pointer font-semibold"
          >
            {showLogs ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>
              {showLogs
                ? 'بستن جزئیات گزارش مرحله‌ای'
                : `مشاهده گزارش زمان‌بندی مراحل (${toPersianDigits(job.logs.length)})`}
            </span>
          </button>
          {showLogs && (
            <div className="mt-1.5 max-h-36 overflow-y-auto bg-[#0f172a] text-[#e2e8f0] rounded-sm p-2 space-y-1 text-[10px] font-mono">
              {job.logs.map((log, i) => (
                <div key={i} className="flex items-start gap-2 leading-relaxed">
                  <span className="text-[#94a3b8] shrink-0" dir="ltr">
                    {new Date(log.timestamp).toLocaleTimeString('fa-IR')}
                  </span>
                  <span
                    className={
                      log.level === 'ERROR'
                        ? 'text-[#f87171]'
                        : log.level === 'WARN'
                          ? 'text-[#fbbf24]'
                          : 'text-[#38bdf8]'
                    }
                  >
                    [{log.stage}]
                  </span>
                  <span className="text-[#f1f5f9]">{log.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
