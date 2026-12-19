import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Printer,
  X,
  CheckCircle2,
  SlidersHorizontal,
  RotateCcw,
  FileText,
  Columns3,
  Type,
  RectangleHorizontal,
  RectangleVertical,
} from 'lucide-react';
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

type PrintOrientation = 'landscape' | 'portrait';
type PrintFontScale = 'compact' | 'normal' | 'large';
type PrintMarginSize = 'narrow' | 'normal' | 'wide';

type ColumnKey =
  | 'rowIndex'
  | 'thickness'
  | 'coilWidth'
  | 'coilSerial'
  | 'sheetGrade'
  | 'materialCode'
  | 'partName'
  | 'cutDimension'
  | 'sideCut'
  | 'sheetCount'
  | 'cutWeight'
  | 'qcStatus'
  | 'actualCutCount';

type SignatureKey = 'planning' | 'warehouse' | 'production' | 'operator';

interface Fr023PrintPrefs {
  orientation: PrintOrientation;
  fontScale: PrintFontScale;
  marginSize: PrintMarginSize;
  extraEmptyRows: number;
  showEmptyRowZeros: boolean;
  columns: Record<ColumnKey, boolean>;
  showLogo: boolean;
  showMetaBar: boolean;
  metaFields: {
    dayOfWeek: boolean;
    date: boolean;
    operatorCode: boolean;
    cuttingNumber: boolean;
  };
  showTotalRow: boolean;
  showNotesBox: boolean;
  showIssueDocNumbers: boolean;
  showSignaturesBox: boolean;
  signatures: Record<SignatureKey, boolean>;
  showFormCodeFooter: boolean;
  companyName: string;
  formTitle: string;
}

const PREFS_STORAGE_KEY = 'kpims_fr023_print_prefs_v2';

const DEFAULT_PRINT_PREFS: Fr023PrintPrefs = {
  orientation: 'landscape',
  fontScale: 'normal',
  marginSize: 'narrow',
  extraEmptyRows: 2,
  showEmptyRowZeros: false,
  columns: {
    rowIndex: true,
    thickness: true,
    coilWidth: true,
    coilSerial: true,
    sheetGrade: true,
    materialCode: true,
    partName: true,
    cutDimension: true,
    sideCut: true,
    sheetCount: true,
    cutWeight: true,
    qcStatus: true,
    actualCutCount: true,
  },
  showLogo: true,
  showMetaBar: true,
  metaFields: {
    dayOfWeek: true,
    date: true,
    operatorCode: true,
    cuttingNumber: true,
  },
  showTotalRow: true,
  showNotesBox: true,
  showIssueDocNumbers: true,
  showSignaturesBox: true,
  signatures: {
    planning: true,
    warehouse: true,
    production: true,
    operator: true,
  },
  showFormCodeFooter: true,
  companyName: 'کوثر صنعت ابرار',
  formTitle: 'برنامه برشکاری ورق رول',
};

const COLUMN_META: Array<{ key: ColumnKey; label: string; group: 'general' | 'coil' | 'cut' }> = [
  { key: 'rowIndex', label: 'ردیف', group: 'general' },
  { key: 'thickness', label: 'ضخامت', group: 'coil' },
  { key: 'coilWidth', label: 'عرض رول', group: 'coil' },
  { key: 'coilSerial', label: 'شماره سریال رول', group: 'coil' },
  { key: 'sheetGrade', label: 'جنس ورق', group: 'coil' },
  { key: 'materialCode', label: 'کد مواد اولیه', group: 'coil' },
  { key: 'partName', label: 'قطعه مرتبط', group: 'general' },
  { key: 'cutDimension', label: 'ابعاد برش', group: 'cut' },
  { key: 'sideCut', label: 'برش از کنار', group: 'cut' },
  { key: 'sheetCount', label: 'تعداد برگ برش', group: 'cut' },
  { key: 'cutWeight', label: 'وزن برش', group: 'cut' },
  { key: 'qcStatus', label: 'وضعیت تایید QC', group: 'general' },
  { key: 'actualCutCount', label: 'تعداد برش شده', group: 'general' },
];

const SIGNATURE_META: Array<{ key: SignatureKey; label: string }> = [
  { key: 'planning', label: 'امضا مدیر برنامه ریزی' },
  { key: 'warehouse', label: 'امضا مدیر انبار' },
  { key: 'production', label: 'امضا مدیر تولید' },
  { key: 'operator', label: 'امضا اپراتور تولید' },
];

