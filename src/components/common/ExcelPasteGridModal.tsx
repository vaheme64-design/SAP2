import React, { useMemo, useState } from 'react';
import { ClipboardPaste, CheckCircle2, AlertTriangle, Trash2, Upload } from 'lucide-react';
import { FioriDialog } from '../fiori/ui/FioriDialog';
import { FioriMessageStrip } from '../fiori/ui/FioriMessageStrip';
import { normalizeNumericInputString } from '../fiori/ui/FioriNumericInput';
import { toPersianDigits } from '../../utils/formatters';

export interface ExcelPasteParsedRow {
  rowNumber: number;
  partCode: string;
  matchedPartId?: string;
  matchedPartName?: string;
  quantity: number;
  targetDate: string;
  notes?: string;
  errors: string[];
}

export interface ExcelPasteGridModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  parts: Array<{ id: string; code: string; name: string; unit?: string }>;
  onConfirmImport: (validRows: ExcelPasteParsedRow[]) => Promise<void> | void;
}

/**
 * UX-3: Multi-row paste from Excel into MPS / MO / Issue grids.
 * Supports tab-separated or comma-separated columns: [کد قطعه, تعداد, تاریخ سررسید/نیاز, توضیحات اختیاری]
 * Validates each row immediately and reports errors with exact Persian row numbers.
 */
