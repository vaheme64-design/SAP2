import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Printer,
  X,
  QrCode,
  Tag,
  RectangleHorizontal,
  RectangleVertical,
  SlidersHorizontal,
} from 'lucide-react';
import { ManufacturingOrder } from '../../types/productionWip';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import {
  buildCode128SvgData,
  buildQrSvgPath,
  encodeCoilQrPayload,
  encodeMoQrPayload,
} from '../../utils/qrAndBarcodeSvg';
import {
  getPartShopFloorAlias,
  PartDisplayNameMode,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';
import { PartDisplayModeToggle } from '../common/PartDisplayModeToggle';

export interface MoTravelerPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  order: ManufacturingOrder | null;
  carModel?: string;
  cuttingProgramNumber?: string | null;
  coilPackSerial?: string | null;
  coilHeatNumber?: string | null;
  rawMaterialCode?: string | null;
}

function getMoStatusLabelFa(status: ManufacturingOrder['status']): string {
  switch (status) {
    case 'PLANNED':
      return 'برنامه‌ریزی‌شده';
    case 'RELEASED':
      return 'ابلاغ‌شده به خط';
    case 'IN_PROGRESS':
      return 'در حال تولید';
    case 'COMPLETED':
      return 'تکمیل‌شده';
    case 'CANCELLED':
      return 'لغوشده';
    default:
      return String(status || '—');
  }
}