function loadSavedPrefs(): Fr023PrintPrefs {
  if (typeof window === 'undefined') return DEFAULT_PRINT_PREFS;
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PRINT_PREFS;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_PRINT_PREFS;
    return {
      ...DEFAULT_PRINT_PREFS,
      ...parsed,
      columns: { ...DEFAULT_PRINT_PREFS.columns, ...(parsed.columns || {}) },
      metaFields: { ...DEFAULT_PRINT_PREFS.metaFields, ...(parsed.metaFields || {}) },
      signatures: { ...DEFAULT_PRINT_PREFS.signatures, ...(parsed.signatures || {}) },
    };
  } catch {
    return DEFAULT_PRINT_PREFS;
  }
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
  const [prefs, setPrefs] = useState<Fr023PrintPrefs>(() => loadSavedPrefs());
  const [showSettingsPanel, setShowSettingsPanel] = useState<boolean>(true);
  const [settingsTab, setSettingsTab] = useState<'layout' | 'columns' | 'sections'>('layout');

  // Per-document editable text overrides (never mutate saved database record)
  const [customNotes, setCustomNotes] = useState<string>('');
  const [customOperatorCode, setCustomOperatorCode] = useState<string>('');
  const [customFormCode, setCustomFormCode] = useState<string>('FR-023-01-1398/03/02');

  useEffect(() => {
    if (isOpen && data) {
      setPrintNameMode(globalPartMode);
      setCustomNotes(data.notes || '');
      setCustomOperatorCode(data.operatorCode || '');
      setCustomFormCode(data.formCode || 'FR-023-01-1398/03/02');
    }
  }, [isOpen, data, globalPartMode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage quota errors
    }
  }, [prefs]);

  // Inject dynamic @page rule for exact Portrait or Landscape printing
  useEffect(() => {
    if (!isOpen || !data || typeof document === 'undefined') return;
    const styleId = 'fr023-dynamic-landscape-page-style';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    const marginMm =
      prefs.marginSize === 'narrow' ? '5mm' : prefs.marginSize === 'wide' ? '12mm' : '8mm';
    styleEl.textContent = `
      @media print {
        @page {
          size: A4 ${prefs.orientation};
          margin: ${marginMm};
        }
      }
    `;
    return () => {
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
    };
  }, [isOpen, data, prefs.orientation, prefs.marginSize]);

  const visibleCoilCols = useMemo(
    () =>
      (['thickness', 'coilWidth', 'coilSerial', 'sheetGrade', 'materialCode'] as ColumnKey[]).filter(
        k => prefs.columns[k],
      ),
    [prefs.columns],
  );

  const visibleCutCols = useMemo(
    () =>
      (['cutDimension', 'sideCut', 'sheetCount', 'cutWeight'] as ColumnKey[]).filter(
        k => prefs.columns[k],
      ),
    [prefs.columns],
  );

  const visibleColumnsOrdered = useMemo(
    () => COLUMN_META.map(c => c.key).filter(k => prefs.columns[k]),
    [prefs.columns],
  );

  const visibleSignatures = useMemo(
    () => SIGNATURE_META.filter(s => prefs.signatures[s.key]),
    [prefs.signatures],
  );

  const activeMetaItems = useMemo(() => {
    if (!data) return [];
    const items: Array<{ label: string; value: string; mono?: boolean }> = [];
    if (prefs.metaFields.dayOfWeek) {
      items.push({ label: 'روز', value: data.dayOfWeekFa || '—' });
    }
    if (prefs.metaFields.date) {
      items.push({
        label: 'تاریخ',
        value: toPersianDigits(data.programDateJalali || '—'),
        mono: true,
      });
    }
    if (prefs.metaFields.operatorCode) {
      items.push({
        label: 'کد اپراتور',
        value: toPersianDigits(customOperatorCode || '—'),
        mono: true,
      });
    }
    if (prefs.metaFields.cuttingNumber) {
      items.push({
        label: 'شماره برش',
        value: toPersianDigits(data.cuttingNumber || '—'),
        mono: true,
      });
    }
    return items;
  }, [data, prefs.metaFields, customOperatorCode]);

  if (!isOpen || !data) return null;

  const roundedTotalKg = Math.round(Number(data.totalWeightKg || 0));
  const issueDocs = (data.warehouseIssueDocNumbers || []).filter(Boolean);
  const hasGroupRow = visibleCoilCols.length > 0 || visibleCutCols.length > 0;
  const isPortrait = prefs.orientation === 'portrait';

  const fontSizeTable =
    prefs.fontScale === 'compact'
      ? isPortrait
        ? '9.5px'
        : '10.5px'
      : prefs.fontScale === 'large'
        ? isPortrait
          ? '12px'
          : '13px'
        : isPortrait
          ? '10.5px'
          : '11.5px';

  const titleFontSize =
    prefs.fontScale === 'compact'
      ? '18px'
      : prefs.fontScale === 'large'
        ? '24px'
        : isPortrait
          ? '19px'
          : '22px';

  const cellPadClass =
    prefs.fontScale === 'compact' || isPortrait ? 'px-1 py-1' : 'px-1.5 py-1.5';

  // Calculate Total Row spans cleanly for any combination of hidden columns
  const cutWeightIndex = visibleColumnsOrdered.indexOf('cutWeight');
  const totalColsCount = Math.max(1, visibleColumnsOrdered.length);
  const colsBeforeWeight = cutWeightIndex >= 0 ? cutWeightIndex : totalColsCount;
  const colsAfterWeight = cutWeightIndex >= 0 ? totalColsCount - cutWeightIndex - 1 : 0;

  const toggleColumn = (key: ColumnKey) => {
    setPrefs(prev => {
      const next = { ...prev.columns, [key]: !prev.columns[key] };
      // Always keep at least 1 column visible
      if (!Object.values(next).some(Boolean)) return prev;
      return { ...prev, columns: next };
    });
  };

  const applyPortraitPreset = () => {
    setPrefs(prev => ({
      ...prev,
      orientation: 'portrait',
      fontScale: 'compact',
      columns: {
        rowIndex: true,
        thickness: true,
        coilWidth: true,
        coilSerial: true,
        sheetGrade: false,
        materialCode: false,
        partName: true,
        cutDimension: true,
        sideCut: false,
        sheetCount: true,
        cutWeight: true,
        qcStatus: true,
        actualCutCount: true,
      },
    }));
  };

  const applyAllColumnsPreset = () => {
    setPrefs(prev => ({
      ...prev,
      columns: { ...DEFAULT_PRINT_PREFS.columns },
    }));
  };

  const resetAllPrefs = () => {
    setPrefs({ ...DEFAULT_PRINT_PREFS });
    setCustomNotes(data.notes || '');
    setCustomOperatorCode(data.operatorCode || '');
    setCustomFormCode(data.formCode || 'FR-023-01-1398/03/02');
  };

  const renderFr023Sheet = (isPrintPortal: boolean) => (
    <div
      className={
        isPrintPortal
          ? 'fr023-sheet-root bg-white text-black w-full'
          : 'fr023-sheet-root bg-white text-black mx-auto shadow-md border border-slate-300 transition-all'
      }
      dir="rtl"
      style={{
        width: '100%',
        minWidth: isPrintPortal ? undefined : isPortrait ? '640px' : '920px',
        maxWidth: isPrintPortal ? '100%' : isPortrait ? '794px' : '1080px',
        fontFamily: 'Vazirmatn, Tahoma, sans-serif',
      }}
    >
      <div className="border-[2px] border-black">
        {/* Row 1: Company Emblem (optional) + Shaded Main Title */}
        <div className="grid grid-cols-12 border-b-[1.5px] border-black">
          {prefs.showLogo && (
            <div className="col-span-3 sm:col-span-2 border-l-[1.5px] border-black bg-[#e5e7eb] fr023-shaded-header px-2 py-2 flex flex-col items-center justify-center text-center">
              <div className="w-11 h-11 rounded-full border-[1.5px] border-black/80 flex flex-col items-center justify-center bg-white leading-none">
                <span className="text-[10.5px] font-black tracking-tight text-black">KAS</span>
                <span className="text-[6.5px] font-bold text-slate-800 mt-0.5">KOSAR ABRAR</span>
              </div>
              <div className="text-[9px] font-bold text-black mt-1 leading-tight">
                {prefs.companyName || 'کوثر صنعت ابرار'}
              </div>
            </div>
          )}
          <div
            className={`${
              prefs.showLogo ? 'col-span-9 sm:col-span-10' : 'col-span-12'
            } bg-[#e5e7eb] fr023-shaded-header flex items-center justify-center py-3 px-4`}
          >
            <h1
              className="font-extrabold text-black tracking-normal text-center"
              style={{ fontSize: titleFontSize }}
            >
              {prefs.formTitle || 'برنامه برشکاری ورق رول'}
            </h1>
          </div>
        </div>

        {/* Row 2: Customizable Metadata Bar */}
        {prefs.showMetaBar && activeMetaItems.length > 0 && (
          <div
            className="grid border-b-[1.5px] border-black text-center"
            style={{
              gridTemplateColumns: `repeat(${activeMetaItems.length}, minmax(0, 1fr))`,
              fontSize: isPortrait ? '11px' : '12px',
            }}
          >
            {activeMetaItems.map((item, idx) => (
              <div
                key={item.label}
                className={`flex items-stretch ${
                  idx < activeMetaItems.length - 1 ? 'border-l border-black' : ''
                }`}
              >
                <div className="w-[42%] border-l border-black py-1.5 px-1 bg-[#f8fafc] fr023-shaded-meta font-bold flex items-center justify-center whitespace-nowrap">
                  {item.label}
                </div>
                <div
                  className={`w-[58%] py-1.5 px-1.5 font-extrabold flex items-center justify-center ${
                    item.mono ? 'font-mono tabular-nums' : ''
                  }`}
                >
                  {item.value}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Row 3: Customizable Official Cutting Table */}
        <table
          className="w-full border-collapse text-center"
          style={{ marginTop: 0, fontSize: fontSizeTable }}
        >
          <thead>
            <tr className="bg-white">
              {prefs.columns.rowIndex && (
                <th
                  rowSpan={hasGroupRow ? 2 : 1}
                  className={`border border-black border-r-0 ${cellPadClass} font-bold bg-white w-[32px]`}
                >
                  ردیف
                </th>
              )}
              {visibleCoilCols.length > 0 && (
                <th
                  colSpan={visibleCoilCols.length}
                  className={`border border-black ${cellPadClass} font-bold bg-white`}
                >
                  مشخصات رول ورق
                </th>
              )}
              {prefs.columns.partName && (
                <th
                  rowSpan={hasGroupRow ? 2 : 1}
                  className={`border border-black ${cellPadClass} font-bold bg-white`}
                >
                  قطعه مرتبط
                </th>
              )}
              {visibleCutCols.length > 0 && (
                <th
                  colSpan={visibleCutCols.length}
                  className={`border border-black ${cellPadClass} font-bold bg-white`}
                >
                  مشخصات برنامه برش
                </th>
              )}
              {prefs.columns.qcStatus && (
                <th
                  rowSpan={hasGroupRow ? 2 : 1}
                  className={`border border-black ${cellPadClass} font-bold leading-tight bg-white`}
                >
                  وضعیت تایید QC
                </th>
              )}
              {prefs.columns.actualCutCount && (
                <th
                  rowSpan={hasGroupRow ? 2 : 1}
                  className={`border border-black border-l-0 ${cellPadClass} font-bold leading-tight bg-white`}
                >
                  تعداد برش شده
                </th>
              )}
            </tr>

            {hasGroupRow && (
              <tr className="bg-white">
                {prefs.columns.thickness && (
                  <th className={`border border-black ${cellPadClass} font-bold bg-white`}>ضخامت</th>
                )}
                {prefs.columns.coilWidth && (
                  <th className={`border border-black ${cellPadClass} font-bold bg-white`}>عرض رول</th>
                )}
                {prefs.columns.coilSerial && (
                  <th className={`border border-black ${cellPadClass} font-bold bg-white`}>
                    شماره سریال (coil pack)
                  </th>
                )}
                {prefs.columns.sheetGrade && (
                  <th className={`border border-black ${cellPadClass} font-bold bg-white`}>جنس ورق</th>
                )}
                {prefs.columns.materialCode && (
                  <th className={`border border-black ${cellPadClass} font-bold leading-tight bg-white`}>
                    کد مواد اولیه
                  </th>
                )}
                {prefs.columns.cutDimension && (
                  <th className={`border border-black ${cellPadClass} font-bold bg-white`}>ابعاد برش</th>
                )}
                {prefs.columns.sideCut && (
                  <th className={`border border-black ${cellPadClass} font-bold bg-white`}>برش از کنار</th>
                )}
                {prefs.columns.sheetCount && (
                  <th className={`border border-black ${cellPadClass} font-bold bg-white`}>
                    تعداد برگ برش
                  </th>
                )}
                {prefs.columns.cutWeight && (
                  <th className={`border border-black ${cellPadClass} font-bold bg-white`}>وزن برش</th>
                )}
              </tr>
            )}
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
                <tr key={r.id || idx} className="h-[32px]">
                  {prefs.columns.rowIndex && (
                    <td className={`border border-black border-r-0 ${cellPadClass} font-bold tabular-nums`}>
                      {toPersianDigits(idx + 1)}
                    </td>
                  )}
                  {prefs.columns.thickness && (
                    <td className={`border border-black ${cellPadClass} font-bold tabular-nums`}>
                      {toPersianDigits(r.thicknessMm || 0)}
                    </td>
                  )}
                  {prefs.columns.coilWidth && (
                    <td className={`border border-black ${cellPadClass} font-bold tabular-nums`}>
                      {toPersianDigits(r.coilWidthMm || 0)}
                    </td>
                  )}
                  {prefs.columns.coilSerial && (
                    <td className={`border border-black ${cellPadClass} font-bold font-mono tabular-nums`} dir="ltr">
                      {r.coilPackSerial || '—'}
                    </td>
                  )}
                  {prefs.columns.sheetGrade && (
                    <td className={`border border-black ${cellPadClass} font-bold`} dir="ltr">
                      {r.materialGrade || '—'}
                    </td>
                  )}
                  {prefs.columns.materialCode && (
                    <td className={`border border-black ${cellPadClass} font-bold font-mono tabular-nums`}>
                      {toPersianDigits(r.rawMaterialCode || '—')}
                    </td>
                  )}
                  {prefs.columns.partName && (
                    <td className={`border border-black ${cellPadClass} font-bold text-black`}>
                      {displayPartName}
                    </td>
                  )}
                  {prefs.columns.cutDimension && (
                    <td className={`border border-black ${cellPadClass} font-bold tabular-nums`}>
                      {toPersianDigits(r.cutDimensionMm || 0)}
                    </td>
                  )}
                  {prefs.columns.sideCut && (
                    <td className={`border border-black ${cellPadClass} font-bold tabular-nums`}>
                      {r.sideCutMm != null && r.sideCutMm > 0 ? toPersianDigits(r.sideCutMm) : ''}
                    </td>
                  )}
                  {prefs.columns.sheetCount && (
                    <td className={`border border-black ${cellPadClass} font-bold tabular-nums`}>
                      {toPersianDigits(r.sheetCount || 0)}
                    </td>
                  )}
                  {prefs.columns.cutWeight && (
                    <td className={`border border-black ${cellPadClass} font-extrabold tabular-nums`}>
                      {toPersianDigits(Math.round(Number(r.cutWeightKg || 0)))}
                    </td>
                  )}
                  {prefs.columns.qcStatus && (
                    <td className={`border border-black ${cellPadClass} font-bold`}>
                      {r.qcStatus === 'APPROVED'
                        ? 'تایید'
                        : r.qcStatus === 'REJECTED'
                          ? 'مردود'
                          : ''}
                    </td>
                  )}
                  {prefs.columns.actualCutCount && (
                    <td className={`border border-black border-l-0 ${cellPadClass} font-bold tabular-nums`}>
                      {r.actualCutSheets != null && r.actualCutSheets > 0
                        ? toPersianDigits(r.actualCutSheets)
                        : ''}
                    </td>
                  )}
                </tr>
              );
            })}

            {/* Optional Extra Empty Rows (clean — no unwanted zeros unless explicitly enabled) */}
            {Array.from({ length: Math.max(0, prefs.extraEmptyRows) }).map((_, idx) => (
              <tr key={`empty-fr023-${idx}`} className="h-[30px]">
                {visibleColumnsOrdered.map((colKey, colIdx) => (
                  <td
                    key={colKey}
                    className={`border border-black ${
                      colIdx === 0 ? 'border-r-0' : ''
                    } ${colIdx === visibleColumnsOrdered.length - 1 ? 'border-l-0' : ''} ${cellPadClass} font-bold tabular-nums`}
                  >
                    {colKey === 'cutWeight' && prefs.showEmptyRowZeros ? '۰' : '\u00A0'}
                  </td>
                ))}
              </tr>
            ))}

            {/* Shaded Total Consumed Weight Row */}
            {prefs.showTotalRow && (
              <tr className="h-[34px]">
                {cutWeightIndex >= 0 ? (
                  <>
                    {colsBeforeWeight > 0 && (
                      <td
                        colSpan={colsBeforeWeight}
                        className="border border-black border-r-0 px-3 py-1.5 text-center font-extrabold text-[12.5px] bg-[#d1d5db] fr023-shaded-total"
                      >
                        وزن کل رول مصرفه {formatNumber(roundedTotalKg)} (کیلوگرم)
                      </td>
                    )}
                    <td className="border border-black px-1.5 py-1.5 font-extrabold text-[12.5px] tabular-nums bg-white">
                      {toPersianDigits(roundedTotalKg)}
                    </td>
                    {colsAfterWeight > 0 &&
                      Array.from({ length: colsAfterWeight }).map((_, i) => (
                        <td
                          key={`total-tail-${i}`}
                          className={`border border-black ${
                            i === colsAfterWeight - 1 ? 'border-l-0' : ''
                          } px-1 py-1.5 bg-white`}
                        >
                          &nbsp;
                        </td>
                      ))}
                  </>
                ) : (
                  <td
                    colSpan={totalColsCount}
                    className="border border-black border-r-0 border-l-0 px-3 py-1.5 text-center font-extrabold text-[12.5px] bg-[#d1d5db] fr023-shaded-total"
                  >
                    وزن کل رول مصرفه {formatNumber(roundedTotalKg)} (کیلوگرم)
                  </td>
                )}
              </tr>
            )}
          </tbody>
        </table>

        {/* Notes Box */}
        {prefs.showNotesBox && (
          <div className="border-t-[1.5px] border-black px-3 py-2 min-h-[68px] text-[11.5px] leading-relaxed">
            <div className="flex items-center justify-between gap-2 mb-1 flex-wrap">
              <span className="font-bold">توضیحات:</span>
              {prefs.showIssueDocNumbers && issueDocs.length > 0 && (
                <span className="text-[10px] font-semibold text-slate-800 font-mono">
                  شماره حواله خروج انبار (۲۶۱): {issueDocs.join(' | ')}
                </span>
              )}
            </div>
            <div className="whitespace-pre-line font-semibold text-black">
              {customNotes || ' '}
            </div>
          </div>
        )}

        {/* Customizable Approval Signatures */}
        {prefs.showSignaturesBox && visibleSignatures.length > 0 && (
          <div
            className="grid border-t-[1.5px] border-black text-center text-[11.5px] font-bold"
            style={{
              gridTemplateColumns: `repeat(${visibleSignatures.length}, minmax(0, 1fr))`,
            }}
          >
            {visibleSignatures.map((sig, idx) => (
              <div
                key={sig.key}
                className={`${
                  idx < visibleSignatures.length - 1 ? 'border-l border-black' : ''
                } py-2.5 px-2 min-h-[64px] flex items-center justify-center`}
              >
                {sig.label}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bottom Form Identifier Footer */}
      {prefs.showFormCodeFooter && customFormCode.trim() && (
        <div
          className="flex items-center justify-end mt-1 px-1 text-[10.5px] font-bold font-mono"
          dir="ltr"
        >
          <span>{customFormCode}</span>
        </div>
      )}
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
          className="w-full max-w-[1260px] max-h-[94vh] flex flex-col bg-white rounded-[var(--fiori-radius-lg)] shadow-[var(--fiori-shadow-dialog)] border border-[var(--fiori-border-default)] overflow-hidden my-auto fiori-modal-panel"
          onClick={e => e.stopPropagation()}
        >
          {/* Top Modal Toolbar */}
          <div className="px-4 py-2.5 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] flex flex-wrap items-center justify-between gap-2 shrink-0 no-print">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border border-[var(--fiori-brand-border)] flex items-center justify-center shrink-0">
                <Printer className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] truncate">
                  پیش‌نمایش و تنظیمات چاپ فرم برنامه برشکاری ورق رول
                </h3>
                <p className="text-[11px] text-[var(--fiori-text-secondary)] truncate">
                  شماره برش{' '}
                  <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">
                    {toPersianDigits(data.cuttingNumber)}
                  </span>
                  {' · '}
                  <span>{isPortrait ? 'قطع عمودی (A4 Portrait)' : 'قطع افقی (A4 Landscape)'}</span>
                  {' · '}
                  <span>
                    {toPersianDigits(visibleColumnsOrdered.length)} ستون از{' '}
                    {toPersianDigits(COLUMN_META.length)}
                  </span>
                  {issueDocs.length > 0 && (
                    <span className="mr-2 inline-flex items-center gap-1 text-emerald-700 font-medium">
                      <CheckCircle2 className="w-3 h-3" />
                      حواله ۲۶۱
                    </span>
                  )}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {/* Quick Orientation Switcher right in toolbar */}
              <div className="inline-flex rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setPrefs(p => ({ ...p, orientation: 'landscape' }))}
                  className={`px-2.5 py-1 rounded text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                    prefs.orientation === 'landscape'
                      ? 'bg-[var(--fiori-brand)] text-white'
                      : 'text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)]'
                  }`}
                >
                  <RectangleHorizontal className="w-3.5 h-3.5" />
                  <span>افقی</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrefs(p => ({ ...p, orientation: 'portrait' }))}
                  className={`px-2.5 py-1 rounded text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                    prefs.orientation === 'portrait'
                      ? 'bg-[var(--fiori-brand)] text-white'
                      : 'text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)]'
                  }`}
                >
                  <RectangleVertical className="w-3.5 h-3.5" />
                  <span>عمودی</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowSettingsPanel(s => !s)}
                className={`px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                  showSettingsPanel
                    ? 'bg-[var(--fiori-brand-bg)] border-[var(--fiori-brand-border)] text-[var(--fiori-brand)]'
                    : 'bg-white border-[var(--fiori-border-default)] text-[var(--fiori-text-primary)]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>تنظیمات ستون و متن</span>
              </button>

              <button
                type="button"
                onClick={() => window.print()}
                className="sap-btn-emphasized inline-flex items-center gap-1.5 px-4 py-1.5 text-xs cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>چاپ ({isPortrait ? 'A4 عمودی' : 'A4 افقی'})</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="sap-btn-standard inline-flex items-center gap-1 px-2.5 py-1.5 text-xs cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>بستن</span>
              </button>
            </div>
          </div>

          {/* Collapsible Rich Print Customization Panel */}
          {showSettingsPanel && (
            <div className="bg-[var(--fiori-bg-surface)] border-b border-[var(--fiori-border-default)] px-4 py-3 space-y-2.5 shrink-0 no-print">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--fiori-border-subtle)] pb-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setSettingsTab('layout')}
                    className={`px-2.5 py-1 rounded text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                      settingsTab === 'layout'
                        ? 'bg-[var(--fiori-brand)] text-white'
                        : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border border-[var(--fiori-border-default)]'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>صفحه، فونت و نام قطعه</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSettingsTab('columns')}
                    className={`px-2.5 py-1 rounded text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                      settingsTab === 'columns'
                        ? 'bg-[var(--fiori-brand)] text-white'
                        : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border border-[var(--fiori-border-default)]'
                    }`}
                  >
                    <Columns3 className="w-3.5 h-3.5" />
                    <span>انتخاب ستون‌ها ({toPersianDigits(visibleColumnsOrdered.length)})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSettingsTab('sections')}
                    className={`px-2.5 py-1 rounded text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                      settingsTab === 'sections'
                        ? 'bg-[var(--fiori-brand)] text-white'
                        : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border border-[var(--fiori-border-default)]'
                    }`}
                  >
                    <Type className="w-3.5 h-3.5" />
                    <span>حذف/نمایش بخش‌ها و ویرایش متون</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={applyPortraitPreset}
                    className="px-2 py-1 rounded border border-[var(--fiori-border-default)] bg-white hover:bg-[var(--fiori-bg-hover)] text-[11px] font-semibold text-[var(--fiori-text-primary)] cursor-pointer"
                    title="چیدمان بهینه عمودی با ستون‌های ضروری"
                  >
                    پیش‌تنظیم عمودی فشرده
                  </button>
                  <button
                    type="button"
                    onClick={resetAllPrefs}
                    className="px-2 py-1 rounded border border-[var(--fiori-border-default)] bg-white hover:bg-[var(--fiori-bg-hover)] text-[11px] font-medium text-[var(--fiori-text-secondary)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>پیش‌فرض رسمی</span>
                  </button>
                </div>
              </div>

              {/* TAB 1: PAGE LAYOUT & FONT */}
              {settingsTab === 'layout' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs items-end">
                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                      جهت چاپ (Orientation)
                    </label>
                    <select
                      value={prefs.orientation}
                      onChange={e =>
                        setPrefs(p => ({ ...p, orientation: e.target.value as PrintOrientation }))
                      }
                      className="w-full bg-white border border-[var(--fiori-border-input)] rounded px-2.5 py-1.5 text-xs font-semibold"
                    >
                      <option value="landscape">افقی (A4 Landscape)</option>
                      <option value="portrait">عمودی (A4 Portrait)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                      اندازه قلم جدول
                    </label>
                    <select
                      value={prefs.fontScale}
                      onChange={e =>
                        setPrefs(p => ({ ...p, fontScale: e.target.value as PrintFontScale }))
                      }
                      className="w-full bg-white border border-[var(--fiori-border-input)] rounded px-2.5 py-1.5 text-xs font-semibold"
                    >
                      <option value="compact">کوچک (فشرده)</option>
                      <option value="normal">استاندارد</option>
                      <option value="large">بزرگ و خوانا</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                      حاشیه کاغذ
                    </label>
                    <select
                      value={prefs.marginSize}
                      onChange={e =>
                        setPrefs(p => ({ ...p, marginSize: e.target.value as PrintMarginSize }))
                      }
                      className="w-full bg-white border border-[var(--fiori-border-input)] rounded px-2.5 py-1.5 text-xs font-semibold"
                    >
                      <option value="narrow">کم (۵ میلی‌متر)</option>
                      <option value="normal">متوسط (۸ میلی‌متر)</option>
                      <option value="wide">زیاد (۱۲ میلی‌متر)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                      ردیف‌های خالی اضافه
                    </label>
                    <select
                      value={prefs.extraEmptyRows}
                      onChange={e =>
                        setPrefs(p => ({ ...p, extraEmptyRows: Number(e.target.value) || 0 }))
                      }
                      className="w-full bg-white border border-[var(--fiori-border-input)] rounded px-2.5 py-1.5 text-xs font-semibold"
                    >
                      <option value={0}>بدون ردیف خالی (۰)</option>
                      <option value={1}>۱ ردیف خالی</option>
                      <option value={2}>۲ ردیف خالی</option>
                      <option value={3}>۳ ردیف خالی</option>
                      <option value={5}>۵ ردیف خالی</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                      نحوه نمایش نام قطعه
                    </label>
                    <PartDisplayModeToggle
                      value={printNameMode}
                      onChange={setPrintNameMode}
                      compact
                      size="xs"
                    />
                  </div>
                </div>
              )}

              {/* TAB 2: COLUMN VISIBILITY TOGGLES */}
              {settingsTab === 'columns' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--fiori-text-secondary)]">
                    <span>تیک هر ستونی را که نمی‌خواهید روی برگه چاپ شود بردارید:</span>
                    <button
                      type="button"
                      onClick={applyAllColumnsPreset}
                      className="text-[var(--fiori-brand)] font-semibold hover:underline cursor-pointer"
                    >
                      انتخاب همه ۱۳ ستون
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {COLUMN_META.map(col => {
                      const active = prefs.columns[col.key];
                      return (
                        <label
                          key={col.key}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border text-xs font-medium cursor-pointer select-none transition-colors ${
                            active
                              ? 'bg-[var(--fiori-brand-bg)] border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] font-semibold'
                              : 'bg-white border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)] line-through opacity-75'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={active}
                            onChange={() => toggleColumn(col.key)}
                            className="w-3.5 h-3.5 accent-[var(--fiori-brand)] cursor-pointer"
                          />
                          <span>{col.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* TAB 3: SECTION VISIBILITY & LIVE TEXT EDITING */}
              {settingsTab === 'sections' && (
                <div className="space-y-3 text-xs">
                  {/* Section Visibility Checkboxes */}
                  <div className="flex flex-wrap gap-2">
                    {(
                      [
                        { key: 'showLogo', label: 'لوگو و نام شرکت' },
                        { key: 'showMetaBar', label: 'نوار مشخصات بالا' },
                        { key: 'showTotalRow', label: 'ردیف جمع کل وزن' },
                        { key: 'showNotesBox', label: 'کادر توضیحات' },
                        { key: 'showIssueDocNumbers', label: 'شماره حواله خروج انبار (۲۶۱)' },
                        { key: 'showSignaturesBox', label: 'کادر امضاها' },
                        { key: 'showFormCodeFooter', label: 'کد فرم پایین صفحه' },
                      ] as const
                    ).map(sec => (
                      <label
                        key={sec.key}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] font-semibold cursor-pointer select-none ${
                          prefs[sec.key]
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                            : 'bg-white border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={prefs[sec.key]}
                          onChange={e =>
                            setPrefs(p => ({ ...p, [sec.key]: e.target.checked }))
                          }
                          className="w-3.5 h-3.5 accent-emerald-700 cursor-pointer"
                        />
                        <span>{sec.label}</span>
                      </label>
                    ))}
                  </div>

                  {/* Individual Meta Fields + Individual Signatures */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 pt-1 border-t border-[var(--fiori-border-subtle)]">
                    {prefs.showMetaBar && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] font-bold text-[var(--fiori-text-secondary)] ml-1">
                          فیلدهای سربرگ:
                        </span>
                        {(
                          [
                            { key: 'dayOfWeek', label: 'روز' },
                            { key: 'date', label: 'تاریخ' },
                            { key: 'operatorCode', label: 'کد اپراتور' },
                            { key: 'cuttingNumber', label: 'شماره برش' },
                          ] as const
                        ).map(mf => (
                          <label
                            key={mf.key}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--fiori-border-default)] bg-white text-[11px] cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={prefs.metaFields[mf.key]}
                              onChange={e =>
                                setPrefs(p => ({
                                  ...p,
                                  metaFields: { ...p.metaFields, [mf.key]: e.target.checked },
                                }))
                              }
                              className="w-3 h-3 accent-[var(--fiori-brand)]"
                            />
                            <span>{mf.label}</span>
                          </label>
                        ))}
                      </div>
                    )}

                    {prefs.showSignaturesBox && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] font-bold text-[var(--fiori-text-secondary)] ml-1">
                          امضاها:
                        </span>
                        {SIGNATURE_META.map(sig => (
                          <label
                            key={sig.key}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--fiori-border-default)] bg-white text-[11px] cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={prefs.signatures[sig.key]}
                              onChange={e =>
                                setPrefs(p => ({
                                  ...p,
                                  signatures: { ...p.signatures, [sig.key]: e.target.checked },
                                }))
                              }
                              className="w-3 h-3 accent-[var(--fiori-brand)]"
                            />
                            <span>{sig.label.replace('امضا ', '')}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Direct Text Overrides before printing */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-1 border-t border-[var(--fiori-border-subtle)]">
                    <div>
                      <label className="block text-[10.5px] text-[var(--fiori-text-secondary)] mb-0.5">
                        عنوان فرم
                      </label>
                      <input
                        type="text"
                        value={prefs.formTitle}
                        onChange={e => setPrefs(p => ({ ...p, formTitle: e.target.value }))}
                        className="w-full bg-white border border-[var(--fiori-border-input)] rounded px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] text-[var(--fiori-text-secondary)] mb-0.5">
                        نام شرکت زیر لوگو
                      </label>
                      <input
                        type="text"
                        value={prefs.companyName}
                        onChange={e => setPrefs(p => ({ ...p, companyName: e.target.value }))}
                        className="w-full bg-white border border-[var(--fiori-border-input)] rounded px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] text-[var(--fiori-text-secondary)] mb-0.5">
                        کد اپراتور روی برگه
                      </label>
                      <input
                        type="text"
                        value={customOperatorCode}
                        onChange={e => setCustomOperatorCode(e.target.value)}
                        placeholder="مثلاً OP-12"
                        className="w-full bg-white border border-[var(--fiori-border-input)] rounded px-2 py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] text-[var(--fiori-text-secondary)] mb-0.5">
                        کد فرم پایین صفحه
                      </label>
                      <input
                        type="text"
                        value={customFormCode}
                        onChange={e => setCustomFormCode(e.target.value)}
                        className="w-full bg-white border border-[var(--fiori-border-input)] rounded px-2 py-1 text-xs font-mono"
                        dir="ltr"
                      />
                    </div>
                    {prefs.showNotesBox && (
                      <div className="sm:col-span-2 lg:col-span-4">
                        <label className="block text-[10.5px] text-[var(--fiori-text-secondary)] mb-0.5">
                          متن توضیحات چاپ (قابل ویرایش یا پاک‌کردن پیش از چاپ)
                        </label>
                        <input
                          type="text"
                          value={customNotes}
                          onChange={e => setCustomNotes(e.target.value)}
                          placeholder="متن دلخواه برای چاپ در کادر توضیحات (در صورت خالی بودن چیزی چاپ نمی‌شود)..."
                          className="w-full bg-white border border-[var(--fiori-border-input)] rounded px-2.5 py-1 text-xs"
                        />
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* On-Screen Live Preview of Sheet */}
          <div className="flex-1 overflow-auto p-3 sm:p-5 bg-slate-200/70">
            {renderFr023Sheet(false)}
          </div>
        </div>
      </div>

      {/* Dedicated Direct-to-Body Print Portal */}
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
