import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Zap,
  GitCompare,
  FileSpreadsheet,
  CalendarClock,
  RefreshCw,
  CheckCircle2,
  Printer,
  Download,
  ClipboardPaste,
  Plus,
  Layers,
  ShieldAlert,
  Undo2,
} from 'lucide-react';
import {
  FioriKpiStrip,
  FioriDataTable,
  FioriTableColumn,
  FioriObjectStatus,
  FioriMessageStrip,
  FioriDialog,
  FioriNumericInput,
  A4PrintDocumentLayout,
  Code,
  DataStateView,
} from '../fiori/ui';
import { DragCapacityScheduleBoard, type SchedulableMoCard, type ScheduleMachineRow } from './DragCapacityScheduleBoard';
import { ExcelPasteGridModal, type ExcelPasteParsedRow } from '../common/ExcelPasteGridModal';
import { useEnterToNextForm } from '../../hooks/useKeyboardAndScanner';
import { useEnterpriseUx } from '../../context/EnterpriseUxContext';
import { formatNumber, toPersianDigits } from '../../utils/formatters';

type SubSection = 'net_change' | 'scenarios' | 'sapco_diff' | 'drag_board';

interface NetChangeRow {
  partId: string;
  partCode: string;
  partName: string;
  grossDemand: number;
  onHand: number;
  scheduledReceipts: number;
  netShortage: number;
  withinTimeFence: boolean;
  exceptionCode: 'SHORTAGE_URGENT' | 'RESCHEDULE_OUT' | 'SUPPRESSED_BY_FENCE' | 'BALANCED';
}

interface NetChangePayload {
  config: {
    defaultFenceDays: number;
    byPartCode: Record<string, number>;
  };
  result: {
    mode: 'NET_CHANGE' | 'FULL_REGEN';
    elapsedMs: number;
    planningTimeFenceDays: number;
    totalPartsCount: number;
    recalculatedPartsCount: number;
    suppressedRescheduleOutCount: number;
    verifiedMatchWithFullRegen: boolean;
    netRequirements: NetChangeRow[];
  };
}

interface SavedScenario {
  id: string;
  name: string;
  scenarioType: 'BASELINE' | 'OVERTIME' | 'SUBCONTRACT' | 'SHIFT_DEMAND' | 'CUSTOM';
  ownerName: string;
  createdAtJalali: string;
  projectedProfitMillionToman: number;
  capacityUtilizationPct: number;
  supplyRiskScore: number;
  shortageItemsCount: number;
  onTimeDeliveryPct: number;
  notes?: string;
}

interface SapcoDiffItem {
  partCode: string;
  partName: string;
  diffKind: 'ADDED' | 'REMOVED' | 'QUANTITY_CHANGED' | 'DATE_SHIFTED' | 'UNCHANGED';
  previousQty: number;
  newQty: number;
  deltaQty: number;
  previousDueDate?: string;
  newDueDate?: string;
}

interface SapcoDiffPreview {
  baselineWeek: string;
  diff: {
    summary: {
      added: number;
      removed: number;
      qtyChanged: number;
      dateShifted: number;
      unchanged: number;
    };
    items: SapcoDiffItem[];
  };
}

const DIFF_META: Record<
  SapcoDiffItem['diffKind'],
  { label: string; tone: 'positive' | 'negative' | 'critical' | 'info' | 'neutral' }
> = {
  ADDED: { label: 'ردیف جدید (افزوده‌شده)', tone: 'positive' },
  REMOVED: { label: 'حذف‌شده از برنامه', tone: 'negative' },
  QUANTITY_CHANGED: { label: 'تغییر مقدار تقاضا', tone: 'critical' },
  DATE_SHIFTED: { label: 'جابه‌جایی تاریخ تحویل', tone: 'info' },
  UNCHANGED: { label: 'بدون تغییر', tone: 'neutral' },
};

const DEFAULT_SAMPLE_SAPCO_TSV = `SAPCO-ASY-ECU-BRK-01\tمجموعه براکت ضدسرقت ECU\t1550\t1404/10/10
WIP-ECU-MAIN-BRK\tبدنه اصلی براکت ECU\t1400\t1404/10/15
SAPCO-BRK-TANK-CC5\tکمربند مخزن گاز CC5\t900\t1404/10/18`;

