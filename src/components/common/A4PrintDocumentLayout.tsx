import React from 'react';
import { Printer } from 'lucide-react';
import { formatToJalali } from '../../utils/jalali';
import { toPersianDigits } from '../../utils/formatters';
import { Code } from '../ui/BasePrimitives';

export interface A4PrintMetaField {
  label: string;
  value: React.ReactNode;
  isCode?: boolean;
}

export interface A4PrintSignatureSlot {
  role: string;
  name?: string;
}

export interface A4PrintDocumentLayoutProps {
  companyName?: string;
  documentTitle: string;
  documentNumber?: string;
  dateIso?: string;
  metaFields?: A4PrintMetaField[];
  signatures?: A4PrintSignatureSlot[];
  footerNote?: string;
  showPrintButton?: boolean;
  printButtonLabel?: string;
  children: React.ReactNode;
  className?: string;
}

const DEFAULT_SIGNATURES: A4PrintSignatureSlot[] = [
  { role: 'تنظیم‌کننده / اپراتور' },
  { role: 'سرپرست انبار / خط' },
  { role: 'کنترل کیفیت (QC)' },
  { role: 'تایید مدیر تولید' },
];

export const A4PrintDocumentLayout: React.FC<A4PrintDocumentLayoutProps> = ({
  companyName = 'صنایع قطعه‌سازی کوثر — سامانه یکپارچه ERP',
  documentTitle,
  documentNumber,
  dateIso,
  metaFields = [],
  signatures = DEFAULT_SIGNATURES,
  footerNote,
  showPrintButton = true,
  printButtonLabel = 'چاپ رسمی A4',
  children,
  className = '',
}) => {
  const formattedDate = formatToJalali(dateIso || new Date().toISOString());

  return (
    <div dir="rtl" className={`printable-area bg-white text-[#1d2d3e] ${className}`}>
      {/* Screen-only toolbar */}
      {showPrintButton && (
        <div className="no-print flex items-center justify-between gap-2 pb-3 mb-3 border-b border-[var(--fiori-border-subtle)]">
          <div className="text-xs text-[var(--fiori-text-secondary)]">
            قالب آماده چاپ رسمی قطع A4 (سربرگ کارخانه، ارقام فارسی و جدول امضا)
          </div>
          <button
            type="button"
            onClick={() => window.print()}
            className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{printButtonLabel}</span>
          </button>
        </div>
      )}

      {/* Official Letterhead (visible in print & preview) */}
      <header className="a4-print-header border border-[#c2ccd6] rounded-[var(--fiori-radius-sm)] p-3.5 mb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5">
            <div className="text-[11px] font-semibold text-[#475b70]">{companyName}</div>
            <h1 className="text-base font-bold text-[#1d2d3e]">{documentTitle}</h1>
          </div>
          <div className="text-left space-y-1 text-xs tabular-nums">
            {documentNumber && (
              <div>
                <span className="text-[#475b70] ml-1.5">شماره سند:</span>
                <Code>{documentNumber}</Code>
              </div>
            )}
            <div>
              <span className="text-[#475b70] ml-1.5">تاریخ صدور:</span>
              <span className="font-semibold">{toPersianDigits(formattedDate)}</span>
            </div>
          </div>
        </div>

        {metaFields.length > 0 && (
          <div className="mt-3 pt-2.5 border-t border-[#e2e7ec] grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2 text-[11px]">
            {metaFields.map((field, idx) => (
              <div key={idx} className="min-w-0">
                <span className="text-[#576b7f] block">{field.label}</span>
                <span className="font-semibold text-[#1d2d3e] block truncate">
                  {field.isCode ? <Code>{field.value}</Code> : field.value}
                </span>
              </div>
            ))}
          </div>
        )}
      </header>

      {/* Main Printable Document Body */}
      <div className="a4-print-body">{children}</div>

      {/* Official Signature Grid */}
      <footer className="a4-print-signatures print-avoid-break mt-6 pt-3 border-t border-[#c2ccd6] space-y-3">
        {footerNote && (
          <p className="text-[11px] text-[#475b70] leading-relaxed">{footerNote}</p>
        )}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {signatures.map((sig, idx) => (
            <div
              key={idx}
              className="border border-[#c2ccd6] rounded-[var(--fiori-radius-sm)] p-2.5 min-h-[72px] flex flex-col justify-between text-center"
            >
              <div className="text-[11px] font-semibold text-[#1d2d3e]">{sig.role}</div>
              <div className="text-[10px] text-[#576b7f] border-t border-dashed border-[#c2ccd6] pt-1 mt-4">
                {sig.name || 'نام، امضا و تاریخ'}
              </div>
            </div>
          ))}
        </div>
      </footer>
    </div>
  );
};