export const MoTravelerPrintModal: React.FC<MoTravelerPrintModalProps> = ({
  isOpen,
  onClose,
  order,
  carModel,
  cuttingProgramNumber,
  coilPackSerial,
  coilHeatNumber,
  rawMaterialCode,
}) => {
  const { mode: globalPartMode } = usePartDisplayMode();
  const [printNameMode, setPrintNameMode] = useState<PartDisplayNameMode>(globalPartMode);
  const [orientation, setOrientation] = useState<'portrait' | 'landscape'>('portrait');
  const [showPrintConfig, setShowPrintConfig] = useState<boolean>(false);
  const [showBarcode, setShowBarcode] = useState<boolean>(true);
  const [showQr, setShowQr] = useState<boolean>(true);
  const [showMaterialBand, setShowMaterialBand] = useState<boolean>(true);
  const [showNotesSection, setShowNotesSection] = useState<boolean>(true);
  const [showSignaturesSection, setShowSignaturesSection] = useState<boolean>(true);
  const [showFooterLine, setShowFooterLine] = useState<boolean>(true);
  const [extraRows, setExtraRows] = useState<number>(2);
  const [customNotes, setCustomNotes] = useState<string>('');
  const [opCols, setOpCols] = useState({
    step: true,
    name: true,
    machine: true,
    die: true,
    goodQty: true,
    scrapQty: true,
    shift: true,
    date: true,
    qc: true,
  });

  useEffect(() => {
    if (isOpen && order) {
      setPrintNameMode(globalPartMode);
      setCustomNotes(
        order.notes ||
          'لطفاً این کارت تا مرحله تحویل نهایی به انبار محصول همراه پالت قطعه نگهداری شود.',
      );
    }
  }, [isOpen, order, globalPartMode]);

  // Inject clean A4 portrait/landscape @page rule while mounted so print output fits 100% cleanly on A4.
  useEffect(() => {
    if (!isOpen || !order || typeof document === 'undefined') return;
    const styleId = 'kpims-traveler-dynamic-page-style';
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
          margin: 7mm;
        }
      }
    `;
    return () => {
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
    };
  }, [isOpen, order, orientation]);

  const qrData = useMemo(
    () => (order ? buildQrSvgPath(encodeMoQrPayload(order.moNumber), 2) : null),
    [order?.moNumber],
  );
  const barcodeData = useMemo(
    () => (order ? buildCode128SvgData(order.moNumber, 8) : null),
    [order?.moNumber],
  );

  if (!isOpen || !order || !qrData || !barcodeData) return null;

  const sortedOps = [...(order.operations || [])].sort(
    (a, b) => (a.stepNumber || a.sequence) - (b.stepNumber || b.sequence),
  );

  const firstCoilRecord = Array.isArray(order.coilIssueRecords) && order.coilIssueRecords.length > 0
    ? order.coilIssueRecords[0]
    : null;

  const resolvedCoilSerial =
    coilPackSerial ||
    firstCoilRecord?.coilPackNumber ||
    firstCoilRecord?.coilCode ||
    firstCoilRecord?.coilId ||
    '—';
  const resolvedHeatNo = coilHeatNumber || firstCoilRecord?.heatNumber || '—';
  const resolvedRawCode =
    rawMaterialCode ||
    order.issuedMaterialCode ||
    firstCoilRecord?.rawMaterialCode ||
    '—';
  const resolvedRawName =
    order.issuedMaterialName ||
    firstCoilRecord?.materialName ||
    firstCoilRecord?.materialGrade ||
    '';

  const aliasText = getPartShopFloorAlias({
    partId: order.partId,
    partCode: order.partCode,
  });

  const displayPartTitle = resolvePartDisplayName(
    {
      partId: order.partId,
      partCode: order.partCode,
      partName: order.partName,
      shopFloorAlias: aliasText,
    },
    printNameMode,
  );

  const emptySignRows = Math.max(0, extraRows);
  const visibleOpColKeys = (
    ['step', 'name', 'machine', 'die', 'goodQty', 'scrapQty', 'shift', 'date', 'qc'] as const
  ).filter(k => opCols[k]);

  const renderTravelerSheet = (isPrintPortal: boolean) => (
    <div
      className={
        isPrintPortal
          ? 'kpims-traveler-sheet-root bg-white text-black w-full'
          : 'kpims-traveler-sheet-root bg-white text-black mx-auto shadow-sm transition-all'
      }
      dir="rtl"
      style={{
        width: '100%',
        maxWidth: isPrintPortal ? '100%' : orientation === 'landscape' ? '1060px' : '820px',
        fontFamily: 'Vazirmatn, Tahoma, sans-serif',
      }}
    >
      <div className="border-[2px] border-black">
        {/* Top Letterhead + Scannable QR & 1D Barcode */}
        <div className="grid grid-cols-12 border-b-[1.5px] border-black">
          <div className="col-span-3 border-l-[1.5px] border-black bg-[#e5e7eb] kpims-shaded-header px-2 py-2.5 flex flex-col items-center justify-center text-center">
            <div className="w-11 h-11 rounded-full border-[1.5px] border-black/80 flex flex-col items-center justify-center bg-white leading-none">
              <span className="text-[11px] font-black tracking-tight text-black">KAS</span>
              <span className="text-[6.5px] font-bold text-slate-800 mt-0.5">KOSAR ABRAR</span>
            </div>
            <div className="text-[10px] font-bold text-black mt-1">کوثر صنعت ابرار</div>
            <div className="text-[8.5px] text-slate-700 font-mono mt-0.5">FR-024-MO-TRV</div>
          </div>

          <div
            className={`${
              showQr ? 'col-span-6 border-l-[1.5px] border-black' : 'col-span-9'
            } px-3 py-2 flex flex-col items-center justify-center text-center`}
          >
            <h1 className="text-[16px] font-black text-black leading-snug">
              کارت همراه دستور ساخت و ردیابی تولید
            </h1>
            <div className="text-[10.5px] font-semibold text-slate-700 mt-0.5">
              Manufacturing Order Traveler · کارت گردش قطعه در خطوط کارگاه
            </div>
            {/* 1D Code-128B Barcode for USB Laser Scanners */}
            {showBarcode ? (
              <div className="mt-2 flex flex-col items-center">
                <svg
                  viewBox={`0 0 ${barcodeData.width} 34`}
                  className="h-8 w-52 max-w-full"
                  shapeRendering="crispEdges"
                  aria-label={`بارکد ${order.moNumber}`}
                >
                  <rect x={0} y={0} width={barcodeData.width} height={34} fill="#ffffff" />
                  {barcodeData.bars.map((bar, idx) => (
                    <rect key={idx} x={bar.x} y={0} width={bar.w} height={34} fill="#000000" />
                  ))}
                </svg>
                <div className="text-[11px] font-mono font-bold tracking-wider text-black mt-0.5" dir="ltr">
                  {order.moNumber}
                </div>
              </div>
            ) : (
              <div className="text-[13px] font-mono font-extrabold tracking-wider text-black mt-1.5" dir="ltr">
                {order.moNumber}
              </div>
            )}
          </div>

          {showQr && (
            <div className="col-span-3 px-2 py-2 flex flex-col items-center justify-center bg-white">
              <svg
                viewBox={`0 0 ${qrData.size} ${qrData.size}`}
                className="w-[82px] h-[82px]"
                shapeRendering="crispEdges"
                aria-label={`کد QR دستور ساخت ${order.moNumber}`}
              >
                <rect x={0} y={0} width={qrData.size} height={qrData.size} fill="#ffffff" />
                <path d={qrData.pathData} fill="#000000" />
              </svg>
              <div className="text-[8.5px] font-semibold text-slate-700 mt-1 text-center leading-tight">
                اسکن با گوشی یا اسکنر KPIMS
              </div>
            </div>
          )}
        </div>

        {/* Part Identity Highlight Band */}
        <div className="grid grid-cols-12 border-b-[1.5px] border-black bg-[#f8fafc] kpims-shaded-meta text-[11px]">
          <div className="col-span-8 border-l border-black px-3 py-2">
            <div className="text-[9.5px] font-semibold text-slate-600">نام قطعه (مطابق حالت نمایش انتخاب‌شده)</div>
            <div className="text-[14px] font-black text-black mt-0.5 leading-snug">
              {displayPartTitle}
            </div>
            {aliasText && printNameMode === 'OFFICIAL' && (
              <div className="text-[10px] text-slate-700 mt-0.5">
                اسم مستعار کارگاه: <span className="font-bold">{aliasText}</span>
              </div>
            )}
            {aliasText && printNameMode === 'ALIAS' && (
              <div className="text-[10px] text-slate-700 mt-0.5">
                نام رسمی: <span className="font-semibold">{order.partName}</span>
              </div>
            )}
          </div>
          <div className="col-span-4 px-3 py-2 flex flex-col justify-center">
            <div className="text-[9.5px] font-semibold text-slate-600">کد فنی قطعه (ساپکو / مهندسی)</div>
            <div className="text-[13px] font-mono font-bold text-black mt-0.5" dir="ltr">
              {order.partCode}
            </div>
            {carModel && (
              <div className="text-[10px] text-slate-700 mt-0.5">خودرو: {carModel}</div>
            )}
          </div>
        </div>

        {/* Order Quantity, Schedule & Material Traceability Grid */}
        <div className="grid grid-cols-4 border-b-[1.5px] border-black text-[10.5px]">
          <div className="border-l border-b border-black px-2.5 py-1.5">
            <div className="text-[9px] text-slate-600">تیراژ هدف (برنامه)</div>
            <div className="text-[13px] font-mono font-black text-black tabular-nums mt-0.5">
              {formatNumber(order.targetQuantity)} عدد
            </div>
          </div>
          <div className="border-l border-b border-black px-2.5 py-1.5">
            <div className="text-[9px] text-slate-600">ورودی اولیه OP10 / تکمیل‌شده</div>
            <div className="text-[11.5px] font-mono font-bold text-black tabular-nums mt-0.5">
              {formatNumber(order.initialInputQuantity || 0)} / {formatNumber(order.completedQuantity || 0)}
            </div>
          </div>
          <div className="border-l border-b border-black px-2.5 py-1.5">
            <div className="text-[9px] text-slate-600">تاریخ شروع / سررسید</div>
            <div className="text-[11px] font-mono font-bold text-black tabular-nums mt-0.5">
              {formatToJalali(order.startDate)} تا {formatToJalali(order.dueDate)}
            </div>
          </div>
          <div className="border-b border-black px-2.5 py-1.5">
            <div className="text-[9px] text-slate-600">وضعیت دستور ساخت</div>
            <div className="text-[11.5px] font-bold text-black mt-0.5">
              {getMoStatusLabelFa(order.status)}
            </div>
          </div>

          {showMaterialBand && (
            <>
              <div className="border-l border-black px-2.5 py-1.5">
                <div className="text-[9px] text-slate-600">شماره سریال کلاف / رول (Coil)</div>
                <div className="text-[11px] font-mono font-bold text-black mt-0.5" dir="ltr">
                  {resolvedCoilSerial}
                </div>
              </div>
              <div className="border-l border-black px-2.5 py-1.5">
                <div className="text-[9px] text-slate-600">کد ورق / شماره ذوب (Heat)</div>
                <div className="text-[10.5px] font-mono font-bold text-black mt-0.5 truncate" dir="ltr">
                  {resolvedRawCode}{resolvedHeatNo !== '—' ? ` · ${resolvedHeatNo}` : ''}
                </div>
                {resolvedRawName && (
                  <div className="text-[9px] text-slate-600 truncate">{resolvedRawName}</div>
                )}
              </div>
              <div className="border-l border-black px-2.5 py-1.5">
                <div className="text-[9px] text-slate-600">وزن ورق تحویلی (حواله ۲۶۱)</div>
                <div className="text-[11.5px] font-mono font-bold text-black tabular-nums mt-0.5">
                  {order.totalIssuedMaterialKg
                    ? `${formatNumber(Math.round(order.totalIssuedMaterialKg))} کیلوگرم`
                    : '—'}
                </div>
              </div>
              <div className="px-2.5 py-1.5">
                <div className="text-[9px] text-slate-600">شماره برنامه برشکاری (FR-023)</div>
                <div className="text-[11px] font-mono font-bold text-black mt-0.5">
                  {cuttingProgramNumber || order.planNumber || '—'}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Routing Steps & Shop-Floor Sign-off Table */}
        <div className="px-2.5 py-1.5 bg-[#e5e7eb] kpims-shaded-header border-b border-black flex items-center justify-between text-[10.5px] font-bold">
          <span>جدول گردش عملیات تولید و ثبت عملکرد اپراتور / کنترل کیفیت (Routing Traveler)</span>
          <span className="font-mono text-[10px]">
            تعداد مراحل: {toPersianDigits(sortedOps.length)} مرحله
          </span>
        </div>

        <table className="w-full border-collapse text-center text-[10px]">
          <thead>
            <tr className="bg-[#f8fafc]">
              {opCols.step && <th className="border-l border-b border-black py-1.5 px-1 w-[46px]">مرحله</th>}
              {opCols.name && <th className="border-l border-b border-black py-1.5 px-1.5 text-right">شرح عملیات استاندارد</th>}
              {opCols.machine && <th className="border-l border-b border-black py-1.5 px-1.5 w-[115px]">ماشین / ایستگاه</th>}
              {opCols.die && <th className="border-l border-b border-black py-1.5 px-1 w-[68px]">قالب / ابزار</th>}
              {opCols.goodQty && <th className="border-l border-b border-black py-1.5 px-1 w-[58px]">تعداد سالم</th>}
              {opCols.scrapQty && <th className="border-l border-b border-black py-1.5 px-1 w-[48px]">ضایعات</th>}
              {opCols.shift && <th className="border-l border-b border-black py-1.5 px-1.5 w-[86px]">اپراتور / شیفت</th>}
              {opCols.date && <th className="border-l border-b border-black py-1.5 px-1 w-[66px]">تاریخ اجرا</th>}
              {opCols.qc && <th className="border-b border-black py-1.5 px-1 w-[64px]">تایید QC</th>}
            </tr>
          </thead>
          <tbody>
            {sortedOps.map(op => (
              <tr key={op.id || op.stepNumber} className="h-[34px]">
                {opCols.step && (
                  <td className="border-l border-b border-black px-1 py-1 font-mono font-bold">
                    OP{toPersianDigits(op.stepNumber)}
                  </td>
                )}
                {opCols.name && (
                  <td className="border-l border-b border-black px-1.5 py-1 text-right font-semibold">
                    <div>{op.stepName}</div>
                    {op.stepCode && (
                      <div className="text-[8.5px] font-mono text-slate-600" dir="ltr">
                        {op.stepCode}
                      </div>
                    )}
                  </td>
                )}
                {opCols.machine && (
                  <td className="border-l border-b border-black px-1.5 py-1">
                    <div className="font-semibold leading-tight">{op.machineName || 'تخصیص آزاد'}</div>
                    {op.machineCode && (
                      <div className="text-[8.5px] font-mono text-slate-600">{op.machineCode}</div>
                    )}
                  </td>
                )}
                {opCols.die && (
                  <td className="border-l border-b border-black px-1 py-1 text-[9.5px]">
                    {op.dieMoldName || '—'}
                  </td>
                )}
                {opCols.goodQty && (
                  <td className="border-l border-b border-black px-1 py-1 font-mono font-bold tabular-nums">
                    {op.goodOutputQty > 0 ? formatNumber(op.goodOutputQty) : ''}
                  </td>
                )}
                {opCols.scrapQty && (
                  <td className="border-l border-b border-black px-1 py-1 font-mono tabular-nums">
                    {op.scrapQty > 0 ? formatNumber(op.scrapQty) : ''}
                  </td>
                )}
                {opCols.shift && (
                  <td className="border-l border-b border-black px-1 py-1 text-[9px]">
                    {op.shiftName || ''}
                  </td>
                )}
                {opCols.date && (
                  <td className="border-l border-b border-black px-1 py-1 font-mono text-[9px] tabular-nums">
                    {op.startDate ? formatToJalali(op.startDate) : ''}
                  </td>
                )}
                {opCols.qc && (
                  <td className="border-b border-black px-1 py-1 text-[9px]">
                    {op.status === 'COMPLETED' ? 'تایید' : ''}
                  </td>
                )}
              </tr>
            ))}

            {Array.from({ length: emptySignRows }).map((_, idx) => (
              <tr key={`pad-${idx}`} className="h-[30px]">
                {visibleOpColKeys.map((colKey, colIdx) => (
                  <td
                    key={colKey}
                    className={`${
                      colIdx < visibleOpColKeys.length - 1 ? 'border-l' : ''
                    } border-b border-black`}
                  >
                    &nbsp;
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>

        {/* QC & Notes Box */}
        {showNotesSection && (
          <div className="border-b-[1.5px] border-black px-3 py-2 min-h-[54px] text-[10px]">
            <span className="font-bold">توضیحات فنی، نکات کنترلی کیفیت و علت ضایعات احتمالی:</span>
            <div className="mt-1 text-slate-800 whitespace-pre-wrap">{customNotes || ' '}</div>
          </div>
        )}

        {/* 4-Role Sign-off Strip */}
        {showSignaturesSection && (
          <div className="grid grid-cols-4 text-[10px] text-center">
            <div className="border-l border-black py-2 px-2 h-[66px] flex flex-col justify-between">
              <span className="font-bold">برنامه‌ریزی تولید</span>
              <span className="text-[9px] text-slate-600">نام و امضا / تاریخ</span>
            </div>
            <div className="border-l border-black py-2 px-2 h-[66px] flex flex-col justify-between">
              <span className="font-bold">سرپرست خط تولید</span>
              <span className="text-[9px] text-slate-600">نام و امضا / شیفت</span>
            </div>
            <div className="border-l border-black py-2 px-2 h-[66px] flex flex-col justify-between">
              <span className="font-bold">کنترل کیفیت (QC)</span>
              <span className="text-[9px] text-slate-600">مهر تایید نهایی</span>
            </div>
            <div className="py-2 px-2 h-[66px] flex flex-col justify-between">
              <span className="font-bold">تحویل انبار محصول</span>
              <span className="text-[9px] text-slate-600">شماره رسید / امضا</span>
            </div>
          </div>
        )}
      </div>

      {showFooterLine && (
        <div className="flex items-center justify-between text-[8.5px] text-slate-600 mt-1 px-0.5">
          <span>چاپ از سامانه برنامه‌ریزی تولید و کنترل موجودی (KPIMS)</span>
          <span className="font-mono">تاریخ چاپ: {formatToJalali(new Date().toISOString())}</span>
        </div>
      )}
    </div>
  );

  return (
    <>
      <div
        className="fixed inset-0 z-[1000] bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-3 sm:p-5 no-print"
        dir="rtl"
        role="dialog"
        aria-modal="true"
        aria-label="پیش‌نمایش چاپ کارت همراه دستور ساخت"
      >
        <div className="bg-[var(--fiori-bg-canvas)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-2xl w-full max-w-[1140px] max-h-[94vh] flex flex-col overflow-hidden">
          <div className="px-4 py-3 bg-[var(--fiori-bg-surface)] border-b border-[var(--fiori-border-default)] flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] flex items-center justify-center shrink-0">
                <QrCode className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] truncate">
                  پیش‌نمایش چاپ کارت همراه دستور ساخت (MO Traveler)
                </h3>
                <div className="text-[11px] text-[var(--fiori-text-secondary)] font-mono truncate">
                  {order.moNumber} · {order.partCode} ·{' '}
                  {orientation === 'landscape' ? 'A4 افقی' : 'A4 عمودی'}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap shrink-0">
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
                onClick={() => setShowPrintConfig(v => !v)}
                className={`px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                  showPrintConfig
                    ? 'bg-[var(--fiori-brand-bg)] border-[var(--fiori-brand-border)] text-[var(--fiori-brand)]'
                    : 'bg-white border-[var(--fiori-border-default)] text-[var(--fiori-text-primary)]'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>گزینه‌های چاپ</span>
              </button>
              <PartDisplayModeToggle
                value={printNameMode}
                onChange={setPrintNameMode}
                compact
                size="xs"
              />
              <button
                type="button"
                onClick={onClose}
                className="sap-btn-standard px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <X className="w-3.5 h-3.5" />
                <span>بستن</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="sap-btn-emphasized px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>چاپ ({orientation === 'landscape' ? 'A4 افقی' : 'A4 عمودی'})</span>
              </button>
            </div>
          </div>

          {showPrintConfig && (
            <div className="px-4 py-2.5 bg-[var(--fiori-bg-surface)] border-b border-[var(--fiori-border-default)] space-y-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-[var(--fiori-text-secondary)]">بخش‌ها:</span>
                {[
                  { label: 'بارکد 1D', checked: showBarcode, set: setShowBarcode },
                  { label: 'کد QR', checked: showQr, set: setShowQr },
                  { label: 'مشخصات کلاف و ذوب', checked: showMaterialBand, set: setShowMaterialBand },
                  { label: 'کادر توضیحات', checked: showNotesSection, set: setShowNotesSection },
                  { label: 'کادر امضاها', checked: showSignaturesSection, set: setShowSignaturesSection },
                  { label: 'پاورقی چاپ', checked: showFooterLine, set: setShowFooterLine },
                ].map(item => (
                  <label key={item.label} className="inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={item.checked}
                      onChange={e => item.set(e.target.checked)}
                      className="accent-[var(--fiori-brand)]"
                    />
                    <span>{item.label}</span>
                  </label>
                ))}
                <select
                  value={extraRows}
                  onChange={e => setExtraRows(Number(e.target.value) || 0)}
                  className="bg-white border border-[var(--fiori-border-input)] rounded px-2 py-0.5 text-[11px]"
                >
                  <option value={0}>۰ ردیف خالی</option>
                  <option value={2}>۲ ردیف خالی</option>
                  <option value={4}>۴ ردیف خالی</option>
                </select>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-[var(--fiori-text-secondary)]">ستون‌های جدول:</span>
                {(
                  [
                    { key: 'step', label: 'مرحله' },
                    { key: 'name', label: 'شرح عملیات' },
                    { key: 'machine', label: 'ماشین/ایستگاه' },
                    { key: 'die', label: 'قالب' },
                    { key: 'goodQty', label: 'تعداد سالم' },
                    { key: 'scrapQty', label: 'ضایعات' },
                    { key: 'shift', label: 'اپراتور/شیفت' },
                    { key: 'date', label: 'تاریخ' },
                    { key: 'qc', label: 'تایید QC' },
                  ] as const
                ).map(col => (
                  <label key={col.key} className="inline-flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={opCols[col.key]}
                      onChange={e =>
                        setOpCols(prev => {
                          const next = { ...prev, [col.key]: e.target.checked };
                          return Object.values(next).some(Boolean) ? next : prev;
                        })
                      }
                      className="accent-[var(--fiori-brand)]"
                    />
                    <span>{col.label}</span>
                  </label>
                ))}
              </div>
              {showNotesSection && (
                <input
                  type="text"
                  value={customNotes}
                  onChange={e => setCustomNotes(e.target.value)}
                  placeholder="ویرایش متن توضیحات پیش از چاپ..."
                  className="w-full bg-white border border-[var(--fiori-border-input)] rounded px-2.5 py-1 text-xs"
                />
              )}
            </div>
          )}

          <div className="flex-1 overflow-auto p-4 sm:p-6 bg-slate-200/70">
            {renderTravelerSheet(false)}
          </div>
        </div>
      </div>

      {typeof document !== 'undefined' &&
        createPortal(
          <div className="kpims-traveler-print-portal" dir="rtl">
            {renderTravelerSheet(true)}
          </div>,
          document.body,
        )}
    </>
  );
};

