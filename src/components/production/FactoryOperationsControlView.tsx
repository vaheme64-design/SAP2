import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Truck,
  ShieldAlert,
  Scissors,
  Sunrise,
  Plus,
  RefreshCw,
  Printer,
  QrCode,
  Download,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ArrowLeftRight,
  AlertTriangle,
  Search,
  X,
} from 'lucide-react';
import { Part } from '../../types/inventory';
import { exportToCsv, formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import {
  getPartShopFloorAlias,
  matchesPartQuery,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';
import { PartDisplayModeToggle } from '../common/PartDisplayModeToggle';
import {
  MorningBriefPrintModal,
  PrintableMorningBriefData,
  PrintableQrTagPayload,
  PrintableSubcontractOrder,
  QrTrackingTagPrintModal,
  SubcontractDispatchPrintModal,
} from './FactoryOpsPrintModals';

type FactoryOpsTab = 'SUBCONTRACT' | 'NCR' | 'OFFCUTS' | 'MORNING_BRIEF';

interface SubcontractApiResponse {
  success: boolean;
  summary: {
    totalDispatches: number;
    openOrders: number;
    overdueOrders: number;
    totalSentQty: number;
    totalPendingAtVendorsQty: number;
    totalDiscrepancyQty: number;
  };
  orders: PrintableSubcontractOrder[];
  processLabels?: Record<string, string>;
}

interface QualityNcrItem {
  id: string;
  ncrNumber: string;
  sourceType: 'PRODUCTION_LINE' | 'SUBCONTRACTOR' | 'INCOMING_COIL' | 'FINAL_QC';
  severity: 'CRITICAL' | 'MAJOR' | 'MINOR';
  defectCode: string;
  defectLabelFa: string;
  partId: string;
  partCode: string;
  partName: string;
  moNumber?: string | null;
  subcontractNumber?: string | null;
  coilPackSerial?: string | null;
  quarantinedQty: number;
  remainingQuarantineQty: number;
  reworkedQty: number;
  releasedGoodQty: number;
  scrappedQty: number;
  returnedVendorQty: number;
  quarantineLocation: string;
  quarantineInventoryDocNumber?: string;
  status: 'OPEN' | 'IN_REWORK' | 'CLOSED';
  reportedBy: string;
  reportedAt: string;
  rootCause?: string;
  correctiveAction?: string;
  notes?: string;
  dispositions: Array<{
    id: string;
    action: string;
    actionLabelFa: string;
    quantity: number;
    decidedBy: string;
    decidedAt: string;
    inventoryDocNumber?: string;
    notes?: string;
  }>;
}

interface NcrApiResponse {
  success: boolean;
  summary: {
    totalNcrs: number;
    openCount: number;
    criticalOpenCount: number;
    totalQuarantinedQty: number;
    totalScrappedQty: number;
    totalReleasedQty: number;
  };
  ncrs: QualityNcrItem[];
  defectCategories?: Array<{ code: string; labelFa: string }>;
}

interface OffcutItem {
  id: string;
  offcutCode: string;
  sourceCoilSerial?: string | null;
  sourceCuttingNumber?: string | null;
  rawMaterialCode?: string | null;
  materialGrade: string;
  thicknessMm: number;
  widthMm: number;
  lengthMm: number;
  pieceCount: number;
  weightKg: number;
  remainingWeightKg: number;
  storageLocation: string;
  status: 'AVAILABLE' | 'RESERVED' | 'CONSUMED' | 'SCRAPPED';
  reservedForMoNumber?: string | null;
  consumedByMoNumber?: string | null;
  consumedPartName?: string | null;
  inventoryDocNumber?: string | null;
  createdBy: string;
  notes?: string;
  createdAt: string;
  compatibleParts?: Array<{ id: string; code: string; name: string }>;
}

interface OffcutApiResponse {
  success: boolean;
  summary: {
    totalItems: number;
    availableCount: number;
    availableWeightKg: number;
    consumedWeightKg: number;
  };
  offcuts: OffcutItem[];
}

const DEFAULT_PROCESS_LABELS: Record<string, string> = {
  ZINC_PLATING: 'آبکاری گالوانیزه / روی',
  ED_COATING: 'رنگ الکترواستاتیک / ED کوتینگ',
  POWDER_PAINT: 'رنگ پودری کوره',
  HEAT_TREATMENT: 'عملیات حرارتی و سخت‌کاری',
  OUTSOURCE_WELD: 'جوشکاری بیرون (CO2 / نقطه‌ای)',
  OUTSOURCE_PRESS: 'پرسکاری و فرم‌دهی بیرون',
  MACHINING: 'تراشکاری و ماشین‌کاری CNC',
  OTHER: 'سایر خدمات پیمانکاری',
};

const DEFAULT_DEFECT_CATEGORIES = [
  { code: 'DIMENSION_OUT', labelFa: 'خروج ابعادی از تلرانس نقشه / گیج' },
  { code: 'CRACK_SPLIT', labelFa: 'ترک، پارگی یا چروک کشش' },
  { code: 'BURR_EDGE', labelFa: 'پلیسه شدید یا بریدگی لبه' },
  { code: 'PLATING_PAINT_DEFECT', labelFa: 'نقص آبکاری / رنگ‌ریختگی / زنگ‌زدگی' },
  { code: 'WELD_FAILURE', labelFa: 'نقص جوش / پاشش / نفوذ ناقص' },
  { code: 'PUNCH_MISSING', labelFa: 'سوراخ‌کاری ناقص یا دفرمگی پانچ' },
  { code: 'MATERIAL_DEFECT', labelFa: 'عیب متریال ورق (پوسته، ضخامت نامنطبق)' },
];

function getSubcontractStatusFa(status: string): { label: string; colorClass: string } {
  switch (status) {
    case 'COMPLETED':
      return { label: 'تسویه کامل', colorClass: 'text-emerald-700' };
    case 'PARTIAL_RETURN':
      return { label: 'برگشت جزئی', colorClass: 'text-amber-700' };
    case 'DISCREPANCY':
      return { label: 'بسته‌شده با مغایرت', colorClass: 'text-red-700' };
    default:
      return { label: 'نزد پیمانکار', colorClass: 'text-blue-700' };
  }
}

function getNcrSeverityFa(severity: string): { label: string; colorClass: string } {
  if (severity === 'CRITICAL') return { label: 'بحرانی', colorClass: 'text-red-700 font-bold' };
  if (severity === 'MAJOR') return { label: 'عمده', colorClass: 'text-amber-700 font-semibold' };
  return { label: 'جزئی', colorClass: 'text-slate-600' };
}

function getOffcutStatusFa(status: string): { label: string; colorClass: string } {
  switch (status) {
    case 'AVAILABLE':
      return { label: 'آماده مصرف', colorClass: 'text-emerald-700 font-semibold' };
    case 'RESERVED':
      return { label: 'رزرو برای MO', colorClass: 'text-blue-700 font-semibold' };
    case 'CONSUMED':
      return { label: 'مصرف‌شده', colorClass: 'text-slate-500' };
    case 'SCRAPPED':
      return { label: 'اسقاط‌شده', colorClass: 'text-red-700' };
    default:
      return { label: status, colorClass: 'text-slate-600' };
  }
}

function todayIsoDate(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

export interface FactoryOperationsControlViewProps {
  parts: Part[];
  onRefreshData?: () => void;
}

export const FactoryOperationsControlView: React.FC<FactoryOperationsControlViewProps> = ({
  parts,
  onRefreshData,
}) => {
  const { mode: partDisplayMode } = usePartDisplayMode();
  const [activeTab, setActiveTab] = useState<FactoryOpsTab>('SUBCONTRACT');
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Data stores
  const [subData, setSubData] = useState<SubcontractApiResponse | null>(null);
  const [ncrData, setNcrData] = useState<NcrApiResponse | null>(null);
  const [offcutData, setOffcutData] = useState<OffcutApiResponse | null>(null);
  const [briefData, setBriefData] = useState<PrintableMorningBriefData | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null);

  // Print modals
  const [printSubOrder, setPrintSubOrder] = useState<PrintableSubcontractOrder | null>(null);
  const [printQrTag, setPrintQrTag] = useState<PrintableQrTagPayload | null>(null);
  const [showBriefPrintModal, setShowBriefPrintModal] = useState(false);

  // Create Subcontract Modal State
  const [showCreateSubModal, setShowCreateSubModal] = useState(false);
  const [subForm, setSubForm] = useState({
    vendorName: '',
    vendorPhone: '',
    processType: 'ZINC_PLATING',
    partId: '',
    partSearch: '',
    moNumber: '',
    sentQty: '',
    sentWeightKg: '',
    palletCount: '1',
    expectedReturnDate: todayIsoDate(3),
    driverName: '',
    vehiclePlate: '',
    notes: '',
  });

  // Record Subcontract Return Modal State
  const [returnTarget, setReturnTarget] = useState<PrintableSubcontractOrder | null>(null);
  const [returnForm, setReturnForm] = useState({
    receivedGoodQty: '',
    vendorScrapQty: '0',
    reworkQty: '0',
    missingQty: '0',
    receivedWeightKg: '',
    driverOrWaybill: '',
    receivedBy: '',
    notes: '',
  });

  // Create NCR Modal State
  const [showCreateNcrModal, setShowCreateNcrModal] = useState(false);
  const [ncrForm, setNcrForm] = useState({
    sourceType: 'PRODUCTION_LINE',
    severity: 'MAJOR',
    defectCode: 'DIMENSION_OUT',
    partId: '',
    partSearch: '',
    moNumber: '',
    subcontractNumber: '',
    coilPackSerial: '',
    quarantinedQty: '',
    quarantineLocation: 'انبار قرنطینه کیفی (QC-HOLD)',
    reportedBy: '',
    rootCause: '',
    notes: '',
  });

  // Apply NCR Disposition Modal State
  const [dispositionTarget, setDispositionTarget] = useState<QualityNcrItem | null>(null);
  const [dispositionForm, setDispositionForm] = useState({
    action: 'RELEASE_TO_STOCK' as 'RELEASE_TO_STOCK' | 'REWORK' | 'SCRAP' | 'RETURN_TO_VENDOR',
    quantity: '',
    decidedBy: '',
    rootCause: '',
    correctiveAction: '',
    notes: '',
  });

  // Create Offcut Modal State
  const [showCreateOffcutModal, setShowCreateOffcutModal] = useState(false);
  const [offcutForm, setOffcutForm] = useState({
    materialGrade: 'DC01A',
    thicknessMm: '2',
    widthMm: '140',
    lengthMm: '1200',
    pieceCount: '10',
    weightKg: '',
    sourceCoilSerial: '',
    sourceCuttingNumber: '',
    storageLocation: 'قفسه نوارهای مازاد سالن برش',
    notes: '',
  });

  // Offcut Action Modal State
  const [offcutActionTarget, setOffcutActionTarget] = useState<{
    item: OffcutItem;
    action: 'CONSUME' | 'RESERVE' | 'SCRAP' | 'RELEASE';
  } | null>(null);
  const [offcutActionForm, setOffcutActionForm] = useState({
    moNumber: '',
    partName: '',
    consumeWeightKg: '',
    notes: '',
  });

  // Create Shift Handover Modal State
  const [showHandoverModal, setShowHandoverModal] = useState(false);
  const [handoverForm, setHandoverForm] = useState({
    fromShift: 'شیفت شب',
    toShift: 'شیفت صبح',
    outgoingSupervisor: '',
    priorityLevel: 'NORMAL' as 'NORMAL' | 'HIGH' | 'CRITICAL',
    urgentMos: '',
    machineAndDieNotes: '',
    qualityAndSubcontractNotes: '',
    generalNotes: '',
  });
  const [ackTargetId, setAckTargetId] = useState<string | null>(null);
  const [ackSupervisorName, setAckSupervisorName] = useState('');

  const [submitting, setSubmitting] = useState(false);

  const fetchAllData = useCallback(async () => {
    setLoading(true);
    try {
      const [subRes, ncrRes, offRes, briefRes] = await Promise.all([
        fetch('/api/factory-ops/subcontracts'),
        fetch('/api/factory-ops/ncrs'),
        fetch('/api/factory-ops/offcuts'),
        fetch('/api/factory-ops/morning-brief'),
      ]);
      const [subJson, ncrJson, offJson, briefJson] = await Promise.all([
        subRes.json(),
        ncrRes.json(),
        offRes.json(),
        briefRes.json(),
      ]);
      if (subJson.success && subJson.data) {
        setSubData({
          success: true,
          summary: subJson.data.summary,
          orders: subJson.data.orders || [],
          processLabels: subJson.processLabels,
        });
      }
      if (ncrJson.success && ncrJson.data) {
        setNcrData({
          success: true,
          summary: ncrJson.data.summary,
          ncrs: ncrJson.data.ncrs || [],
          defectCategories: ncrJson.defectCategories,
        });
      }
      if (offJson.success && offJson.data) {
        setOffcutData({
          success: true,
          summary: offJson.data.summary,
          offcuts: offJson.data.offcuts || [],
        });
      }
      if (briefJson.success && briefJson.data) {
        setBriefData(briefJson.data);
      }
    } catch (err: any) {
      setBanner({ type: 'error', message: err?.message || 'خطا در دریافت اطلاعات مرکز کنترل عملیات' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAllData();
  }, [fetchAllData]);

  const showSuccess = (msg: string) => {
    setBanner({ type: 'success', message: msg });
    onRefreshData?.();
  };

  const showError = (msg: string) => {
    setBanner({ type: 'error', message: msg });
  };

  // Filtered parts helper for pickers
  const filterParts = (query: string) => {
    const q = query.trim();
    if (!q) return parts.slice(0, 60);
    return parts
      .filter(p =>
        matchesPartQuery(
          {
            partId: p.id,
            partCode: p.code,
            partName: p.name,
            sapcoCode: (p as any).sapcoCode,
            shopFloorAlias: (p as any).shopFloorAlias,
          },
          q,
        ),
      )
      .slice(0, 60);
  };

  const formatPartLabel = useCallback(
    (partId: string, partCode: string, partName: string) => {
      return resolvePartDisplayName(
        {
          partId,
          partCode,
          partName,
          shopFloorAlias: getPartShopFloorAlias({ partId, partCode }),
        },
        partDisplayMode,
      );
    },
    [partDisplayMode],
  );

  /* ---------------- ACTION HANDLERS ---------------- */

  const handleCreateSubcontract = async (e: React.FormEvent) => {
    e.preventDefault();
    const selectedPart = parts.find(p => p.id === subForm.partId);
    if (!selectedPart || !subForm.vendorName.trim() || !Number(subForm.sentQty)) {
      showError('نام پیمانکار، انتخاب قطعه و تعداد ارسالی الزامی است.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/factory-ops/subcontracts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          vendorName: subForm.vendorName,
          vendorPhone: subForm.vendorPhone,
          processType: subForm.processType,
          partId: selectedPart.id,
          partCode: selectedPart.code,
          partName: selectedPart.name,
          moNumber: subForm.moNumber || null,
          sentQty: Number(subForm.sentQty),
          sentWeightKg: subForm.sentWeightKg ? Number(subForm.sentWeightKg) : undefined,
          palletCount: Number(subForm.palletCount) || 1,
          expectedReturnDate: subForm.expectedReturnDate,
          driverName: subForm.driverName,
          vehiclePlate: subForm.vehiclePlate,
          notes: subForm.notes,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در صدور حواله برون‌سپاری');
      setShowCreateSubModal(false);
      setSubForm({
        vendorName: '',
        vendorPhone: '',
        processType: 'ZINC_PLATING',
        partId: '',
        partSearch: '',
        moNumber: '',
        sentQty: '',
        sentWeightKg: '',
        palletCount: '1',
        expectedReturnDate: todayIsoDate(3),
        driverName: '',
        vehiclePlate: '',
        notes: '',
      });
      showSuccess(
        json.message ||
          `حواله ${json.data?.dispatchNumber || ''} صادر شد و سند خروج انبار (کد ۳۱۱) در کاردکس ثبت گردید.`,
      );
      await fetchAllData();
    } catch (err: any) {
      showError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecordReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/factory-ops/subcontracts/${encodeURIComponent(returnTarget.id)}/return`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          receivedGoodQty: Number(returnForm.receivedGoodQty) || 0,
          vendorScrapQty: Number(returnForm.vendorScrapQty) || 0,
          reworkQty: Number(returnForm.reworkQty) || 0,
          missingQty: Number(returnForm.missingQty) || 0,
          receivedWeightKg: returnForm.receivedWeightKg ? Number(returnForm.receivedWeightKg) : undefined,
          driverOrWaybill: returnForm.driverOrWaybill,
          receivedBy: returnForm.receivedBy,
          notes: returnForm.notes,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در ثبت برگشت پیمانکار');
      setReturnTarget(null);
      showSuccess(
        json.message || `برگشت حواله ${returnTarget.dispatchNumber} ثبت و با کاردکس انبار همگام‌سازی شد.`,
      );
      await fetchAllData();
    } catch (err: any) {
      showError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateNcr = async (e: React.FormEvent) => {
    e.preventDefault();
    const selectedPart = parts.find(p => p.id === ncrForm.partId);
    if (!selectedPart || !Number(ncrForm.quarantinedQty)) {
      showError('انتخاب قطعه و تعداد قرنطینه الزامی است.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/factory-ops/ncrs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceType: ncrForm.sourceType,
          severity: ncrForm.severity,
          defectCode: ncrForm.defectCode,
          partId: selectedPart.id,
          partCode: selectedPart.code,
          partName: selectedPart.name,
          moNumber: ncrForm.moNumber || null,
          subcontractNumber: ncrForm.subcontractNumber || null,
          coilPackSerial: ncrForm.coilPackSerial || null,
          quarantinedQty: Number(ncrForm.quarantinedQty),
          quarantineLocation: ncrForm.quarantineLocation,
          reportedBy: ncrForm.reportedBy,
          rootCause: ncrForm.rootCause,
          notes: ncrForm.notes,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در ثبت NCR');
      setShowCreateNcrModal(false);
      setNcrForm({
        sourceType: 'PRODUCTION_LINE',
        severity: 'MAJOR',
        defectCode: 'DIMENSION_OUT',
        partId: '',
        partSearch: '',
        moNumber: '',
        subcontractNumber: '',
        coilPackSerial: '',
        quarantinedQty: '',
        quarantineLocation: 'انبار قرنطینه کیفی (QC-HOLD)',
        reportedBy: '',
        rootCause: '',
        notes: '',
      });
      showSuccess(
        json.message || `عدم انطباق ${json.data?.ncrNumber || ''} ثبت و سند قرنطینه (کد ۳۲۲) صادر شد.`,
      );
      await fetchAllData();
    } catch (err: any) {
      showError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleApplyDisposition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dispositionTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/factory-ops/ncrs/${encodeURIComponent(dispositionTarget.id)}/disposition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: dispositionForm.action,
          quantity: Number(dispositionForm.quantity),
          decidedBy: dispositionForm.decidedBy,
          rootCause: dispositionForm.rootCause,
          correctiveAction: dispositionForm.correctiveAction,
          notes: dispositionForm.notes,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در تعیین تکلیف NCR');
      setDispositionTarget(null);
      showSuccess(json.message || `تعیین تکلیف ${dispositionTarget.ncrNumber} ثبت شد.`);
      await fetchAllData();
    } catch (err: any) {
      showError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateOffcut = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!Number(offcutForm.weightKg)) {
      showError('وزن نوار مازاد / سرکلاف الزامی است.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/factory-ops/offcuts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          materialGrade: offcutForm.materialGrade,
          thicknessMm: Number(offcutForm.thicknessMm),
          widthMm: Number(offcutForm.widthMm),
          lengthMm: Number(offcutForm.lengthMm),
          pieceCount: Number(offcutForm.pieceCount) || 1,
          weightKg: Number(offcutForm.weightKg),
          sourceCoilSerial: offcutForm.sourceCoilSerial || null,
          sourceCuttingNumber: offcutForm.sourceCuttingNumber || null,
          storageLocation: offcutForm.storageLocation,
          notes: offcutForm.notes,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در ثبت نوار مازاد');
      setShowCreateOffcutModal(false);
      setOffcutForm({
        materialGrade: 'DC01A',
        thicknessMm: '2',
        widthMm: '140',
        lengthMm: '1200',
        pieceCount: '10',
        weightKg: '',
        sourceCoilSerial: '',
        sourceCuttingNumber: '',
        storageLocation: 'قفسه نوارهای مازاد سالن برش',
        notes: '',
      });
      showSuccess(
        json.message || `نوار مازاد ${json.data?.offcutCode || ''} ثبت و سند رسید انبار (کد ۱۰۱) صادر شد.`,
      );
      await fetchAllData();
    } catch (err: any) {
      showError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleOffcutAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!offcutActionTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/factory-ops/offcuts/${encodeURIComponent(offcutActionTarget.item.id)}/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: offcutActionTarget.action,
          moNumber: offcutActionForm.moNumber || undefined,
          partName: offcutActionForm.partName || undefined,
          consumeWeightKg: offcutActionForm.consumeWeightKg
            ? Number(offcutActionForm.consumeWeightKg)
            : undefined,
          notes: offcutActionForm.notes || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در به‌روزرسانی نوار مازاد');
      setOffcutActionTarget(null);
      showSuccess(json.message || `وضعیت ${offcutActionTarget.item.offcutCode} به‌روزرسانی شد.`);
      await fetchAllData();
    } catch (err: any) {
      showError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateHandover = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!handoverForm.generalNotes.trim()) {
      showError('ثبت شرح گزارش تحویل شیفت الزامی است.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/factory-ops/handovers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(handoverForm),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در ثبت تحویل شیفت');
      setShowHandoverModal(false);
      setHandoverForm({
        fromShift: 'شیفت شب',
        toShift: 'شیفت صبح',
        outgoingSupervisor: '',
        priorityLevel: 'NORMAL',
        urgentMos: '',
        machineAndDieNotes: '',
        qualityAndSubcontractNotes: '',
        generalNotes: '',
      });
      showSuccess('گزارش تحویل شیفت در دفترچه رسمی ثبت شد.');
      await fetchAllData();
    } catch (err: any) {
      showError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcknowledgeHandover = async (handoverId: string) => {
    if (!ackSupervisorName.trim()) {
      showError('نام سرپرست تحویل‌گیرنده را وارد کنید.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/factory-ops/handovers/${encodeURIComponent(handoverId)}/acknowledge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ incomingSupervisor: ackSupervisorName.trim() }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'خطا در تایید تحویل شیفت');
      setAckTargetId(null);
      setAckSupervisorName('');
      showSuccess('تحویل شیفت توسط سرپرست بعدی تایید شد.');
      await fetchAllData();
    } catch (err: any) {
      showError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  /* ---------------- FILTERED LISTS ---------------- */

  const filteredSubcontracts = useMemo(() => {
    const list = subData?.orders || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter(o => {
      if (statusFilter === 'OVERDUE' && !o.isOverdue) return false;
      if (statusFilter !== 'ALL' && statusFilter !== 'OVERDUE' && o.status !== statusFilter) return false;
      if (!q) return true;
      return (
        o.dispatchNumber.toLowerCase().includes(q) ||
        o.vendorName.toLowerCase().includes(q) ||
        o.processLabelFa.toLowerCase().includes(q) ||
        (o.moNumber || '').toLowerCase().includes(q) ||
        matchesPartQuery({ partId: o.partId, partCode: o.partCode, partName: o.partName }, q)
      );
    });
  }, [subData, searchQuery, statusFilter]);

  const filteredNcrs = useMemo(() => {
    const list = ncrData?.ncrs || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter(n => {
      if (statusFilter !== 'ALL' && n.status !== statusFilter) return false;
      if (!q) return true;
      return (
        n.ncrNumber.toLowerCase().includes(q) ||
        n.defectLabelFa.toLowerCase().includes(q) ||
        (n.moNumber || '').toLowerCase().includes(q) ||
        (n.subcontractNumber || '').toLowerCase().includes(q) ||
        matchesPartQuery({ partId: n.partId, partCode: n.partCode, partName: n.partName }, q)
      );
    });
  }, [ncrData, searchQuery, statusFilter]);

  const filteredOffcuts = useMemo(() => {
    const list = offcutData?.offcuts || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter(o => {
      if (statusFilter !== 'ALL' && o.status !== statusFilter) return false;
      if (!q) return true;
      return (
        o.offcutCode.toLowerCase().includes(q) ||
        o.materialGrade.toLowerCase().includes(q) ||
        (o.sourceCoilSerial || '').toLowerCase().includes(q) ||
        o.storageLocation.toLowerCase().includes(q) ||
        String(o.thicknessMm).includes(q)
      );
    });
  }, [offcutData, searchQuery, statusFilter]);

  /* ---------------- CSV EXPORTS ---------------- */

  const handleExportSubcontractsCsv = () => {
    exportToCsv(
      `subcontracts-${todayIsoDate()}`,
      [
        'شماره حواله',
        'پیمانکار',
        'نوع فرآیند',
        'کد قطعه',
        'نام قطعه',
        'شماره MO',
        'ارسالی',
        'سالم برگشتی',
        'ضایعات پیمانکار',
        'دوباره‌کاری',
        'کسری',
        'مانده نزد پیمانکار',
        'موعد برگشت',
        'سند انبار',
        'وضعیت',
      ],
      filteredSubcontracts.map(o => [
        o.dispatchNumber,
        o.vendorName,
        o.processLabelFa,
        o.partCode,
        formatPartLabel(o.partId, o.partCode, o.partName),
        o.moNumber || '',
        o.sentQty,
        o.totalGoodReturned,
        o.totalVendorScrap,
        o.totalReworkReturned,
        o.totalMissingQty,
        o.pendingQty,
        formatToJalali(o.expectedReturnDate),
        o.dispatchInventoryDocNumber || '',
        getSubcontractStatusFa(o.status).label,
      ]),
    );
  };

  const handleExportNcrsCsv = () => {
    exportToCsv(
      `quality-ncr-${todayIsoDate()}`,
      [
        'شماره NCR',
        'تاریخ ثبت',
        'شدت',
        'کد قطعه',
        'نام قطعه',
        'نوع عیب',
        'قرنطینه اولیه',
        'مانده قرنطینه',
        'آزادسازی سالم',
        'دوباره‌کاری',
        'اسقاط',
        'مرجوعی پیمانکار',
        'محل قرنطینه',
        'سند ۳۲۲',
        'وضعیت',
      ],
      filteredNcrs.map(n => [
        n.ncrNumber,
        formatToJalali(n.reportedAt),
        getNcrSeverityFa(n.severity).label,
        n.partCode,
        formatPartLabel(n.partId, n.partCode, n.partName),
        n.defectLabelFa,
        n.quarantinedQty,
        n.remainingQuarantineQty,
        n.releasedGoodQty,
        n.reworkedQty,
        n.scrappedQty,
        n.returnedVendorQty,
        n.quarantineLocation,
        n.quarantineInventoryDocNumber || '',
        n.status,
      ]),
    );
  };

  const handleExportOffcutsCsv = () => {
    exportToCsv(
      `usable-offcuts-${todayIsoDate()}`,
      [
        'کد نوار/تکه‌ورق',
        'جنس ورق',
        'ضخامت (mm)',
        'عرض (mm)',
        'طول (mm)',
        'تعداد برگ/نوار',
        'وزن اولیه (kg)',
        'وزن باقیمانده (kg)',
        'کلاف مبدأ',
        'قفسه نگهداری',
        'وضعیت',
      ],
      filteredOffcuts.map(o => [
        o.offcutCode,
        o.materialGrade,
        o.thicknessMm,
        o.widthMm,
        o.lengthMm,
        o.pieceCount,
        o.weightKg,
        o.remainingWeightKg,
        o.sourceCoilSerial || '',
        o.storageLocation,
        getOffcutStatusFa(o.status).label,
      ]),
    );
  };

  /* ---------------- RENDER ---------------- */

  const processLabels = subData?.processLabels || DEFAULT_PROCESS_LABELS;
  const defectCategories = ncrData?.defectCategories || DEFAULT_DEFECT_CATEGORIES;

  return (
    <div className="space-y-4" dir="rtl">
      {/* Header & Top Navigation Strip */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              مرکز کنترل برون‌سپاری، کیفیت (NCR)، نوار مازاد و جلسه صبحگاهی
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              ثبت خودکار اسناد انبار و کاردکس (۳۱۱، ۳۲۲، ۳۲۱، ۵۵۱، ۱۰۱، ۲۶۱) · چاپ حواله و برچسب QR ردیابی
            </p>
          </div>
          <div className="flex items-center gap-2">
            <PartDisplayModeToggle compact size="xs" />
            <button
              type="button"
              onClick={fetchAllData}
              disabled={loading}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              بروزرسانی
            </button>
          </div>
        </div>

        {/* 4 Segmented Operational Tabs */}
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200">
          {(
            [
              {
                id: 'SUBCONTRACT' as FactoryOpsTab,
                label: 'برون‌سپاری و پیمانکاران',
                icon: Truck,
                count: subData?.summary.openOrders ?? 0,
              },
              {
                id: 'NCR' as FactoryOpsTab,
                label: 'عدم انطباق (NCR) و قرنطینه',
                icon: ShieldAlert,
                count: ncrData?.summary.openCount ?? 0,
              },
              {
                id: 'OFFCUTS' as FactoryOpsTab,
                label: 'نوار مازاد و سرکلاف قابل مصرف',
                icon: Scissors,
                count: offcutData?.summary.availableCount ?? 0,
              },
              {
                id: 'MORNING_BRIEF' as FactoryOpsTab,
                label: 'جلسه صبحگاهی و تحویل شیفت',
                icon: Sunrise,
                count: briefData?.alerts.filter(a => a.severity === 'CRITICAL').length ?? 0,
              },
            ] as const
          ).map(tab => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                  setSearchQuery('');
                  setStatusFilter('ALL');
                  setExpandedRowId(null);
                }}
                className={`flex items-center gap-2 px-3.5 py-2 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white text-slate-900 font-bold shadow-sm'
                    : 'text-slate-600 hover:text-slate-900 font-medium'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
                {tab.count > 0 && (
                  <span className="text-[11px] font-mono tabular-nums text-slate-500">
                    ({toPersianDigits(tab.count)})
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {banner && (
          <div
            className={`flex items-center justify-between gap-3 px-3 py-2 rounded-md border text-xs ${
              banner.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            <span>{banner.message}</span>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="text-slate-500 hover:text-slate-800"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* ====================================================================
       * TAB 1: SUBCONTRACTING / OUTSOURCING CONTROL
       * ==================================================================== */}
      {activeTab === 'SUBCONTRACT' && (
        <div className="space-y-4">
          {/* Flat 4-col KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">حواله‌های باز نزد پیمانکاران</div>
              <div className="text-xl font-bold text-slate-900 tabular-nums mt-1">
                {formatNumber(subData?.summary.openOrders ?? 0)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                از کل {formatNumber(subData?.summary.totalDispatches ?? 0)} حواله ثبت‌شده
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">حواله‌های دارای تاخیر موعد</div>
              <div
                className={`text-xl font-bold tabular-nums mt-1 ${
                  (subData?.summary.overdueOrders ?? 0) > 0 ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                {formatNumber(subData?.summary.overdueOrders ?? 0)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">نیازمند پیگیری فوری با پیمانکار</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">مانده قطعات نزد پیمانکاران</div>
              <div className="text-xl font-bold text-blue-700 tabular-nums mt-1">
                {formatNumber(subData?.summary.totalPendingAtVendorsQty ?? 0)}{' '}
                <span className="text-xs font-normal text-slate-500">عدد</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                کل ارسالی: {formatNumber(subData?.summary.totalSentQty ?? 0)} عدد
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">ضایعات و کسری برگشتی</div>
              <div
                className={`text-xl font-bold tabular-nums mt-1 ${
                  (subData?.summary.totalDiscrepancyQty ?? 0) > 0 ? 'text-amber-700' : 'text-slate-900'
                }`}
              >
                {formatNumber(subData?.summary.totalDiscrepancyQty ?? 0)}{' '}
                <span className="text-xs font-normal text-slate-500">عدد</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">کسر از صورت‌حساب پیمانکار</div>
            </div>
          </div>

          {/* Toolbar */}
          <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="جستجو بر اساس شماره حواله، پیمانکار، کد یا نام قطعه، MO..."
                  className="w-full pr-8 pl-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md border border-slate-200 text-xs">
                {(
                  [
                    ['ALL', 'همه'],
                    ['DISPATCHED', 'نزد پیمانکار'],
                    ['PARTIAL_RETURN', 'برگشت جزئی'],
                    ['OVERDUE', 'دارای تاخیر'],
                    ['COMPLETED', 'تسویه‌شده'],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setStatusFilter(val)}
                    className={`px-2.5 py-1 rounded whitespace-nowrap ${
                      statusFilter === val
                        ? 'bg-white text-slate-900 font-semibold shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportSubcontractsCsv}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                خروجی اکسل (CSV)
              </button>
              <button
                type="button"
                onClick={() => setShowCreateSubModal(true)}
                className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-blue-600 text-white rounded-md hover:bg-blue-700 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                صدور حواله ارسال به پیمانکار (۳۱۱)
              </button>
            </div>
          </div>

          {/* Subcontracts Data Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="px-3 py-2.5 font-semibold">شماره حواله</th>
                    <th className="px-3 py-2.5 font-semibold">پیمانکار و فرآیند</th>
                    <th className="px-3 py-2.5 font-semibold">قطعه و MO</th>
                    <th className="px-3 py-2.5 font-semibold text-left">ارسالی</th>
                    <th className="px-3 py-2.5 font-semibold text-left">برگشت سالم</th>
                    <th className="px-3 py-2.5 font-semibold text-left">ضایعات / کسری</th>
                    <th className="px-3 py-2.5 font-semibold text-left">مانده</th>
                    <th className="px-3 py-2.5 font-semibold">موعد و وضعیت</th>
                    <th className="px-3 py-2.5 font-semibold">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredSubcontracts.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-slate-500">
                        <div>هیچ حواله برون‌سپاری ثبت نشده است.</div>
                        <button
                          type="button"
                          onClick={() => setShowCreateSubModal(true)}
                          className="mt-2 px-3 py-1.5 text-xs font-semibold bg-blue-600 text-white rounded-md hover:bg-blue-700"
                        >
                          ثبت اولین حواله ارسال به پیمانکار
                        </button>
                      </td>
                    </tr>
                  ) : (
                    filteredSubcontracts.map(order => {
                      const st = getSubcontractStatusFa(order.status);
                      const isExpanded = expandedRowId === order.id;
                      const partTitle = formatPartLabel(order.partId, order.partCode, order.partName);
                      const discrepancy = order.totalVendorScrap + order.totalMissingQty;
                      return (
                        <React.Fragment key={order.id}>
                          <tr className="hover:bg-slate-50/70">
                            <td className="px-3 py-2.5 align-top">
                              <button
                                type="button"
                                onClick={() => setExpandedRowId(isExpanded ? null : order.id)}
                                className="flex items-center gap-1 font-mono font-bold text-slate-900 hover:text-blue-700"
                              >
                                {isExpanded ? (
                                  <ChevronUp className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                )}
                                {order.dispatchNumber}
                              </button>
                              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                                {formatToJalali(order.dispatchDate)}
                                {order.dispatchInventoryDocNumber ? ` · ${order.dispatchInventoryDocNumber}` : ''}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 align-top">
                              <div className="font-semibold text-slate-900">{order.vendorName}</div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {order.processLabelFa}
                                {order.palletCount ? ` · ${toPersianDigits(order.palletCount)} پالت` : ''}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 align-top max-w-[260px]">
                              <div className="font-semibold text-slate-900 truncate" title={partTitle}>
                                {partTitle}
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                                {order.partCode}
                                {order.moNumber ? ` · ${order.moNumber}` : ''}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 align-top text-left font-bold tabular-nums text-slate-900">
                              {formatNumber(order.sentQty)}
                            </td>
                            <td className="px-3 py-2.5 align-top text-left tabular-nums text-emerald-700 font-semibold">
                              {formatNumber(order.totalGoodReturned)}
                            </td>
                            <td className="px-3 py-2.5 align-top text-left tabular-nums">
                              <span className={discrepancy > 0 ? 'text-red-700 font-bold' : 'text-slate-400'}>
                                {formatNumber(discrepancy)}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 align-top text-left font-bold tabular-nums text-blue-700">
                              {formatNumber(order.pendingQty)}
                            </td>
                            <td className="px-3 py-2.5 align-top">
                              <div className={`text-xs font-semibold ${st.colorClass}`}>{st.label}</div>
                              <div
                                className={`text-[11px] tabular-nums mt-0.5 ${
                                  order.isOverdue ? 'text-red-700 font-bold' : 'text-slate-500'
                                }`}
                              >
                                موعد: {formatToJalali(order.expectedReturnDate)}
                                {order.isOverdue ? ` (${toPersianDigits(order.overdueDays || 1)} روز تاخیر)` : ''}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 align-top">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {order.pendingQty > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setReturnTarget(order);
                                      setReturnForm({
                                        receivedGoodQty: String(order.pendingQty),
                                        vendorScrapQty: '0',
                                        reworkQty: '0',
                                        missingQty: '0',
                                        receivedWeightKg: '',
                                        driverOrWaybill: '',
                                        receivedBy: '',
                                        notes: '',
                                      });
                                    }}
                                    className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-700 whitespace-nowrap"
                                  >
                                    <ArrowLeftRight className="w-3 h-3" />
                                    ثبت برگشت
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => setPrintSubOrder(order)}
                                  title="چاپ حواله ارسال و پکینگ‌لیست"
                                  className="flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-300 bg-white rounded text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  <Printer className="w-3 h-3" />
                                  حواله
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPrintQrTag({
                                      kind: 'SUBCONTRACT_PALLET',
                                      code: order.dispatchNumber,
                                      qrPayload: `KPIMS:SUB:${order.dispatchNumber}`,
                                      titleFa: partTitle,
                                      subtitleFa: `${order.vendorName} · ${order.processLabelFa}`,
                                      primaryMetricLabel: 'تعداد ارسالی',
                                      primaryMetricValue: `${formatNumber(order.sentQty)} عدد (${formatNumber(order.palletCount)} پالت)`,
                                      secondaryMetricLabel: 'موعد برگشت',
                                      secondaryMetricValue: formatToJalali(order.expectedReturnDate),
                                      locationLabel: 'انبار مبدأ',
                                      locationValue: order.warehouseName,
                                      dateValue: order.dispatchDate,
                                      referenceLabel: 'کد قطعه / MO',
                                      referenceValue: `${order.partCode}${order.moNumber ? ` / ${order.moNumber}` : ''}`,
                                      extraNotes: order.notes,
                                    })
                                  }
                                  title="چاپ برچسب پالت QR"
                                  className="flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-300 bg-white rounded text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                >
                                  <QrCode className="w-3 h-3" />
                                  برچسب QR
                                </button>
                              </div>
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr className="bg-slate-50/80">
                              <td colSpan={9} className="px-4 py-3">
                                <div className="text-[11px] font-bold text-slate-700 mb-1.5">
                                  سابقه برگشتی‌ها و اسناد تطبیق ({toPersianDigits(order.returns.length)} مورد)
                                </div>
                                {order.returns.length === 0 ? (
                                  <div className="text-xs text-slate-500">هنوز هیچ برگشتی برای این حواله ثبت نشده است.</div>
                                ) : (
                                  <div className="space-y-1.5">
                                    {order.returns.map(r => (
                                      <div
                                        key={r.id}
                                        className="flex flex-wrap items-center justify-between gap-2 text-xs bg-white border border-slate-200 rounded px-3 py-1.5"
                                      >
                                        <span className="font-mono font-semibold text-slate-800">{r.receiptNumber}</span>
                                        <span className="text-slate-500 tabular-nums">{formatToJalali(r.receivedDate)}</span>
                                        <span className="tabular-nums text-emerald-700 font-semibold">
                                          سالم: {formatNumber(r.receivedGoodQty)}
                                        </span>
                                        <span className="tabular-nums text-red-700">
                                          ضایعات: {formatNumber(r.vendorScrapQty)} · کسری: {formatNumber(r.missingQty)}
                                        </span>
                                        <span className="tabular-nums text-amber-700">
                                          دوباره‌کاری: {formatNumber(r.reworkQty)}
                                        </span>
                                        <span className="text-slate-500 font-mono">
                                          {r.inventoryDocNumber || ''}
                                          {r.scrapDocNumber ? ` / ${r.scrapDocNumber}` : ''}
                                        </span>
                                        <span className="text-slate-600">{r.receivedBy}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
       * TAB 2: QUALITY NCR, QUARANTINE & REWORK DISPOSITION
       * ==================================================================== */}
      {activeTab === 'NCR' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">NCR های باز / در حال دوباره‌کاری</div>
              <div className="text-xl font-bold text-slate-900 tabular-nums mt-1">
                {formatNumber(ncrData?.summary.openCount ?? 0)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                کل گزارش‌ها: {formatNumber(ncrData?.summary.totalNcrs ?? 0)}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">موارد بحرانی باز</div>
              <div
                className={`text-xl font-bold tabular-nums mt-1 ${
                  (ncrData?.summary.criticalOpenCount ?? 0) > 0 ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                {formatNumber(ncrData?.summary.criticalOpenCount ?? 0)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">نیازمند تصمیم کمیته MRB</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">قطعات فعلی در قرنطینه (۳۲۲)</div>
              <div className="text-xl font-bold text-amber-700 tabular-nums mt-1">
                {formatNumber(ncrData?.summary.totalQuarantinedQty ?? 0)}{' '}
                <span className="text-xs font-normal text-slate-500">عدد</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">مسدود تا زمان تعیین تکلیف</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">آزادسازی سالم / اسقاط قطعی</div>
              <div className="text-xl font-bold text-slate-900 tabular-nums mt-1">
                {formatNumber(ncrData?.summary.totalReleasedQty ?? 0)} /{' '}
                <span className="text-red-700">{formatNumber(ncrData?.summary.totalScrappedQty ?? 0)}</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">ثبت‌شده با سند ۳۲۱ و ۵۵۱</div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="جستجو بر اساس شماره NCR، قطعه، نوع عیب، MO..."
                  className="w-full pr-8 pl-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md border border-slate-200 text-xs">
                {(
                  [
                    ['ALL', 'همه'],
                    ['OPEN', 'باز'],
                    ['IN_REWORK', 'دوباره‌کاری'],
                    ['CLOSED', 'تعیین‌تکلیف‌شده'],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setStatusFilter(val)}
                    className={`px-2.5 py-1 rounded whitespace-nowrap ${
                      statusFilter === val
                        ? 'bg-white text-slate-900 font-semibold shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportNcrsCsv}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                خروجی اکسل
              </button>
              <button
                type="button"
                onClick={() => setShowCreateNcrModal(true)}
                className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-red-700 text-white rounded-md hover:bg-red-800 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                ثبت عدم انطباق و قرنطینه (۳۲۲)
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="px-3 py-2.5 font-semibold">شماره NCR و شدت</th>
                    <th className="px-3 py-2.5 font-semibold">قطعه و مرجع</th>
                    <th className="px-3 py-2.5 font-semibold">شرح عدم انطباق</th>
                    <th className="px-3 py-2.5 font-semibold text-left">کل قرنطینه</th>
                    <th className="px-3 py-2.5 font-semibold text-left">مانده قرنطینه</th>
                    <th className="px-3 py-2.5 font-semibold">نتیجه تعیین تکلیف</th>
                    <th className="px-3 py-2.5 font-semibold">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredNcrs.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                        هیچ گزارش عدم انطباق (NCR) ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    filteredNcrs.map(ncr => {
                      const sev = getNcrSeverityFa(ncr.severity);
                      const partTitle = formatPartLabel(ncr.partId, ncr.partCode, ncr.partName);
                      const isExpanded = expandedRowId === ncr.id;
                      return (
                        <React.Fragment key={ncr.id}>
                          <tr className="hover:bg-slate-50/70">
                            <td className="px-3 py-2.5 align-top">
                              <button
                                type="button"
                                onClick={() => setExpandedRowId(isExpanded ? null : ncr.id)}
                                className="flex items-center gap-1 font-mono font-bold text-slate-900 hover:text-blue-700"
                              >
                                {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                                {ncr.ncrNumber}
                              </button>
                              <div className="text-[11px] mt-0.5">
                                <span className={sev.colorClass}>{sev.label}</span>
                                <span className="text-slate-400"> · </span>
                                <span className="text-slate-500 tabular-nums">{formatToJalali(ncr.reportedAt)}</span>
                              </div>
                            </td>
                            <td className="px-3 py-2.5 align-top max-w-[240px]">
                              <div className="font-semibold text-slate-900 truncate" title={partTitle}>
                                {partTitle}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono mt-0.5">
                                {ncr.partCode}
                                {ncr.moNumber ? ` · ${ncr.moNumber}` : ''}
                                {ncr.subcontractNumber ? ` · ${ncr.subcontractNumber}` : ''}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 align-top">
                              <div className="text-slate-900 font-medium">{ncr.defectLabelFa}</div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {ncr.quarantineLocation}
                                {ncr.quarantineInventoryDocNumber ? ` · ${ncr.quarantineInventoryDocNumber}` : ''}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 align-top text-left font-bold tabular-nums">
                              {formatNumber(ncr.quarantinedQty)}
                            </td>
                            <td className="px-3 py-2.5 align-top text-left font-bold tabular-nums text-red-700">
                              {formatNumber(ncr.remainingQuarantineQty)}
                            </td>
                            <td className="px-3 py-2.5 align-top text-[11px] text-slate-600 tabular-nums">
                              <div>
                                آزادسازی: <span className="text-emerald-700 font-semibold">{formatNumber(ncr.releasedGoodQty)}</span> ·
                                اسقاط: <span className="text-red-700 font-semibold">{formatNumber(ncr.scrappedQty)}</span>
                              </div>
                              <div>
                                دوباره‌کاری: {formatNumber(ncr.reworkedQty)} · مرجوعی: {formatNumber(ncr.returnedVendorQty)}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 align-top">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                {ncr.remainingQuarantineQty > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setDispositionTarget(ncr);
                                      setDispositionForm({
                                        action: 'RELEASE_TO_STOCK',
                                        quantity: String(ncr.remainingQuarantineQty),
                                        decidedBy: '',
                                        rootCause: ncr.rootCause || '',
                                        correctiveAction: ncr.correctiveAction || '',
                                        notes: '',
                                      });
                                    }}
                                    className="px-2.5 py-1 text-[11px] font-semibold bg-slate-900 text-white rounded hover:bg-slate-800 whitespace-nowrap"
                                  >
                                    تعیین تکلیف
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPrintQrTag({
                                      kind: 'NCR_QUARANTINE',
                                      code: ncr.ncrNumber,
                                      qrPayload: `KPIMS:NCR:${ncr.ncrNumber}`,
                                      titleFa: partTitle,
                                      subtitleFa: ncr.defectLabelFa,
                                      primaryMetricLabel: 'تعداد در قرنطینه',
                                      primaryMetricValue: `${formatNumber(ncr.remainingQuarantineQty)} از ${formatNumber(ncr.quarantinedQty)} عدد`,
                                      secondaryMetricLabel: 'شدت عدم انطباق',
                                      secondaryMetricValue: sev.label,
                                      locationLabel: 'محل نگهداری قرنطینه',
                                      locationValue: ncr.quarantineLocation,
                                      dateValue: ncr.reportedAt,
                                      referenceLabel: 'کد قطعه / سند ۳۲۲',
                                      referenceValue: `${ncr.partCode} / ${ncr.quarantineInventoryDocNumber || '—'}`,
                                      alertNote: 'استفاده از این محموله بدون تایید کتبی کنترل کیفیت اکیداً ممنوع است.',
                                      extraNotes: ncr.rootCause || ncr.notes,
                                    })
                                  }
                                  className="flex items-center gap-1 px-2 py-1 text-[11px] border border-red-300 bg-white rounded text-red-800 hover:bg-red-50 whitespace-nowrap"
                                >
                                  <QrCode className="w-3 h-3" />
                                  کارت قرمز QR
                                </button>
                              </div>
                            </td>
                          </tr>
                          {isExpanded && (
                            <tr className="bg-slate-50/80">
                              <td colSpan={7} className="px-4 py-3 text-xs space-y-1.5">
                                <div className="font-bold text-slate-700">
                                  تاریخچه تصمیمات کمیته کیفیت ({toPersianDigits(ncr.dispositions.length)} اقدام)
                                </div>
                                {ncr.rootCause && (
                                  <div className="text-slate-600">
                                    <span className="font-semibold">علت ریشه‌ای: </span>
                                    {ncr.rootCause}
                                  </div>
                                )}
                                {ncr.correctiveAction && (
                                  <div className="text-slate-600">
                                    <span className="font-semibold">اقدام اصلاحی: </span>
                                    {ncr.correctiveAction}
                                  </div>
                                )}
                                {ncr.dispositions.map(d => (
                                  <div
                                    key={d.id}
                                    className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded px-3 py-1.5"
                                  >
                                    <span className="font-semibold text-slate-900">{d.actionLabelFa}</span>
                                    <span className="tabular-nums font-bold">{formatNumber(d.quantity)} عدد</span>
                                    <span className="text-slate-500">{d.decidedBy}</span>
                                    <span className="text-slate-500 tabular-nums">{formatToJalali(d.decidedAt)}</span>
                                    <span className="font-mono text-slate-500">{d.inventoryDocNumber || '—'}</span>
                                  </div>
                                ))}
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
       * TAB 3: USABLE COIL OFFCUTS & STRIP REMNANTS
       * ==================================================================== */}
      {activeTab === 'OFFCUTS' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">اقلام نوار و سرکلاف آماده مصرف</div>
              <div className="text-xl font-bold text-emerald-700 tabular-nums mt-1">
                {formatNumber(offcutData?.summary.availableCount ?? 0)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                کل ثبت‌شده: {formatNumber(offcutData?.summary.totalItems ?? 0)} قلم
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">مجموع وزن قابل مصرف</div>
              <div className="text-xl font-bold text-slate-900 tabular-nums mt-1">
                {formatNumber(offcutData?.summary.availableWeightKg ?? 0)}{' '}
                <span className="text-xs font-normal text-slate-500">کیلوگرم</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">قابل جایگزینی پیش از باز کردن کلاف نو</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">وزن صرفه‌جویی و مصرف‌شده در تولید</div>
              <div className="text-xl font-bold text-blue-700 tabular-nums mt-1">
                {formatNumber(offcutData?.summary.consumedWeightKg ?? 0)}{' '}
                <span className="text-xs font-normal text-slate-500">کیلوگرم</span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">مصرف‌شده با حواله ۲۶۱</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-xs text-slate-500">تطبیق هوشمند با قطعات خط</div>
              <div className="text-sm font-bold text-slate-900 mt-1.5">فعال بر اساس ضخامت و گرید</div>
              <div className="text-[11px] text-slate-500 mt-0.5">پیشنهاد خودکار قطعات سازگار</div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-2.5" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="جستجو بر اساس کد نوار، جنس ورق، ضخامت، کلاف مبدأ..."
                  className="w-full pr-8 pl-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-blue-500"
                />
              </div>
              <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md border border-slate-200 text-xs">
                {(
                  [
                    ['ALL', 'همه'],
                    ['AVAILABLE', 'آماده مصرف'],
                    ['RESERVED', 'رزروشده'],
                    ['CONSUMED', 'مصرف‌شده'],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setStatusFilter(val)}
                    className={`px-2.5 py-1 rounded whitespace-nowrap ${
                      statusFilter === val
                        ? 'bg-white text-slate-900 font-semibold shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportOffcutsCsv}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                خروجی اکسل
              </button>
              <button
                type="button"
                onClick={() => setShowCreateOffcutModal(true)}
                className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-emerald-700 text-white rounded-md hover:bg-emerald-800 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                ثبت نوار مازاد / سرکلاف (۱۰۱)
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-right border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="px-3 py-2.5 font-semibold">کد و کلاف مبدأ</th>
                    <th className="px-3 py-2.5 font-semibold">مشخصات ورق (ضخامت × عرض × طول)</th>
                    <th className="px-3 py-2.5 font-semibold text-left">وزن باقیمانده</th>
                    <th className="px-3 py-2.5 font-semibold">قطعات سازگار پیشنهادی</th>
                    <th className="px-3 py-2.5 font-semibold">قفسه و وضعیت</th>
                    <th className="px-3 py-2.5 font-semibold">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredOffcuts.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-10 text-center text-slate-500">
                        هیچ نوار مازاد یا سرکلاف قابل مصرفی ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    filteredOffcuts.map(item => {
                      const st = getOffcutStatusFa(item.status);
                      return (
                        <tr key={item.id} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2.5 align-top">
                            <div className="font-mono font-bold text-slate-900">{item.offcutCode}</div>
                            <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                              {item.sourceCoilSerial ? `کلاف: ${item.sourceCoilSerial}` : 'بدون سریال کلاف'}
                              {item.inventoryDocNumber ? ` · ${item.inventoryDocNumber}` : ''}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <div className="font-bold text-slate-900 tabular-nums">
                              {item.materialGrade} · {toPersianDigits(item.thicknessMm)}mm ×{' '}
                              {toPersianDigits(item.widthMm)} × {toPersianDigits(item.lengthMm)}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                              تعداد: {formatNumber(item.pieceCount)} برگ/نوار · تاریخ: {formatToJalali(item.createdAt)}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 align-top text-left font-bold tabular-nums text-slate-900">
                            {formatNumber(item.remainingWeightKg)} kg
                            <div className="text-[10.5px] font-normal text-slate-500">
                              از {formatNumber(item.weightKg)} kg
                            </div>
                          </td>
                          <td className="px-3 py-2.5 align-top max-w-[260px]">
                            {item.compatibleParts && item.compatibleParts.length > 0 ? (
                              <div className="text-[11px] text-slate-700 leading-5">
                                {item.compatibleParts
                                  .map(p => formatPartLabel(p.id, p.code, p.name))
                                  .join(' · ')}
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-400">تطابق خودکار یافت نشد</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <div className={`text-xs ${st.colorClass}`}>{st.label}</div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {item.storageLocation}
                              {item.reservedForMoNumber ? ` · رزرو: ${item.reservedForMoNumber}` : ''}
                              {item.consumedByMoNumber ? ` · مصرف: ${item.consumedByMoNumber}` : ''}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 align-top">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {(item.status === 'AVAILABLE' || item.status === 'RESERVED') && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOffcutActionTarget({ item, action: 'CONSUME' });
                                      setOffcutActionForm({
                                        moNumber: item.reservedForMoNumber || '',
                                        partName: item.compatibleParts?.[0]?.name || '',
                                        consumeWeightKg: String(item.remainingWeightKg),
                                        notes: '',
                                      });
                                    }}
                                    className="px-2.5 py-1 text-[11px] font-semibold bg-blue-600 text-white rounded hover:bg-blue-700 whitespace-nowrap"
                                  >
                                    مصرف در MO (۲۶۱)
                                  </button>
                                  {item.status === 'AVAILABLE' && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOffcutActionTarget({ item, action: 'RESERVE' });
                                        setOffcutActionForm({
                                          moNumber: '',
                                          partName: '',
                                          consumeWeightKg: '',
                                          notes: '',
                                        });
                                      }}
                                      className="px-2 py-1 text-[11px] border border-slate-300 bg-white rounded text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                                    >
                                      رزرو
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setOffcutActionTarget({ item, action: 'SCRAP' });
                                      setOffcutActionForm({
                                        moNumber: '',
                                        partName: '',
                                        consumeWeightKg: '',
                                        notes: '',
                                      });
                                    }}
                                    className="px-2 py-1 text-[11px] border border-red-200 bg-white rounded text-red-700 hover:bg-red-50 whitespace-nowrap"
                                  >
                                    اسقاط
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  setPrintQrTag({
                                    kind: 'OFFCUT_REMNANT',
                                    code: item.offcutCode,
                                    qrPayload: `KPIMS:OFFCUT:${item.offcutCode}`,
                                    titleFa: `ورق ${item.materialGrade} — ضخامت ${toPersianDigits(item.thicknessMm)} میلی‌متر`,
                                    subtitleFa: `ابعاد: عرض ${toPersianDigits(item.widthMm)} × طول ${toPersianDigits(item.lengthMm)} میلی‌متر (${formatNumber(item.pieceCount)} عدد)`,
                                    primaryMetricLabel: 'وزن قابل مصرف',
                                    primaryMetricValue: `${formatNumber(item.remainingWeightKg)} کیلوگرم`,
                                    secondaryMetricLabel: 'کلاف مبدأ',
                                    secondaryMetricValue: item.sourceCoilSerial || '—',
                                    locationLabel: 'محل نگهداری (قفسه)',
                                    locationValue: item.storageLocation,
                                    dateValue: item.createdAt,
                                    referenceLabel: 'سند رسید انبار',
                                    referenceValue: item.inventoryDocNumber || item.offcutCode,
                                    extraNotes: item.notes,
                                  })
                                }
                                className="flex items-center gap-1 px-2 py-1 text-[11px] border border-slate-300 bg-white rounded text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              >
                                <QrCode className="w-3 h-3" />
                                برچسب QR
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
       * TAB 4: EXECUTIVE MORNING BRIEF & SHIFT HANDOVER LOGBOOK
       * ==================================================================== */}
      {activeTab === 'MORNING_BRIEF' && (
        <div className="space-y-4">
          {/* Action bar */}
          <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-bold text-slate-900">
                تابلو زنده جلسه صبحگاهی مدیریت تولید — {formatToJalali(briefData?.generatedAt || new Date().toISOString())}
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                تجمیع خودکار تاخیرهای برون‌سپاری، NCR بحرانی، سرویس دوره‌ای قالب‌ها، دستورهای تولید عقب‌افتاده و تحویل شیفت
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowBriefPrintModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-md text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                چاپ گزارش جلسه (A4)
              </button>
              <button
                type="button"
                onClick={() => setShowHandoverModal(true)}
                className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-blue-600 text-white rounded-md hover:bg-blue-700 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                ثبت گزارش تحویل شیفت جدید
              </button>
            </div>
          </div>

          {/* 6-Metric Executive KPI Strip */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-[11px] text-slate-500">MO فعال / عقب‌افتاده</div>
              <div className="text-lg font-bold text-slate-900 tabular-nums mt-1">
                {formatNumber(briefData?.kpis.activeMosCount ?? 0)} /{' '}
                <span className={(briefData?.kpis.overdueMosCount ?? 0) > 0 ? 'text-red-700' : 'text-emerald-700'}>
                  {formatNumber(briefData?.kpis.overdueMosCount ?? 0)}
                </span>
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-[11px] text-slate-500">مانده نزد پیمانکاران</div>
              <div className="text-lg font-bold text-blue-700 tabular-nums mt-1">
                {formatNumber(briefData?.kpis.pendingAtSubcontractorsQty ?? 0)}{' '}
                <span className="text-[11px] font-normal text-slate-500">عدد</span>
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-[11px] text-slate-500">NCR باز / قرنطینه</div>
              <div className="text-lg font-bold text-red-700 tabular-nums mt-1">
                {formatNumber(briefData?.kpis.openNcrsCount ?? 0)}{' '}
                <span className="text-xs font-normal text-slate-500">
                  ({formatNumber(briefData?.kpis.quarantinedPiecesCount ?? 0)} عدد)
                </span>
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-[11px] text-slate-500">قالب نیازمند PM</div>
              <div className="text-lg font-bold text-amber-700 tabular-nums mt-1">
                {formatNumber(briefData?.kpis.overdueDiePmCount ?? 0)} بحرانی
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-[11px] text-slate-500">نوار مازاد آماده مصرف</div>
              <div className="text-lg font-bold text-emerald-700 tabular-nums mt-1">
                {formatNumber(briefData?.kpis.availableOffcutWeightKg ?? 0)} kg
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-3">
              <div className="text-[11px] text-slate-500">توقفات ثبت‌شده اخیر</div>
              <div className="text-lg font-bold text-slate-900 tabular-nums mt-1">
                {formatNumber(briefData?.kpis.recentDowntimeMinutes ?? 0)}{' '}
                <span className="text-[11px] font-normal text-slate-500">دقیقه</span>
              </div>
            </div>
          </div>

          {/* 2-Column Split: Prioritized Alerts & Shift Handover Logbook */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            {/* Live Prioritized Alerts Feed */}
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-xs font-bold text-slate-900">
                  صف هشدارهای عملیاتی و موارد نیازمند تصمیم فوری
                </h3>
                <span className="text-[11px] text-slate-500 tabular-nums">
                  {formatNumber(briefData?.alerts.length ?? 0)} مورد
                </span>
              </div>
              <div className="divide-y divide-slate-200">
                {!briefData || briefData.alerts.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    هیچ هشدار بحرانی یا تاخیر فعالی در خطوط و پیمانکاری وجود ندارد.
                  </div>
                ) : (
                  briefData.alerts.map(alert => (
                    <div key={alert.id} className="px-4 py-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 text-xs">
                          <AlertTriangle
                            className={`w-3.5 h-3.5 shrink-0 ${
                              alert.severity === 'CRITICAL'
                                ? 'text-red-600'
                                : alert.severity === 'WARNING'
                                ? 'text-amber-600'
                                : 'text-emerald-600'
                            }`}
                          />
                          <span className="font-bold text-slate-900">{alert.title}</span>
                        </div>
                        <div className="text-[11px] text-slate-600 mt-1">{alert.detail}</div>
                      </div>
                      {(alert.category === 'SUBCONTRACT' ||
                        alert.category === 'NCR_QUALITY' ||
                        alert.category === 'OFFCUT') && (
                        <button
                          type="button"
                          onClick={() =>
                            setActiveTab(
                              alert.category === 'SUBCONTRACT'
                                ? 'SUBCONTRACT'
                                : alert.category === 'NCR_QUALITY'
                                ? 'NCR'
                                : 'OFFCUTS',
                            )
                          }
                          className="shrink-0 text-[11px] font-semibold text-blue-700 hover:underline whitespace-nowrap"
                        >
                          مشاهده بخش
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Shift Handover Logbook */}
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-xs font-bold text-slate-900">دفترچه رسمی تحویل شیفت سرپرستان</h3>
                <span className="text-[11px] text-slate-500 tabular-nums">
                  {formatNumber(briefData?.handovers.length ?? 0)} گزارش
                </span>
              </div>
              <div className="divide-y divide-slate-200">
                {!briefData || briefData.handovers.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    هنوز گزارش تحویل شیفتی ثبت نشده است.
                  </div>
                ) : (
                  briefData.handovers.map(h => (
                    <div key={h.id} className="px-4 py-3 space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-bold text-slate-900">
                          {h.fromShift} ← {h.toShift}
                          <span className="font-normal text-slate-500"> · سرپرست: {h.outgoingSupervisor}</span>
                        </div>
                        <div className="text-[11px] text-slate-500 tabular-nums">
                          {formatToJalali(h.handoverDate)} ·{' '}
                          <span
                            className={
                              h.priorityLevel === 'CRITICAL'
                                ? 'text-red-700 font-bold'
                                : h.priorityLevel === 'HIGH'
                                ? 'text-amber-700 font-semibold'
                                : 'text-slate-600'
                            }
                          >
                            {h.priorityLevel === 'CRITICAL'
                              ? 'اولویت بحرانی'
                              : h.priorityLevel === 'HIGH'
                              ? 'اولویت بالا'
                              : 'عادی'}
                          </span>
                        </div>
                      </div>
                      <div className="text-slate-800 leading-5">{h.generalNotes}</div>
                      {(h.urgentMos || h.machineAndDieNotes || h.qualityAndSubcontractNotes) && (
                        <div className="text-[11px] text-slate-600 space-y-0.5 pt-0.5">
                          {h.urgentMos && <div>دستورهای تولید فوری: {h.urgentMos}</div>}
                          {h.machineAndDieNotes && <div>وضعیت دستگاه و قالب: {h.machineAndDieNotes}</div>}
                          {h.qualityAndSubcontractNotes && (
                            <div>نکات کیفیت و پیمانکار: {h.qualityAndSubcontractNotes}</div>
                          )}
                        </div>
                      )}
                      <div className="pt-1 flex items-center justify-between gap-2">
                        {h.incomingSupervisor ? (
                          <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            تایید تحویل توسط {h.incomingSupervisor} ({formatToJalali(h.acknowledgedAt || h.handoverDate)})
                          </div>
                        ) : ackTargetId === h.id ? (
                          <div className="flex items-center gap-1.5 w-full">
                            <input
                              type="text"
                              value={ackSupervisorName}
                              onChange={e => setAckSupervisorName(e.target.value)}
                              placeholder="نام سرپرست تحویل‌گیرنده..."
                              className="flex-1 px-2 py-1 text-xs border border-slate-300 rounded"
                            />
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => handleAcknowledgeHandover(h.id)}
                              className="px-2.5 py-1 text-xs font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-700 whitespace-nowrap"
                            >
                              ثبت تایید
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setAckTargetId(null);
                                setAckSupervisorName('');
                              }}
                              className="px-2 py-1 text-xs border border-slate-300 rounded text-slate-600"
                            >
                              انصراف
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setAckTargetId(h.id);
                              setAckSupervisorName('');
                            }}
                            className="text-[11px] font-semibold text-blue-700 hover:underline"
                          >
                            تایید تحویل توسط سرپرست شیفت بعدی
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
       * OPERATIONAL MODALS
       * ==================================================================== */}

      {/* 1. Create Subcontract Order Modal */}
      {showCreateSubModal && (
        <div className="fixed inset-0 z-[1100] bg-slate-900/50 flex items-center justify-center p-4" dir="rtl">
          <form
            onSubmit={handleCreateSubcontract}
            className="bg-white border border-slate-200 rounded-lg w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                صدور حواله ارسال به پیمانکار (ثبت خودکار خروج انبار کد ۳۱۱)
              </h3>
              <button type="button" onClick={() => setShowCreateSubModal(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">نام پیمانکار *</label>
                <input
                  required
                  type="text"
                  value={subForm.vendorName}
                  onChange={e => setSubForm(f => ({ ...f, vendorName: e.target.value }))}
                  placeholder="مثلاً: آبکاری صنعتی سپاهان"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">نوع فرآیند پیمانکاری *</label>
                <select
                  value={subForm.processType}
                  onChange={e => setSubForm(f => ({ ...f, processType: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  {Object.entries(processLabels).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">جستجو و انتخاب قطعه *</label>
                <input
                  type="text"
                  value={subForm.partSearch}
                  onChange={e => setSubForm(f => ({ ...f, partSearch: e.target.value }))}
                  placeholder="جستجو با کد، نام رسمی یا اسم مستعار کف کارخانه..."
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded mb-1.5"
                />
                <select
                  required
                  value={subForm.partId}
                  onChange={e => setSubForm(f => ({ ...f, partId: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  <option value="">-- انتخاب قطعه --</option>
                  {filterParts(subForm.partSearch).map(p => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {formatPartLabel(p.id, p.code, p.name)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">تعداد ارسالی (عدد) *</label>
                <input
                  required
                  type="number"
                  min={1}
                  value={subForm.sentQty}
                  onChange={e => setSubForm(f => ({ ...f, sentQty: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">موعد برگشت توافقی *</label>
                <input
                  required
                  type="date"
                  value={subForm.expectedReturnDate}
                  onChange={e => setSubForm(f => ({ ...f, expectedReturnDate: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">تعداد پالت / بسته</label>
                <input
                  type="number"
                  min={1}
                  value={subForm.palletCount}
                  onChange={e => setSubForm(f => ({ ...f, palletCount: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">وزن تقریبی (کیلوگرم)</label>
                <input
                  type="number"
                  step="0.1"
                  value={subForm.sentWeightKg}
                  onChange={e => setSubForm(f => ({ ...f, sentWeightKg: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">شماره دستور تولید (MO)</label>
                <input
                  type="text"
                  value={subForm.moNumber}
                  onChange={e => setSubForm(f => ({ ...f, moNumber: e.target.value }))}
                  placeholder="اختیاری (مثلاً MO-1405-001)"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">تلفن پیمانکار</label>
                <input
                  type="text"
                  value={subForm.vendorPhone}
                  onChange={e => setSubForm(f => ({ ...f, vendorPhone: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">نام راننده / تحویل‌گیرنده</label>
                <input
                  type="text"
                  value={subForm.driverName}
                  onChange={e => setSubForm(f => ({ ...f, driverName: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">پلاک خودرو</label>
                <input
                  type="text"
                  value={subForm.vehiclePlate}
                  onChange={e => setSubForm(f => ({ ...f, vehiclePlate: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">توضیحات فنی برای پیمانکار</label>
                <input
                  type="text"
                  value={subForm.notes}
                  onChange={e => setSubForm(f => ({ ...f, notes: e.target.value }))}
                  placeholder="مثلاً: ضخامت پوشش روی حداقل ۸ میکرون، بدون شره رنگ روی سوراخ‌ها"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowCreateSubModal(false)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 text-xs font-semibold bg-blue-600 text-white rounded hover:bg-blue-700"
              >
                {submitting ? 'در حال ثبت...' : 'صدور حواله و ثبت سند انبار (۳۱۱)'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 2. Record Subcontract Return & Discrepancy Modal */}
      {returnTarget && (
        <div className="fixed inset-0 z-[1100] bg-slate-900/50 flex items-center justify-center p-4" dir="rtl">
          <form
            onSubmit={handleRecordReturn}
            className="bg-white border border-slate-200 rounded-lg w-full max-w-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  ثبت برگشت از پیمانکار و تطبیق مغایرت ({returnTarget.dispatchNumber})
                </h3>
                <div className="text-xs text-slate-500 mt-0.5">
                  {returnTarget.vendorName} · مانده فعلی نزد پیمانکار:{' '}
                  <span className="font-bold text-blue-700 tabular-nums">{formatNumber(returnTarget.pendingQty)} عدد</span>
                </div>
              </div>
              <button type="button" onClick={() => setReturnTarget(null)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-emerald-800 mb-1">تعداد سالم برگشتی (سند ۳۱۱)</label>
                <input
                  type="number"
                  min={0}
                  value={returnForm.receivedGoodQty}
                  onChange={e => setReturnForm(f => ({ ...f, receivedGoodQty: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-emerald-300 rounded tabular-nums font-bold"
                />
              </div>
              <div>
                <label className="block font-semibold text-red-800 mb-1">ضایعات تقصیر پیمانکار (سند ۵۵۱)</label>
                <input
                  type="number"
                  min={0}
                  value={returnForm.vendorScrapQty}
                  onChange={e => setReturnForm(f => ({ ...f, vendorScrapQty: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-red-300 rounded tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold text-amber-800 mb-1">نیازمند دوباره‌کاری</label>
                <input
                  type="number"
                  min={0}
                  value={returnForm.reworkQty}
                  onChange={e => setReturnForm(f => ({ ...f, reworkQty: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold text-red-800 mb-1">کسری / مفقودی</label>
                <input
                  type="number"
                  min={0}
                  value={returnForm.missingQty}
                  onChange={e => setReturnForm(f => ({ ...f, missingQty: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">نام تحویل‌گیرنده (انبار / QC)</label>
                <input
                  type="text"
                  value={returnForm.receivedBy}
                  onChange={e => setReturnForm(f => ({ ...f, receivedBy: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">شماره بارنامه / راننده</label>
                <input
                  type="text"
                  value={returnForm.driverOrWaybill}
                  onChange={e => setReturnForm(f => ({ ...f, driverOrWaybill: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div className="col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">توضیحات کنترل کیفیت و مغایرت</label>
                <input
                  type="text"
                  value={returnForm.notes}
                  onChange={e => setReturnForm(f => ({ ...f, notes: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setReturnTarget(null)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 text-xs font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-700"
              >
                {submitting ? 'در حال ثبت...' : 'تایید برگشت و ثبت اسناد کاردکس'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 3. Create NCR Modal */}
      {showCreateNcrModal && (
        <div className="fixed inset-0 z-[1100] bg-slate-900/50 flex items-center justify-center p-4" dir="rtl">
          <form
            onSubmit={handleCreateNcr}
            className="bg-white border border-slate-200 rounded-lg w-full max-w-2xl max-h-[90vh] overflow-y-auto p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                ثبت عدم انطباق کیفی (NCR) و انتقال به قرنطینه (سند ۳۲۲)
              </h3>
              <button type="button" onClick={() => setShowCreateNcrModal(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">منشأ عدم انطباق</label>
                <select
                  value={ncrForm.sourceType}
                  onChange={e => setNcrForm(f => ({ ...f, sourceType: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  <option value="PRODUCTION_LINE">خط تولید / پرسکاری</option>
                  <option value="SUBCONTRACTOR">محموله برگشتی از پیمانکار</option>
                  <option value="INCOMING_COIL">ورودی مواد اولیه / کلاف ورق</option>
                  <option value="FINAL_QC">بازرسی نهایی پیش از ارسال</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">شدت عدم انطباق</label>
                <select
                  value={ncrForm.severity}
                  onChange={e => setNcrForm(f => ({ ...f, severity: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  <option value="CRITICAL">بحرانی (توقف فوری / ریسک مشتری)</option>
                  <option value="MAJOR">عمده (نیازمند جداسازی و دوباره‌کاری)</option>
                  <option value="MINOR">جزئی</option>
                </select>
              </div>

              <div className="md:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">جستجو و انتخاب قطعه *</label>
                <input
                  type="text"
                  value={ncrForm.partSearch}
                  onChange={e => setNcrForm(f => ({ ...f, partSearch: e.target.value }))}
                  placeholder="جستجو با کد، نام رسمی یا اسم مستعار..."
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded mb-1.5"
                />
                <select
                  required
                  value={ncrForm.partId}
                  onChange={e => setNcrForm(f => ({ ...f, partId: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  <option value="">-- انتخاب قطعه --</option>
                  {filterParts(ncrForm.partSearch).map(p => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {formatPartLabel(p.id, p.code, p.name)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">دسته‌بندی عیب کیفی *</label>
                <select
                  value={ncrForm.defectCode}
                  onChange={e => setNcrForm(f => ({ ...f, defectCode: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  {defectCategories.map(d => (
                    <option key={d.code} value={d.code}>
                      {d.labelFa}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">تعداد قرنطینه (عدد) *</label>
                <input
                  required
                  type="number"
                  min={1}
                  value={ncrForm.quarantinedQty}
                  onChange={e => setNcrForm(f => ({ ...f, quarantinedQty: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">شماره MO یا حواله پیمانکار</label>
                <input
                  type="text"
                  value={ncrForm.moNumber}
                  onChange={e => setNcrForm(f => ({ ...f, moNumber: e.target.value }))}
                  placeholder="اختیاری"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">محل نگهداری قرنطینه</label>
                <input
                  type="text"
                  value={ncrForm.quarantineLocation}
                  onChange={e => setNcrForm(f => ({ ...f, quarantineLocation: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">گزارش‌دهنده (بازرس QC)</label>
                <input
                  type="text"
                  value={ncrForm.reportedBy}
                  onChange={e => setNcrForm(f => ({ ...f, reportedBy: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">علت اولیه مشاهده‌شده</label>
                <input
                  type="text"
                  value={ncrForm.rootCause}
                  onChange={e => setNcrForm(f => ({ ...f, rootCause: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowCreateNcrModal(false)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 text-xs font-semibold bg-red-700 text-white rounded hover:bg-red-800"
              >
                {submitting ? 'در حال ثبت...' : 'ثبت NCR و انتقال به قرنطینه (۳۲۲)'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 4. NCR Disposition Modal */}
      {dispositionTarget && (
        <div className="fixed inset-0 z-[1100] bg-slate-900/50 flex items-center justify-center p-4" dir="rtl">
          <form
            onSubmit={handleApplyDisposition}
            className="bg-white border border-slate-200 rounded-lg w-full max-w-lg p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  تعیین تکلیف عدم انطباق ({dispositionTarget.ncrNumber})
                </h3>
                <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  مانده در قرنطینه: {formatNumber(dispositionTarget.remainingQuarantineQty)} عدد
                </div>
              </div>
              <button type="button" onClick={() => setDispositionTarget(null)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">تصمیم کمیته کیفیت (MRB)</label>
                <select
                  value={dispositionForm.action}
                  onChange={e => setDispositionForm(f => ({ ...f, action: e.target.value as any }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  <option value="RELEASE_TO_STOCK">آزادسازی به انبار سالم (ثبت سند ۳۲۱)</option>
                  <option value="REWORK">ارسال به دوباره‌کاری (Rework)</option>
                  <option value="SCRAP">اسقاط قطعی و ضایعات (ثبت سند ۵۵۱)</option>
                  <option value="RETURN_TO_VENDOR">مرجوع به پیمانکار / تامین‌کننده (ثبت سند ۱۲۲)</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">تعداد *</label>
                  <input
                    required
                    type="number"
                    min={1}
                    max={dispositionTarget.remainingQuarantineQty}
                    value={dispositionForm.quantity}
                    onChange={e => setDispositionForm(f => ({ ...f, quantity: e.target.value }))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">تاییدکننده (مسئول QC)</label>
                  <input
                    type="text"
                    value={dispositionForm.decidedBy}
                    onChange={e => setDispositionForm(f => ({ ...f, decidedBy: e.target.value }))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">علت ریشه‌ای</label>
                <input
                  type="text"
                  value={dispositionForm.rootCause}
                  onChange={e => setDispositionForm(f => ({ ...f, rootCause: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">اقدام اصلاحی و پیشگیرانه</label>
                <input
                  type="text"
                  value={dispositionForm.correctiveAction}
                  onChange={e => setDispositionForm(f => ({ ...f, correctiveAction: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setDispositionTarget(null)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded hover:bg-slate-800"
              >
                {submitting ? 'در حال ثبت...' : 'ثبت تصمیم و سند انبار'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 5. Create Offcut Modal */}
      {showCreateOffcutModal && (
        <div className="fixed inset-0 z-[1100] bg-slate-900/50 flex items-center justify-center p-4" dir="rtl">
          <form
            onSubmit={handleCreateOffcut}
            className="bg-white border border-slate-200 rounded-lg w-full max-w-xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                ثبت نوار مازاد / تکه‌ورق / سرکلاف قابل مصرف (رسید ۱۰۱)
              </h3>
              <button type="button" onClick={() => setShowCreateOffcutModal(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">جنس / گرید ورق *</label>
                <input
                  required
                  type="text"
                  value={offcutForm.materialGrade}
                  onChange={e => setOffcutForm(f => ({ ...f, materialGrade: e.target.value }))}
                  placeholder="DC01A / ST14 / SAPH440"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">ضخامت (mm) *</label>
                <input
                  required
                  type="number"
                  step="0.05"
                  value={offcutForm.thicknessMm}
                  onChange={e => setOffcutForm(f => ({ ...f, thicknessMm: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">وزن کل (kg) *</label>
                <input
                  required
                  type="number"
                  step="0.5"
                  value={offcutForm.weightKg}
                  onChange={e => setOffcutForm(f => ({ ...f, weightKg: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums font-bold"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">عرض (mm)</label>
                <input
                  type="number"
                  value={offcutForm.widthMm}
                  onChange={e => setOffcutForm(f => ({ ...f, widthMm: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">طول (mm)</label>
                <input
                  type="number"
                  value={offcutForm.lengthMm}
                  onChange={e => setOffcutForm(f => ({ ...f, lengthMm: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">تعداد برگ / نوار</label>
                <input
                  type="number"
                  min={1}
                  value={offcutForm.pieceCount}
                  onChange={e => setOffcutForm(f => ({ ...f, pieceCount: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">سریال کلاف مبدأ</label>
                <input
                  type="text"
                  value={offcutForm.sourceCoilSerial}
                  onChange={e => setOffcutForm(f => ({ ...f, sourceCoilSerial: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">قفسه / محل نگهداری</label>
                <input
                  type="text"
                  value={offcutForm.storageLocation}
                  onChange={e => setOffcutForm(f => ({ ...f, storageLocation: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowCreateOffcutModal(false)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 text-xs font-semibold bg-emerald-700 text-white rounded hover:bg-emerald-800"
              >
                {submitting ? 'در حال ثبت...' : 'ثبت نوار مازاد و صدور رسید ۱۰۱'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 6. Offcut Action Modal (Consume / Reserve / Scrap) */}
      {offcutActionTarget && (
        <div className="fixed inset-0 z-[1100] bg-slate-900/50 flex items-center justify-center p-4" dir="rtl">
          <form
            onSubmit={handleOffcutAction}
            className="bg-white border border-slate-200 rounded-lg w-full max-w-md p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                {offcutActionTarget.action === 'CONSUME'
                  ? `مصرف نوار مازاد در تولید (حواله ۲۶۱) — ${offcutActionTarget.item.offcutCode}`
                  : offcutActionTarget.action === 'RESERVE'
                  ? `رزرو نوار مازاد برای دستور ساخت — ${offcutActionTarget.item.offcutCode}`
                  : `اسقاط نوار مازاد (سند ۵۵۱) — ${offcutActionTarget.item.offcutCode}`}
              </h3>
              <button type="button" onClick={() => setOffcutActionTarget(null)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            {offcutActionTarget.action !== 'SCRAP' && (
              <div>
                <label className="block font-semibold text-slate-700 mb-1">شماره دستور تولید (MO)</label>
                <input
                  type="text"
                  value={offcutActionForm.moNumber}
                  onChange={e => setOffcutActionForm(f => ({ ...f, moNumber: e.target.value }))}
                  placeholder="مثلاً MO-1405-012"
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded font-mono"
                />
              </div>
            )}

            {offcutActionTarget.action === 'CONSUME' && (
              <>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">وزن مصرفی (کیلوگرم)</label>
                  <input
                    required
                    type="number"
                    step="0.1"
                    max={offcutActionTarget.item.remainingWeightKg}
                    value={offcutActionForm.consumeWeightKg}
                    onChange={e => setOffcutActionForm(f => ({ ...f, consumeWeightKg: e.target.value }))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">نام قطعه تولیدی</label>
                  <input
                    type="text"
                    value={offcutActionForm.partName}
                    onChange={e => setOffcutActionForm(f => ({ ...f, partName: e.target.value }))}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                  />
                </div>
              </>
            )}

            <div>
              <label className="block font-semibold text-slate-700 mb-1">توضیحات</label>
              <input
                type="text"
                value={offcutActionForm.notes}
                onChange={e => setOffcutActionForm(f => ({ ...f, notes: e.target.value }))}
                className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setOffcutActionTarget(null)}
                className="px-3 py-1.5 border border-slate-300 rounded text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submitting}
                className={`px-4 py-1.5 font-semibold text-white rounded ${
                  offcutActionTarget.action === 'SCRAP' ? 'bg-red-700 hover:bg-red-800' : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                {submitting ? 'در حال ثبت...' : 'تایید و ثبت'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 7. Create Shift Handover Modal */}
      {showHandoverModal && (
        <div className="fixed inset-0 z-[1100] bg-slate-900/50 flex items-center justify-center p-4" dir="rtl">
          <form
            onSubmit={handleCreateHandover}
            className="bg-white border border-slate-200 rounded-lg w-full max-w-xl p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-sm font-bold text-slate-900">ثبت گزارش جدید در دفترچه تحویل شیفت</h3>
              <button type="button" onClick={() => setShowHandoverModal(false)}>
                <X className="w-4 h-4 text-slate-500" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">از شیفت</label>
                <select
                  value={handoverForm.fromShift}
                  onChange={e => setHandoverForm(f => ({ ...f, fromShift: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  <option value="شیفت صبح">شیفت صبح</option>
                  <option value="شیفت عصر">شیفت عصر</option>
                  <option value="شیفت شب">شیفت شب</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">به شیفت</label>
                <select
                  value={handoverForm.toShift}
                  onChange={e => setHandoverForm(f => ({ ...f, toShift: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  <option value="شیفت صبح">شیفت صبح</option>
                  <option value="شیفت عصر">شیفت عصر</option>
                  <option value="شیفت شب">شیفت شب</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">سرپرست تحویل‌دهنده *</label>
                <input
                  required
                  type="text"
                  value={handoverForm.outgoingSupervisor}
                  onChange={e => setHandoverForm(f => ({ ...f, outgoingSupervisor: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">سطح اولویت</label>
                <select
                  value={handoverForm.priorityLevel}
                  onChange={e => setHandoverForm(f => ({ ...f, priorityLevel: e.target.value as any }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded bg-white"
                >
                  <option value="NORMAL">عادی</option>
                  <option value="HIGH">اولویت بالا</option>
                  <option value="CRITICAL">بحرانی (اقدام فوری در شروع شیفت)</option>
                </select>
              </div>
              <div className="col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">دستورهای تولید فوری / اولویت‌دار</label>
                <input
                  type="text"
                  value={handoverForm.urgentMos}
                  onChange={e => setHandoverForm(f => ({ ...f, urgentMos: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div className="col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">وضعیت پرس‌ها، دستگاه‌ها و قالب‌ها</label>
                <input
                  type="text"
                  value={handoverForm.machineAndDieNotes}
                  onChange={e => setHandoverForm(f => ({ ...f, machineAndDieNotes: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div className="col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">نکات کیفیت (NCR) و ارسال/دریافت پیمانکار</label>
                <input
                  type="text"
                  value={handoverForm.qualityAndSubcontractNotes}
                  onChange={e => setHandoverForm(f => ({ ...f, qualityAndSubcontractNotes: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
              <div className="col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">شرح کامل تحویل شیفت *</label>
                <textarea
                  required
                  rows={3}
                  value={handoverForm.generalNotes}
                  onChange={e => setHandoverForm(f => ({ ...f, generalNotes: e.target.value }))}
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setShowHandoverModal(false)}
                className="px-3 py-1.5 border border-slate-300 rounded text-slate-700"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-1.5 font-semibold bg-blue-600 text-white rounded hover:bg-blue-700"
              >
                {submitting ? 'در حال ثبت...' : 'ثبت در دفترچه شیفت'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* PRINT & QR MODALS */}
      <SubcontractDispatchPrintModal
        isOpen={Boolean(printSubOrder)}
        onClose={() => setPrintSubOrder(null)}
        order={printSubOrder}
      />

      <QrTrackingTagPrintModal
        isOpen={Boolean(printQrTag)}
        onClose={() => setPrintQrTag(null)}
        tag={printQrTag}
      />

      <MorningBriefPrintModal
        isOpen={showBriefPrintModal}
        onClose={() => setShowBriefPrintModal(false)}
        brief={briefData}
      />
    </div>
  );
};
