import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, PackagePlus, CheckCircle2, AlertTriangle } from 'lucide-react';
import { FioriMessageStrip } from '../fiori/ui';
import { formatNumber } from '../../utils/formatters';

interface StageDiagnosticData {
  moId: string;
  moNumber: string;
  planLink?: {
    linked: boolean;
    planCode?: string | null;
    planTitle?: string | null;
  };
  operation?: {
    id: string;
    stepNumber: number;
    stepCode: string;
    isFirstOp: boolean;
    waitingInputQty: number;
    inProgressQty: number;
    availableStationQty: number;
  };
  materialIssues?: {
    issuedDocsCount: number;
    issuedDocumentNumbers?: string[];
    coilIssuesCount?: number;
    totalIssuedWeightKg?: number;
    recoverableQty: number;
  };
  rootCauseCode: string;
  rootCauseMessageFa: string;
  canAutoReconcile: boolean;
}

interface WipStageBalanceRecoveryStripProps {
  moId?: string;
  operationId?: string;
  title?: string;
  fallbackMessage: string;
  onOpenMaterialLoad?: () => void;
  onReconciled?: (reconciledQty: number) => void | Promise<void>;
}

export const WipStageBalanceRecoveryStrip: React.FC<WipStageBalanceRecoveryStripProps> = ({
  moId,
  operationId,
  title = 'موجودی قابل پردازش پای این ایستگاه در پایگاه داده ۰ عدد است',
  fallbackMessage,
  onOpenMaterialLoad,
  onReconciled,
}) => {
  const [diag, setDiag] = useState<StageDiagnosticData | null>(null);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'positive' | 'error'; text: string } | null>(null);

  const loadDiagnostic = useCallback(async () => {
    if (!moId) {
      setDiag(null);
      setFetchError(null);
      return;
    }
    setLoading(true);
    setFetchError(null);
    const params = new URLSearchParams({ moId });
    if (operationId) params.set('operationId', operationId);

    try {
      const res = await fetch(`/api/wip/diagnostics/stage-balance?${params.toString()}`);
      const json = await res.json();
      if (!res.ok || !json?.success || !json.data) {
        throw new Error(json?.error || 'امکان بررسی وضعیت حواله ۲۶۱ فراهم نشد.');
      }
      setDiag(json.data);
    } catch (err: any) {
      setDiag(null);
      setFetchError(err?.message || 'خطا در دریافت وضعیت موجودی ایستگاه');
    } finally {
      setLoading(false);
    }
  }, [moId, operationId]);

  useEffect(() => {
    setFeedback(null);
    void loadDiagnostic();
  }, [loadDiagnostic]);

  const handleAutoReconcile = async () => {
    if (!moId || reconciling) return;
    setReconciling(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/wip/diagnostics/stage-balance/reconcile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moId, operationId }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setFeedback({
          tone: 'error',
          text: json?.error || 'همگام‌سازی موجودی انجام نشد.',
        });
        return;
      }
      const qty = Number(json.data?.reconciledQty || 0);
      setFeedback({
        tone: 'positive',
        text:
          json.message ||
          `موجودی ایستگاه به میزان ${formatNumber(qty)} عدد از حواله ۲۶۱ همگام‌سازی شد.`,
      });
      if (onReconciled) {
        await onReconciled(qty);
      }
    } catch (err: any) {
      setFeedback({
        tone: 'error',
        text: err?.message || 'خطا در ارتباط با سرور هنگام همگام‌سازی موجودی',
      });
    } finally {
      setReconciling(false);
    }
  };

  if (feedback?.tone === 'positive') {
    return (
      <FioriMessageStrip tone="success" compact title="موجودی مرحله همگام‌سازی شد">
        <div className="flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{feedback.text}</span>
        </div>
      </FioriMessageStrip>
    );
  }

  const hasActionButtons = Boolean(diag?.canAutoReconcile || onOpenMaterialLoad || fetchError);

  return (
    <FioriMessageStrip
      tone="warning"
      compact
      title={title}
    >
      <div className="space-y-2">
        <div>{diag?.rootCauseMessageFa || fallbackMessage}</div>
        {loading && (
          <div className="text-[10px] text-[var(--fiori-text-muted)]">
            در حال بررسی حواله‌های ۲۶۱ ثبت‌شده و وضعیت اتصال برنامه تولید...
          </div>
        )}
        {fetchError && !loading && (
          <div className="text-[11px] text-[var(--fiori-negative)] font-medium">
            {fetchError}
          </div>
        )}
        {diag && !loading && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-[var(--fiori-text-secondary)]">
            {diag.materialIssues && diag.materialIssues.issuedDocsCount > 0 && (
              <span className="font-mono">
                حواله ۲۶۱ ثبت‌شده: {formatNumber(diag.materialIssues.issuedDocsCount)} سند
                {diag.materialIssues.issuedDocumentNumbers && diag.materialIssues.issuedDocumentNumbers.length > 0
                  ? ` (${diag.materialIssues.issuedDocumentNumbers.slice(0, 3).join('، ')})`
                  : ''}
              </span>
            )}
            {diag.materialIssues &&
              diag.materialIssues.issuedDocsCount === 0 &&
              (diag.materialIssues.coilIssuesCount || 0) > 0 && (
                <span className="font-mono">
                  حواله کلاف ساپکو (۲۶۱): {formatNumber(diag.materialIssues.coilIssuesCount || 0)} رکورد ·{' '}
                  {formatNumber(diag.materialIssues.totalIssuedWeightKg || 0)} کیلوگرم
                </span>
              )}
            {diag.planLink?.linked && diag.planLink.planCode && (
              <span className="font-mono">برنامه تولید: {diag.planLink.planCode}</span>
            )}
          </div>
        )}
        {hasActionButtons && (
          <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-[var(--fiori-critical-border)]/60">
            {diag?.canAutoReconcile && (
              <button
                type="button"
                onClick={handleAutoReconcile}
                disabled={reconciling}
                className="fiori-btn-positive px-3 py-1.5 text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${reconciling ? 'animate-spin' : ''}`} />
                <span>
                  {reconciling
                    ? 'در حال همگام‌سازی...'
                    : `همگام‌سازی خودکار حواله ۲۶۱ (${formatNumber(diag.materialIssues?.recoverableQty || 0)} عدد)`}
                </span>
              </button>
            )}
            {onOpenMaterialLoad && (
              <button
                type="button"
                onClick={onOpenMaterialLoad}
                className="sap-btn-emphasized px-3 py-1.5 text-[11px] font-semibold cursor-pointer inline-flex items-center gap-1.5"
              >
                <PackagePlus className="w-3.5 h-3.5" />
                <span>بارگذاری مواد (حواله ۲۶۱)</span>
              </button>
            )}
            {fetchError && (
              <button
                type="button"
                onClick={() => void loadDiagnostic()}
                disabled={loading}
                className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer inline-flex items-center gap-1"
              >
                <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                <span>بررسی مجدد</span>
              </button>
            )}
          </div>
        )}
        {feedback?.tone === 'error' && (
          <div className="flex items-center gap-1 text-[11px] text-[var(--fiori-negative)] font-medium pt-0.5">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span>{feedback.text}</span>
          </div>
        )}
      </div>
    </FioriMessageStrip>
  );
};
