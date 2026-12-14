import React, { useEffect, useState } from 'react';
import { CheckCircle2, Flag, PackageCheck, AlertTriangle } from 'lucide-react';
import { FioriDialog, FioriMessageStrip } from '../fiori/ui';
import { formatNumber } from '../../utils/formatters';
import { getActiveFactoryUser } from '../../utils/userDirectoryStorage';

export interface CompleteOperationTarget {
  operationId: string;
  moId: string;
  moNumber: string;
  partCode?: string;
  partName?: string;
  stepNumber: number;
  stepCode: string;
  stepName: string;
  isFinalOp: boolean;
  plannedQty: number;
  goodOutputQty: number;
  scrapQty?: number;
  waitingInputQty?: number;
  inProgressQty?: number;
  readyForTransferQty?: number;
  version?: number;
}

export interface CompleteOperationResult {
  message: string;
  isFinalOp: boolean;
  moClosed: boolean;
  closedOperationsCount: number;
  receiptDocumentNumber: string | null;
  receiptQuantity: number;
  receiptWarehouseName: string | null;
  receiptLocationCode: string | null;
}

interface CompleteOperationModalProps {
  isOpen: boolean;
  onClose: () => void;
  target: CompleteOperationTarget | null;
  onCompleted?: (result: CompleteOperationResult) => Promise<void> | void;
}