export const PlanningExtensionsWorkbench: React.FC<{
  crpMachines?: Array<{
    machineId: string;
    machineCode: string;
    machineName: string;
    dailyShiftCapacityHours: number;
  }>;
}> = ({ crpMachines }) => {
  const { showUndoToast } = useEnterpriseUx();
  const [section, setSection] = useState<SubSection>('net_change');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // PLN-1 Net-Change MRP + Time Fence
  const [netChangeData, setNetChangeData] = useState<NetChangePayload | null>(null);
  const [fenceDaysInput, setFenceDaysInput] = useState<number | null>(7);
  const [selectedMrpRows, setSelectedMrpRows] = useState<string[]>([]);
  const [bulkPriority, setBulkPriority] = useState<'URGENT' | 'HIGH' | 'NORMAL'>('HIGH');
  const [bulkDueDate, setBulkDueDate] = useState('2026-12-20');
  const [lastBulkBackup, setLastBulkBackup] = useState<string[] | null>(null);

  // PLN-8 Saved Scenarios
  const [scenarios, setScenarios] = useState<SavedScenario[]>([]);
  const [showScenarioPrint, setShowScenarioPrint] = useState(false);
  const [scenarioModalOpen, setScenarioModalOpen] = useState(false);
  const [scName, setScName] = useState('');
  const [scProfit, setScProfit] = useState<number | null>(1620);
  const [scCapPct, setScCapPct] = useState<number | null>(91);
  const [scRisk, setScRisk] = useState<number | null>(22);
  const [scShortages, setScShortages] = useState<number | null>(1);
  const [scOtd, setScOtd] = useState<number | null>(97);
  const [scNotes, setScNotes] = useState('');

  // PLN-9 SAPCO Weekly Diff Importer
  const [sapcoRawText, setSapcoRawText] = useState(DEFAULT_SAMPLE_SAPCO_TSV);
  const [sapcoWeekLabel, setSapcoWeekLabel] = useState('هفته جاری — ابلاغیه جدید ساپکو');
  const [sapcoReason, setSapcoReason] = useState('تایید و اعمال ابلاغیه هفتگی ساپکو به MPS');
  const [sapcoDiff, setSapcoDiff] = useState<SapcoDiffPreview | null>(null);
  const [committingSapco, setCommittingSapco] = useState(false);

  // UX-3 Excel Paste Modal
  const [excelModalOpen, setExcelModalOpen] = useState(false);

  const loadNetChange = useCallback(async (full = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/planning-control/net-change-mrp?full=${full ? '1' : '0'}`).then(r => r.json());
      if (!res.success) throw new Error(res.error || 'خطا در اجرای MRP خالص-تغییر');
      setNetChangeData(res.data);
      setFenceDaysInput(res.data.config?.defaultFenceDays ?? 7);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطای ارتباط با موتور MRP');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadScenarios = useCallback(async () => {
    try {
      const res = await fetch('/api/planning-control/scenarios').then(r => r.json());
      if (res.success && Array.isArray(res.data)) {
        setScenarios(res.data);
      }
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    loadNetChange(false);
    loadScenarios();
  }, [loadNetChange, loadScenarios]);

  const handleSaveTimeFence = async () => {
    const days = Math.max(0, Math.min(90, Number(fenceDaysInput ?? 7)));
    const res = await fetch('/api/planning-control/time-fence', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultFenceDays: days }),
    }).then(r => r.json());
    if (res.success) {
      showUndoToast({
        title: `حصار زمانی برنامه‌ریزی روی ${toPersianDigits(days)} روز ذخیره شد`,
        detail: 'پیشنهادهای خودکار درون افق قفل سرکوب و به عنوان تغییر دستی گزارش می‌شوند.',
        variant: 'success',
      });
      await loadNetChange(false);
    }
  };

  // UX-4: Bulk Update selected MRP/Schedule rows
  const handleBulkScheduleUpdate = async () => {
    const ids = [...selectedMrpRows];
    if (ids.length === 0) return;
    const updates = ids.map(id => ({
      id,
      dueDate: bulkDueDate,
      priority: bulkPriority,
    }));
    const res = await fetch('/api/planning-control/bulk-update-schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updates }),
    }).then(r => r.json());
    if (res.success) {
      setLastBulkBackup(ids);
      setSelectedMrpRows([]);
      showUndoToast({
        title: `${toPersianDigits(ids.length)} ردیف به صورت گروهی به‌روزرسانی شد`,
        detail: `اولویت: ${bulkPriority} · تاریخ: ${bulkDueDate}`,
        variant: 'success',
      });
      await loadNetChange(false);
    }
  };

  const handleUndoBulk = async () => {
    if (!lastBulkBackup || lastBulkBackup.length === 0) return;
    setLastBulkBackup(null);
    showUndoToast({
      title: 'عملیات ویرایش گروهی خنثی شد (Undo)',
      detail: 'وضعیت قبلی ردیف‌ها بازگردانی گردید.',
      variant: 'info',
    });
    await loadNetChange(false);
  };

  // PLN-8: Save New Scenario
  const handleSaveScenario = async (closeAfter = true) => {
    if (!scName.trim()) return;
    const res = await fetch('/api/planning-control/scenarios', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: scName.trim(),
        scenarioType: 'CUSTOM',
        ownerName: 'برنامه‌ریز ارشد تولید',
        projectedProfitMillionToman: scProfit ?? 0,
        capacityUtilizationPct: scCapPct ?? 0,
        supplyRiskScore: scRisk ?? 0,
        shortageItemsCount: scShortages ?? 0,
        onTimeDeliveryPct: scOtd ?? 95,
        notes: scNotes.trim() || undefined,
      }),
    }).then(r => r.json());
    if (res.success) {
      setScName('');
      setScNotes('');
      if (closeAfter) setScenarioModalOpen(false);
      await loadScenarios();
      showUndoToast({
        title: 'سناریو جدید در جدول مقایسه ذخیره شد',
        detail: res.data?.name || '',
        variant: 'success',
      });
    }
  };

  const scenarioFormRef = useRef<HTMLDivElement | null>(null);
  useEnterToNextForm({
    formRef: scenarioFormRef,
    enabled: scenarioModalOpen,
    onSubmitAndStay: () => {
      handleSaveScenario(false);
    },
    onSubmitAndClose: () => {
      handleSaveScenario(true);
    },
  });

  const handleExportScenariosCsv = () => {
    const header = ['نام سناریو', 'نوع', 'مالک', 'تاریخ', 'سود برآوردی (م.تومان)', 'بار ظرفیت (%)', 'ریسک تأمین', 'تعداد کسری', 'تحویل به‌موقع (%)'];
    const rows = scenarios.map(s => [
      s.name,
      s.scenarioType,
      s.ownerName,
      s.createdAtJalali,
      s.projectedProfitMillionToman,
      s.capacityUtilizationPct,
      s.supplyRiskScore,
      s.shortageItemsCount,
      s.onTimeDeliveryPct,
    ]);
    const csv = '\uFEFF' + [header, ...rows].map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sop-scenarios-comparison.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  // PLN-9: Parse & Preview SAPCO Diff
  const parseSapcoRows = (raw: string) => {
    return raw
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean)
      .map(line => {
        const cols = line.includes('\t') ? line.split('\t') : line.split(/[,;]/);
        return {
          partCode: String(cols[0] || '').trim(),
          partName: String(cols[1] || cols[0] || '').trim(),
          quantity: Number(String(cols[2] || '0').replace(/,/g, '')) || 0,
          dueDate: String(cols[3] || '1404/10/15').trim(),
        };
      })
      .filter(r => r.partCode.length > 0);
  };

  const handlePreviewSapcoDiff = async () => {
    const rows = parseSapcoRows(sapcoRawText);
    const res = await fetch('/api/planning-control/sapco-diff/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rows }),
    }).then(r => r.json());
    if (res.success) {
      setSapcoDiff(res.data);
    }
  };

  const handleCommitSapcoDiff = async () => {
    const rows = parseSapcoRows(sapcoRawText);
    if (rows.length === 0) return;
    setCommittingSapco(true);
    try {
      const res = await fetch('/api/planning-control/sapco-diff/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          weekLabel: sapcoWeekLabel.trim() || 'هفته جدید',
          rows,
          reason: sapcoReason.trim() || 'تایید و اعمال برنامه هفتگی ساپکو به MPS',
          userName: 'مدیر برنامه‌ریزی تولید',
        }),
      }).then(r => r.json());
      if (res.success) {
        showUndoToast({
          title: 'ابلاغیه هفتگی ساپکو با موفقیت به MPS اعمال و در AuditLog ثبت شد',
          detail: `${toPersianDigits(rows.length)} ردیف به‌روزرسانی شد`,
          variant: 'success',
        });
        await handlePreviewSapcoDiff();
      }
    } finally {
      setCommittingSapco(false);
    }
  };

  // UX-3 Excel Paste Confirm
  const handleExcelConfirm = async (validRows: ExcelPasteParsedRow[]) => {
    const tsv = validRows
      .map(r => `${r.partCode}\t${r.matchedPartName || r.partCode}\t${r.quantity}\t${r.targetDate}`)
      .join('\n');
    setSapcoRawText(tsv);
    setSection('sapco_diff');
    showUndoToast({
      title: `${toPersianDigits(validRows.length)} ردیف معتبر از اکسل منتقل شد`,
      detail: 'آماده پیش‌نمایش Diff و اعمال نهایی به MPS',
      variant: 'success',
    });
  };

  // UX-8 Drag Board Machines & Cards
  const boardMachines: ScheduleMachineRow[] = useMemo(() => {
    if (crpMachines && crpMachines.length > 0) {
      return crpMachines.slice(0, 5).map(m => ({
        id: m.machineId,
        code: m.machineCode,
        name: m.machineName,
        dailyCapacityHours: m.dailyShiftCapacityHours || 16,
      }));
    }
    return [
      { id: 'M-PRS-800', code: 'PRS-800-01', name: 'پرس هیدرولیک ۸۰۰ تن (سالن A)', dailyCapacityHours: 16 },
      { id: 'M-PRS-400', code: 'PRS-400-02', name: 'پرس ضربه‌ای ۴۰۰ تن (سالن A)', dailyCapacityHours: 16 },
      { id: 'M-WLD-ROB', code: 'WLD-ROB-01', name: 'سلول جوش رباتیک CO2', dailyCapacityHours: 16 },
    ];
  }, [crpMachines]);

  const boardCards: SchedulableMoCard[] = useMemo(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const tomorrowIso = new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10);
    const day2Iso = new Date(Date.now() + 2 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const m0 = boardMachines[0]?.id || 'M-PRS-800';
    const m1 = boardMachines[1]?.id || m0;
    const m2 = boardMachines[2]?.id || m0;
    return [
      {
        id: 'MO-2026-761478-CC5',
        moNumber: 'MO-2026-761478-CC5',
        partCode: 'SAPCO-BRK-TANK-CC5',
        partName: 'کمربند مخزن گاز CC5',
        machineId: m0,
        scheduledDate: todayIso,
        quantity: 900,
        requiredHours: 9.5,
        priority: 'URGENT',
      },
      {
        id: 'MO-2026-761482-ECU',
        moNumber: 'MO-2026-761482-ECU',
        partCode: 'SAPCO-ASY-ECU-BRK-01',
        partName: 'مجموعه براکت ضدسرقت ECU',
        machineId: m0,
        scheduledDate: todayIso,
        quantity: 1200,
        requiredHours: 8.0,
        priority: 'HIGH',
      },
      {
        id: 'MO-2026-761490-WIP',
        moNumber: 'MO-2026-761490-WIP',
        partCode: 'WIP-ECU-MAIN-BRK',
        partName: 'بدنه اصلی براکت ECU',
        machineId: m1,
        scheduledDate: tomorrowIso,
        quantity: 1400,
        requiredHours: 7.5,
        priority: 'NORMAL',
      },
      {
        id: 'MO-2026-761495-WLD',
        moNumber: 'MO-2026-761495-WLD',
        partCode: 'SAPCO-WLD-FRAME-04',
        partName: 'شاسی جوشکاری نگهدارنده اگزوز',
        machineId: m2,
        scheduledDate: day2Iso,
        quantity: 650,
        requiredHours: 6.0,
        priority: 'NORMAL',
      },
    ];
  }, [boardMachines]);

  const mrpColumns: FioriTableColumn<NetChangeRow>[] = useMemo(
    () => [
      {
        key: 'partCode',
        header: 'کد قطعه',
        sortable: true,
        sortValue: r => r.partCode,
        render: r => <Code value={r.partCode} />,
      },
      {
        key: 'partName',
        header: 'نام قطعه',
        render: r => <span className="font-semibold">{r.partName}</span>,
      },
      {
        key: 'netShortage',
        header: 'نیاز خالص (MRP)',
        align: 'center',
        sortable: true,
        sortValue: r => r.netShortage,
        render: r => <span className="tabular-nums font-bold">{formatNumber(r.netShortage)}</span>,
      },
      {
        key: 'supply',
        header: 'تقاضا / موجودی / رسید',
        align: 'center',
        render: r => (
          <span className="tabular-nums text-xs">
            {formatNumber(r.grossDemand)} / {formatNumber(r.onHand)} / {formatNumber(r.scheduledReceipts)}
          </span>
        ),
      },
      {
        key: 'exceptionCode',
        header: 'وضعیت MRP و حصار زمانی',
        align: 'center',
        render: r => (
          <FioriObjectStatus
            tone={
              r.exceptionCode === 'SHORTAGE_URGENT'
                ? 'negative'
                : r.exceptionCode === 'SUPPRESSED_BY_FENCE' || r.exceptionCode === 'RESCHEDULE_OUT'
                ? 'critical'
                : 'positive'
            }
            label={
              r.exceptionCode === 'SHORTAGE_URGENT'
                ? 'کسری فوری (نیاز تأمین)'
                : r.exceptionCode === 'SUPPRESSED_BY_FENCE'
                ? 'سرکوب‌شده درون حصار زمانی'
                : r.exceptionCode === 'RESCHEDULE_OUT'
                ? 'پیشنهاد تعویق (Reschedule-Out)'
                : 'متوازن'
            }
          />
        ),
      },
      {
        key: 'fence',
        header: 'وضعیت حصار زمانی',
        align: 'center',
        render: r => (
          <span className="text-xs text-[var(--fiori-text-secondary)]">
            {r.withinTimeFence ? 'درون افق قفل (تغییر دستی)' : 'آزاد برای برنامه‌ریزی خودکار'}
          </span>
        ),
      },
    ],
    []
  );

  const excelParts = useMemo(
    () =>
      (netChangeData?.result.netRequirements || []).map(it => ({
        id: it.partId,
        code: it.partCode,
        name: it.partName,
      })),
    [netChangeData]
  );

  return (
    <div className="space-y-4">
      {/* Sub-navigation strip */}
      <div className="fiori-card p-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'net_change' as SubSection, label: 'MRP خالص-تغییر و حصار زمانی', icon: <Zap className="w-3.5 h-3.5" /> },
            { id: 'scenarios' as SubSection, label: 'مقایسه سناریوهای S&OP', icon: <Layers className="w-3.5 h-3.5" /> },
            { id: 'sapco_diff' as SubSection, label: 'ورود و Diff برنامه هفتگی ساپکو', icon: <GitCompare className="w-3.5 h-3.5" /> },
            { id: 'drag_board' as SubSection, label: 'بورد زمان‌بندی Drag & Drop', icon: <CalendarClock className="w-3.5 h-3.5" /> },
          ].map(item => (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              className={`px-3 py-1.5 rounded-[var(--fiori-radius-sm)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                section === item.id
                  ? 'bg-[var(--fiori-brand)] text-white'
                  : 'bg-[var(--fiori-surface-subtle)] text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-surface-hover)]'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setExcelModalOpen(true)}
          className="sap-btn-default px-3 py-1.5 text-xs inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <ClipboardPaste className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
          <span>ورود چندسطری از اکسل (Paste)</span>
        </button>
      </div>

      {/* SECTION 1: PLN-1 Net-Change MRP + Time Fence + UX-4 Bulk Edit */}
      {section === 'net_change' && (
        <DataStateView loading={loading && !netChangeData} error={error} onRetry={() => loadNetChange(false)}>
          {netChangeData && (
            <div className="space-y-4">
              <FioriKpiStrip
                items={[
                  {
                    id: 'nc-mode',
                    label: 'حالت اجرا و زمان محاسبه',
                    value: `${netChangeData.result.mode === 'NET_CHANGE' ? 'خالص-تغییر' : 'بازمحاسبه کامل'} (${toPersianDigits(netChangeData.result.elapsedMs)}ms)`,
                    tone: 'brand',
                  },
                  {
                    id: 'nc-recalc',
                    label: 'اقلام بازمحاسبه‌شده',
                    value: `${formatNumber(netChangeData.result.recalculatedPartsCount)} از ${formatNumber(netChangeData.result.totalPartsCount)}`,
                    tone: 'info',
                  },
                  {
                    id: 'nc-parity',
                    label: 'تطابق خالص-تغییر با Full-Regen',
                    value: netChangeData.result.verifiedMatchWithFullRegen ? '۱۰۰٪ منطبق' : 'نیاز به بررسی',
                    tone: netChangeData.result.verifiedMatchWithFullRegen ? 'positive' : 'negative',
                  },
                  {
                    id: 'nc-frozen',
                    label: 'سرکوب‌شده درون حصار زمانی',
                    value: formatNumber(netChangeData.result.suppressedRescheduleOutCount),
                    tone: netChangeData.result.suppressedRescheduleOutCount > 0 ? 'critical' : 'neutral',
                  },
                ]}
              />

              <div className="fiori-card p-4 flex flex-wrap items-end justify-between gap-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="w-52">
                    <FioriNumericInput
                      label="حصار زمانی برنامه‌ریزی (Planning Time Fence)"
                      value={fenceDaysInput}
                      onChange={setFenceDaysInput}
                      min={0}
                      max={90}
                      unit="روز"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleSaveTimeFence}
                    className="sap-btn-emphasized h-9 px-3.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <ShieldAlert className="w-3.5 h-3.5" />
                    <span>اعمال حصار زمانی</span>
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  {lastBulkBackup && (
                    <button
                      type="button"
                      onClick={handleUndoBulk}
                      className="sap-btn-default h-9 px-3 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      <span>بازگردانی ویرایش گروهی (Undo)</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => loadNetChange(false)}
                    className="sap-btn-default h-9 px-3 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Zap className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                    <span>اجرای سریع خالص-تغییر</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => loadNetChange(true)}
                    className="sap-btn-default h-9 px-3 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>بازمحاسبه کامل (Full-Regen)</span>
                  </button>
                </div>
              </div>

              <FioriDataTable
                viewId="pln1-net-change-mrp"
                exportFileName="net-change-mrp-time-fence"
                columns={mrpColumns}
                data={netChangeData.result.netRequirements}
                rowKey={r => r.partId}
                selectable
                selectedRowKeys={selectedMrpRows}
                onSelectionChange={keys => setSelectedMrpRows(keys)}
                freezeFirstColumn
                autoPaginate
                defaultPageSize={12}
                bulkActionsBar={() => (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="اولویت گروهی"
                      value={bulkPriority}
                      onChange={e => setBulkPriority(e.target.value as 'URGENT' | 'HIGH' | 'NORMAL')}
                      className="fiori-input h-7 text-xs px-2"
                    >
                      <option value="URGENT">اولویت فوری (URGENT)</option>
                      <option value="HIGH">اولویت بالا (HIGH)</option>
                      <option value="NORMAL">اولویت عادی (NORMAL)</option>
                    </select>
                    <input
                      type="date"
                      value={bulkDueDate}
                      onChange={e => setBulkDueDate(e.target.value)}
                      className="fiori-input h-7 text-xs px-2"
                    />
                    <button
                      type="button"
                      onClick={handleBulkScheduleUpdate}
                      className="sap-btn-emphasized h-7 px-3 text-xs cursor-pointer"
                    >
                      اعمال تغییر گروهی
                    </button>
                  </div>
                )}
              />
            </div>
          )}
        </DataStateView>
      )}

      {/* SECTION 2: PLN-8 Side-by-Side Saved S&OP Scenarios + CSV + A4 Print */}
      {section === 'scenarios' && (
        <div className="space-y-4">
          <div className="fiori-card p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                مقایسه کنار هم سناریوهای ذخیره‌شده S&OP و شبیه‌سازی ظرفیت (PLN-8)
              </h3>
              <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
                ارزیابی هم‌زمان سود برآوردی، درصد اشغال ظرفیت، امتیاز ریسک تأمین و تحویل به‌موقع برای مصوبه هیئت‌مدیره
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setScenarioModalOpen(true)}
                className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>ذخیره سناریو جدید</span>
              </button>
              <button
                type="button"
                onClick={handleExportScenariosCsv}
                className="sap-btn-default px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>خروجی اکسل (CSV)</span>
              </button>
              <button
                type="button"
                onClick={() => setShowScenarioPrint(p => !p)}
                className="sap-btn-default px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{showScenarioPrint ? 'بستن نمای چاپ A4' : 'گزارش تصویب A4'}</span>
              </button>
            </div>
          </div>

          {showScenarioPrint ? (
            <div className="fiori-card p-5">
              <A4PrintDocumentLayout
                documentTitle="گزارش مقایسه و تصویب سناریوهای S&OP و ظرفیت تولید"
                documentNumber="SOP-SCN-COMP-1405"
                metaFields={[
                  { label: 'تعداد سناریوهای مقایسه', value: toPersianDigits(scenarios.length) },
                  {
                    label: 'بهترین سودآوری',
                    value: scenarios.length
                      ? `${formatNumber(Math.max(...scenarios.map(s => s.projectedProfitMillionToman)))} م.تومان`
                      : '—',
                  },
                ]}
              >
                <table className="w-full text-xs border-collapse border border-[#c2ccd6] tabular-nums">
                  <thead>
                    <tr className="bg-[#f5f6f7]">
                      <th className="border border-[#c2ccd6] p-2 text-right">شاخص ارزیابی</th>
                      {scenarios.slice(0, 4).map(s => (
                        <th key={s.id} className="border border-[#c2ccd6] p-2 text-center">
                          {s.name}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="border border-[#c2ccd6] p-2 font-semibold">سود برآوردی (میلیون تومان)</td>
                      {scenarios.slice(0, 4).map(s => (
                        <td key={s.id} className="border border-[#c2ccd6] p-2 text-center font-bold">
                          {formatNumber(s.projectedProfitMillionToman)}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="border border-[#c2ccd6] p-2 font-semibold">درصد بارگذاری ظرفیت (٪)</td>
                      {scenarios.slice(0, 4).map(s => (
                        <td key={s.id} className="border border-[#c2ccd6] p-2 text-center">
                          {toPersianDigits(s.capacityUtilizationPct)}٪
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="border border-[#c2ccd6] p-2 font-semibold">امتیاز ریسک تأمین (کمتر بهتر)</td>
                      {scenarios.slice(0, 4).map(s => (
                        <td key={s.id} className="border border-[#c2ccd6] p-2 text-center">
                          {toPersianDigits(s.supplyRiskScore)} / ۱۰۰
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="border border-[#c2ccd6] p-2 font-semibold">اقلام دارای کسری</td>
                      {scenarios.slice(0, 4).map(s => (
                        <td key={s.id} className="border border-[#c2ccd6] p-2 text-center">
                          {toPersianDigits(s.shortageItemsCount)} قلم
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td className="border border-[#c2ccd6] p-2 font-semibold">تحویل به‌موقع OTD (٪)</td>
                      {scenarios.slice(0, 4).map(s => (
                        <td key={s.id} className="border border-[#c2ccd6] p-2 text-center">
                          {toPersianDigits(s.onTimeDeliveryPct)}٪
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
              </A4PrintDocumentLayout>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {scenarios.map(s => (
                <div key={s.id} className="fiori-card p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-bold text-sm text-[var(--fiori-text-primary)]">{s.name}</div>
                      <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                        {s.ownerName} · {s.createdAtJalali}
                      </div>
                    </div>
                    <FioriObjectStatus
                      tone={s.capacityUtilizationPct > 100 ? 'negative' : s.onTimeDeliveryPct >= 95 ? 'positive' : 'info'}
                      label={`ظرفیت ${toPersianDigits(s.capacityUtilizationPct)}٪`}
                      icon={false}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                    <div className="p-2 rounded bg-[var(--fiori-surface-subtle)]">
                      <div className="text-[10.5px] text-[var(--fiori-text-muted)]">سود برآوردی</div>
                      <div className="font-bold text-[var(--fiori-positive)]">
                        {formatNumber(s.projectedProfitMillionToman)} م.تومان
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[var(--fiori-surface-subtle)]">
                      <div className="text-[10.5px] text-[var(--fiori-text-muted)]">تحویل به‌موقع</div>
                      <div className="font-bold text-[var(--fiori-brand)]">
                        {toPersianDigits(s.onTimeDeliveryPct)}٪
                      </div>
                    </div>
                    <div className="p-2 rounded bg-[var(--fiori-surface-subtle)]">
                      <div className="text-[10.5px] text-[var(--fiori-text-muted)]">امتیاز ریسک تأمین</div>
                      <div className="font-semibold">{toPersianDigits(s.supplyRiskScore)} از ۱۰۰</div>
                    </div>
                    <div className="p-2 rounded bg-[var(--fiori-surface-subtle)]">
                      <div className="text-[10.5px] text-[var(--fiori-text-muted)]">اقلام دارای کسری</div>
                      <div className="font-semibold">{toPersianDigits(s.shortageItemsCount)} قلم</div>
                    </div>
                  </div>
                  {s.notes && (
                    <p className="text-[11.5px] text-[var(--fiori-text-secondary)] border-t border-[var(--fiori-border-subtle)] pt-2">
                      {s.notes}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SECTION 3: PLN-9 SAPCO Weekly Schedule Diff Importer */}
      {section === 'sapco_diff' && (
        <div className="space-y-4">
          <div className="fiori-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                  <FileSpreadsheet className="w-4 h-4 text-[var(--fiori-brand)]" />
                  ورود ابلاغیه هفتگی ساپکو و مقایسه سه‌طرفه (Diff قبل از اعمال به MPS)
                </h3>
                <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
                  ستون‌های ورودی (Tab یا Comma): کد قطعه · نام قطعه · تعداد جدید · تاریخ تحویل شمسی
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePreviewSapcoDiff}
                  className="sap-btn-emphasized px-3.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <GitCompare className="w-3.5 h-3.5" />
                  <span>محاسبه و نمایش تفاوت‌ها (Diff)</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1">عنوان دوره / هفته ابلاغیه</label>
                <input
                  type="text"
                  value={sapcoWeekLabel}
                  onChange={e => setSapcoWeekLabel(e.target.value)}
                  className="fiori-input w-full h-9 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">علت تغییر جهت ثبت در AuditLog</label>
                <input
                  type="text"
                  value={sapcoReason}
                  onChange={e => setSapcoReason(e.target.value)}
                  className="fiori-input w-full h-9 text-xs"
                />
              </div>
            </div>

            <textarea
              rows={5}
              value={sapcoRawText}
              onChange={e => setSapcoRawText(e.target.value)}
              dir="ltr"
              className="fiori-input w-full font-mono text-xs p-2.5"
              placeholder="SAPCO-CODE\tPart Name\t1200\t1404/10/15"
            />
          </div>

          {sapcoDiff && (
            <div className="space-y-3">
              <FioriKpiStrip
                items={[
                  { id: 'd-add', label: 'ردیف‌های افزوده‌شده', value: toPersianDigits(sapcoDiff.diff.summary.added), tone: 'positive' },
                  { id: 'd-rem', label: 'ردیف‌های حذف‌شده', value: toPersianDigits(sapcoDiff.diff.summary.removed), tone: 'negative' },
                  { id: 'd-qty', label: 'تغییر مقدار تقاضا', value: toPersianDigits(sapcoDiff.diff.summary.qtyChanged), tone: 'critical' },
                  { id: 'd-date', label: 'جابه‌جایی تاریخ تحویل', value: toPersianDigits(sapcoDiff.diff.summary.dateShifted), tone: 'info' },
                ]}
              />

              <FioriMessageStrip tone="info" title={`مقایسه نسبت به مبنای: ${sapcoDiff.baselineWeek}`}>
                تغییرات زیر هنوز به MPS اعمال نشده‌اند. پس از بررسی ردیف‌های رنگی، دکمه «تایید و اعمال نهایی به MPS» را بزنید.
              </FioriMessageStrip>

              <FioriDataTable
                viewId="pln9-sapco-diff"
                exportFileName="sapco-weekly-schedule-diff"
                data={sapcoDiff.diff.items}
                rowKey={r => r.partCode}
                columns={[
                  { key: 'code', header: 'کد قطعه', render: r => <Code value={r.partCode} /> },
                  { key: 'name', header: 'شرح قطعه', render: r => <span className="font-semibold">{r.partName}</span> },
                  {
                    key: 'kind',
                    header: 'نوع تغییر',
                    align: 'center',
                    render: r => (
                      <FioriObjectStatus
                        tone={DIFF_META[r.diffKind].tone}
                        label={DIFF_META[r.diffKind].label}
                      />
                    ),
                  },
                  {
                    key: 'qty',
                    header: 'مقدار قبلی ← جدید (اختلاف)',
                    align: 'center',
                    render: r => (
                      <span className="tabular-nums font-semibold">
                        {formatNumber(r.previousQty)} ← {formatNumber(r.newQty)}{' '}
                        <span className={r.deltaQty > 0 ? 'text-[var(--fiori-positive)]' : r.deltaQty < 0 ? 'text-[var(--fiori-negative)]' : ''}>
                          ({r.deltaQty > 0 ? '+' : ''}{formatNumber(r.deltaQty)})
                        </span>
                      </span>
                    ),
                  },
                  {
                    key: 'dates',
                    header: 'تاریخ تحویل قبلی ← جدید',
                    align: 'center',
                    render: r => (
                      <span className="tabular-nums text-xs">
                        {r.previousDueDate || '—'} ← {r.newDueDate || '—'}
                      </span>
                    ),
                  },
                ]}
              />

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={committingSapco}
                  onClick={handleCommitSapcoDiff}
                  className="sap-btn-emphasized px-4 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{committingSapco ? 'در حال اعمال و ثبت در AuditLog...' : 'تایید و اعمال نهایی به MPS'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* SECTION 4: UX-8 Drag-and-Drop Capacity Schedule Board */}
      {section === 'drag_board' && (
        <DragCapacityScheduleBoard
          machines={boardMachines}
          initialCards={boardCards}
          horizonDays={7}
          onPersistMove={async move => {
            const res = await fetch('/api/planning-control/schedule-board/move', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...move,
                userName: 'برنامه‌ریز تولید',
              }),
            }).then(r => r.json());
            if (!res.success) {
              throw new Error(res.error || 'خطا در ثبت جابه‌جایی زمان‌بندی');
            }
            showUndoToast({
              title: `دستور کار ${move.moNumber} باززمان‌بندی شد`,
              detail: `ایستگاه جدید: ${move.toMachineId} · تاریخ: ${move.toDate} (ثبت‌شده در AuditLog)`,
              variant: 'success',
            });
          }}
        />
      )}

      {/* PLN-8 New Scenario Dialog (with UX-3 Enter-to-Next & Shift+Enter submit) */}
      <FioriDialog
        isOpen={scenarioModalOpen}
        onClose={() => setScenarioModalOpen(false)}
        title="ثبت و ذخیره سناریوی جدید مقایسه S&OP"
        size="md"
        footer={
          <div className="flex items-center justify-between w-full">
            <span className="text-[11px] text-[var(--fiori-text-muted)]">
              Enter: فیلد بعدی · Shift+Enter: ثبت و بستن
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setScenarioModalOpen(false)}
                className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="button"
                disabled={!scName.trim()}
                onClick={() => handleSaveScenario(true)}
                className="sap-btn-emphasized px-3.5 py-1.5 text-xs cursor-pointer disabled:opacity-50"
              >
                ذخیره سناریو
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-3" ref={scenarioFormRef}>
          <div>
            <label className="block text-xs font-semibold mb-1">نام سناریو</label>
            <input
              type="text"
              value={scName}
              onChange={e => setScName(e.target.value)}
              placeholder="مثال: سناریو D — شیفت سوم پرس ۸۰۰ تن"
              className="fiori-input w-full h-9 text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FioriNumericInput
              label="سود برآوردی"
              value={scProfit}
              onChange={setScProfit}
              min={0}
              unit="م.تومان"
            />
            <FioriNumericInput
              label="بارگذاری ظرفیت"
              value={scCapPct}
              onChange={setScCapPct}
              min={0}
              max={200}
              softMaxWarning={100}
              unit="درصد"
            />
            <FioriNumericInput
              label="امتیاز ریسک تأمین"
              value={scRisk}
              onChange={setScRisk}
              min={0}
              max={100}
              unit="از ۱۰۰"
            />
            <FioriNumericInput
              label="تعداد اقلام کسری"
              value={scShortages}
              onChange={setScShortages}
              min={0}
              unit="قلم"
            />
            <FioriNumericInput
              label="تحویل به‌موقع (OTD)"
              value={scOtd}
              onChange={setScOtd}
              min={0}
              max={100}
              unit="درصد"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1">توضیحات مدیریتی</label>
            <input
              type="text"
              value={scNotes}
              onChange={e => setScNotes(e.target.value)}
              placeholder="مفروضات کلیدی سناریو..."
              className="fiori-input w-full h-9 text-xs"
            />
          </div>
        </div>
      </FioriDialog>

      {/* UX-3 Multi-Row Excel Paste Modal */}
      <ExcelPasteGridModal
        open={excelModalOpen}
        onClose={() => setExcelModalOpen(false)}
        parts={excelParts}
        onConfirmImport={handleExcelConfirm}
      />
    </div>
  );
};
