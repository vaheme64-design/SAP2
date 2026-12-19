import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Camera,
  CameraOff,
  CheckCircle2,
  Disc,
  ExternalLink,
  Gauge,
  Layers,
  Printer,
  QrCode,
  RefreshCw,
  Scissors,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { ManufacturingOrder, WipTransfer } from '../../types/productionWip';
import { RouteNavigateParams } from '../../context/RouterContext';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { getActiveFactoryUser } from '../../utils/userDirectoryStorage';
import {
  normalizeScannedCode,
  parseShopFloorScan,
} from '../../utils/qrAndBarcodeSvg';
import {
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';
import {
  CoilQrLabelData,
  CoilQrLabelPrintModal,
  MoTravelerPrintModal,
} from '../production/MoTravelerPrintModal';
import {
  CUTTING_PREFILL_STORAGE_KEY,
  type CuttingProgramPrefillPayload,
} from '../production/CoilCuttingProgramView';

interface LiveCoilRecord {
  id: string;
  coilId: string;
  coilPackNumber: string;
  partId?: string;
  partCode?: string;
  partName?: string;
  materialGrade?: string;
  heatNumber?: string;
  thicknessMm?: number;
  widthMm?: number;
  originalWeightKg?: number;
  remainingWeightKg?: number;
  warehouseName?: string;
  warehouseLocationCode?: string;
  ownership?: string;
  qualityStatus?: string;
  physicalStatus?: string;
  cuttingPrograms?: string[];
}

export interface ShopFloorScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigateRoute: (params: RouteNavigateParams) => void;
}

type ScanMatchResult =
  | { type: 'MO'; order: ManufacturingOrder }
  | { type: 'COIL'; coil: LiveCoilRecord }
  | { type: 'TRANSFER'; transfer: WipTransfer }
  | { type: 'NOT_FOUND'; query: string }
  | null;

