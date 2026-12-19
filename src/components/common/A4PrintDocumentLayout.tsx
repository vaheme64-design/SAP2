import React, { useEffect, useState } from 'react';
import {
  Printer,
  RectangleHorizontal,
  RectangleVertical,
  SlidersHorizontal,
} from 'lucide-react';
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
  defaultOrientation?: 'portrait' | 'landscape';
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
  defaultOrientation = 'portrait',
  children,
  className = '',
}) => {
  const formattedDate = formatToJalali(dateIso || new Date().toISOString());
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>(defaultOrientation);
  const [showOptions, setShowOptions] = useState<boolean>(false);
  const [showHeader, setShowHeader] = useState<boolean>(true);
  const [showMeta, setShowMeta] = useState<boolean>(true);
  const [showSignatures, setShowSignatures] = useState<boolean>(true);
  const [showFooterNote, setShowFooterNote] = useState<boolean>(true);
  const [fontScale, setFontScale] = useState<'compact' | 'normal' | 'large'>('normal');
  const [customTitle, setCustomTitle] = useState<string>(documentTitle);

  useEffect(() => {
    setCustomTitle(documentTitle);
  }, [documentTitle]);

  useEffect(() => {
    if (!showPrintButton || typeof document === 'undefined') return;
    const styleId = 'kpims-a4-layout-dynamic-page-style';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `
      @media print {
        @page {
          size: A4 ${orientation};
          margin: 8mm;
        }
      }
    `;
    return () => {
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
    };
  }, [orientation, showPrintButton]);

  const scaleClass =
    fontScale === 'compact' ? 'text-[11px]' : fontScale === 'large' ? 'text-[14px]' : 'text-xs';

  return (
    <div dir="rtl" className={`printable-area bg-white text-[#1d2d3e] ${scaleClass} ${className}`}>
      {/* Screen-only toolbar */}
      {showPrintButton && (
        <div className="no-print pb-3 mb-3 border-b border-[var(--fiori-border-subtle)] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-[var(--fiori-text-secondary)]">
              قالب آماده چاپ رسمی قطع A4 ({orientation === 'landscape' ? 'افقی' : 'عمودی'})
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="inline-flex rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setOrientation('portrait')}
                  className={`px-2 py-1 rounded text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                    orientation === 'portrait'
                      ? 'bg-[var(--fiori-brand)] text-white'
                      : 'text-[var(--fiori-text-primary)]'
                  }`}
                >
                  <RectangleVertical className="w-3.5 h-3.5" />
                  <span>عمودی</span>
                </button>
                <button
                  type="button"
                  onClick={() => setOrientation('landscape')}
                  className={`px-2 py-1 rounded text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                    orientation === 'landscape'
                      ? 'bg-[var(--fiori-brand)] text-white'
                      : 'text-[var(--fiori-text-primary)]'
                  }`}
                >
                  <RectangleHorizontal className="w-3.5 h-3.5" />
                  <span>افقی</span>
                </button>
              </div>
              <button
                type="button"
                onClick={() => setShowOptions(s => !s)}
                className="px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white hover:bg-[var(--fiori-bg-hover)] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>گزینه‌های چاپ</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{printButtonLabel}</span>
              </button>
            </div>
          </div>

          {showOptions && (
            <div className="p-2.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] flex flex-wrap items-center gap-3 text-[11px]">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showHeader}
                  onChange={e => setShowHeader(e.target.checked)}
                  className="accent-[var(--fiori-brand)]"
                />
                <span>سربرگ رسمی</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showMeta}
                  onChange={e => setShowMeta(e.target.checked)}
                  className="accent-[var(--fiori-brand)]"
                />
                <span>مشخصات سند</span>
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showSignatures}
                  onChange={e => setShowSignatures(e.target.checked)}
                  className="accent-[var(--fiori-brand)]"
                />
                <span>کادر امضاها</span>
              </label>
              {footerNote && (
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showFooterNote}
                    onChange={e => setShowFooterNote(e.target.checked)}
                    className="accent-[var(--fiori-brand)]"
                  />
                  <span>متن پاورقی</span>
                </label>
              )}
              <select
                value={fontScale}
                onChange={e => setFontScale(e.target.value as 'compact' | 'normal' | 'large')}
                className="bg-white border border-[var(--fiori-border-input)] rounded px-2 py-1 text-[11px]"
              >
                <option value="compact">قلم فشرده</option>
                <option value="normal">قلم استاندارد</option>
                <option value="large">قلم بزرگ</option>
              </select>
              <input
                type="text"
                value={customTitle}
                onChange={e => setCustomTitle(e.target.value)}
                placeholder="عنوان سفارشی چاپ..."
                className="bg-white border border-[var(--fiori-border-input)] rounded px-2 py-1 text-[11px] min-w-[180px]"
              />
            </div>
          )}
        </div>
      )}

      {/* Official Letterhead (visible in print & preview) */}
      {showHeader && (
        <header className="a4-print-header border border-[#c2ccd6] rounded-[var(--fiori-radius-sm)] p-3.5 mb-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-[11px] font-semibold text-[#475b70]">{companyName}</div>
              <h1 className="text-base font-bold text-[#1d2d3e]">{customTitle || documentTitle}</h1>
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

          {showMeta && metaFields.length > 0 && (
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
      )}

      {/* Main Printable Document Body */}
      <div className="a4-print-body">{children}</div>

      {/* Official Signature Grid */}
      {(showSignatures || (showFooterNote && footerNote)) && (
        <footer className="a4-print-signatures print-avoid-break mt-6 pt-3 border-t border-[#c2ccd6] space-y-3">
          {showFooterNote && footerNote && (
            <p className="text-[11px] text-[#475b70] leading-relaxed">{footerNote}</p>
          )}
          {showSignatures && signatures.length > 0 && (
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
          )}
        </footer>
      )}
    </div>
  );
};