export const CompleteOperationModal: React.FC<CompleteOperationModalProps> = ({
  isOpen,
  onClose,
  target,
  onCompleted,
}) => {
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState('');

  useEffect(() => {
    if (!isOpen) {
      setNotes('');
      setErrorMsg(null);
      setIdempotencyKey('');
      setSubmitting(false);
    } else {
      setErrorMsg(null);
      setIdempotencyKey('');
    }
  }, [isOpen, target?.operationId]);

  if (!isOpen || !target) return null;

  const residualQty =
    Number(target.waitingInputQty || 0) +
    Number(target.inProgressQty || 0) +
    Number(target.readyForTransferQty || 0);
  const goodQty = Number(target.goodOutputQty || 0);
  const scrapQty = Number(target.scrapQty || 0);
  const plannedQty = Number(target.plannedQty || 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const key =
        idempotencyKey ||
        (typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `OP-END-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      setIdempotencyKey(key);

      const activeUser = getActiveFactoryUser();
      const res = await fetch(
        `/api/shop-floor/operations/${encodeURIComponent(target.operationId)}/complete`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            idempotencyKey: key,
            operatorName: activeUser?.displayName || undefined,
            notes: notes.trim() || undefined,
            expectedVersion: target.version,
            forceClose: true,
          }),
        },
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        setIdempotencyKey('');
        throw new Error(json.error || 'خطا در پایان عملیات');
      }

      const result: CompleteOperationResult = {
        message: json.message || 'عملیات با موفقیت پایان یافت.',
        isFinalOp: Boolean(json.isFinalOp ?? target.isFinalOp),
        moClosed: Boolean(json.moClosed),
        closedOperationsCount: Number(json.closedOperationsCount || 1),
        receiptDocumentNumber: json.receiptDocumentNumber || null,
        receiptQuantity: Number(json.receiptQuantity || goodQty),
        receiptWarehouseName: json.receiptWarehouseName || null,
        receiptLocationCode: json.receiptLocationCode || null,
      };

      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      await onCompleted?.(result);
      onClose();
    } catch (err: any) {
      setIdempotencyKey('');
      setErrorMsg(err?.message || 'خطا در ارتباط با سرور');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FioriDialog
      isOpen={isOpen}
      onClose={onClose}
      title={
        <span className="flex items-center gap-1.5 flex-wrap">
          <span>
            {target.isFinalOp
              ? 'پایان مرحله آخر، بستن دستور ساخت و رسید به انبار'
              : 'پایان عملیات ایستگاه'}
          </span>
          <span className="fiori-ltr-code font-mono text-[var(--fiori-positive)]">
            ({target.stepCode})
          </span>
        </span>
      }
      subtitle={
        <span>
          {target.stepName} · دستور{' '}
          <span className="fiori-ltr-code font-mono font-semibold text-[var(--fiori-brand)]">
            {target.moNumber}
          </span>
          {target.partName ? ` — ${target.partName}` : ''}
        </span>
      }
      icon={target.isFinalOp ? <PackageCheck className="w-4 h-4" /> : <Flag className="w-4 h-4" />}
      tone={target.isFinalOp ? 'positive' : 'brand'}
      size="md"
      disableClose={submitting}
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="sap-btn-standard px-3.5 py-1.5 text-xs cursor-pointer"
          >
            انصراف
          </button>
          <button
            type="submit"
            form="complete-op-confirm-form"
            disabled={submitting}
            className="fiori-btn-positive inline-flex items-center gap-1.5 px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>
              {submitting
                ? 'در حال ثبت...'
                : target.isFinalOp
                ? 'تأیید پایان مرحله آخر و رسید به انبار'
                : 'تأیید پایان این عملیات'}
            </span>
          </button>
        </>
      }
    >
      <form id="complete-op-confirm-form" onSubmit={handleSubmit} className="space-y-3 text-xs">
        {errorMsg && (
          <FioriMessageStrip tone="error" compact onClose={() => setErrorMsg(null)}>
            {errorMsg}
          </FioriMessageStrip>
        )}

        {/* Operation Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 bg-[var(--fiori-bg-subtle)] rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] tabular-nums">
          <div>
            <span className="text-[10px] text-[var(--fiori-text-secondary)] block">هدف برنامه</span>
            <strong className="font-mono text-sm text-[var(--fiori-text-primary)]">
              {formatNumber(plannedQty)}
            </strong>
          </div>
          <div>
            <span className="text-[10px] text-[var(--fiori-text-secondary)] block">تولید سالم ثبت‌شده</span>
            <strong className="font-mono text-sm text-[var(--fiori-positive)]">
              {formatNumber(goodQty)}
            </strong>
          </div>
          <div>
            <span className="text-[10px] text-[var(--fiori-text-secondary)] block">ضایعات ثبت‌شده</span>
            <strong className="font-mono text-sm text-[var(--fiori-negative)]">
              {formatNumber(scrapQty)}
            </strong>
          </div>
          <div>
            <span className="text-[10px] text-[var(--fiori-text-secondary)] block">مانده در صف/ایستگاه</span>
            <strong
              className={`font-mono text-sm ${
                residualQty > 0 ? 'text-[var(--fiori-critical)]' : 'text-[var(--fiori-text-muted)]'
              }`}
            >
              {formatNumber(residualQty)}
            </strong>
          </div>
        </div>

        {/* Final Operation Warehouse Receipt Explanation */}
        {target.isFinalOp ? (
          <FioriMessageStrip tone="success" title="بستن نهایی دستور ساخت و صدور رسید انبار">
            این عملیات <strong>آخرین مرحله</strong> مسیر تولید این دستور ساخت است. با تأیید این دکمه:
            <ul className="list-disc pr-4 mt-1 space-y-0.5 text-[11px]">
              <li>تمامی مراحل باقی‌مانده دستور ساخت <strong>{target.moNumber}</strong> به‌صورت یکجا بسته (تکمیل) می‌شوند.</li>
              <li>
                مقدار <strong>{formatNumber(goodQty)} عدد</strong> قطعه سالم تولیدشده با سند رسمی رسید تولید به انبار مربوطه (محصول نهایی / نیمه‌ساخته) رسید و در اسناد انبار ثبت می‌شود (بدون تکرار موجودی).
              </li>
              <li>وضعیت دستور ساخت به «تکمیل‌شده» تغییر یافته و رزرو مواد آن آزاد می‌شود.</li>
            </ul>
          </FioriMessageStrip>
        ) : (
          <FioriMessageStrip tone="info" compact>
            با تأیید پایان عملیات <strong>{target.stepName}</strong>، وضعیت این مرحله به «تکمیل‌شده» تغییر یافته و ایستگاه بسته می‌شود.
          </FioriMessageStrip>
        )}

        {/* Residual Buffer Warning */}
        {residualQty > 0 && (
          <div className="p-2.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-critical-border)] bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] flex items-start gap-2 text-[11px]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <strong>توجه:</strong>{' '}
              {plannedQty > 0 && goodQty >= plannedQty ? (
                <>
                  هدف تولید ({formatNumber(plannedQty)} عدد) قبلاً تکمیل شده است، اما هنوز{' '}
                  <strong>{formatNumber(residualQty)} عدد</strong> در صف یا پای دستگاه این مرحله باقی مانده است. با تأیید این دکمه، صف باقی‌مانده تسویه (صفر) شده و مرحله بدون صدور رسید تکراری بسته می‌شود.
                </>
              ) : (
                <>
                  هنوز <strong>{formatNumber(residualQty)} عدد</strong> در صف یا پای دستگاه این مرحله باقی مانده است. در صورت تأیید پایان عملیات، این مانده تسویه (صفر) شده و مرحله با تولید ثبت‌شده فعلی بسته می‌شود. اگر قصد ثبت تولید این قطعات را دارید، ابتدا «ثبت تولید» را انجام دهید.
                </>
              )}
            </div>
          </div>
        )}

        {goodQty <= 0 && (
          <div className="p-2.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-negative-border)] bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] flex items-start gap-2 text-[11px]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              هنوز هیچ تولید سالمی در این مرحله ثبت نشده است. در صورت پایان عملیات بدون ثبت تولید، تعداد رسید انبار صفر خواهد بود.
            </div>
          </div>
        )}

        <div>
          <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
            توضیحات پایان عملیات (اختیاری)
          </label>
          <input
            type="text"
            value={notes}
            onChange={e => setNotes(e.target.value)}
            placeholder={
              target.isFinalOp
                ? 'مثلاً اتمام تولید سفارش و تحویل نهایی به انبار محصول...'
                : 'مثلاً پایان کار این مرحله و آماده‌سازی برای ایستگاه بعدی...'
            }
            className="fiori-input w-full p-2"
          />
        </div>
      </form>
    </FioriDialog>
  );
};