export interface CoilQrLabelData {
  coilId: string;
  coilPackNumber: string;
  rawMaterialCode?: string;
  materialGrade?: string;
  heatNumber?: string;
  thicknessMm?: number;
  widthMm?: number;
  originalWeightKg?: number;
  remainingWeightKg?: number;
  warehouseName?: string;
  locationCode?: string;
  ownership?: string;
}

export const CoilQrLabelPrintModal: React.FC<{
  isOpen: boolean;
  onClose: () => void;
  coil: CoilQrLabelData | null;
}> = ({ isOpen, onClose, coil }) => {
  useEffect(() => {
    if (!isOpen || !coil || typeof document === 'undefined') return;
    const styleId = 'kpims-coil-label-page-style';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = `
      @media print {
        @page {
          size: A4 portrait;
          margin: 10mm;
        }
      }
    `;
    return () => {
      if (styleEl && styleEl.parentNode) {
        styleEl.parentNode.removeChild(styleEl);
      }
    };
  }, [isOpen, coil]);

  const code = coil?.coilPackNumber || coil?.coilId || '';
  const qrData = useMemo(() => (code ? buildQrSvgPath(encodeCoilQrPayload(code), 2) : null), [code]);
  const barcodeData = useMemo(() => (code ? buildCode128SvgData(code, 8) : null), [code]);

  if (!isOpen || !coil || !qrData || !barcodeData) return null;

  const renderLabel = () => (
    <div
      className="kpims-traveler-sheet-root bg-white text-black border-[2px] border-black p-4 mx-auto"
      dir="rtl"
      style={{ width: '100%', maxWidth: '480px', fontFamily: 'Vazirmatn, Tahoma, sans-serif' }}
    >
      <div className="flex items-start justify-between gap-3 border-b-[1.5px] border-black pb-2.5">
        <div>
          <div className="text-[10px] font-bold text-slate-600">کوثر صنعت ابرار · برچسب شناسایی کلاف ورق</div>
          <div className="text-[17px] font-black font-mono mt-0.5" dir="ltr">
            {code}
          </div>
          <div className="text-[11px] font-semibold mt-0.5">
            جنس ورق: {coil.materialGrade || '—'} · ضخامت {toPersianDigits(coil.thicknessMm || 0)} × عرض{' '}
            {toPersianDigits(coil.widthMm || 0)} mm
          </div>
        </div>
        <svg
          viewBox={`0 0 ${qrData.size} ${qrData.size}`}
          className="w-20 h-20 shrink-0"
          shapeRendering="crispEdges"
        >
          <rect x={0} y={0} width={qrData.size} height={qrData.size} fill="#ffffff" />
          <path d={qrData.pathData} fill="#000000" />
        </svg>
      </div>

      <div className="grid grid-cols-2 gap-2 py-2.5 text-[11px] border-b border-black">
        <div>
          <span className="text-slate-600">کد مواد اولیه: </span>
          <span className="font-mono font-bold" dir="ltr">{coil.rawMaterialCode || '—'}</span>
        </div>
        <div>
          <span className="text-slate-600">شماره ذوب (Heat): </span>
          <span className="font-mono font-bold" dir="ltr">{coil.heatNumber || '—'}</span>
        </div>
        <div>
          <span className="text-slate-600">وزن اولیه: </span>
          <span className="font-mono font-bold tabular-nums">{formatNumber(Math.round(coil.originalWeightKg || 0))} kg</span>
        </div>
        <div>
          <span className="text-slate-600">مانده فعلی انبار: </span>
          <span className="font-mono font-black tabular-nums">{formatNumber(Math.round(coil.remainingWeightKg || 0))} kg</span>
        </div>
        <div>
          <span className="text-slate-600">انبار / موقعیت: </span>
          <span className="font-semibold">{coil.warehouseName || 'انبار ورق'}{coil.locationCode ? ` (${coil.locationCode})` : ''}</span>
        </div>
        <div>
          <span className="text-slate-600">مالکیت: </span>
          <span className="font-semibold">{coil.ownership === 'SAPCO_CONSIGNMENT' ? 'امانی ساپکو' : coil.ownership || 'شرکت'}</span>
        </div>
      </div>

      <div className="pt-2.5 flex flex-col items-center">
        <svg viewBox={`0 0 ${barcodeData.width} 32`} className="h-8 w-56 max-w-full" shapeRendering="crispEdges">
          <rect x={0} y={0} width={barcodeData.width} height={32} fill="#ffffff" />
          {barcodeData.bars.map((bar, idx) => (
            <rect key={idx} x={bar.x} y={0} width={bar.w} height={32} fill="#000000" />
          ))}
        </svg>
        <div className="text-[9.5px] font-mono text-slate-700 mt-1" dir="ltr">
          KPIMS:COIL:{code}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <div
        className="fixed inset-0 z-[1050] bg-slate-900/60 backdrop-blur-[1px] flex items-center justify-center p-4 no-print"
        dir="rtl"
        role="dialog"
        aria-modal="true"
      >
        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-2xl w-full max-w-[540px] overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--fiori-border-default)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Tag className="w-4 h-4 text-[var(--fiori-brand)]" />
              <span className="text-sm font-bold text-[var(--fiori-text-primary)]">
                چاپ برچسب QR و بارکد رول ورق
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="sap-btn-standard px-2.5 py-1 text-xs cursor-pointer"
              >
                بستن
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="sap-btn-emphasized px-3 py-1 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>چاپ برچسب</span>
              </button>
            </div>
          </div>
          <div className="p-5 bg-slate-100">{renderLabel()}</div>
        </div>
      </div>

      {typeof document !== 'undefined' &&
        createPortal(
          <div className="kpims-traveler-print-portal" dir="rtl">
            {renderLabel()}
          </div>,
          document.body,
        )}
    </>
  );
};