export const ExcelPasteGridModal: React.FC<ExcelPasteGridModalProps> = ({
  open,
  onClose,
  title = 'ورود سریع چندسطری با پیست از اکسل (MPS / MO / حواله)',
  parts,
  onConfirmImport,
}) => {
  const [rawText, setRawText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const partLookup = useMemo(() => {
    const map = new Map<string, { id: string; code: string; name: string }>();
    for (const p of parts) {
      map.set(String(p.code || '').trim().toUpperCase(), p);
      map.set(String(p.id || '').trim().toUpperCase(), p);
    }
    return map;
  }, [parts]);

  const parsedRows = useMemo<ExcelPasteParsedRow[]>(() => {
    const lines = rawText
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);

    return lines.map((line, idx) => {
      const cols = line.includes('\t') ? line.split('\t') : line.split(/[,;]/);
      const rawCode = String(cols[0] || '').trim();
      const rawQty = normalizeNumericInputString(String(cols[1] || '').trim());
      const rawDate = String(cols[2] || '').trim();
      const notes = cols[3] ? String(cols[3]).trim() : undefined;

      const errors: string[] = [];
      const matched = partLookup.get(rawCode.toUpperCase());
      if (!rawCode) {
        errors.push('کد قطعه خالی است');
      } else if (!matched) {
        errors.push(`کد قطعه «${rawCode}» در کاتالوگ یافت نشد`);
      }

      const qty = Number(rawQty);
      if (!rawQty || !Number.isFinite(qty) || qty <= 0) {
        errors.push('تعداد باید عدد مثبت معتبر باشد');
      }

      const targetDate = rawDate || new Date().toISOString().slice(0, 10);
      if (rawDate && !/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(normalizeNumericInputString(rawDate).replace(/[^0-9/-]/g, '') || rawDate)) {
        // Allow Jalali YYYY/MM/DD or Gregorian YYYY-MM-DD
        if (!/^[۰-۹0-9]{4}[/-][۰-۹0-9]{1,2}[/-][۰-۹0-9]{1,2}$/.test(rawDate)) {
          errors.push('فرمت تاریخ نامعتبر (نمونه: ۱۴۰۴/۰۹/۲۰ یا 2026-12-15)');
        }
      }

      return {
        rowNumber: idx + 1,
        partCode: rawCode,
        matchedPartId: matched?.id,
        matchedPartName: matched?.name,
        quantity: Number.isFinite(qty) ? qty : 0,
        targetDate,
        notes,
        errors,
      };
    });
  }, [rawText, partLookup]);

  const validRows = useMemo(() => parsedRows.filter(r => r.errors.length === 0), [parsedRows]);
  const invalidRows = useMemo(() => parsedRows.filter(r => r.errors.length > 0), [parsedRows]);

  const handleConfirm = async () => {
    if (validRows.length === 0) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onConfirmImport(validRows);
      setRawText('');
      onClose();
    } catch (err: any) {
      setSubmitError(err?.message || 'خطا در ثبت ردیف‌های پیست‌شده');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <FioriDialog
      isOpen={open}
      onClose={onClose}
      title={title}
      size="lg"
      footer={
        <div className="flex items-center justify-between gap-2 w-full">
          <div className="text-xs text-[var(--fiori-text-secondary)]">
            معتبر: <strong className="text-[var(--fiori-positive)]">{toPersianDigits(validRows.length)}</strong>
            {' · '}
            دارای خطا: <strong className="text-[var(--fiori-negative)]">{toPersianDigits(invalidRows.length)}</strong>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="button"
              disabled={validRows.length === 0 || submitting}
              onClick={handleConfirm}
              className="sap-btn-emphasized px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>
                {submitting
                  ? 'در حال ثبت...'
                  : `ثبت ${toPersianDigits(validRows.length)} ردیف معتبر`}
              </span>
            </button>
          </div>
        </div>
      }
    >
      <div dir="rtl" className="space-y-3">
        <FioriMessageStrip tone="info">
          سلول‌های اکسل را با ترتیب ستون <strong>«کد قطعه ← تعداد ← تاریخ (اختیاری) ← توضیح (اختیاری)»</strong> کپی کرده و مستقیماً اینجا Paste کنید (Ctrl+V). ارقام فارسی به صورت خودکار تبدیل می‌شوند.
        </FioriMessageStrip>

        {submitError && <FioriMessageStrip tone="error">{submitError}</FioriMessageStrip>}

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label className="text-xs font-semibold text-[var(--fiori-text-primary)] inline-flex items-center gap-1.5">
              <ClipboardPaste className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
              <span>ناحیه پیست مستقیم از اکسل (TSV / CSV)</span>
            </label>
            {rawText && (
              <button
                type="button"
                onClick={() => setRawText('')}
                className="text-[11px] text-[var(--fiori-negative)] inline-flex items-center gap-1 cursor-pointer hover:underline"
              >
                <Trash2 className="w-3 h-3" />
                <span>پاک‌کردن</span>
              </button>
            )}
          </div>
          <textarea
            rows={5}
            dir="ltr"
            value={rawText}
            onChange={e => setRawText(e.target.value)}
            placeholder={'SAPCO-ASY-ECU-BRK-01\t500\t1404/10/15\nWIP-ECU-MAIN-BRK\t1200\t1404/10/18'}
            className="fiori-input w-full font-mono text-xs p-2.5 text-left"
          />
        </div>

        {parsedRows.length > 0 && (
          <div className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-hidden max-h-60 overflow-y-auto">
            <table className="w-full text-right text-xs sap-table-compact">
              <thead className="sticky top-0 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)]">
                <tr>
                  <th className="w-12 text-center">سطر</th>
                  <th>کد قطعه</th>
                  <th>نام قطعه</th>
                  <th className="text-left">تعداد</th>
                  <th>تاریخ</th>
                  <th>وضعیت اعتبارسنجی</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                {parsedRows.map(row => (
                  <tr
                    key={row.rowNumber}
                    className={row.errors.length > 0 ? 'bg-[var(--fiori-negative-bg)]/45' : ''}
                  >
                    <td className="text-center font-mono">{toPersianDigits(row.rowNumber)}</td>
                    <td className="fiori-ltr-code font-mono">{row.partCode || '—'}</td>
                    <td className="truncate max-w-[180px]">{row.matchedPartName || '—'}</td>
                    <td className="text-left font-mono">{toPersianDigits(row.quantity.toLocaleString('en-US'))}</td>
                    <td className="font-mono">{toPersianDigits(row.targetDate)}</td>
                    <td>
                      {row.errors.length === 0 ? (
                        <span className="inline-flex items-center gap-1 text-[var(--fiori-positive)] text-[11px] font-medium">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>معتبر</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[var(--fiori-negative)] text-[11px] font-medium">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            سطر {toPersianDigits(row.rowNumber)}: {row.errors.join(' · ')}
                          </span>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </FioriDialog>
  );
};
