import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X, CheckCircle2 } from 'lucide-react';
import { CuttingProgramRow } from '../../types/cuttingProgram';
import { toPersianDigits, formatNumber } from '../../utils/formatters';
import {
  PartDisplayNameMode,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';
import { PartDisplayModeToggle } from '../common/PartDisplayModeToggle';

export interface CuttingProgramPrintData {
  cuttingNumber: string;
  programDateJalali: string;
  dayOfWeekFa: string;
  operatorCode: string;
  formCode?: string;
  notes?: string;
  totalWeightKg: number;
  warehouseIssueDocNumbers?: string[];
  rows: Array<{
    id: string;
    partId?: string;
    thicknessMm: number;
    coilWidthMm: number;
    coilPackSerial: string;
    materialGrade: string;
    rawMaterialCode: string;
    partName: string;
    partCode?: string;
    partAlias?: string;
    cutDimensionMm: number;
    sideCutMm?: number | null;
    sheetCount: number;
    cutWeightKg: number;
    qcStatus?: string;
    actualCutSheets?: number | null;
  }>;
}

interface CuttingProgramPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  data: CuttingProgramPrintData | null;
}

export const CuttingProgramPrintModal: React.FC<CuttingProgramPrintModalProps> = ({
  isOpen,
  onClose,
  data,
}) => {
  const { mode: globalPartMode } = usePartDisplayMode();
  const [printNameMode, setPrintNameMode] = useState<PartDisplayNameMode>(globalPartMode);

  useEffect(() => {
    if (isOpen) {
      setPrintNameMode(globalPartMode);
    }
  }, [isOpen, globalPartMode]);

  // Inject an exact @page A4 landscape rule while the print preview modal is mounted
  // so Chrome/Edge/Safari PDF print engine never clips or rotates the table into a narrow strip.
  useEffect(() => {
    if (!isOpen || !data || typeof document === 'undefined') return;
    const styleId = 'fr023-dynamic-landscape-page-style';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `
      @media print {
        @page {
          size: A4 landscape;
          margin: 6mm;
        }
      }
    `;
    return () => {
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
    };
  }, [isOpen, data]);

  if (!isOpen || !data) return null;

  const roundedTotalKg = Math.round(Number(data.totalWeightKg || 0));
  const paddedEmptyCount = Math.max(0, 5 - data.rows.length);
  const issueDocs = (data.warehouseIssueDocNumbers || []).filter(Boolean);

  const renderFr023Sheet = (isPrintPortal: boolean) => (
    <div
      className={
        isPrintPortal
          ? 'fr023-sheet-root bg-white text-black w-full'
          : 'fr023-sheet-root bg-white text-black mx-auto shadow-sm'
      }
      dir="rtl"
      style={{
        width: '100%',
        minWidth: isPrintPortal ? undefined : '940px',
        maxWidth: isPrintPortal ? '100%' : '1080px',
        fontFamily: 'Vazirmatn, Tahoma, sans-serif',
      }}
    >
      <div className="border-[2px] border-black">
        {/* Row 1: Company Emblem (Right) + Shaded Main Title (Left) */}
        <div className="grid grid-cols-12 border-b-[1.5px] border-black">
          <div className="col-span-2 border-l-[1.5px] border-black bg-[#e5e7eb] fr023-shaded-header px-2 py-2.5 flex flex-col items-center justify-center text-center">
            <div className="w-12 h-12 rounded-full border-[1.5px] border-black/80 flex flex-col items-center justify-center bg-white leading-none">
              <span className="text-[11px] font-black tracking-tight text-black">KAS</span>
              <span className="text-[7px] font-bold text-slate-800 mt-0.5">KOSAR ABRAR</span>
            </div>
            <div className="text-[9.5px] font-bold text-black mt-1 leading-tight">
              کوثر صنعت ابرار
            </div>
          </div>
          <div className="col-span-10 bg-[#e5e7eb] fr023-shaded-header flex items-center justify-center py-4 px-4">
            <h1 className="text-[22px] font-extrabold text-black tracking-normal">
              برنامه برشکاری ورق رول
            </h1>
          </div>
        </div>

        {/* Row 2: Metadata Bar (روز | تاریخ | کد اپراتور | شماره برش) */}
        <div className="grid grid-cols-12 border-b-[1.5px] border-black text-[12px] text-center">
          <div className="col-span-1 border-l border-black py-2 px-1 bg-[#f8fafc] fr023-shaded-meta font-bold flex items-center justify-center">
            روز
          </div>
          <div className="col-span-2 border-l border-black py-2 px-2 font-extrabold text-[13px] flex items-center justify-center">
            {data.dayOfWeekFa || '—'}
          </div>
          <div className="col-span-1 border-l border-black py-2 px-1 bg-[#f8fafc] fr023-shaded-meta font-bold flex items-center justify-center">
            تاریخ
          </div>
          <div className="col-span-2 border-l border-black py-2 px-2 font-extrabold text-[13px] font-mono tabular-nums flex items-center justify-center">
            {toPersianDigits(data.programDateJalali || '—')}
          </div>
          <div className="col-span-1 border-l border-black py-2 px-1 bg-[#f8fafc] fr023-shaded-meta font-bold flex items-center justify-center">
            کد اپراتور
          </div>
          <div className="col-span-2 border-l border-black py-2 px-2 font-extrabold text-[14px] font-mono tabular-nums flex items-center justify-center">
            {toPersianDigits(data.operatorCode || '—')}
          </div>
          <div className="col-span-1 border-l border-black py-2 px-1 bg-[#f8fafc] fr023-shaded-meta font-bold flex items-center justify-center">
            شماره برش
          </div>
          <div className="col-span-2 py-2 px-2 font-extrabold text-[14px] font-mono tabular-nums flex items-center justify-center">
            {toPersianDigits(data.cuttingNumber || '—')}
          </div>
        </div>

        {/* Row 3: Official 13-Column Cutting Table */}
        <table className="w-full border-collapse text-center text-[11.5px]" style={{ marginTop: 0 }}>
          <thead>
            <tr className="bg-white">
              <th
                rowSpan={2}
                className="border border-black border-r-0 px-1 py-2 font-bold w-[34px] bg-white"
              >
                ردیف
              </th>
              <th colSpan={5} className="border border-black px-2 py-1.5 font-bold bg-white">
                مشخصات رول ورق
              </th>
              <th
                rowSpan={2}
                className="border border-black px-2 py-2 font-bold min-w-[140px] bg-white"
              >
                قطعه مرتبط
              </th>
              <th colSpan={4} className="border border-black px-2 py-1.5 font-bold bg-white">
                مشخصات برنامه برش
              </th>
              <th
                rowSpan={2}
                className="border border-black px-1.5 py-2 font-bold w-[72px] leading-tight bg-white"
              >
                وضعیت تایید QC
              </th>
              <th
                rowSpan={2}
                className="border border-black border-l-0 px-1.5 py-2 font-bold w-[74px] leading-tight bg-white"
              >
                تعداد برش شده
              </th>
            </tr>
            <tr className="bg-white text-[11px]">
              <th className="border border-black px-1 py-1.5 font-bold w-[48px] bg-white">ضخامت</th>
              <th className="border border-black px-1.5 py-1.5 font-bold w-[62px] bg-white">عرض رول</th>
              <th className="border border-black px-2 py-1.5 font-bold min-w-[118px] bg-white">
                شماره سریال (coil pack)
              </th>
              <th className="border border-black px-1.5 py-1.5 font-bold w-[68px] bg-white">جنس ورق</th>
              <th className="border border-black px-1.5 py-1.5 font-bold w-[66px] leading-tight bg-white">
                کد مواد اولیه
              </th>
              <th className="border border-black px-1.5 py-1.5 font-bold w-[64px] bg-white">ابعاد برش</th>
              <th className="border border-black px-1.5 py-1.5 font-bold w-[58px] bg-white">برش از کنار</th>
              <th className="border border-black px-1.5 py-1.5 font-bold w-[72px] bg-white">
                تعداد برگ برش
              </th>
              <th className="border border-black px-1.5 py-1.5 font-bold w-[68px] bg-white">وزن برش</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, idx) => {
              const displayPartName = resolvePartDisplayName(
                {
                  partId: r.partId,
                  partCode: r.partCode,
                  partName: r.partName,
                  partAlias: r.partAlias,
                },
                printNameMode,
              );
              return (
                <tr key={r.id || idx} className="h-[34px]">
                  <td className="border border-black border-r-0 px-1 py-1.5 font-bold tabular-nums">
                    {toPersianDigits(idx + 1)}
                  </td>
                  <td className="border border-black px-1 py-1.5 font-bold tabular-nums">
                    {toPersianDigits(r.thicknessMm || 0)}
                  </td>
                  <td className="border border-black px-1.5 py-1.5 font-bold tabular-nums">
                    {toPersianDigits(r.coilWidthMm || 0)}
                  </td>
                  <td className="border border-black px-2 py-1.5 font-bold text-[12.5px] font-mono tabular-nums" dir="ltr">
                    {r.coilPackSerial || '—'}
                  </td>
                  <td className="border border-black px-1.5 py-1.5 font-bold" dir="ltr">
                    {r.materialGrade || '—'}
                  </td>
                  <td className="border border-black px-1.5 py-1.5 font-bold font-mono tabular-nums">
                    {toPersianDigits(r.rawMaterialCode || '—')}
                  </td>
                  <td className="border border-black px-2 py-1.5 font-bold text-black">
                    {displayPartName}
                  </td>
                  <td className="border border-black px-1.5 py-1.5 font-bold tabular-nums">
                    {toPersianDigits(r.cutDimensionMm || 0)}
                  </td>
                  <td className="border border-black px-1.5 py-1.5 font-bold tabular-nums">
                    {r.sideCutMm != null && r.sideCutMm > 0 ? toPersianDigits(r.sideCutMm) : ''}
                  </td>
                  <td className="border border-black px-1.5 py-1.5 font-bold tabular-nums">
                    {toPersianDigits(r.sheetCount || 0)}
                  </td>
                  <td className="border border-black px-1.5 py-1.5 font-extrabold tabular-nums">
                    {toPersianDigits(Math.round(Number(r.cutWeightKg || 0)))}
                  </td>
                  <td className="border border-black px-1 py-1.5 text-[10.5px] font-bold">
                    {r.qcStatus === 'APPROVED'
                      ? 'تایید'
                      : r.qcStatus === 'REJECTED'
                        ? 'مردود'
                        : ''}
                  </td>
                  <td className="border border-black border-l-0 px-1 py-1.5 font-bold tabular-nums">
                    {r.actualCutSheets != null && r.actualCutSheets > 0
                      ? toPersianDigits(r.actualCutSheets)
                      : ''}
                  </td>
                </tr>
              );
            })}

            {/* Minimum 5 visual rows just like official FR-023 sheet */}
            {Array.from({ length: paddedEmptyCount }).map((_, idx) => (
              <tr key={`empty-fr023-${idx}`} className="h-[34px]">
                <td className="border border-black border-r-0 px-1 py-1.5">&nbsp;</td>
                <td className="border border-black px-1 py-1.5">&nbsp;</td>
                <td className="border border-black px-1.5 py-1.5">&nbsp;</td>
                <td className="border border-black px-2 py-1.5">&nbsp;</td>
                <td className="border border-black px-1.5 py-1.5">&nbsp;</td>
                <td className="border border-black px-1.5 py-1.5">&nbsp;</td>
                <td className="border border-black px-2 py-1.5">&nbsp;</td>
                <td className="border border-black px-1.5 py-1.5">&nbsp;</td>
                <td className="border border-black px-1.5 py-1.5">&nbsp;</td>
                <td className="border border-black px-1.5 py-1.5">&nbsp;</td>
                <td className="border border-black px-1.5 py-1.5 font-bold tabular-nums">۰</td>
                <td className="border border-black px-1 py-1.5">&nbsp;</td>
                <td className="border border-black border-l-0 px-1 py-1.5">&nbsp;</td>
              </tr>
            ))}

            {/* Shaded Total Consumed Weight Row */}
            <tr className="h-[36px]">
              <td
                colSpan={10}
                className="border border-black border-r-0 px-3 py-2 text-center font-extrabold text-[13.5px] bg-[#d1d5db] fr023-shaded-total"
              >
                وزن کل رول مصرفه {formatNumber(roundedTotalKg)} (کیلوگرم)
              </td>
              <td className="border border-black px-1.5 py-2 font-extrabold text-[13.5px] tabular-nums bg-white">
                {toPersianDigits(roundedTotalKg)}
              </td>
              <td className="border border-black px-1 py-2 bg-white">&nbsp;</td>
              <td className="border border-black border-l-0 px-1 py-2 bg-white">&nbsp;</td>
            </tr>
          </tbody>
        </table>

        {/* Notes Box */}
        <div className="border-t-[1.5px] border-black px-3 py-2.5 min-h-[78px] text-[12px] leading-relaxed">
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="font-bold">توضیحات:</span>
            {issueDocs.length > 0 && (
              <span className="text-[10.5px] font-semibold text-slate-800 font-mono">
                شماره حواله خروج انبار (۲۶۱): {issueDocs.join(' | ')}
              </span>
            )}
          </div>
          <div className="whitespace-pre-line font-semibold text-black">
            {data.notes || ' '}
          </div>
        </div>

        {/* 4 Approval Signatures */}
        <div className="grid grid-cols-4 border-t-[1.5px] border-black text-center text-[12px] font-bold">
          <div className="border-l border-black py-3 px-2 min-h-[72px] flex items-center justify-center">
            امضا مدیر برنامه ریزی
          </div>
          <div className="border-l border-black py-3 px-2 min-h-[72px] flex items-center justify-center">
            امضا مدیر انبار
          </div>
          <div className="border-l border-black py-3 px-2 min-h-[72px] flex items-center justify-center">
            امضا مدیر تولید
          </div>
          <div className="py-3 px-2 min-h-[72px] flex items-center justify-center">
            امضا اپراتور تولید
          </div>
        </div>
      </div>

      {/* Bottom Form Identifier Footer */}
      <div className="flex items-center justify-end mt-1.5 px-1 text-[11px] font-bold font-mono" dir="ltr">
        <span>{data.formCode || 'FR-023-01-1398/03/02'}</span>
      </div>
    </div>
  );

  const printPortal =
    typeof document !== 'undefined'
      ? createPortal(
          <div className="fr023-print-portal" dir="rtl">
            {renderFr023Sheet(true)}
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <div
        className="fixed inset-0 z-[70] bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-4 overflow-y-auto fiori-modal-backdrop no-print"
        dir="rtl"
        onClick={onClose}
      >
        <div
          className="w-full max-w-[1160px] bg-white rounded-[var(--fiori-radius-lg)] shadow-[var(--fiori-shadow-dialog)] border border-[var(--fiori-border-default)] overflow-hidden my-auto fiori-modal-panel"
          onClick={e => e.stopPropagation()}
        >
          {/* Modal Toolbar (hidden in print) */}
          <div className="px-4 py-3 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] flex flex-wrap items-center justify-between gap-2 no-print">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border border-[var(--fiori-brand-border)] flex items-center justify-center">
                <Printer className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)]">
                  پیش‌نمایش چاپ رسمی فرم برنامه برشکاری ورق رول ({data.formCode || 'FR-023-01-1398/03/02'})
                </h3>
                <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                  چیدمان افقی A4 استاندارد — شماره برش{' '}
                  <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">
                    {toPersianDigits(data.cuttingNumber)}
                  </span>
                  {issueDocs.length > 0 && (
                    <span className="mr-2 inline-flex items-center gap-1 text-emerald-700 font-medium">
                      <CheckCircle2 className="w-3 h-3" />
                      حواله انبار ۲۶۱: {issueDocs.join('، ')}
                    </span>
                  )}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <PartDisplayModeToggle
                value={printNameMode}
                onChange={setPrintNameMode}
                showLabel
                size="xs"
              />
              <button
                type="button"
                onClick={() => window.print()}
                className="sap-btn-emphasized inline-flex items-center gap-1.5 px-4 py-1.5 text-xs cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                چاپ مستقیم (A4 افقی)
              </button>
              <button
                type="button"
                onClick={onClose}
                className="sap-btn-standard inline-flex items-center gap-1 px-3 py-1.5 text-xs cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                بستن
              </button>
            </div>
          </div>

          {/* On-Screen Preview of Official FR-023 Landscape Sheet */}
          <div className="p-3 sm:p-5 bg-slate-100/70 overflow-x-auto">
            {renderFr023Sheet(false)}
          </div>
        </div>
      </div>

      {/* Dedicated Direct-to-Body Print Portal (100% immune to modal clipping & backdrop-blur) */}
      {printPortal}
    </>
  );
};

