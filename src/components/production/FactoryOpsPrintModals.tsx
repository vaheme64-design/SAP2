import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Printer,
  X,
  RectangleHorizontal,
  RectangleVertical,
  SlidersHorizontal,
  RotateCcw,
} from 'lucide-react';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { buildCode128SvgData, buildQrSvgPath } from '../../utils/qrAndBarcodeSvg';
import {
  getPartShopFloorAlias,
  PartDisplayNameMode,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';
import { PartDisplayModeToggle } from '../common/PartDisplayModeToggle';

/* ============================================================================
 * SHARED CLIENT-SIDE INTERFACES FOR FACTORY OPS PRINT MODALS
 * ============================================================================ */

export interface PrintableSubcontractReturn {
  id: string;
  receiptNumber: string;
  receivedDate: string;
  receivedGoodQty: number;
  vendorScrapQty: number;
  reworkQty: number;
  missingQty: number;
  receivedWeightKg?: number;
  driverOrWaybill?: string;
  inventoryDocNumber?: string;
  scrapDocNumber?: string;
  receivedBy: string;
  notes?: string;
}

export interface PrintableSubcontractOrder {
  id: string;
  dispatchNumber: string;
  vendorName: string;
  vendorPhone?: string;
  processType: string;
  processLabelFa: string;
  partId: string;
  partCode: string;
  partName: string;
  moNumber?: string | null;
  sentQty: number;
  sentWeightKg?: number;
  unitPriceRial?: number;
  palletCount: number;
  dispatchDate: string;
  expectedReturnDate: string;
  driverName?: string;
  vehiclePlate?: string;
  warehouseName: string;
  dispatchInventoryDocNumber?: string;
  returns: PrintableSubcontractReturn[];
  totalGoodReturned: number;
  totalVendorScrap: number;
  totalReworkReturned: number;
  totalMissingQty: number;
  pendingQty: number;
  status: string;
  createdBy: string;
  notes?: string;
  isOverdue?: boolean;
  overdueDays?: number;
}

export interface PrintableQrTagPayload {
  kind: 'SUBCONTRACT_PALLET' | 'NCR_QUARANTINE' | 'OFFCUT_REMNANT';
  code: string;
  qrPayload: string;
  titleFa: string;
  subtitleFa: string;
  primaryMetricLabel: string;
  primaryMetricValue: string;
  secondaryMetricLabel: string;
  secondaryMetricValue: string;
  locationLabel: string;
  locationValue: string;
  dateValue: string;
  referenceLabel: string;
  referenceValue: string;
  alertNote?: string;
  extraNotes?: string;
}

export interface PrintableMorningBriefData {
  generatedAt: string;
  kpis: {
    activeMosCount: number;
    overdueMosCount: number;
    pendingAtSubcontractorsQty: number;
    overdueSubcontractsCount: number;
    openNcrsCount: number;
    quarantinedPiecesCount: number;
    overdueDiePmCount: number;
    warningDiePmCount: number;
    availableOffcutWeightKg: number;
    recentDowntimeMinutes: number;
  };
  alerts: Array<{
    id: string;
    severity: 'CRITICAL' | 'WARNING' | 'INFO';
    category: string;
    title: string;
    detail: string;
  }>;
  handovers: Array<{
    id: string;
    handoverDate: string;
    fromShift: string;
    toShift: string;
    outgoingSupervisor: string;
    incomingSupervisor?: string | null;
    acknowledgedAt?: string | null;
    priorityLevel: 'NORMAL' | 'HIGH' | 'CRITICAL';
    urgentMos?: string;
    machineAndDieNotes?: string;
    qualityAndSubcontractNotes?: string;
    generalNotes: string;
  }>;
  recentDowntime: Array<{
    id: string;
    machineName: string;
    reasonLabelFa: string;
    durationMinutes: number;
    operatorName: string;
  }>;
}

/* ============================================================================
 * 1. SUBCONTRACT DISPATCH & PACKING LIST PRINT MODAL
 * ============================================================================ */

const SUB_PRINT_PREFS_KEY = 'kpims_subcontract_print_prefs_v1';

interface SubPrintPrefs {
  orientation: 'portrait' | 'landscape';
  showHeaderLogo: boolean;
  showQrAndBarcode: boolean;
  showDriverBand: boolean;
  showReturnHistory: boolean;
  showNotes: boolean;
  showSignatures: boolean;
  cols: {
    row: boolean;
    partCode: boolean;
    partName: boolean;
    process: boolean;
    moNumber: boolean;
    sentQty: boolean;
    weight: boolean;
    pallets: boolean;
    pending: boolean;
  };
}

const DEFAULT_SUB_PRINT_PREFS: SubPrintPrefs = {
  orientation: 'landscape',
  showHeaderLogo: true,
  showQrAndBarcode: true,
  showDriverBand: true,
  showReturnHistory: true,
  showNotes: true,
  showSignatures: true,
  cols: {
    row: true,
    partCode: true,
    partName: true,
    process: true,
    moNumber: true,
    sentQty: true,
    weight: true,
    pallets: true,
    pending: true,
  },
};

function loadSubPrintPrefs(): SubPrintPrefs {
  try {
    const raw = window.localStorage.getItem(SUB_PRINT_PREFS_KEY);
    if (!raw) return DEFAULT_SUB_PRINT_PREFS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_SUB_PRINT_PREFS,
      ...parsed,
      cols: { ...DEFAULT_SUB_PRINT_PREFS.cols, ...(parsed.cols || {}) },
    };
  } catch {
    return DEFAULT_SUB_PRINT_PREFS;
  }
}

export const SubcontractDispatchPrintModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  order: PrintableSubcontractOrder | null;
}> = ({ isOpen, onClose, order }) => {
  const { mode: globalPartMode } = usePartDisplayMode();
  const [nameMode, setNameMode] = useState<PartDisplayNameMode>(globalPartMode);
  const [prefs, setPrefs] = useState<SubPrintPrefs>(() => loadSubPrintPrefs());
  const [showConfig, setShowConfig] = useState(false);
  const [customTitle, setCustomTitle] = useState('حواله ارسال قطعات به پیمانکار و پکینگ‌لیست (برون‌سپاری)');
  const [customDocCode, setCustomDocCode] = useState('FR-SUB-01');
  const [customNotes, setCustomNotes] = useState('');

  useEffect(() => {
    if (isOpen && order) {
      setNameMode(globalPartMode);
      setCustomNotes(
        order.notes ||
          'پیمانکار محترم، لطفاً هنگام برگشت قطعات این حواله را به همراه تعداد پالت و تفکیک سالم/ضایعات به انبار تحویل نمایید.',
      );
    }
  }, [isOpen, order, globalPartMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SUB_PRINT_PREFS_KEY, JSON.stringify(prefs));
    } catch {
      // ignore storage errors
    }
  }, [prefs]);

  useEffect(() => {
    if (!isOpen || !order || typeof document === 'undefined') return;
    const styleId = 'kpims-factory-ops-sub-print-page';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `
      @media print {
        @page {
          size: A4 ${prefs.orientation};
          margin: 8mm;
        }
      }
    `;
    return () => {
      if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    };
  }, [isOpen, order, prefs.orientation]);

  const qrData = useMemo(() => {
    if (!order) return null;
    return buildQrSvgPath(`KPIMS:SUB:${order.dispatchNumber}`, 2);
  }, [order]);

  const barcodeData = useMemo(() => {
    if (!order) return null;
    return buildCode128SvgData(order.dispatchNumber, 8);
  }, [order]);

  if (!isOpen || !order) return null;

  const displayPartName = resolvePartDisplayName(
    {
      partId: order.partId,
      partCode: order.partCode,
      partName: order.partName,
      shopFloorAlias: getPartShopFloorAlias({ partId: order.partId, partCode: order.partCode }),
    },
    nameMode,
  );

  const toggleCol = (key: keyof SubPrintPrefs['cols']) => {
    setPrefs(prev => ({ ...prev, cols: { ...prev.cols, [key]: !prev.cols[key] } }));
  };

  const sheetNode = (
    <div
      className="kpims-traveler-sheet-root bg-white text-black border border-black"
      dir="rtl"
      style={{
        fontFamily: 'Vazirmatn, Tahoma, sans-serif',
        width: prefs.orientation === 'landscape' ? '277mm' : '192mm',
        maxWidth: '100%',
        margin: '0 auto',
        padding: '10px 14px',
        boxSizing: 'border-box',
      }}
    >
      {/* Header Table */}
      <table className="w-full border-collapse border border-black text-xs mb-2">
        <tbody>
          <tr>
            {prefs.showHeaderLogo && (
              <td className="border border-black p-2 text-center w-36 align-middle">
                <div className="w-12 h-12 rounded-full border-2 border-black mx-auto flex flex-col items-center justify-center leading-tight">
                  <span className="font-extrabold text-[11px]">KAS</span>
                  <span className="text-[7px] font-semibold">KOSAR</span>
                </div>
                <div className="text-[10px] font-bold mt-1">کوثر صنعت ابرار</div>
              </td>
            )}
            <td className="border border-black p-2.5 text-center bg-slate-100 align-middle">
              <div className="text-base font-extrabold">{customTitle}</div>
              <div className="text-[11px] text-slate-700 mt-1">
                پیمانکار: <span className="font-bold text-black">{order.vendorName}</span>
                {order.vendorPhone ? ` · تلفن: ${toPersianDigits(order.vendorPhone)}` : ''}
              </div>
            </td>
            <td className="border border-black p-2 w-56 align-middle text-[11px] leading-5">
              <div className="flex justify-between">
                <span>شماره حواله:</span>
                <span className="font-mono font-bold">{order.dispatchNumber}</span>
              </div>
              <div className="flex justify-between">
                <span>تاریخ ارسال:</span>
                <span className="font-bold tabular-nums">{formatToJalali(order.dispatchDate)}</span>
              </div>
              <div className="flex justify-between">
                <span>موعد برگشت:</span>
                <span className="font-bold tabular-nums">{formatToJalali(order.expectedReturnDate)}</span>
              </div>
              <div className="flex justify-between">
                <span>سند انبار (۳۱۱):</span>
                <span className="font-mono">{order.dispatchInventoryDocNumber || '—'}</span>
              </div>
            </td>
            {prefs.showQrAndBarcode && qrData && (
              <td className="border border-black p-1.5 w-24 text-center align-middle">
                <svg
                  viewBox={`0 0 ${qrData.size} ${qrData.size}`}
                  className="w-16 h-16 mx-auto"
                  shapeRendering="crispEdges"
                >
                  <rect width={qrData.size} height={qrData.size} fill="#ffffff" />
                  <path d={qrData.pathData} fill="#000000" />
                </svg>
                <div className="text-[9px] font-mono font-bold mt-0.5">{order.dispatchNumber}</div>
              </td>
            )}
          </tr>
        </tbody>
      </table>

      {/* Driver & Warehouse Info Band */}
      {prefs.showDriverBand && (
        <div className="grid grid-cols-4 border border-black text-[11px] mb-2">
          <div className="border-l border-black p-1.5">
            <span className="text-slate-600">انبار مبدأ: </span>
            <span className="font-bold">{order.warehouseName}</span>
          </div>
          <div className="border-l border-black p-1.5">
            <span className="text-slate-600">نام راننده / تحویل‌گیرنده: </span>
            <span className="font-bold">{order.driverName || '—'}</span>
          </div>
          <div className="border-l border-black p-1.5">
            <span className="text-slate-600">پلاک خودرو: </span>
            <span className="font-bold">{order.vehiclePlate || '—'}</span>
          </div>
          <div className="p-1.5">
            <span className="text-slate-600">صادرکننده: </span>
            <span className="font-bold">{order.createdBy}</span>
          </div>
        </div>
      )}

      {/* Main Packing List Table */}
      <table className="w-full border-collapse border border-black text-[11px] mb-2">
        <thead>
          <tr className="bg-slate-200 font-bold text-center">
            {prefs.cols.row && <th className="border border-black px-1.5 py-1.5 w-10">ردیف</th>}
            {prefs.cols.partCode && <th className="border border-black px-2 py-1.5">کد قطعه</th>}
            {prefs.cols.partName && <th className="border border-black px-2 py-1.5">شرح قطعه</th>}
            {prefs.cols.process && <th className="border border-black px-2 py-1.5">نوع خدمات پیمانکاری</th>}
            {prefs.cols.moNumber && <th className="border border-black px-2 py-1.5">شماره MO</th>}
            {prefs.cols.sentQty && <th className="border border-black px-2 py-1.5">تعداد ارسالی</th>}
            {prefs.cols.weight && <th className="border border-black px-2 py-1.5">وزن (kg)</th>}
            {prefs.cols.pallets && <th className="border border-black px-2 py-1.5">تعداد پالت/بسته</th>}
            {prefs.cols.pending && <th className="border border-black px-2 py-1.5">مانده نزد پیمانکار</th>}
          </tr>
        </thead>
        <tbody>
          <tr className="text-center">
            {prefs.cols.row && <td className="border border-black px-1.5 py-2 tabular-nums">۱</td>}
            {prefs.cols.partCode && (
              <td className="border border-black px-2 py-2 font-mono font-bold">{order.partCode}</td>
            )}
            {prefs.cols.partName && (
              <td className="border border-black px-2 py-2 font-bold text-right">{displayPartName}</td>
            )}
            {prefs.cols.process && (
              <td className="border border-black px-2 py-2">{order.processLabelFa}</td>
            )}
            {prefs.cols.moNumber && (
              <td className="border border-black px-2 py-2 font-mono">{order.moNumber || '—'}</td>
            )}
            {prefs.cols.sentQty && (
              <td className="border border-black px-2 py-2 font-bold tabular-nums">
                {formatNumber(order.sentQty)} عدد
              </td>
            )}
            {prefs.cols.weight && (
              <td className="border border-black px-2 py-2 tabular-nums">
                {order.sentWeightKg ? `${formatNumber(order.sentWeightKg)} کیلوگرم` : '—'}
              </td>
            )}
            {prefs.cols.pallets && (
              <td className="border border-black px-2 py-2 tabular-nums">
                {formatNumber(order.palletCount)} پالت
              </td>
            )}
            {prefs.cols.pending && (
              <td className="border border-black px-2 py-2 font-bold tabular-nums">
                {formatNumber(order.pendingQty)} عدد
              </td>
            )}
          </tr>
        </tbody>
      </table>

      {/* Return & Discrepancy Reconciliation Table */}
      {prefs.showReturnHistory && (
        <div className="mb-2">
          <div className="text-[11px] font-bold mb-1">
            جدول کنترل برگشتی‌ها و تطبیق مغایرت (سالم / ضایعات پیمانکار / دوباره‌کاری / کسری)
          </div>
          <table className="w-full border-collapse border border-black text-[10.5px]">
            <thead>
              <tr className="bg-slate-100 text-center">
                <th className="border border-black px-1.5 py-1">شماره رسید برگشت</th>
                <th className="border border-black px-1.5 py-1">تاریخ</th>
                <th className="border border-black px-1.5 py-1">سالم برگشتی</th>
                <th className="border border-black px-1.5 py-1">ضایعات پیمانکار</th>
                <th className="border border-black px-1.5 py-1">دوباره‌کاری</th>
                <th className="border border-black px-1.5 py-1">کسری / مفقودی</th>
                <th className="border border-black px-1.5 py-1">سند انبار</th>
                <th className="border border-black px-1.5 py-1">تحویل‌گیرنده / بارنامه</th>
              </tr>
            </thead>
            <tbody>
              {order.returns.length > 0 ? (
                order.returns.map(ret => (
                  <tr key={ret.id} className="text-center">
                    <td className="border border-black px-1.5 py-1 font-mono">{ret.receiptNumber}</td>
                    <td className="border border-black px-1.5 py-1 tabular-nums">{formatToJalali(ret.receivedDate)}</td>
                    <td className="border border-black px-1.5 py-1 font-bold tabular-nums">{formatNumber(ret.receivedGoodQty)}</td>
                    <td className="border border-black px-1.5 py-1 tabular-nums">{formatNumber(ret.vendorScrapQty)}</td>
                    <td className="border border-black px-1.5 py-1 tabular-nums">{formatNumber(ret.reworkQty)}</td>
                    <td className="border border-black px-1.5 py-1 tabular-nums">{formatNumber(ret.missingQty)}</td>
                    <td className="border border-black px-1.5 py-1 font-mono">{ret.inventoryDocNumber || '—'}</td>
                    <td className="border border-black px-1.5 py-1">
                      {ret.receivedBy}
                      {ret.driverOrWaybill ? ` (${ret.driverOrWaybill})` : ''}
                    </td>
                  </tr>
                ))
              ) : (
                <>
                  <tr className="h-6">
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                  </tr>
                  <tr className="h-6">
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                    <td className="border border-black" />
                  </tr>
                </>
              )}
              <tr className="bg-slate-100 font-bold text-center">
                <td colSpan={2} className="border border-black px-1.5 py-1">
                  جمع کل برگشتی تا این لحظه
                </td>
                <td className="border border-black px-1.5 py-1 tabular-nums">{formatNumber(order.totalGoodReturned)}</td>
                <td className="border border-black px-1.5 py-1 tabular-nums">{formatNumber(order.totalVendorScrap)}</td>
                <td className="border border-black px-1.5 py-1 tabular-nums">{formatNumber(order.totalReworkReturned)}</td>
                <td className="border border-black px-1.5 py-1 tabular-nums">{formatNumber(order.totalMissingQty)}</td>
                <td colSpan={2} className="border border-black px-1.5 py-1 tabular-nums">
                  مانده نزد پیمانکار: {formatNumber(order.pendingQty)} عدد
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* Notes & Barcode Footer */}
      {prefs.showNotes && (
        <div className="border border-black p-2 text-[11px] mb-2 min-h-[42px] flex items-center justify-between gap-4">
          <div>
            <span className="font-bold">توضیحات: </span>
            <span>{customNotes}</span>
          </div>
          {prefs.showQrAndBarcode && barcodeData && (
            <div className="shrink-0 text-center">
              <svg
                viewBox={`0 0 ${barcodeData.width} 28`}
                className="h-7 w-36"
                preserveAspectRatio="none"
              >
                <rect width={barcodeData.width} height={28} fill="#ffffff" />
                {barcodeData.bars.map((b, idx) => (
                  <rect key={idx} x={b.x} y={0} width={b.w} height={28} fill="#000000" />
                ))}
              </svg>
            </div>
          )}
        </div>
      )}

      {/* Signatures */}
      {prefs.showSignatures && (
        <div className="grid grid-cols-4 border border-black text-[11px] text-center">
          <div className="border-l border-black p-2 h-16 flex flex-col justify-between">
            <span className="font-bold">امضا مسئول انبار (تحویل‌دهنده)</span>
            <span className="text-[9px] text-slate-500">تاریخ و ساعت خروج</span>
          </div>
          <div className="border-l border-black p-2 h-16 flex flex-col justify-between">
            <span className="font-bold">امضا کنترل کیفیت (QC)</span>
            <span className="text-[9px] text-slate-500">تایید وضعیت پیش از ارسال</span>
          </div>
          <div className="border-l border-black p-2 h-16 flex flex-col justify-between">
            <span className="font-bold">امضا راننده / حمل‌ونقل</span>
            <span className="text-[9px] text-slate-500">دریافت صحیح تعداد پالت</span>
          </div>
          <div className="p-2 h-16 flex flex-col justify-between">
            <span className="font-bold">امضا و مهر پیمانکار</span>
            <span className="text-[9px] text-slate-500">تایید دریافت قطعات</span>
          </div>
        </div>
      )}

      <div className="flex justify-between items-center text-[9px] text-slate-600 mt-1">
        <span>کد فرم: {customDocCode}</span>
        <span>تاریخ چاپ: {formatToJalali(new Date().toISOString())}</span>
      </div>
    </div>
  );

  const portal = (
    <div className="kpims-traveler-print-portal fixed inset-0 z-[1200] bg-slate-900/60 flex flex-col overflow-hidden">
      {/* Screen Toolbar */}
      <div
        className="print:hidden bg-white border-b border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0"
        dir="rtl"
      >
        <div className="flex items-center gap-3">
          <span className="text-sm font-bold text-slate-900 whitespace-nowrap">
            پیش‌نمایش چاپ حواله پیمانکار و پکینگ‌لیست ({order.dispatchNumber})
          </span>
          <PartDisplayModeToggle compact size="xs" value={nameMode} onChange={setNameMode} />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Orientation Switcher */}
          <div className="flex items-center bg-slate-100 rounded-md p-0.5 border border-slate-200">
            <button
              type="button"
              onClick={() => setPrefs(p => ({ ...p, orientation: 'landscape' }))}
              className={`flex items-center gap-1 px-2.5 py-1 text-xs rounded whitespace-nowrap transition-colors ${
                prefs.orientation === 'landscape'
                  ? 'bg-white text-slate-900 font-semibold shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <RectangleHorizontal className="w-3.5 h-3.5" />
              افقی (A4)
            </button>
            <button
              type="button"
              onClick={() => setPrefs(p => ({ ...p, orientation: 'portrait' }))}
              className={`flex items-center gap-1 px-2.5 py-1 text-xs rounded whitespace-nowrap transition-colors ${
                prefs.orientation === 'portrait'
                  ? 'bg-white text-slate-900 font-semibold shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <RectangleVertical className="w-3.5 h-3.5" />
              عمودی (A4)
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowConfig(v => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap transition-colors ${
              showConfig
                ? 'bg-blue-50 border-blue-300 text-blue-800'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            تنظیم ستون‌ها و متن
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-blue-600 text-white hover:bg-blue-700 whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            چاپ مستقیم ({prefs.orientation === 'landscape' ? 'A4 افقی' : 'A4 عمودی'})
          </button>

          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-md border border-slate-300 text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            <X className="w-3.5 h-3.5" />
            بستن
          </button>
        </div>
      </div>

      {/* Collapsible Print Customization Drawer */}
      {showConfig && (
        <div
          className="print:hidden bg-slate-50 border-b border-slate-200 px-4 py-3 text-xs shrink-0"
          dir="rtl"
        >
          <div className="max-w-6xl mx-auto space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-800">انتخاب ستون‌ها و بخش‌های قابل چاپ</span>
              <button
                type="button"
                onClick={() => setPrefs(DEFAULT_SUB_PRINT_PREFS)}
                className="flex items-center gap-1 text-slate-600 hover:text-slate-900"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                بازنشانی پیش‌فرض
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <div className="text-[11px] font-semibold text-slate-600 mb-1.5">ستون‌های جدول پکینگ‌لیست:</div>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      ['row', 'ردیف'],
                      ['partCode', 'کد قطعه'],
                      ['partName', 'نام قطعه'],
                      ['process', 'فرآیند پیمانکاری'],
                      ['moNumber', 'شماره MO'],
                      ['sentQty', 'تعداد ارسالی'],
                      ['weight', 'وزن'],
                      ['pallets', 'تعداد پالت'],
                      ['pending', 'مانده نزد پیمانکار'],
                    ] as Array<[keyof SubPrintPrefs['cols'], string]>
                  ).map(([k, label]) => (
                    <label
                      key={k}
                      className="inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded px-2 py-1 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={prefs.cols[k]}
                        onChange={() => toggleCol(k)}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-[11px] font-semibold text-slate-600 mb-1.5">بخش‌های فرم چاپی:</div>
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      ['showHeaderLogo', 'لوگو شرکت'],
                      ['showQrAndBarcode', 'کد QR و بارکد'],
                      ['showDriverBand', 'اطلاعات راننده و خودرو'],
                      ['showReturnHistory', 'جدول تطبیق برگشتی'],
                      ['showNotes', 'کادر توضیحات'],
                      ['showSignatures', 'جدول امضاها'],
                    ] as const
                  ).map(([k, label]) => (
                    <label
                      key={k}
                      className="inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded px-2 py-1 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={prefs[k]}
                        onChange={() => setPrefs(p => ({ ...p, [k]: !p[k] }))}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-600 mb-1">عنوان فرم چاپی:</label>
                <input
                  type="text"
                  value={customTitle}
                  onChange={e => setCustomTitle(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-600 mb-1">کد فرم:</label>
                <input
                  type="text"
                  value={customDocCode}
                  onChange={e => setCustomDocCode(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-600 mb-1">متن توضیحات چاپ:</label>
                <input
                  type="text"
                  value={customNotes}
                  onChange={e => setCustomNotes(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded text-xs"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Preview Canvas */}
      <div className="flex-1 overflow-auto p-6 bg-slate-200/70 print:p-0 print:bg-white print:overflow-visible">
        {sheetNode}
      </div>
    </div>
  );

  return createPortal(portal, document.body);
};

/* ============================================================================
 * 2. SCANNABLE QR TRACKING TAG PRINT MODAL (PALLET / QUARANTINE NCR / OFFCUT)
 * ============================================================================ */

export const QrTrackingTagPrintModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  tag: PrintableQrTagPayload | null;
}> = ({ isOpen, onClose, tag }) => {
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [copiesPerPage, setCopiesPerPage] = useState<1 | 2 | 4>(2);
  const [showBarcode, setShowBarcode] = useState(true);
  const [showNotes, setShowNotes] = useState(true);
  const [customNote, setCustomNote] = useState('');

  useEffect(() => {
    if (isOpen && tag) {
      setCustomNote(tag.extraNotes || '');
    }
  }, [isOpen, tag]);

  useEffect(() => {
    if (!isOpen || !tag || typeof document === 'undefined') return;
    const styleId = 'kpims-factory-ops-tag-print-page';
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
      if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    };
  }, [isOpen, tag, orientation]);

  const qr = useMemo(() => (tag ? buildQrSvgPath(tag.qrPayload, 2) : null), [tag]);
  const barcode = useMemo(() => (tag ? buildCode128SvgData(tag.code, 8) : null), [tag]);

  if (!isOpen || !tag || !qr) return null;

  const headerBannerBg =
    tag.kind === 'NCR_QUARANTINE'
      ? 'bg-red-700 text-white'
      : tag.kind === 'OFFCUT_REMNANT'
      ? 'bg-emerald-800 text-white'
      : 'bg-slate-900 text-white';

  const headerTagLabel =
    tag.kind === 'NCR_QUARANTINE'
      ? 'کارت قرمز قرنطینه کیفی (عدم انطباق - NCR)'
      : tag.kind === 'OFFCUT_REMNANT'
      ? 'برچسب ردیابی نوار مازاد / سرکلاف قابل مصرف'
      : 'برچسب پالت و ردیابی برون‌سپاری پیمانکار';

  const renderSingleCard = (index: number) => (
    <div
      key={index}
      className="border-2 border-black bg-white text-black flex flex-col justify-between"
      style={{
        fontFamily: 'Vazirmatn, Tahoma, sans-serif',
        pageBreakInside: 'avoid',
      }}
    >
      {/* Top Banner */}
      <div className={`${headerBannerBg} px-3 py-2 flex items-center justify-between`}>
        <span className="font-extrabold text-xs">{headerTagLabel}</span>
        <span className="font-mono font-bold text-xs">{tag.code}</span>
      </div>

      {/* Main Content */}
      <div className="p-3 flex items-start justify-between gap-3">
        <div className="flex-1 min-w-0 space-y-1.5">
          <div className="text-sm font-extrabold leading-snug">{tag.titleFa}</div>
          <div className="text-xs text-slate-700">{tag.subtitleFa}</div>

          <div className="grid grid-cols-2 gap-1.5 pt-1 text-[11px]">
            <div className="border border-slate-400 px-2 py-1">
              <div className="text-[9.5px] text-slate-600">{tag.primaryMetricLabel}</div>
              <div className="font-bold tabular-nums">{tag.primaryMetricValue}</div>
            </div>
            <div className="border border-slate-400 px-2 py-1">
              <div className="text-[9.5px] text-slate-600">{tag.secondaryMetricLabel}</div>
              <div className="font-bold tabular-nums">{tag.secondaryMetricValue}</div>
            </div>
            <div className="border border-slate-400 px-2 py-1">
              <div className="text-[9.5px] text-slate-600">{tag.locationLabel}</div>
              <div className="font-semibold truncate">{tag.locationValue}</div>
            </div>
            <div className="border border-slate-400 px-2 py-1">
              <div className="text-[9.5px] text-slate-600">{tag.referenceLabel}</div>
              <div className="font-mono font-semibold truncate">{tag.referenceValue}</div>
            </div>
          </div>

          {tag.alertNote && (
            <div className="border border-black bg-slate-100 px-2 py-1 text-[10.5px] font-bold">
              {tag.alertNote}
            </div>
          )}

          {showNotes && customNote && (
            <div className="text-[10px] text-slate-700 pt-0.5">توضیحات: {customNote}</div>
          )}
        </div>

        <div className="shrink-0 flex flex-col items-center border border-slate-300 p-1.5 bg-white">
          <svg
            viewBox={`0 0 ${qr.size} ${qr.size}`}
            className={copiesPerPage === 4 ? 'w-20 h-20' : 'w-24 h-24'}
            shapeRendering="crispEdges"
          >
            <rect width={qr.size} height={qr.size} fill="#ffffff" />
            <path d={qr.pathData} fill="#000000" />
          </svg>
          <span className="text-[9px] font-mono font-bold mt-1">{tag.code}</span>
        </div>
      </div>

      {/* Footer Barcode & Date */}
      <div className="border-t border-black px-3 py-1.5 flex items-center justify-between text-[10px]">
        <span>تاریخ ثبت: {formatToJalali(tag.dateValue)}</span>
        {showBarcode && barcode && (
          <svg
            viewBox={`0 0 ${barcode.width} 22`}
            className="h-5 w-32"
            preserveAspectRatio="none"
          >
            <rect width={barcode.width} height={22} fill="#ffffff" />
            {barcode.bars.map((b, idx) => (
              <rect key={idx} x={b.x} y={0} width={b.w} height={22} fill="#000000" />
            ))}
          </svg>
        )}
        <span className="font-semibold">کوثر صنعت ابرار</span>
      </div>
    </div>
  );

  const gridClass =
    copiesPerPage === 1
      ? 'grid-cols-1'
      : copiesPerPage === 2
      ? orientation === 'landscape'
        ? 'grid-cols-2'
        : 'grid-cols-1'
      : 'grid-cols-2';

  const portal = (
    <div className="kpims-traveler-print-portal fixed inset-0 z-[1200] bg-slate-900/60 flex flex-col overflow-hidden">
      {/* Toolbar */}
      <div
        className="print:hidden bg-white border-b border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0"
        dir="rtl"
      >
        <div className="flex items-center gap-3">
          <span className="text-sm font-bold text-slate-900">چاپ برچسب ردیابی QR ({tag.code})</span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center bg-slate-100 rounded-md p-0.5 border border-slate-200">
            <button
              type="button"
              onClick={() => setOrientation('portrait')}
              className={`flex items-center gap-1 px-2 py-1 rounded whitespace-nowrap ${
                orientation === 'portrait' ? 'bg-white font-semibold shadow-sm text-slate-900' : 'text-slate-600'
              }`}
            >
              <RectangleVertical className="w-3.5 h-3.5" />
              عمودی
            </button>
            <button
              type="button"
              onClick={() => setOrientation('landscape')}
              className={`flex items-center gap-1 px-2 py-1 rounded whitespace-nowrap ${
                orientation === 'landscape' ? 'bg-white font-semibold shadow-sm text-slate-900' : 'text-slate-600'
              }`}
            >
              <RectangleHorizontal className="w-3.5 h-3.5" />
              افقی
            </button>
          </div>

          <div className="flex items-center bg-slate-100 rounded-md p-0.5 border border-slate-200">
            {([1, 2, 4] as const).map(n => (
              <button
                key={n}
                type="button"
                onClick={() => setCopiesPerPage(n)}
                className={`px-2.5 py-1 rounded whitespace-nowrap ${
                  copiesPerPage === n ? 'bg-white font-semibold shadow-sm text-slate-900' : 'text-slate-600'
                }`}
              >
                {toPersianDigits(n)} کارت در صفحه
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-1 px-2 py-1 border border-slate-200 rounded bg-white cursor-pointer">
            <input type="checkbox" checked={showBarcode} onChange={e => setShowBarcode(e.target.checked)} />
            <span>بارکد خطی</span>
          </label>
          <label className="inline-flex items-center gap-1 px-2 py-1 border border-slate-200 rounded bg-white cursor-pointer">
            <input type="checkbox" checked={showNotes} onChange={e => setShowNotes(e.target.checked)} />
            <span>توضیحات</span>
          </label>

          <input
            type="text"
            value={customNote}
            onChange={e => setCustomNote(e.target.value)}
            placeholder="یادداشت دلخواه روی برچسب..."
            className="px-2.5 py-1 border border-slate-300 rounded w-44 text-xs"
          />

          <button
            type="button"
            onClick={() => window.print()}
            className="flex items-center gap-1.5 px-4 py-1.5 font-semibold rounded-md bg-blue-600 text-white hover:bg-blue-700 whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            چاپ برچسب
          </button>

          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            <X className="w-3.5 h-3.5" />
            بستن
          </button>
        </div>
      </div>

      {/* Sheet */}
      <div className="flex-1 overflow-auto p-6 bg-slate-200/70 print:p-0 print:bg-white print:overflow-visible">
        <div
          className="kpims-traveler-sheet-root mx-auto bg-white p-4 print:p-0"
          dir="rtl"
          style={{
            width: orientation === 'landscape' ? '277mm' : '192mm',
            maxWidth: '100%',
          }}
        >
          <div className={`grid ${gridClass} gap-4`}>
            {Array.from({ length: copiesPerPage }).map((_, idx) => renderSingleCard(idx))}
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(portal, document.body);
};

/* ============================================================================
 * 3. EXECUTIVE MORNING BRIEF A4 PRINT MODAL
 * ============================================================================ */

export const MorningBriefPrintModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  brief: PrintableMorningBriefData | null;
}> = ({ isOpen, onClose, brief }) => {
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('landscape');
  const [showAlerts, setShowAlerts] = useState(true);
  const [showHandovers, setShowHandovers] = useState(true);
  const [showDowntime, setShowDowntime] = useState(true);
  const [reportTitle, setReportTitle] = useState('گزارش جلسه صبحگاهی مدیریت تولید و کف کارخانه');

  useEffect(() => {
    if (!isOpen || !brief || typeof document === 'undefined') return;
    const styleId = 'kpims-factory-ops-brief-print-page';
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
      if (styleEl && styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    };
  }, [isOpen, brief, orientation]);

  if (!isOpen || !brief) return null;

  const portal = (
    <div className="kpims-traveler-print-portal fixed inset-0 z-[1200] bg-slate-900/60 flex flex-col overflow-hidden">
      <div
        className="print:hidden bg-white border-b border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs"
        dir="rtl"
      >
        <span className="text-sm font-bold text-slate-900">چاپ گزارش جلسه صبحگاهی مدیریت (A4)</span>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center bg-slate-100 rounded-md p-0.5 border border-slate-200">
            <button
              type="button"
              onClick={() => setOrientation('landscape')}
              className={`flex items-center gap-1 px-2.5 py-1 rounded whitespace-nowrap ${
                orientation === 'landscape' ? 'bg-white font-semibold shadow-sm text-slate-900' : 'text-slate-600'
              }`}
            >
              <RectangleHorizontal className="w-3.5 h-3.5" />
              افقی (A4)
            </button>
            <button
              type="button"
              onClick={() => setOrientation('portrait')}
              className={`flex items-center gap-1 px-2.5 py-1 rounded whitespace-nowrap ${
                orientation === 'portrait' ? 'bg-white font-semibold shadow-sm text-slate-900' : 'text-slate-600'
              }`}
            >
              <RectangleVertical className="w-3.5 h-3.5" />
              عمودی (A4)
            </button>
          </div>
          <label className="inline-flex items-center gap-1 px-2 py-1 border border-slate-200 rounded bg-white cursor-pointer">
            <input type="checkbox" checked={showAlerts} onChange={e => setShowAlerts(e.target.checked)} />
            <span>هشدارهای بحرانی</span>
          </label>
          <label className="inline-flex items-center gap-1 px-2 py-1 border border-slate-200 rounded bg-white cursor-pointer">
            <input type="checkbox" checked={showHandovers} onChange={e => setShowHandovers(e.target.checked)} />
            <span>دفترچه تحویل شیفت</span>
          </label>
          <label className="inline-flex items-center gap-1 px-2 py-1 border border-slate-200 rounded bg-white cursor-pointer">
            <input type="checkbox" checked={showDowntime} onChange={e => setShowDowntime(e.target.checked)} />
            <span>توقفات اخیر</span>
          </label>
          <input
            type="text"
            value={reportTitle}
            onChange={e => setReportTitle(e.target.value)}
            className="px-2.5 py-1 border border-slate-300 rounded w-56 text-xs"
          />
          <button
            type="button"
            onClick={() => window.print()}
            className="flex items-center gap-1.5 px-4 py-1.5 font-semibold rounded-md bg-blue-600 text-white hover:bg-blue-700 whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" />
            چاپ گزارش
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            <X className="w-3.5 h-3.5" />
            بستن
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-6 bg-slate-200/70 print:p-0 print:bg-white print:overflow-visible">
        <div
          className="kpims-traveler-sheet-root mx-auto bg-white text-black border border-black p-4 space-y-3"
          dir="rtl"
          style={{
            fontFamily: 'Vazirmatn, Tahoma, sans-serif',
            width: orientation === 'landscape' ? '277mm' : '192mm',
            maxWidth: '100%',
          }}
        >
          <div className="flex items-center justify-between border-b-2 border-black pb-2">
            <div>
              <div className="text-base font-extrabold">{reportTitle}</div>
              <div className="text-[11px] text-slate-600">شرکت کوثر صنعت ابرار — سامانه برنامه‌ریزی تولید و کنترل عملیات</div>
            </div>
            <div className="text-xs text-left tabular-nums">
              <div className="font-bold">تاریخ گزارش: {formatToJalali(brief.generatedAt)}</div>
            </div>
          </div>

          {/* 6-col KPI summary */}
          <div className="grid grid-cols-3 md:grid-cols-6 gap-2 text-center text-[11px]">
            <div className="border border-black p-2">
              <div className="text-slate-600">MO فعال / عقب‌افتاده</div>
              <div className="font-extrabold text-sm tabular-nums mt-0.5">
                {formatNumber(brief.kpis.activeMosCount)} / {formatNumber(brief.kpis.overdueMosCount)}
              </div>
            </div>
            <div className="border border-black p-2">
              <div className="text-slate-600">نزد پیمانکار (عدد)</div>
              <div className="font-extrabold text-sm tabular-nums mt-0.5">
                {formatNumber(brief.kpis.pendingAtSubcontractorsQty)}
              </div>
            </div>
            <div className="border border-black p-2">
              <div className="text-slate-600">NCR باز / قرنطینه</div>
              <div className="font-extrabold text-sm tabular-nums mt-0.5">
                {formatNumber(brief.kpis.openNcrsCount)} ({formatNumber(brief.kpis.quarantinedPiecesCount)})
              </div>
            </div>
            <div className="border border-black p-2">
              <div className="text-slate-600">قالب نیازمند PM</div>
              <div className="font-extrabold text-sm tabular-nums mt-0.5">
                {formatNumber(brief.kpis.overdueDiePmCount)} بحرانی
              </div>
            </div>
            <div className="border border-black p-2">
              <div className="text-slate-600">نوار مازاد قابل مصرف</div>
              <div className="font-extrabold text-sm tabular-nums mt-0.5">
                {formatNumber(brief.kpis.availableOffcutWeightKg)} kg
              </div>
            </div>
            <div className="border border-black p-2">
              <div className="text-slate-600">توقفات اخیر</div>
              <div className="font-extrabold text-sm tabular-nums mt-0.5">
                {formatNumber(brief.kpis.recentDowntimeMinutes)} دقیقه
              </div>
            </div>
          </div>

          {showAlerts && (
            <div>
              <div className="text-xs font-bold mb-1">۱. فهرست هشدارها و موارد نیازمند تصمیم مدیریت</div>
              <table className="w-full border-collapse border border-black text-[11px]">
                <thead>
                  <tr className="bg-slate-100 text-right">
                    <th className="border border-black px-2 py-1 w-20">اولویت</th>
                    <th className="border border-black px-2 py-1">عنوان هشدار</th>
                    <th className="border border-black px-2 py-1">جزئیات و اقدام لازم</th>
                  </tr>
                </thead>
                <tbody>
                  {brief.alerts.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="border border-black px-2 py-2 text-center text-slate-600">
                        هیچ هشدار بحرانی فعالی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    brief.alerts.map(a => (
                      <tr key={a.id}>
                        <td className="border border-black px-2 py-1 font-bold text-center">
                          {a.severity === 'CRITICAL' ? 'بحرانی' : a.severity === 'WARNING' ? 'هشدار' : 'اطلاع'}
                        </td>
                        <td className="border border-black px-2 py-1 font-semibold">{a.title}</td>
                        <td className="border border-black px-2 py-1">{a.detail}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {showHandovers && (
            <div>
              <div className="text-xs font-bold mb-1">۲. آخرین گزارش‌های تحویل شیفت سرپرستان</div>
              <table className="w-full border-collapse border border-black text-[11px]">
                <thead>
                  <tr className="bg-slate-100 text-right">
                    <th className="border border-black px-2 py-1 w-24">تاریخ</th>
                    <th className="border border-black px-2 py-1 w-32">تحویل شیفت</th>
                    <th className="border border-black px-2 py-1 w-28">سرپرست</th>
                    <th className="border border-black px-2 py-1">شرح تحویل، توقفات و نکات مهم</th>
                    <th className="border border-black px-2 py-1 w-28">تایید شیفت بعد</th>
                  </tr>
                </thead>
                <tbody>
                  {brief.handovers.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="border border-black px-2 py-2 text-center text-slate-600">
                        گزارش تحویل شیفتی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    brief.handovers.slice(0, 6).map(h => (
                      <tr key={h.id}>
                        <td className="border border-black px-2 py-1 tabular-nums">{formatToJalali(h.handoverDate)}</td>
                        <td className="border border-black px-2 py-1">
                          {h.fromShift} ← {h.toShift}
                        </td>
                        <td className="border border-black px-2 py-1">{h.outgoingSupervisor}</td>
                        <td className="border border-black px-2 py-1">
                          {h.generalNotes}
                          {h.urgentMos ? ` | MO فوری: ${h.urgentMos}` : ''}
                          {h.machineAndDieNotes ? ` | دستگاه/قالب: ${h.machineAndDieNotes}` : ''}
                        </td>
                        <td className="border border-black px-2 py-1">
                          {h.incomingSupervisor ? `تایید: ${h.incomingSupervisor}` : 'در انتظار تایید'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {showDowntime && brief.recentDowntime.length > 0 && (
            <div>
              <div className="text-xs font-bold mb-1">۳. خلاصه توقفات اخیر خطوط تولید</div>
              <table className="w-full border-collapse border border-black text-[11px]">
                <thead>
                  <tr className="bg-slate-100 text-right">
                    <th className="border border-black px-2 py-1">دستگاه / ایستگاه</th>
                    <th className="border border-black px-2 py-1">علت توقف</th>
                    <th className="border border-black px-2 py-1 w-24">مدت (دقیقه)</th>
                    <th className="border border-black px-2 py-1 w-32">اپراتور</th>
                  </tr>
                </thead>
                <tbody>
                  {brief.recentDowntime.map(d => (
                    <tr key={d.id}>
                      <td className="border border-black px-2 py-1 font-semibold">{d.machineName}</td>
                      <td className="border border-black px-2 py-1">{d.reasonLabelFa}</td>
                      <td className="border border-black px-2 py-1 text-center tabular-nums font-bold">
                        {formatNumber(d.durationMinutes)}
                      </td>
                      <td className="border border-black px-2 py-1">{d.operatorName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(portal, document.body);
};