export const ShopFloorScannerModal: React.FC<ShopFloorScannerModalProps> = ({
  isOpen,
  onClose,
  onNavigateRoute,
}) => {
  const { mode: partDisplayMode } = usePartDisplayMode();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanLoopRef = useRef<number | null>(null);

  const [scanInput, setScanInput] = useState('');
  const [loadingData, setLoadingData] = useState(false);
  const [orders, setOrders] = useState<ManufacturingOrder[]>([]);
  const [transfers, setTransfers] = useState<WipTransfer[]>([]);
  const [coils, setCoils] = useState<LiveCoilRecord[]>([]);

  const [match, setMatch] = useState<ScanMatchResult>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionMessage, setActionMessage] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);

  // Camera scanning state
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Print modals invoked directly from scan result
  const [travelerOrder, setTravelerOrder] = useState<ManufacturingOrder | null>(null);
  const [coilLabelTarget, setCoilLabelTarget] = useState<CoilQrLabelData | null>(null);

  const stopCamera = useCallback(() => {
    if (scanLoopRef.current !== null) {
      window.cancelAnimationFrame(scanLoopRef.current);
      scanLoopRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const loadShopFloorIndex = useCallback(async () => {
    setLoadingData(true);
    try {
      const [moRes, trfRes, coilRes] = await Promise.all([
        fetch('/api/wip/manufacturing-orders?fresh=1').then(r => r.json()).catch(() => ({ success: false })),
        fetch('/api/wip/transfers?fresh=1').then(r => r.json()).catch(() => ({ success: false })),
        fetch('/api/cutting-programs/warehouse-report').then(r => r.json()).catch(() => ({ success: false })),
      ]);

      if (moRes?.success && Array.isArray(moRes.data)) {
        setOrders(moRes.data);
      }
      if (trfRes?.success && Array.isArray(trfRes.data)) {
        setTransfers(trfRes.data);
      }
      const rawCoils =
        coilRes?.data?.coils ||
        coilRes?.coils ||
        [];
      if (Array.isArray(rawCoils)) {
        setCoils(rawCoils);
      }
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      stopCamera();
      return;
    }
    setActionMessage(null);
    void loadShopFloorIndex();
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [isOpen, loadShopFloorIndex, stopCamera]);

  // Cleanup camera on unmount
  useEffect(() => stopCamera, [stopCamera]);

  const resolveCode = useCallback(
    (rawValue: string) => {
      const parsed = parseShopFloorScan(rawValue);
      const q = parsed.code.trim();
      if (!q) {
        setMatch(null);
        return;
      }
      const qLower = q.toLowerCase();
      setActionMessage(null);

      // 1. Transfer lookup
      if (parsed.kind === 'TRANSFER' || parsed.kind === 'GENERIC') {
        const trf = transfers.find(
          t =>
            t.transferNumber.toLowerCase() === qLower ||
            t.id.toLowerCase() === qLower ||
            t.transferNumber.toLowerCase().includes(qLower),
        );
        if (trf && (parsed.kind === 'TRANSFER' || trf.transferNumber.toLowerCase() === qLower)) {
          setMatch({ type: 'TRANSFER', transfer: trf });
          return;
        }
      }

      // 2. MO lookup
      if (parsed.kind === 'MO' || parsed.kind === 'GENERIC') {
        const mo = orders.find(
          o =>
            o.moNumber.toLowerCase() === qLower ||
            o.id.toLowerCase() === qLower ||
            o.moNumber.toLowerCase().includes(qLower),
        );
        if (mo && (parsed.kind === 'MO' || mo.moNumber.toLowerCase() === qLower)) {
          setMatch({ type: 'MO', order: mo });
          return;
        }
      }

      // 3. Coil lookup (serial / pack / coilId / heatNumber)
      const coil = coils.find(
        c =>
          String(c.coilPackNumber || '').toLowerCase() === qLower ||
          String(c.coilId || '').toLowerCase() === qLower ||
          String(c.id || '').toLowerCase() === qLower ||
          String(c.heatNumber || '').toLowerCase() === qLower ||
          String(c.coilPackNumber || '').toLowerCase().includes(qLower) ||
          String(c.coilId || '').toLowerCase().includes(qLower),
      );
      if (coil) {
        setMatch({ type: 'COIL', coil });
        return;
      }

      // 4. Fallback partial MO / Part Code / Transfer match
      const fallbackMo = orders.find(
        o =>
          o.partCode.toLowerCase() === qLower ||
          o.partCode.toLowerCase().includes(qLower) ||
          o.moNumber.toLowerCase().includes(qLower),
      );
      if (fallbackMo) {
        setMatch({ type: 'MO', order: fallbackMo });
        return;
      }

      const fallbackTrf = transfers.find(t => t.transferNumber.toLowerCase().includes(qLower));
      if (fallbackTrf) {
        setMatch({ type: 'TRANSFER', transfer: fallbackTrf });
        return;
      }

      setMatch({ type: 'NOT_FOUND', query: q });
    },
    [orders, transfers, coils],
  );

  const startCameraScanner = async () => {
    setCameraError(null);
    const DetectorCtor = (window as any).BarcodeDetector;
    if (!DetectorCtor) {
      setCameraError(
        'مرورگر فعلی از تشخیص مستقیم دوربین (BarcodeDetector) پشتیبانی نمی‌کند. می‌توانید از اسکنر بارکد USB/بلوتوث یا ورود دستی کد در کادر بالا استفاده کنید.',
      );
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('دسترسی به دوربین در این دستگاه یا اتصال غیرفعال است.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      await new Promise(resolve => setTimeout(resolve, 60));
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      const detector = new DetectorCtor({
        formats: ['qr_code', 'code_128', 'code_39', 'ean_13'],
      });

      const tick = async () => {
        if (!videoRef.current || !streamRef.current) return;
        try {
          const detected = await detector.detect(videoRef.current);
          if (Array.isArray(detected) && detected.length > 0 && detected[0]?.rawValue) {
            const val = normalizeScannedCode(detected[0].rawValue);
            setScanInput(val);
            stopCamera();
            resolveCode(val);
            return;
          }
        } catch {
          // ignore transient frame errors
        }
        scanLoopRef.current = window.requestAnimationFrame(tick);
      };
      scanLoopRef.current = window.requestAnimationFrame(tick);
    } catch (err) {
      stopCamera();
      setCameraError(
        err instanceof Error
          ? `عدم دسترسی به دوربین: ${err.message}`
          : 'امکان روشن کردن دوربین فراهم نشد.',
      );
    }
  };

  const handleApproveTransfer = async (transfer: WipTransfer) => {
    setActionBusy(true);
    setActionMessage(null);
    try {
      const res = await fetch(`/api/wip/transfers/${encodeURIComponent(transfer.id)}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receivedBy: getActiveFactoryUser(),
          notes: 'تایید دریافت از طریق اسکنر QR/بارکد کف کارخانه',
          expectedVersion: transfer.version,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'خطا در تایید دریافت حواله انتقال');
      }
      const updatedTransfer: WipTransfer = json.data || { ...transfer, status: 'APPROVED' };
      setMatch({ type: 'TRANSFER', transfer: updatedTransfer });
      setActionMessage({
        tone: 'success',
        text: `انتقال ${transfer.transferNumber} (${formatNumber(transfer.quantity)} عدد) تایید شد و به صف ایستگاه ${transfer.toStepName} اضافه گردید.`,
      });
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      await loadShopFloorIndex();
    } catch (err) {
      setActionMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در تایید دریافت انتقال',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleStartCuttingForCoil = (coil: LiveCoilRecord) => {
    try {
      const payload: CuttingProgramPrefillPayload = {
        coilId: coil.id,
        coilPackSerial: coil.coilPackNumber || coil.coilId,
        rawMaterialCode: coil.partCode || '',
        materialGrade: coil.materialGrade || '',
        thicknessMm: coil.thicknessMm || undefined,
        coilWidthMm: coil.widthMm || undefined,
      };
      window.sessionStorage.setItem(CUTTING_PREFILL_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage errors
    }
    onClose();
    onNavigateRoute({
      tab: 'production',
      productionViewMode: 'ERP_WORKBENCH',
      productionModuleTab: 'COIL_CUTTING_PROGRAM',
    });
  };

  const pendingTransfers = useMemo(
    () => transfers.filter(t => t.status === 'PENDING_APPROVAL').slice(0, 4),
    [transfers],
  );
  const recentActiveMos = useMemo(
    () => orders.filter(o => o.status !== 'COMPLETED' && o.status !== 'CANCELLED').slice(0, 4),
    [orders],
  );
  const activeCoilsPreview = useMemo(
    () => coils.filter(c => Number(c.remainingWeightKg || 0) > 0).slice(0, 4),
    [coils],
  );

  if (!isOpen) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-[990] bg-slate-900/55 backdrop-blur-[1px] flex items-start justify-center p-3 sm:p-6 pt-12 overflow-y-auto no-print"
        dir="rtl"
        role="dialog"
        aria-modal="true"
        aria-label="اسکنر بارکد و QR کف کارخانه"
        onClick={e => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-2xl w-full max-w-[680px] overflow-hidden">
          {/* Header */}
          <div className="px-4 py-3 border-b border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)]/70 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] flex items-center justify-center shrink-0">
                <QrCode className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] truncate">
                  اسکنر سریع QR و بارکد کف کارخانه و انبار
                </h3>
                <p className="text-[11px] text-[var(--fiori-text-secondary)] truncate">
                  پشتیبانی از بارکدخوان USB/بلوتوث و دوربین برای کارت MO، سریال رول ورق و تایید انتقال WIP
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void loadShopFloorIndex()}
                disabled={loadingData}
                className="p-1.5 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer"
                title="بروزرسانی اطلاعات زنده"
              >
                <RefreshCw className={`w-4 h-4 ${loadingData ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer"
                aria-label="بستن اسکنر"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="p-4 space-y-4">
            {/* Scan Input Form (Auto-focused for USB barcode wedge) */}
            <form
              onSubmit={e => {
                e.preventDefault();
                resolveCode(scanInput);
              }}
              className="flex items-center gap-2"
            >
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-[var(--fiori-brand)] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={inputRef}
                  type="text"
                  value={scanInput}
                  onChange={e => setScanInput(e.target.value)}
                  placeholder="بارکد را اسکن کنید یا کد MO / سریال رول / شماره انتقال TRF را وارد کنید..."
                  className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] pr-9 pl-3 py-2 text-xs font-mono text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
                  dir="auto"
                />
              </div>

              <button
                type="submit"
                className="sap-btn-emphasized px-3.5 py-2 text-xs whitespace-nowrap shrink-0 cursor-pointer"
              >
                بررسی کد
              </button>

              <button
                type="button"
                onClick={cameraActive ? stopCamera : () => void startCameraScanner()}
                className={`px-3 py-2 rounded-[var(--fiori-radius-sm)] border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
                  cameraActive
                    ? 'bg-[#FEF2F2] border-[#FCA5A5] text-[#DC2626]'
                    : 'sap-btn-standard'
                }`}
                title="اسکن QR و بارکد با دوربین دستگاه"
              >
                {cameraActive ? <CameraOff className="w-3.5 h-3.5" /> : <Camera className="w-3.5 h-3.5" />}
                <span>{cameraActive ? 'توقف دوربین' : 'دوربین'}</span>
              </button>
            </form>

            {cameraError && (
              <div className="p-2.5 rounded-[var(--fiori-radius-sm)] bg-[#FFFBEB] border border-[#FCD34D] text-[11.5px] text-[#92400E]">
                {cameraError}
              </div>
            )}

            {cameraActive && (
              <div className="relative rounded-[var(--fiori-radius-sm)] overflow-hidden border border-[var(--fiori-brand)] bg-black">
                <video ref={videoRef} className="w-full max-h-56 object-cover" playsInline muted />
                <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                  <div className="w-44 h-44 border-2 border-white/90 rounded-lg shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
                </div>
                <div className="absolute bottom-2 inset-x-0 text-center text-[11px] text-white font-semibold">
                  کد QR یا بارکد را داخل کادر نگه دارید...
                </div>
              </div>
            )}

            {actionMessage && (
              <div
                className={`p-3 rounded-[var(--fiori-radius-sm)] border text-xs font-medium ${
                  actionMessage.tone === 'success'
                    ? 'bg-[#F0FDF4] border-[#86EFAC] text-[#166534]'
                    : 'bg-[#FEF2F2] border-[#FCA5A5] text-[#991B1B]'
                }`}
              >
                {actionMessage.text}
              </div>
            )}

            {/* Matched Result Action Card */}
            {match?.type === 'MO' && (
              <div className="border border-[var(--fiori-brand-border)] rounded-[var(--fiori-radius-md)] bg-[var(--fiori-brand-bg)]/30 p-3.5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[11px] font-semibold text-[var(--fiori-brand)] inline-flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5" />
                      <span>دستور ساخت شناسایی شد</span>
                    </div>
                    <h4 className="text-sm font-bold text-[var(--fiori-text-primary)] mt-0.5 truncate">
                      {resolvePartDisplayName(
                        {
                          partId: match.order.partId,
                          partCode: match.order.partCode,
                          partName: match.order.partName,
                        },
                        partDisplayMode,
                      )}
                    </h4>
                    <div className="text-[11px] font-mono text-[var(--fiori-text-secondary)] mt-0.5">
                      {match.order.moNumber} · {match.order.partCode} · هدف {formatNumber(match.order.targetQuantity)} عدد
                    </div>
                  </div>
                  <div className="text-left shrink-0 font-mono tabular-nums">
                    <div className="text-sm font-bold text-[#16A34A]">
                      {formatNumber(match.order.completedQuantity || 0)} / {formatNumber(match.order.targetQuantity)}
                    </div>
                    <div className="text-[10.5px] text-[var(--fiori-text-secondary)]">
                      سررسید {formatToJalali(match.order.dueDate)}
                    </div>
                  </div>
                </div>

                {/* Operations mini strip */}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {[...(match.order.operations || [])]
                    .sort((a, b) => a.stepNumber - b.stepNumber)
                    .map(op => {
                      const wip = (op.waitingInputQty || 0) + (op.inProgressQty || 0) + (op.readyForTransferQty || 0);
                      return (
                        <div
                          key={op.id}
                          className="px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] bg-white border border-[var(--fiori-border-subtle)] text-[11px]"
                        >
                          <div className="font-semibold text-[var(--fiori-text-primary)] truncate">
                            OP{toPersianDigits(op.stepNumber)} · {op.stepName}
                          </div>
                          <div className="text-[10px] font-mono tabular-nums text-[var(--fiori-text-secondary)] mt-0.5">
                            WIP: {formatNumber(wip)} · سالم: {formatNumber(op.goodOutputQty || 0)}
                          </div>
                        </div>
                      );
                    })}
                </div>

                <div className="flex items-center gap-2 flex-wrap pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateRoute({
                        tab: 'production',
                        productionViewMode: 'ERP_WORKBENCH',
                        productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
                        moId: match.order.id,
                      });
                    }}
                    className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>باز کردن پرونده MO</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateRoute({
                        tab: 'production',
                        productionViewMode: 'ERP_WORKBENCH',
                        productionModuleTab: 'PRODUCTION_FLOOR_GANTT',
                      });
                    }}
                    className="sap-btn-standard px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Gauge className="w-3.5 h-3.5" />
                    <span>مشاهده در گانت‌چارت</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTravelerOrder(match.order)}
                    className="sap-btn-standard px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap text-[var(--fiori-brand)]"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>چاپ کارت همراه</span>
                  </button>
                </div>
              </div>
            )}

            {match?.type === 'COIL' && (
              <div className="border border-[#FCD34D] rounded-[var(--fiori-radius-md)] bg-[#FFFBEB]/60 p-3.5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-semibold text-[#B45309] inline-flex items-center gap-1.5">
                      <Disc className="w-3.5 h-3.5" />
                      <span>رول / کلاف ورق انبار شناسایی شد</span>
                    </div>
                    <h4 className="text-base font-bold font-mono text-[var(--fiori-text-primary)] mt-0.5" dir="ltr">
                      {match.coil.coilPackNumber || match.coil.coilId}
                    </h4>
                    <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                      جنس: <span className="font-semibold text-[var(--fiori-text-primary)]">{match.coil.materialGrade || '—'}</span> · ضخامت{' '}
                      <span className="font-mono">{toPersianDigits(match.coil.thicknessMm || 0)}</span> × عرض{' '}
                      <span className="font-mono">{toPersianDigits(match.coil.widthMm || 0)}</span> mm · انبار{' '}
                      {match.coil.warehouseName || 'ورق'}
                    </div>
                  </div>
                  <div className="text-left shrink-0 font-mono tabular-nums">
                    <div className="text-base font-bold text-[#16A34A]">
                      {formatNumber(Math.round(match.coil.remainingWeightKg || 0))} kg
                    </div>
                    <div className="text-[10.5px] text-[var(--fiori-text-secondary)]">
                      از {formatNumber(Math.round(match.coil.originalWeightKg || 0))} kg اولیه
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => handleStartCuttingForCoil(match.coil)}
                    className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Scissors className="w-3.5 h-3.5" />
                    <span>شروع برنامه برشکاری (FR-023)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setCoilLabelTarget({
                        coilId: match.coil.coilId,
                        coilPackNumber: match.coil.coilPackNumber || match.coil.coilId,
                        rawMaterialCode: match.coil.partCode,
                        materialGrade: match.coil.materialGrade,
                        heatNumber: match.coil.heatNumber,
                        thicknessMm: match.coil.thicknessMm,
                        widthMm: match.coil.widthMm,
                        originalWeightKg: match.coil.originalWeightKg,
                        remainingWeightKg: match.coil.remainingWeightKg,
                        warehouseName: match.coil.warehouseName,
                        locationCode: match.coil.warehouseLocationCode,
                        ownership: match.coil.ownership,
                      })
                    }
                    className="sap-btn-standard px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>چاپ برچسب QR کلاف</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateRoute({
                        tab: 'production',
                        productionViewMode: 'ERP_WORKBENCH',
                        productionModuleTab: 'COIL_TRACEABILITY_SCRAP',
                        docQuery: match.coil.coilPackNumber || match.coil.coilId,
                      });
                    }}
                    className="sap-btn-standard px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>ردیابی کلاف و ضایعات</span>
                  </button>
                </div>
              </div>
            )}

            {match?.type === 'TRANSFER' && (
              <div className="border border-[#86EFAC] rounded-[var(--fiori-radius-md)] bg-[#F0FDF4]/60 p-3.5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-[11px] font-semibold text-[#16A34A] inline-flex items-center gap-1.5">
                      <ArrowLeftRight className="w-3.5 h-3.5" />
                      <span>حواله انتقال بین ایستگاهی (WIP Transfer)</span>
                    </div>
                    <h4 className="text-sm font-bold text-[var(--fiori-text-primary)] mt-0.5">
                      {match.transfer.transferNumber} —{' '}
                      {resolvePartDisplayName(
                        {
                          partId: match.transfer.partId,
                          partCode: match.transfer.partCode,
                          partName: match.transfer.partName,
                        },
                        partDisplayMode,
                      )}
                    </h4>
                    <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                      از OP{toPersianDigits(match.transfer.fromStepNumber)} ({match.transfer.fromStepName}) ← به OP
                      {toPersianDigits(match.transfer.toStepNumber)} ({match.transfer.toStepName})
                    </div>
                  </div>
                  <div className="text-left shrink-0 font-mono tabular-nums">
                    <div className="text-base font-bold text-[var(--fiori-text-primary)]">
                      {formatNumber(match.transfer.quantity)} عدد
                    </div>
                    <div
                      className={`text-[10.5px] font-sans font-semibold ${
                        match.transfer.status === 'PENDING_APPROVAL'
                          ? 'text-[#D97706]'
                          : match.transfer.status === 'APPROVED' || match.transfer.status === 'AUTO_TRANSFERRED'
                            ? 'text-[#16A34A]'
                            : 'text-[#DC2626]'
                      }`}
                    >
                      {match.transfer.status === 'PENDING_APPROVAL'
                        ? 'در انتظار تایید دریافت'
                        : match.transfer.status === 'APPROVED'
                          ? 'دریافت و تایید شده'
                          : match.transfer.status === 'AUTO_TRANSFERRED'
                            ? 'انتقال خودکار'
                            : 'رد شده'}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {match.transfer.status === 'PENDING_APPROVAL' && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleApproveTransfer(match.transfer)}
                      className="fiori-btn-positive px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{actionBusy ? 'در حال ثبت...' : 'تایید دریافت انتقال بین ایستگاهی'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateRoute({
                        tab: 'wip',
                        wipSubTab: 'UNIFIED_DIRECTORY',
                        moId: match.transfer.moId,
                      });
                    }}
                    className="sap-btn-standard px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>مشاهده در کارتابل WIP</span>
                  </button>
                </div>
              </div>
            )}

            {match?.type === 'NOT_FOUND' && (
              <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[#FEF2F2] border border-[#FCA5A5] text-xs text-[#991B1B]">
                موردی با کد <span className="font-mono font-bold" dir="ltr">«{match.query}»</span> در دستورات ساخت فعال، رول‌های ورق انبار یا حواله‌های انتقال یافت نشد.
              </div>
            )}

            {/* Quick-Pick Live Shop-Floor Shortcuts */}
            <div className="pt-2 border-t border-[var(--fiori-border-subtle)] space-y-2.5">
              {pendingTransfers.length > 0 && (
                <div>
                  <div className="text-[11px] font-semibold text-[#D97706] mb-1.5">
                    انتقال‌های بین ایستگاهی در انتظار تایید ({toPersianDigits(pendingTransfers.length)})
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {pendingTransfers.map(trf => (
                      <button
                        key={trf.id}
                        type="button"
                        onClick={() => {
                          setScanInput(trf.transferNumber);
                          setMatch({ type: 'TRANSFER', transfer: trf });
                        }}
                        className="text-right px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[#FCD34D] bg-[#FFFBEB]/50 hover:bg-[#FFFBEB] text-[11px] flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="font-mono font-bold truncate">{trf.transferNumber}</span>
                        <span className="text-[var(--fiori-text-secondary)] truncate">
                          {formatNumber(trf.quantity)} عدد → OP{toPersianDigits(trf.toStepNumber)}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1.5">
                    دستورات ساخت فعال اخیر
                  </div>
                  <div className="space-y-1">
                    {recentActiveMos.length === 0 ? (
                      <div className="text-[11px] text-[var(--fiori-text-muted)]">دستور ساخت فعالی ثبت نشده</div>
                    ) : (
                      recentActiveMos.map(mo => (
                        <button
                          key={mo.id}
                          type="button"
                          onClick={() => {
                            setScanInput(mo.moNumber);
                            setMatch({ type: 'MO', order: mo });
                          }}
                          className="w-full text-right px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)] hover:border-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)]/40 text-[11px] flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <span className="font-mono font-semibold text-[var(--fiori-brand)] shrink-0">
                            {mo.moNumber}
                          </span>
                          <span className="truncate text-[var(--fiori-text-primary)]">{mo.partName}</span>
                        </button>
                      ))
                    )}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1.5">
                    رول‌های ورق فعال در انبار
                  </div>
                  <div className="space-y-1">
                    {activeCoilsPreview.length === 0 ? (
                      <div className="text-[11px] text-[var(--fiori-text-muted)]">رول ورقی با مانده مثبت یافت نشد</div>
                    ) : (
                      activeCoilsPreview.map(coil => (
                        <button
                          key={coil.id}
                          type="button"
                          onClick={() => {
                            const code = coil.coilPackNumber || coil.coilId;
                            setScanInput(code);
                            setMatch({ type: 'COIL', coil });
                          }}
                          className="w-full text-right px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)] hover:border-[#D97706] hover:bg-[#FFFBEB]/50 text-[11px] flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <span className="font-mono font-semibold text-[var(--fiori-text-primary)] shrink-0" dir="ltr">
                            {coil.coilPackNumber || coil.coilId}
                          </span>
                          <span className="font-mono tabular-nums text-[#16A34A] shrink-0">
                            {formatNumber(Math.round(coil.remainingWeightKg || 0))} kg
                          </span>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Companion Print Modals launched from Scanner */}
      <MoTravelerPrintModal
        isOpen={Boolean(travelerOrder)}
        onClose={() => setTravelerOrder(null)}
        order={travelerOrder}
      />
      <CoilQrLabelPrintModal
        isOpen={Boolean(coilLabelTarget)}
        onClose={() => setCoilLabelTarget(null)}
        coil={coilLabelTarget}
      />
    </>
  );
};