export function mapRowsToPrintData(
  program: {
    cuttingNumber: string;
    programDateJalali: string;
    dayOfWeekFa: string;
    operatorCode: string;
    formCode?: string;
    notes?: string;
    totalWeightKg: number;
    warehouseIssueDocNumbers?: string[];
    rows: CuttingProgramRow[];
  },
): CuttingProgramPrintData {
  return {
    cuttingNumber: program.cuttingNumber,
    programDateJalali: program.programDateJalali,
    dayOfWeekFa: program.dayOfWeekFa,
    operatorCode: program.operatorCode,
    formCode: program.formCode || 'FR-023-01-1398/03/02',
    notes: program.notes || '',
    totalWeightKg: program.totalWeightKg,
    warehouseIssueDocNumbers:
      program.warehouseIssueDocNumbers ||
      Array.from(
        new Set(
          program.rows
            .map(r => r.warehouseIssueDocNumber)
            .filter((x): x is string => Boolean(x)),
        ),
      ),
    rows: program.rows.map(r => ({
      id: r.id,
      partId: r.partId,
      thicknessMm: r.thicknessMm,
      coilWidthMm: r.coilWidthMm,
      coilPackSerial: r.coilPackSerial,
      materialGrade: r.materialGrade,
      rawMaterialCode: r.rawMaterialCode,
      partName: r.partName,
      partCode: r.partCode,
      partAlias: r.partAlias,
      cutDimensionMm: r.cutDimensionMm,
      sideCutMm: r.sideCutMm,
      sheetCount: r.sheetCount,
      cutWeightKg: r.cutWeightKg,
      qcStatus: r.qcStatus,
      actualCutSheets: r.actualCutSheets,
    })),
  };
}
