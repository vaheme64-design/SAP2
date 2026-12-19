import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  Download,
  Hammer,
  Pause,
  Play,
  Printer,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Square,
  Timer,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { ManufacturingOperation, ManufacturingOrder } from '../../types/productionWip';
import { formatNumber, toPersianDigits, exportToCsv } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import {
  getPartShopFloorAlias,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';
import { PartDisplayModeToggle } from '../common/PartDisplayModeToggle';
import { EmptyState } from '../common/EmptyState';
import { getActiveFactoryUser, loadCustomUsers } from '../../utils/userDirectoryStorage';

type KioskSubTab = 'KIOSK' | 'DIE_PM' | 'SHIFT_SCORECARD';

interface ShiftOption {
  id: string;
  code: string;
  name: string;
}

interface FaiRecord {
  id: string;
  moId: string;
  moNumber: string;
  operationId: string;
  stepNumber: number;
  stepName: string;
  partId: string;
  partCode: string;
  partName: string;
  machineName?: string | null;
  dieCode?: string | null;
  shiftId: string;
  shiftName: string;
  inspectorName: string;
  status: 'APPROVED' | 'CONDITIONAL' | 'REJECTED';
  checklist: {
    dimensionsOk: boolean;
    surfaceOk: boolean;
    punchingOk: boolean;
    thicknessOk: boolean;
  };
  notes?: string;
  inspectedAt: string;
}

interface DowntimeReasonOption {
  code: string;
  labelFa: string;
  isPlanned: boolean;
}

interface DowntimeEventRow {
  id: string;
  moNumber?: string | null;
  stepName?: string | null;
  machineName: string;
  dieCode?: string | null;
  shiftName: string;
  operatorName: string;
  reasonCode: string;
  reasonLabelFa: string;
  isPlanned: boolean;
  durationMinutes: number;
  startedAt: string;
  endedAt: string;
  notes?: string;
  createdAt: string;
}

interface DiePmServiceRecord {
  id: string;
  dieId: string;
  dieCode: string;
  serviceType: 'SHARPENING' | 'PREVENTIVE_PM' | 'REPAIR' | 'CALIBRATION';
  serviceTypeFa: string;
  strokesAtService: number;
  performedBy: string;
  notes?: string;
  performedAt: string;
}

interface DiePmStatusRow {
  id: string;
  code: string;
  name: string;
  partId: string;
  partCode: string;
  partName: string;
  status: string;
  location: string;
  totalStrokeTarget: number;
  currentStrokes: number;
  lastPmStrokes: number;
  pmIntervalStrokes: number;
  strokesSinceLastPm: number;
  remainingUntilPm: number;
  pmUsagePercent: number;
  lifeUsagePercent: number;
  pmAlertLevel: 'OK' | 'WARNING' | 'OVERDUE';
  lastPmDate: string | null;
  lastPmBy: string | null;
  history: DiePmServiceRecord[];
}

interface DiePmPayload {
  summary: {
    totalDies: number;
    overdueCount: number;
    warningCount: number;
    okCount: number;
    totalStrokesLogged: number;
  };
  dies: DiePmStatusRow[];
}

interface ShiftScorecardPayload {
  summary: {
    totalGoodQty: number;
    totalScrapQty: number;
    overallScrapRatePercent: number;
    totalDowntimeMinutes: number;
    totalDowntimeEvents: number;
    totalFaiCount: number;
    faiApprovedCount: number;
    activeOperatorsCount: number;
  };
  shifts: Array<{
    shiftName: string;
    goodQty: number;
    scrapQty: number;
    reworkQty: number;
    scrapRatePercent: number;
    reportsCount: number;
    runTimeMinutes: number;
    downtimeMinutes: number;
    faiApproved: number;
    faiTotal: number;
    topDowntimeReason: string;
  }>;
  operators: Array<{
    operatorName: string;
    primaryShift: string;
    goodQty: number;
    scrapQty: number;
    reworkQty: number;
    scrapRatePercent: number;
    reportsCount: number;
    downtimeMinutes: number;
    productivityScore: number;
    recentParts: string[];
  }>;
  downtimePareto: Array<{
    reasonLabelFa: string;
    totalMinutes: number;
    eventCount: number;
    sharePercent: number;
  }>;
  recentDowntimeEvents: DowntimeEventRow[];
  recentFaiRecords: FaiRecord[];
}

interface FlattenedActiveOp {
  mo: ManufacturingOrder;
  op: ManufacturingOperation;
  availableQueue: number;
  targetQty: number;
  latestFai: FaiRecord | null;
  linkedDie: DiePmStatusRow | null;
}

const DEFAULT_SHIFTS: ShiftOption[] = [
  { id: 'SHIFT-MORNING', code: 'SH-A', name: 'شیفت صبح' },
  { id: 'SHIFT-AFTERNOON', code: 'SH-B', name: 'شیفت عصر' },
  { id: 'SHIFT-NIGHT', code: 'SH-C', name: 'شیفت شب' },
];

const SCRAP_REASONS = [
  { code: 'BURR_EDGE', label: 'پلیسه یا لب‌پریدگی برش' },
  { code: 'CRACK_TEAR', label: 'ترک یا پارگی در کشش / خم' },
  { code: 'PUNCH_DEFECT', label: 'پانچ ناقص / دفرمگی سوراخ' },
  { code: 'DIE_SETUP', label: 'ضایعات تنظیم قالب و سرکلاف' },
  { code: 'DIMENSION_NG', label: 'مغایرت ابعادی با گیج کنترل' },
  { code: 'MATERIAL_DEFECT', label: 'عیب ورق / پوسته‌شدن' },
];

const SERVICE_TYPE_OPTIONS: Array<{ value: DiePmServiceRecord['serviceType']; label: string }> = [
  { value: 'SHARPENING', label: 'تیزکاری سنبه و ماتریس' },
  { value: 'PREVENTIVE_PM', label: 'سرویس دوره‌ای و روانکاری (PM)' },
  { value: 'REPAIR', label: 'تعمیر اضطراری و تعویض قطعه قالب' },
  { value: 'CALIBRATION', label: 'کالیبراسیون و تنظیم ارتفاع بسته' },
];

export interface OperatorKioskAndShiftViewProps {
  onRefreshData?: () => void;
}

export const OperatorKioskAndShiftView: React.FC<OperatorKioskAndShiftViewProps> = ({
  onRefreshData,
}) => {
  const { mode: partDisplayMode } = usePartDisplayMode();
  const [subTab, setSubTab] = useState<KioskSubTab>('KIOSK');
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [banner, setBanner] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);

  // Core data stores
  const [orders, setOrders] = useState<ManufacturingOrder[]>([]);
  const [shifts, setShifts] = useState<ShiftOption[]>(DEFAULT_SHIFTS);
  const [faiRecords, setFaiRecords] = useState<FaiRecord[]>([]);
  const [downtimeReasons, setDowntimeReasons] = useState<DowntimeReasonOption[]>([]);
  const [downtimeEvents, setDowntimeEvents] = useState<DowntimeEventRow[]>([]);
  const [diePm, setDiePm] = useState<DiePmPayload>({
    summary: { totalDies: 0, overdueCount: 0, warningCount: 0, okCount: 0, totalStrokesLogged: 0 },
    dies: [],
  });
  const [scorecard, setScorecard] = useState<ShiftScorecardPayload | null>(null);

  // Kiosk Session Controls
  const activeUser = useMemo(() => getActiveFactoryUser(), []);
  const operatorOptions = useMemo(() => {
    const users = loadCustomUsers();
    return Array.from(
      new Set([
        ...(activeUser?.displayName ? [activeUser.displayName] : []),
        ...users.map(u => u.displayName).filter(Boolean),
        'اپراتور پرس ۱',
        'اپراتور پرس ۲',
      ]),
    );
  }, [activeUser]);

  const [selectedShiftId, setSelectedShiftId] = useState<string>(DEFAULT_SHIFTS[0].id);
  const [operatorName, setOperatorName] = useState<string>(activeUser?.displayName || 'اپراتور خط');
  const [opSearch, setOpSearch] = useState<string>('');
  const [showAllIncompleteOps, setShowAllIncompleteOps] = useState<boolean>(false);
  const [selectedOpKey, setSelectedOpKey] = useState<string>('');

  // Kiosk Production Form
  const [goodQty, setGoodQty] = useState<string>('');
  const [scrapQty, setScrapQty] = useState<string>('0');
  const [scrapReason, setScrapReason] = useState<string>(SCRAP_REASONS[0].code);
  const [selectedDieId, setSelectedDieId] = useState<string>('');
  const [prodNotes, setProdNotes] = useState<string>('');
  const [submittingProd, setSubmittingProd] = useState<boolean>(false);

  // Soft-Gate Supervisor Override state
  const [faiOverrideChecked, setFaiOverrideChecked] = useState<boolean>(false);
  const [diePmOverrideChecked, setDiePmOverrideChecked] = useState<boolean>(false);
  const [supervisorOverrideName, setSupervisorOverrideName] = useState<string>('سرپرست شیفت');

  // Kiosk Downtime Logger & Live Stopwatch
  const [dtReasonCode, setDtReasonCode] = useState<string>('DIE_CHANGE_SMED');
  const [dtMinutes, setDtMinutes] = useState<string>('15');
  const [dtNotes, setDtNotes] = useState<string>('');
  const [submittingDt, setSubmittingDt] = useState<boolean>(false);
  const [timerStartedAt, setTimerStartedAt] = useState<number | null>(null);
  const [timerElapsedSec, setTimerElapsedSec] = useState<number>(0);

  // Inline FAI Modal state
  const [faiModalOpen, setFaiModalOpen] = useState<boolean>(false);
  const [faiInspector, setFaiInspector] = useState<string>(activeUser?.displayName || 'بازرس QC / سرپرست خط');
  const [faiStatus, setFaiStatus] = useState<'APPROVED' | 'CONDITIONAL' | 'REJECTED'>('APPROVED');
  const [faiChecklist, setFaiChecklist] = useState({
    dimensionsOk: true,
    surfaceOk: true,
    punchingOk: true,
    thicknessOk: true,
  });
  const [faiNotes, setFaiNotes] = useState<string>('');
  const [submittingFai, setSubmittingFai] = useState<boolean>(false);

  // Die PM Tab state
  const [dieSearch, setDieSearch] = useState<string>('');
  const [dieAlertFilter, setDieAlertFilter] = useState<'ALL' | 'OVERDUE' | 'WARNING' | 'OK'>('ALL');
  const [expandedDieId, setExpandedDieId] = useState<string | null>(null);
  const [pmModalDie, setPmModalDie] = useState<DiePmStatusRow | null>(null);
  const [pmServiceType, setPmServiceType] = useState<DiePmServiceRecord['serviceType']>('SHARPENING');
  const [pmPerformedBy, setPmPerformedBy] = useState<string>(activeUser?.displayName || 'مسئول قالب‌سازی');
  const [pmNewInterval, setPmNewInterval] = useState<string>('');
  const [pmNotes, setPmNotes] = useState<string>('');
  const [submittingPm, setSubmittingPm] = useState<boolean>(false);

  const [configModalDie, setConfigModalDie] = useState<DiePmStatusRow | null>(null);
  const [configInterval, setConfigInterval] = useState<string>('25000');
  const [configCurrentStrokes, setConfigCurrentStrokes] = useState<string>('0');
  const [submittingConfig, setSubmittingConfig] = useState<boolean>(false);

  // Shift Scorecard Tab filters
  const [scoreDateFrom, setScoreDateFrom] = useState<string>('');
  const [scoreDateTo, setScoreDateTo] = useState<string>('');
  const [scoreShiftFilter, setScoreShiftFilter] = useState<string>('ALL');

  const selectedShift = useMemo(
    () => shifts.find(s => s.id === selectedShiftId) || shifts[0] || DEFAULT_SHIFTS[0],
    [shifts, selectedShiftId],
  );

  // Stopwatch ticker
  useEffect(() => {
    if (!timerStartedAt) return;
    const handle = window.setInterval(() => {
      setTimerElapsedSec(Math.floor((Date.now() - timerStartedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(handle);
  }, [timerStartedAt]);

  const fetchScorecard = useCallback(async (from?: string, to?: string, shift?: string) => {
    const qs = new URLSearchParams();
    if (from) qs.set('dateFrom', from);
    if (to) qs.set('dateTo', to);
    if (shift && shift !== 'ALL') qs.set('shift', shift);
    const res = await fetch(`/api/shopfloor/shift-scorecard${qs.toString() ? `?${qs.toString()}` : ''}`);
    const json = await res.json();
    if (json?.success && json.data) {
      setScorecard(json.data);
    }
  }, []);

  const loadAllData = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      try {
        const [moRes, shiftRes, faiRes, dtRes, dieRes] = await Promise.all([
          fetch('/api/wip/manufacturing-orders'),
          fetch('/api/shifts'),
          fetch('/api/shopfloor/first-article'),
          fetch('/api/shopfloor/downtime'),
          fetch('/api/shopfloor/die-pm-status'),
        ]);
        const [moJson, shiftJson, faiJson, dtJson, dieJson] = await Promise.all([
          moRes.json(),
          shiftRes.json(),
          faiRes.json(),
          dtRes.json(),
          dieRes.json(),
        ]);

        if (moJson?.success && Array.isArray(moJson.data)) {
          setOrders(moJson.data);
        }
        if (shiftJson?.success && Array.isArray(shiftJson.data) && shiftJson.data.length > 0) {
          const mappedShifts: ShiftOption[] = shiftJson.data.map((s: any) => ({
            id: String(s.id),
            code: String(s.code || s.id),
            name: String(s.name || s.code || 'شیفت'),
          }));
          setShifts(mappedShifts);
          setSelectedShiftId(prev =>
            mappedShifts.some(x => x.id === prev) ? prev : mappedShifts[0].id,
          );
        }
        if (faiJson?.success && Array.isArray(faiJson.data)) {
          setFaiRecords(faiJson.data);
        }
        if (dtJson?.success) {
          if (Array.isArray(dtJson.reasons) && dtJson.reasons.length > 0) {
            setDowntimeReasons(dtJson.reasons);
          }
          if (Array.isArray(dtJson.data)) {
            setDowntimeEvents(dtJson.data);
          }
        }
        if (dieJson?.success && dieJson.data) {
          setDiePm(dieJson.data);
        }

        await fetchScorecard(scoreDateFrom, scoreDateTo, scoreShiftFilter);
      } catch (err) {
        setBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : 'خطا در بارگذاری اطلاعات کیوسک کف کارخانه',
        });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [fetchScorecard, scoreDateFrom, scoreDateTo, scoreShiftFilter],
  );

  useEffect(() => {
    void loadAllData(false);
  }, [loadAllData]);

  // Map latest FAI by operationId
  const latestFaiByOpId = useMemo(() => {
    const map = new Map<string, FaiRecord>();
    for (const rec of faiRecords) {
      if (!map.has(rec.operationId)) {
        map.set(rec.operationId, rec);
      }
    }
    return map;
  }, [faiRecords]);

  // Flatten active operations across all active MOs
  const activeOps = useMemo<FlattenedActiveOp[]>(() => {
    const list: FlattenedActiveOp[] = [];
    for (const mo of orders) {
      if (mo.status === 'COMPLETED' || mo.status === 'CANCELLED') continue;
      for (const op of mo.operations || []) {
        if (op.status === 'COMPLETED') continue;
        const availableQueue = Number(op.waitingInputQty || 0) + Number(op.inProgressQty || 0);
        const isActionable =
          op.status === 'READY' || op.status === 'IN_PROGRESS' || availableQueue > 0;
        if (!showAllIncompleteOps && !isActionable) continue;

        const linkedDie =
          (op.dieMoldId
            ? diePm.dies.find(d => d.id === op.dieMoldId || d.code === op.dieMoldId)
            : null) ||
          diePm.dies.find(d => d.partId && d.partId === mo.partId) ||
          null;

        list.push({
          mo,
          op,
          availableQueue,
          targetQty: Number(op.plannedQty || mo.targetQuantity || 0),
          latestFai: latestFaiByOpId.get(op.id) || null,
          linkedDie,
        });
      }
    }
    const q = opSearch.trim().toLowerCase();
    return list
      .filter(item => {
        if (!q) return true;
        const alias = getPartShopFloorAlias({ partId: item.mo.partId, partCode: item.mo.partCode }) || '';
        return [
          item.mo.moNumber,
          item.mo.partCode,
          item.mo.partName,
          alias,
          item.op.stepName,
          `op${item.op.stepNumber}`,
          item.op.machineName || '',
          item.linkedDie?.code || '',
        ]
          .join(' ')
          .toLowerCase()
          .includes(q);
      })
      .sort(
        (a, b) =>
          (b.availableQueue > 0 ? 1 : 0) - (a.availableQueue > 0 ? 1 : 0) ||
          a.op.stepNumber - b.op.stepNumber,
      );
  }, [orders, showAllIncompleteOps, diePm.dies, latestFaiByOpId, opSearch]);

  // Auto-select first operation if current selection missing
  useEffect(() => {
    if (activeOps.length === 0) {
      setSelectedOpKey('');
      return;
    }
    const stillExists = activeOps.some(item => `${item.mo.id}::${item.op.id}` === selectedOpKey);
    if (!stillExists) {
      const first = activeOps[0];
      setSelectedOpKey(`${first.mo.id}::${first.op.id}`);
    }
  }, [activeOps, selectedOpKey]);

  const selectedItem = useMemo(
    () => activeOps.find(item => `${item.mo.id}::${item.op.id}` === selectedOpKey) || null,
    [activeOps, selectedOpKey],
  );

  // Reset per-operation overrides & sync default die whenever operation changes
  useEffect(() => {
    setFaiOverrideChecked(false);
    setDiePmOverrideChecked(false);
    setGoodQty('');
    setScrapQty('0');
    setProdNotes('');
    setSelectedDieId(selectedItem?.linkedDie?.id || '');
  }, [selectedOpKey, selectedItem?.linkedDie?.id]);

  // Effective die selected in dropdown
  const activeDieForSelectedOp = useMemo(() => {
    if (selectedDieId) {
      return diePm.dies.find(d => d.id === selectedDieId) || null;
    }
    return selectedItem?.linkedDie || null;
  }, [selectedDieId, diePm.dies, selectedItem?.linkedDie]);

  // Soft-gate status checks
  const faiStatusForSelected = selectedItem?.latestFai?.status || null;
  const needsFaiSoftGate =
    Boolean(selectedItem) &&
    faiStatusForSelected !== 'APPROVED' &&
    faiStatusForSelected !== 'CONDITIONAL';
  const diePmAlertForSelected = activeDieForSelectedOp?.pmAlertLevel || 'OK';
  const needsDiePmSoftGate =
    Boolean(activeDieForSelectedOp) &&
    (diePmAlertForSelected === 'OVERDUE' || diePmAlertForSelected === 'WARNING');

  const isBlockedBySoftGate =
    (needsFaiSoftGate && !faiOverrideChecked) || (needsDiePmSoftGate && !diePmOverrideChecked);

  // Display helper respecting partDisplayMode
  const formatPartLabel = useCallback(
    (partId: string, partCode: string, partName: string) =>
      resolvePartDisplayName(
        {
          partId,
          partCode,
          partName,
          shopFloorAlias: getPartShopFloorAlias({ partId, partCode }),
        },
        partDisplayMode,
      ),
    [partDisplayMode],
  );

  // Quick Good Qty helpers
  const bumpGoodQty = (delta: number) => {
    const current = Math.max(0, Number(goodQty) || 0);
    setGoodQty(String(current + delta));
  };
  const bumpScrapQty = (delta: number) => {
    const current = Math.max(0, Number(scrapQty) || 0);
    setScrapQty(String(current + delta));
  };

  // Submit Production with Soft-Gate Override Note + Auto Die Stroke Counter
  const handleSubmitProduction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem) return;
    const gQty = Math.max(0, Math.round(Number(goodQty) || 0));
    const sQty = Math.max(0, Math.round(Number(scrapQty) || 0));
    if (gQty <= 0 && sQty <= 0) {
      setBanner({ tone: 'warning', text: 'لطفاً تعداد قطعه سالم یا ضایعات را وارد کنید.' });
      return;
    }
    if (isBlockedBySoftGate) {
      setBanner({
        tone: 'warning',
        text: 'پیش از ثبت تولید، یا هشدار بازرسی قطعه اول / سرویس قالب را برطرف کنید یا تیک تایید سرپرست خط (Override) را بزنید.',
      });
      return;
    }

    const overrideParts: string[] = [];
    if (needsFaiSoftGate && faiOverrideChecked) {
      overrideParts.push(`تایید سرپرست برای ادامه بدون FAI (${supervisorOverrideName || 'سرپرست'})`);
    }
    if (needsDiePmSoftGate && diePmOverrideChecked && activeDieForSelectedOp) {
      overrideParts.push(
        `تایید سرپرست برای ادامه با قالب ${activeDieForSelectedOp.code} در وضعیت ${
          diePmAlertForSelected === 'OVERDUE' ? 'نیازمند سرویس فوری' : 'نزدیک سرویس'
        } (${supervisorOverrideName || 'سرپرست'})`,
      );
    }

    const finalNotes = [
      `اپراتور: ${operatorName}`,
      prodNotes.trim(),
      ...overrideParts,
    ]
      .filter(Boolean)
      .join(' | ');

    setSubmittingProd(true);
    setBanner(null);
    try {
      const idempotencyKey = `KIOSK-${selectedItem.op.id}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 7)
        .toUpperCase()}`;

      const res = await fetch('/api/wip/operations/production', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          moId: selectedItem.mo.id,
          operationId: selectedItem.op.id,
          partId: selectedItem.mo.partId,
          dieId: activeDieForSelectedOp?.id || undefined,
          machineId: selectedItem.op.machineId || undefined,
          shiftId: selectedShift.id,
          operatorName: operatorName.trim() || 'اپراتور خط',
          goodQty: gQty,
          scrapQty: sQty,
          reworkQty: 0,
          rejectedQty: 0,
          scrapReason: sQty > 0 ? scrapReason : undefined,
          notes: finalNotes,
          idempotencyKey,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'خطا در ثبت گزارش تولید');
      }

      const dieMsg = json.dieStrokeUpdate
        ? ` · شمارشگر قالب ${json.dieStrokeUpdate.dieCode}: +${toPersianDigits(
            formatNumber(json.dieStrokeUpdate.addedStrokes),
          )} ضرب (جمع کل: ${toPersianDigits(formatNumber(json.dieStrokeUpdate.currentStrokes))})`
        : '';

      setBanner({
        tone: json.dieStrokeUpdate?.pmAlertLevel === 'OVERDUE' ? 'warning' : 'success',
        text: `ثبت تولید انجام شد (${toPersianDigits(formatNumber(gQty))} سالم${
          sQty > 0 ? `، ${toPersianDigits(formatNumber(sQty))} ضایعات` : ''
        })${dieMsg}`,
      });
      setGoodQty('');
      setScrapQty('0');
      setProdNotes('');
      setFaiOverrideChecked(false);
      setDiePmOverrideChecked(false);
      await loadAllData(true);
      onRefreshData?.();
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در ثبت عملکرد تولید',
      });
    } finally {
      setSubmittingProd(false);
    }
  };

  // Submit First-Article Inspection (FAI)
  const handleSubmitFai = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem) return;
    setSubmittingFai(true);
    setBanner(null);
    try {
      const res = await fetch('/api/shopfloor/first-article', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          moId: selectedItem.mo.id,
          moNumber: selectedItem.mo.moNumber,
          operationId: selectedItem.op.id,
          stepNumber: selectedItem.op.stepNumber,
          stepName: selectedItem.op.stepName,
          partId: selectedItem.mo.partId,
          partCode: selectedItem.mo.partCode,
          partName: selectedItem.mo.partName,
          machineId: selectedItem.op.machineId || null,
          machineName: selectedItem.op.machineName || null,
          dieId: activeDieForSelectedOp?.id || null,
          dieCode: activeDieForSelectedOp?.code || null,
          shiftId: selectedShift.id,
          shiftName: selectedShift.name,
          inspectorName: faiInspector.trim() || 'بازرس QC / سرپرست خط',
          status: faiStatus,
          checklist: faiChecklist,
          notes: faiNotes.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'خطا در ثبت بازرسی قطعه اول');
      }
      setBanner({
        tone: faiStatus === 'REJECTED' ? 'warning' : 'success',
        text: json.message || 'بازرسی قطعه اول با موفقیت ثبت شد.',
      });
      setFaiModalOpen(false);
      setFaiNotes('');
      await loadAllData(true);
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در ثبت بازرسی قطعه اول',
      });
    } finally {
      setSubmittingFai(false);
    }
  };

  // Submit Downtime Event
  const handleSubmitDowntime = async (e: React.FormEvent) => {
    e.preventDefault();
    const mins = Math.round(Number(dtMinutes) || 0);
    if (mins <= 0) {
      setBanner({ tone: 'warning', text: 'مدت زمان توقف باید بزرگ‌تر از صفر دقیقه باشد.' });
      return;
    }
    setSubmittingDt(true);
    setBanner(null);
    try {
      const res = await fetch('/api/shopfloor/downtime', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          moId: selectedItem?.mo.id || null,
          moNumber: selectedItem?.mo.moNumber || null,
          operationId: selectedItem?.op.id || null,
          stepName: selectedItem?.op.stepName || null,
          machineId: selectedItem?.op.machineId || null,
          machineCode: selectedItem?.op.machineCode || null,
          machineName: selectedItem?.op.machineName || 'خط تولید',
          dieId: activeDieForSelectedOp?.id || null,
          dieCode: activeDieForSelectedOp?.code || null,
          shiftId: selectedShift.id,
          shiftName: selectedShift.name,
          operatorName: operatorName.trim() || 'اپراتور خط',
          reasonCode: dtReasonCode,
          durationMinutes: mins,
          notes: dtNotes.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'خطا در ثبت توقف خط');
      }
      setBanner({ tone: 'success', text: json.message || 'توقف خط ثبت شد.' });
      setDtNotes('');
      setTimerStartedAt(null);
      setTimerElapsedSec(0);
      await loadAllData(true);
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در ثبت توقف کف کارخانه',
      });
    } finally {
      setSubmittingDt(false);
    }
  };

  const handleStopStopwatch = () => {
    if (!timerStartedAt) return;
    const elapsedMins = Math.max(1, Math.ceil((Date.now() - timerStartedAt) / 60_000));
    setDtMinutes(String(elapsedMins));
    setTimerStartedAt(null);
    setTimerElapsedSec(0);
  };

  // Submit Die PM Service
  const handleRecordDiePm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pmModalDie) return;
    setSubmittingPm(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/shopfloor/dies/${encodeURIComponent(pmModalDie.id)}/record-pm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serviceType: pmServiceType,
          performedBy: pmPerformedBy.trim() || 'مسئول قالب‌سازی',
          pmIntervalStrokes: pmNewInterval ? Number(pmNewInterval) : undefined,
          notes: pmNotes.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'خطا در ثبت سرویس پیشگیرانه قالب');
      }
      setBanner({ tone: 'success', text: json.message || 'سرویس قالب ثبت شد.' });
      setPmModalDie(null);
      setPmNotes('');
      await loadAllData(true);
      onRefreshData?.();
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در ثبت سرویس قالب',
      });
    } finally {
      setSubmittingPm(false);
    }
  };

  // Submit Die PM Interval / Counter Calibration
  const handleSaveDieConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configModalDie) return;
    setSubmittingConfig(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/shopfloor/dies/${encodeURIComponent(configModalDie.id)}/pm-config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pmIntervalStrokes: Number(configInterval),
          currentStrokes: Number(configCurrentStrokes),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'خطا در ذخیره تنظیمات قالب');
      }
      setBanner({ tone: 'success', text: json.message || 'تنظیمات دوره PM قالب ذخیره شد.' });
      setConfigModalDie(null);
      await loadAllData(true);
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در تنظیم دوره سرویس قالب',
      });
    } finally {
      setSubmittingConfig(false);
    }
  };

  // Filtered Dies for Tab 2
  const filteredDies = useMemo(() => {
    const q = dieSearch.trim().toLowerCase();
    return diePm.dies.filter(d => {
      if (dieAlertFilter !== 'ALL' && d.pmAlertLevel !== dieAlertFilter) return false;
      if (!q) return true;
      const alias = getPartShopFloorAlias({ partId: d.partId, partCode: d.partCode }) || '';
      return [d.code, d.name, d.partCode, d.partName, alias, d.location]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [diePm.dies, dieSearch, dieAlertFilter]);

  // CSV Export for Shift Operator Scorecard
  const handleExportScorecardCsv = () => {
    if (!scorecard || scorecard.operators.length === 0) return;
    const headers = [
      'ردیف',
      'نام اپراتور',
      'شیفت اصلی',
      'تعداد ثبت گزارش',
      'تعداد تولید سالم',
      'تعداد ضایعات',
      'نرخ ضایعات (%)',
      'مجموع توقف (دقیقه)',
      'امتیاز بهره‌وری (از ۱۰۰)',
    ];
    const rows: (string | number)[][] = scorecard.operators.map((op, idx) => [
      idx + 1,
      op.operatorName,
      op.primaryShift,
      op.reportsCount,
      op.goodQty,
      op.scrapQty,
      op.scrapRatePercent,
      op.downtimeMinutes,
      op.productivityScore,
    ]);
    exportToCsv(`shift-operator-scorecard-${new Date().toISOString().slice(0, 10)}`, headers, rows);
  };

  const todayDowntimeMinutes = useMemo(
    () => downtimeEvents.reduce((sum, ev) => sum + Number(ev.durationMinutes || 0), 0),
    [downtimeEvents],
  );
  const pendingFaiOpsCount = useMemo(
    () =>
      activeOps.filter(
        item =>
          item.latestFai?.status !== 'APPROVED' && item.latestFai?.status !== 'CONDITIONAL',
      ).length,
    [activeOps],
  );
  const dieAlertTotal = diePm.summary.overdueCount + diePm.summary.warningCount;

  const formatTimerClock = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${toPersianDigits(String(m).padStart(2, '0'))}:${toPersianDigits(String(s).padStart(2, '0'))}`;
  };

  if (loading) {
    return (
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-8 text-center text-sm text-[var(--fiori-text-secondary)]">
        در حال بارگذاری کیوسک کف کارخانه، شمارشگر ضرب قالب‌ها و کارنامه شیفت...
      </div>
    );
  }

  return (
    <div className="space-y-3 text-right" dir="rtl">
      {/* Top Sub-Navigation & Utility Bar */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-2.5 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab('KIOSK')}
            className={`min-h-[40px] px-3.5 py-2 rounded-[var(--fiori-radius-sm)] text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer ${
              subTab === 'KIOSK'
                ? 'bg-[var(--fiori-brand)] text-white'
                : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)] border border-[var(--fiori-border-default)]'
            }`}
          >
            <Hammer className="w-4 h-4" />
            <span>کیوسک ثبت سریع اپراتور و توقفات</span>
            {activeOps.length > 0 && (
              <span
                className={`px-1.5 py-0.5 rounded text-[11px] tabular-nums ${
                  subTab === 'KIOSK'
                    ? 'bg-white/20 text-white'
                    : 'bg-white text-[var(--fiori-text-secondary)] border border-[var(--fiori-border-default)]'
                }`}
              >
                {toPersianDigits(activeOps.length)}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSubTab('DIE_PM')}
            className={`min-h-[40px] px-3.5 py-2 rounded-[var(--fiori-radius-sm)] text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer ${
              subTab === 'DIE_PM'
                ? 'bg-[var(--fiori-brand)] text-white'
                : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)] border border-[var(--fiori-border-default)]'
            }`}
          >
            <Wrench className="w-4 h-4" />
            <span>عمر ضربه قالب‌ها و نت پیشگیرانه (PM)</span>
            {dieAlertTotal > 0 && (
              <span
                className={`px-1.5 py-0.5 rounded text-[11px] tabular-nums font-bold ${
                  subTab === 'DIE_PM'
                    ? 'bg-white/20 text-white'
                    : 'bg-amber-50 text-amber-800 border border-amber-300'
                }`}
              >
                {toPersianDigits(dieAlertTotal)} هشدار
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSubTab('SHIFT_SCORECARD')}
            className={`min-h-[40px] px-3.5 py-2 rounded-[var(--fiori-radius-sm)] text-xs font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer ${
              subTab === 'SHIFT_SCORECARD'
                ? 'bg-[var(--fiori-brand)] text-white'
                : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)] border border-[var(--fiori-border-default)]'
            }`}
          >
            <Award className="w-4 h-4" />
            <span>کارنامه شیفتی اپراتورها و سوابق FAI</span>
          </button>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <PartDisplayModeToggle compact size="xs" />
          <button
            type="button"
            onClick={() => void loadAllData(true)}
            disabled={refreshing}
            className="min-h-[36px] px-3 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white hover:bg-[var(--fiori-bg-hover)] text-xs font-medium text-[var(--fiori-text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>بروزرسانی</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          className={`rounded-[var(--fiori-radius-md)] border px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs font-medium print:hidden ${
            banner.tone === 'success'
              ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
              : banner.tone === 'warning'
                ? 'bg-amber-50 border-amber-300 text-amber-900'
                : 'bg-rose-50 border-rose-300 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-1 rounded hover:bg-black/5 cursor-pointer"
            aria-label="بستن پیام"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ================================================================== */}
      {/* SUB-TAB 1: TABLET & PC OPERATOR TOUCH KIOSK + FAI + DOWNTIME       */}
      {/* ================================================================== */}
      {subTab === 'KIOSK' && (
        <div className="space-y-3">
          {/* 4-Column Flat KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
              <div className="text-[11px] text-[var(--fiori-text-secondary)]">مراحل آماده اجرا در کارگاه</div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-xl font-bold text-[var(--fiori-text-primary)] tabular-nums">
                  {toPersianDigits(activeOps.length)}
                </span>
                <span className="text-[11px] text-[var(--fiori-text-secondary)]">عملیات فعال</span>
              </div>
            </div>
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
              <div className="text-[11px] text-[var(--fiori-text-secondary)]">منتظر بازرسی قطعه اول (FAI)</div>
              <div className="mt-1 flex items-baseline justify-between">
                <span
                  className={`text-xl font-bold tabular-nums ${
                    pendingFaiOpsCount > 0 ? 'text-amber-700' : 'text-emerald-700'
                  }`}
                >
                  {toPersianDigits(pendingFaiOpsCount)}
                </span>
                <span className="text-[11px] text-[var(--fiori-text-secondary)]">مجوز شروع خط</span>
              </div>
            </div>
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
              <div className="text-[11px] text-[var(--fiori-text-secondary)]">هشدار سرویس قالب (PM)</div>
              <div className="mt-1 flex items-baseline justify-between">
                <span
                  className={`text-xl font-bold tabular-nums ${
                    diePm.summary.overdueCount > 0
                      ? 'text-rose-700'
                      : diePm.summary.warningCount > 0
                        ? 'text-amber-700'
                        : 'text-emerald-700'
                  }`}
                >
                  {toPersianDigits(dieAlertTotal)}
                </span>
                <button
                  type="button"
                  onClick={() => setSubTab('DIE_PM')}
                  className="text-[11px] font-semibold text-[var(--fiori-brand)] hover:underline cursor-pointer"
                >
                  مشاهده قالب‌ها
                </button>
              </div>
            </div>
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
              <div className="text-[11px] text-[var(--fiori-text-secondary)]">مجموع توقفات ثبت‌شده</div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-xl font-bold text-[var(--fiori-text-primary)] tabular-nums">
                  {toPersianDigits(formatNumber(todayDowntimeMinutes))}
                </span>
                <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                  دقیقه ({toPersianDigits(downtimeEvents.length)} مورد)
                </span>
              </div>
            </div>
          </div>

          {/* Kiosk Session Selector Bar (Shift + Operator + Search) */}
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3 grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
            <div className="md:col-span-3">
              <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                شیفت کاری فعال
              </label>
              <select
                value={selectedShift.id}
                onChange={e => setSelectedShiftId(e.target.value)}
                className="w-full min-h-[42px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs font-semibold text-[var(--fiori-text-primary)]"
              >
                {shifts.map(sh => (
                  <option key={sh.id} value={sh.id}>
                    {sh.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                نام اپراتور خط
              </label>
              <input
                type="text"
                list="kiosk-operator-list"
                value={operatorName}
                onChange={e => setOperatorName(e.target.value)}
                placeholder="نام اپراتور..."
                className="w-full min-h-[42px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs font-semibold text-[var(--fiori-text-primary)]"
              />
              <datalist id="kiosk-operator-list">
                {operatorOptions.map(name => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>

            <div className="md:col-span-4 relative">
              <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                جستجوی سریع دستور کار، قطعه، ایستگاه یا قالب
              </label>
              <div className="relative">
                <Search className="w-4 h-4 text-[var(--fiori-text-secondary)] absolute right-3 top-3" />
                <input
                  type="text"
                  value={opSearch}
                  onChange={e => setOpSearch(e.target.value)}
                  placeholder="کد MO، نام قطعه، پرس یا کد قالب..."
                  className="w-full min-h-[42px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] pr-9 pl-3 text-xs text-[var(--fiori-text-primary)]"
                />
              </div>
            </div>

            <div className="md:col-span-2 flex items-center h-[42px]">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-[var(--fiori-text-primary)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showAllIncompleteOps}
                  onChange={e => setShowAllIncompleteOps(e.target.checked)}
                  className="w-4 h-4 accent-[var(--fiori-brand)] cursor-pointer"
                />
                <span>همه مراحل ناتمام</span>
              </label>
            </div>
          </div>

          {/* Main 12-Col Kiosk Workspace */}
          {activeOps.length === 0 ? (
            <EmptyState
              title="عملیات آماده اجرا در کف کارخانه یافت نشد"
              description="برای ثبت سریع تولید در کیوسک، ابتدا یک دستور ساخت (MO) صادر و مرحله اول را شارژ کنید یا گزینه «همه مراحل ناتمام» را فعال نمایید."
            />
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
              {/* Right Column (5 cols): Touch Operation Queue */}
              <div className="lg:col-span-5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
                <div className="px-3.5 py-2.5 border-b border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between">
                  <span className="text-xs font-bold text-[var(--fiori-text-primary)]">
                    صف عملیات فعال کارگاه ({toPersianDigits(activeOps.length)})
                  </span>
                  <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                    یک ردیف را لمس کنید
                  </span>
                </div>
                <div className="divide-y divide-[var(--fiori-border-subtle)] max-h-[680px] overflow-y-auto">
                  {activeOps.map(item => {
                    const key = `${item.mo.id}::${item.op.id}`;
                    const isSelected = key === selectedOpKey;
                    const displayPart = formatPartLabel(
                      item.mo.partId,
                      item.mo.partCode,
                      item.mo.partName,
                    );
                    const faiOk =
                      item.latestFai?.status === 'APPROVED' ||
                      item.latestFai?.status === 'CONDITIONAL';
                    const dieAlert = item.linkedDie?.pmAlertLevel || 'OK';

                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSelectedOpKey(key)}
                        className={`w-full text-right p-3.5 transition-colors cursor-pointer block ${
                          isSelected
                            ? 'bg-[var(--fiori-brand-bg)] border-r-4 border-r-[var(--fiori-brand)]'
                            : 'hover:bg-[var(--fiori-bg-hover)] bg-white'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-[var(--fiori-text-primary)] truncate">
                              {displayPart}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[var(--fiori-text-secondary)] flex items-center gap-1.5 flex-wrap tabular-nums">
                              <span className="font-mono font-semibold text-[var(--fiori-brand)]">
                                {item.mo.moNumber}
                              </span>
                              <span>·</span>
                              <span className="font-semibold">
                                OP{toPersianDigits(item.op.stepNumber)}: {item.op.stepName}
                              </span>
                            </div>
                          </div>
                          <div className="text-left shrink-0">
                            <div className="text-xs font-bold text-[var(--fiori-text-primary)] tabular-nums">
                              {toPersianDigits(formatNumber(item.availableQueue))}
                            </div>
                            <div className="text-[10px] text-[var(--fiori-text-secondary)]">صف آماده</div>
                          </div>
                        </div>

                        <div className="mt-2 flex items-center justify-between gap-2 flex-wrap text-[11px]">
                          <span className="text-[var(--fiori-text-secondary)]">
                            {item.op.machineName || 'دستگاه نامشخص'}
                            {item.linkedDie ? ` · قالب ${item.linkedDie.code}` : ''}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                                faiOk
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : item.latestFai?.status === 'REJECTED'
                                    ? 'bg-rose-50 text-rose-800 border-rose-200'
                                    : 'bg-amber-50 text-amber-800 border-amber-200'
                              }`}
                            >
                              {faiOk
                                ? 'FAI تایید شد'
                                : item.latestFai?.status === 'REJECTED'
                                  ? 'FAI مردود'
                                  : 'نیاز به FAI'}
                            </span>
                            {dieAlert !== 'OK' && (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                                  dieAlert === 'OVERDUE'
                                    ? 'bg-rose-50 text-rose-800 border-rose-300'
                                    : 'bg-amber-50 text-amber-800 border-amber-300'
                                }`}
                              >
                                {dieAlert === 'OVERDUE' ? 'سرویس فوری قالب' : 'نزدیک PM قالب'}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Left Column (7 cols): Touch Execution Console + Soft Gates + Downtime */}
              {selectedItem && (
                <div className="lg:col-span-7 space-y-3">
                  {/* Selected Operation Header + Soft Gate Warnings + Production Form */}
                  <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-4 space-y-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[var(--fiori-border-subtle)]">
                      <div>
                        <div className="text-sm font-bold text-[var(--fiori-text-primary)]">
                          {formatPartLabel(
                            selectedItem.mo.partId,
                            selectedItem.mo.partCode,
                            selectedItem.mo.partName,
                          )}
                        </div>
                        <div className="mt-1 text-xs text-[var(--fiori-text-secondary)] flex items-center gap-2 flex-wrap tabular-nums">
                          <span className="font-mono font-semibold text-[var(--fiori-brand)]">
                            {selectedItem.mo.moNumber}
                          </span>
                          <span>·</span>
                          <span>
                            مرحله OP{toPersianDigits(selectedItem.op.stepNumber)} ({selectedItem.op.stepName})
                          </span>
                          <span>·</span>
                          <span>دستگاه: {selectedItem.op.machineName || 'تخصیص‌نیافته'}</span>
                          <span>·</span>
                          <span>
                            تولید تاکنون: {toPersianDigits(formatNumber(selectedItem.op.goodOutputQty))} از{' '}
                            {toPersianDigits(formatNumber(selectedItem.targetQty))}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setFaiModalOpen(true)}
                        className="min-h-[40px] px-3 py-2 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)] hover:bg-[var(--fiori-bg-selected)] text-[var(--fiori-brand)] text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <ClipboardCheck className="w-4 h-4" />
                        <span>
                          {selectedItem.latestFai ? 'ثبت مجدد بازرسی قطعه اول (FAI)' : 'ثبت بازرسی قطعه اول (FAI)'}
                        </span>
                      </button>
                    </div>

                    {/* SOFT GATE 1: First-Article Inspection (FAI) Warning with Supervisor Override */}
                    {needsFaiSoftGate && (
                      <div className="rounded-[var(--fiori-radius-md)] border border-amber-300 bg-amber-50/90 p-3 space-y-2">
                        <div className="flex items-start justify-between gap-2 flex-wrap">
                          <div className="flex items-start gap-2">
                            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                            <div className="text-xs text-amber-950">
                              <div className="font-bold">
                                {faiStatusForSelected === 'REJECTED'
                                  ? 'هشدار کیفی: قطعه اول (FAI) این مرحله مردود ثبت شده است'
                                  : 'هشدار شروع خط: هنوز بازرسی قطعه اول (FAI) برای این مرحله تایید نشده است'}
                              </div>
                              <div className="mt-0.5 text-[11px] text-amber-900">
                                برای جلوگیری از تولید ضایعات سری، ابتدا قطعه اول را تایید کنید یا با مسئولیت سرپرست خط ادامه دهید.
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setFaiModalOpen(true)}
                            className="min-h-[34px] px-2.5 py-1 rounded bg-amber-700 hover:bg-amber-800 text-white text-[11px] font-semibold cursor-pointer"
                          >
                            انجام بازرسی FAI
                          </button>
                        </div>

                        <label className="flex items-center gap-2 pt-2 border-t border-amber-200 text-xs font-semibold text-amber-950 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={faiOverrideChecked}
                            onChange={e => setFaiOverrideChecked(e.target.checked)}
                            className="w-4 h-4 accent-amber-700 cursor-pointer"
                          />
                          <span>ادامه ثبت تولید بدون تایید FAI با مسئولیت و تایید سرپرست خط (Override)</span>
                        </label>
                      </div>
                    )}

                    {/* SOFT GATE 2: Die PM Warning / Overdue with Supervisor Override */}
                    {needsDiePmSoftGate && activeDieForSelectedOp && (
                      <div
                        className={`rounded-[var(--fiori-radius-md)] border p-3 space-y-2 ${
                          diePmAlertForSelected === 'OVERDUE'
                            ? 'border-rose-300 bg-rose-50/90 text-rose-950'
                            : 'border-amber-300 bg-amber-50/90 text-amber-950'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2 flex-wrap">
                          <div className="flex items-start gap-2">
                            <Wrench
                              className={`w-4 h-4 shrink-0 mt-0.5 ${
                                diePmAlertForSelected === 'OVERDUE' ? 'text-rose-700' : 'text-amber-700'
                              }`}
                            />
                            <div className="text-xs">
                              <div className="font-bold">
                                {diePmAlertForSelected === 'OVERDUE'
                                  ? `هشدار نت قالب: قالب ${activeDieForSelectedOp.code} از سقف سرویس دوره‌ای عبور کرده است`
                                  : `یادآور نت قالب: قالب ${activeDieForSelectedOp.code} به موعد تیزکاری و سرویس نزدیک است`}
                              </div>
                              <div className="mt-0.5 text-[11px] tabular-nums">
                                کارکرد از آخرین سرویس:{' '}
                                <strong>
                                  {toPersianDigits(formatNumber(activeDieForSelectedOp.strokesSinceLastPm))}
                                </strong>{' '}
                                از{' '}
                                <strong>
                                  {toPersianDigits(formatNumber(activeDieForSelectedOp.pmIntervalStrokes))}
                                </strong>{' '}
                                ضرب ({toPersianDigits(activeDieForSelectedOp.pmUsagePercent)}٪)
                                {activeDieForSelectedOp.remainingUntilPm > 0
                                  ? ` · باقیمانده: ${toPersianDigits(
                                      formatNumber(activeDieForSelectedOp.remainingUntilPm),
                                    )} ضرب`
                                  : ` · اضافه کارکرد: ${toPersianDigits(
                                      formatNumber(Math.abs(activeDieForSelectedOp.remainingUntilPm)),
                                    )} ضرب`}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setPmModalDie(activeDieForSelectedOp);
                              setPmNewInterval(String(activeDieForSelectedOp.pmIntervalStrokes));
                            }}
                            className={`min-h-[34px] px-2.5 py-1 rounded text-white text-[11px] font-semibold cursor-pointer ${
                              diePmAlertForSelected === 'OVERDUE'
                                ? 'bg-rose-700 hover:bg-rose-800'
                                : 'bg-amber-700 hover:bg-amber-800'
                            }`}
                          >
                            ثبت سرویس قالب
                          </button>
                        </div>

                        <label className="flex items-center gap-2 pt-2 border-t border-black/10 text-xs font-semibold cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={diePmOverrideChecked}
                            onChange={e => setDiePmOverrideChecked(e.target.checked)}
                            className="w-4 h-4 accent-rose-700 cursor-pointer"
                          />
                          <span>تایید سرپرست خط برای ادامه کار با قالب تا پایان شیفت (Override)</span>
                        </label>
                      </div>
                    )}

                    {/* Supervisor Name input if any override checked */}
                    {(faiOverrideChecked || diePmOverrideChecked) && (
                      <div className="flex items-center gap-2 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] px-3 py-2">
                        <span className="text-[11px] font-semibold text-[var(--fiori-text-secondary)] whitespace-nowrap">
                          نام سرپرست تاییدکننده مجوز (Override):
                        </span>
                        <input
                          type="text"
                          value={supervisorOverrideName}
                          onChange={e => setSupervisorOverrideName(e.target.value)}
                          className="flex-1 bg-white border border-[var(--fiori-border-input)] rounded px-2.5 py-1 text-xs font-semibold"
                        />
                      </div>
                    )}

                    {/* Production Posting Touch Form */}
                    <form onSubmit={handleSubmitProduction} className="space-y-3.5">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {/* Good Qty Touch Block */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-bold text-[var(--fiori-text-primary)]">
                            تعداد قطعه سالم تولیدشده (PCS)
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={goodQty}
                            onChange={e => setGoodQty(e.target.value)}
                            placeholder="مثلاً ۲۵۰"
                            className="w-full min-h-[46px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-base font-bold text-[var(--fiori-text-primary)] tabular-nums"
                          />
                          <div className="grid grid-cols-5 gap-1">
                            {[10, 50, 100, 500].map(val => (
                              <button
                                key={val}
                                type="button"
                                onClick={() => bumpGoodQty(val)}
                                className="min-h-[38px] rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-bg-hover)] text-xs font-bold text-[var(--fiori-text-primary)] tabular-nums cursor-pointer"
                              >
                                +{toPersianDigits(val)}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => setGoodQty(String(Math.max(0, selectedItem.availableQueue)))}
                              className="min-h-[38px] rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)] hover:bg-[var(--fiori-bg-selected)] text-[11px] font-bold text-[var(--fiori-brand)] cursor-pointer"
                            >
                              کل صف
                            </button>
                          </div>
                        </div>

                        {/* Scrap Qty Touch Block */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-bold text-[var(--fiori-text-primary)]">
                            تعداد ضایعات (Scrap)
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={scrapQty}
                            onChange={e => setScrapQty(e.target.value)}
                            className="w-full min-h-[46px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-base font-bold text-rose-700 tabular-nums"
                          />
                          <div className="grid grid-cols-4 gap-1">
                            {[1, 5, 10].map(val => (
                              <button
                                key={val}
                                type="button"
                                onClick={() => bumpScrapQty(val)}
                                className="min-h-[38px] rounded-[var(--fiori-radius-sm)] border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-bold text-rose-800 tabular-nums cursor-pointer"
                              >
                                +{toPersianDigits(val)}
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => setScrapQty('0')}
                              className="min-h-[38px] rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white hover:bg-[var(--fiori-bg-hover)] text-xs font-medium text-[var(--fiori-text-secondary)] cursor-pointer"
                            >
                              صفر
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        {/* Linked Die selector for Automatic Stroke Counting */}
                        <div>
                          <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                            قالب متصل (شمارشگر خودکار ضرب قالب)
                          </label>
                          <select
                            value={selectedDieId}
                            onChange={e => setSelectedDieId(e.target.value)}
                            className="w-full min-h-[42px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 text-xs text-[var(--fiori-text-primary)]"
                          >
                            <option value="">بدون قالب / تشخیص خودکار بر اساس قطعه</option>
                            {diePm.dies.map(d => (
                              <option key={d.id} value={d.id}>
                                {d.code} — {d.name} ({toPersianDigits(d.pmUsagePercent)}٪ دوره PM)
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Scrap Reason */}
                        <div>
                          <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                            علت ضایعات (در صورت ثبت ضایعات)
                          </label>
                          <select
                            value={scrapReason}
                            onChange={e => setScrapReason(e.target.value)}
                            className="w-full min-h-[42px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 text-xs text-[var(--fiori-text-primary)]"
                          >
                            {SCRAP_REASONS.map(r => (
                              <option key={r.code} value={r.code}>
                                {r.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div>
                        <input
                          type="text"
                          value={prodNotes}
                          onChange={e => setProdNotes(e.target.value)}
                          placeholder="توضیحات اپراتور (اختیاری)..."
                          className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs text-[var(--fiori-text-primary)]"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={submittingProd || isBlockedBySoftGate}
                        className={`w-full min-h-[48px] rounded-[var(--fiori-radius-sm)] font-bold text-sm inline-flex items-center justify-center gap-2 transition-colors ${
                          submittingProd || isBlockedBySoftGate
                            ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
                            : 'bg-[var(--fiori-brand)] hover:opacity-95 text-white cursor-pointer'
                        }`}
                      >
                        <CheckCircle2 className="w-5 h-5" />
                        <span>
                          {submittingProd
                            ? 'در حال ثبت تولید و به‌روزرسانی ضرب قالب...'
                            : isBlockedBySoftGate
                              ? 'برای ثبت تولید، ابتدا هشدار بالا را تایید یا برطرف کنید'
                              : 'ثبت تولید و به‌روزرسانی خودکار ضرب قالب'}
                        </span>
                      </button>
                    </form>
                  </div>

                  {/* Quick One-Tap Shop-Floor Downtime Logger + Stopwatch */}
                  <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--fiori-border-subtle)]">
                      <div className="flex items-center gap-2">
                        <Timer className="w-4 h-4 text-rose-700" />
                        <span className="text-xs font-bold text-[var(--fiori-text-primary)]">
                          ثبت سریع توقف خط و زمان‌سنج زنده ({selectedItem.op.machineName || 'خط تولید'})
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        {timerStartedAt ? (
                          <>
                            <span className="px-2.5 py-1 rounded bg-rose-50 border border-rose-300 text-rose-800 text-xs font-bold tabular-nums">
                              {formatTimerClock(timerElapsedSec)}
                            </span>
                            <button
                              type="button"
                              onClick={handleStopStopwatch}
                              className="min-h-[34px] px-3 py-1 rounded bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <Square className="w-3.5 h-3.5" />
                              <span>توقف و ثبت زمان</span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setTimerStartedAt(Date.now());
                              setTimerElapsedSec(0);
                            }}
                            className="min-h-[34px] px-3 py-1 rounded border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" />
                            <span>شروع زمان‌سنج توقف</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <form onSubmit={handleSubmitDowntime} className="space-y-3">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                        {(downtimeReasons.length > 0
                          ? downtimeReasons
                          : [
                              { code: 'DIE_CHANGE_SMED', labelFa: 'تعویض قالب (SMED)', isPlanned: true },
                              { code: 'DIE_FAILURE', labelFa: 'نقص قالب / سنبه', isPlanned: false },
                              { code: 'PRESS_MECHANICAL', labelFa: 'خرابی پرس', isPlanned: false },
                              { code: 'COIL_CHANGE', labelFa: 'تعویض رول ورق', isPlanned: true },
                            ]
                        ).map(reason => {
                          const active = dtReasonCode === reason.code;
                          return (
                            <button
                              key={reason.code}
                              type="button"
                              onClick={() => setDtReasonCode(reason.code)}
                              className={`min-h-[42px] px-2 py-1.5 rounded-[var(--fiori-radius-sm)] border text-[11px] font-semibold text-center transition-colors cursor-pointer ${
                                active
                                  ? 'bg-rose-700 text-white border-rose-700'
                                  : 'bg-white text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
                              }`}
                            >
                              {reason.labelFa}
                            </button>
                          );
                        })}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                        <div className="sm:col-span-4 flex items-center gap-1">
                          {[10, 15, 30, 60].map(m => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => setDtMinutes(String(m))}
                              className={`flex-1 min-h-[40px] rounded-[var(--fiori-radius-sm)] border text-xs font-bold tabular-nums cursor-pointer ${
                                Number(dtMinutes) === m
                                  ? 'bg-[var(--fiori-brand-bg)] border-[var(--fiori-brand)] text-[var(--fiori-brand)]'
                                  : 'bg-white border-[var(--fiori-border-default)] text-[var(--fiori-text-primary)]'
                              }`}
                            >
                              {toPersianDigits(m)}د
                            </button>
                          ))}
                        </div>
                        <div className="sm:col-span-2">
                          <input
                            type="number"
                            min={1}
                            max={1440}
                            value={dtMinutes}
                            onChange={e => setDtMinutes(e.target.value)}
                            className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 text-xs font-bold text-center tabular-nums"
                            aria-label="مدت توقف به دقیقه"
                          />
                        </div>
                        <div className="sm:col-span-4">
                          <input
                            type="text"
                            value={dtNotes}
                            onChange={e => setDtNotes(e.target.value)}
                            placeholder="شرح کوتاه علت توقف..."
                            className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 text-xs"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <button
                            type="submit"
                            disabled={submittingDt}
                            className="w-full min-h-[40px] rounded-[var(--fiori-radius-sm)] bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold inline-flex items-center justify-center gap-1 cursor-pointer"
                          >
                            <Pause className="w-3.5 h-3.5" />
                            <span>{submittingDt ? '...' : 'ثبت توقف'}</span>
                          </button>
                        </div>
                      </div>
                    </form>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* SUB-TAB 2: AUTOMATIC DIE STROKE COUNTER & PREVENTIVE MAINTENANCE   */}
      {/* ================================================================== */}
      {subTab === 'DIE_PM' && (
        <div className="space-y-3">
          {/* 4-Column Flat KPI Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
              <div className="text-[11px] text-[var(--fiori-text-secondary)]">کل قالب‌های تحت پایش</div>
              <div className="mt-1 text-xl font-bold text-[var(--fiori-text-primary)] tabular-nums">
                {toPersianDigits(diePm.summary.totalDies)}
              </div>
            </div>
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
              <div className="text-[11px] text-[var(--fiori-text-secondary)]">نیازمند سرویس / تیزکاری فوری (۱۰۰٪+)</div>
              <div
                className={`mt-1 text-xl font-bold tabular-nums ${
                  diePm.summary.overdueCount > 0 ? 'text-rose-700' : 'text-emerald-700'
                }`}
              >
                {toPersianDigits(diePm.summary.overdueCount)}
              </div>
            </div>
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
              <div className="text-[11px] text-[var(--fiori-text-secondary)]">نزدیک موعد سرویس (۸۵٪ تا ۹۹٪)</div>
              <div
                className={`mt-1 text-xl font-bold tabular-nums ${
                  diePm.summary.warningCount > 0 ? 'text-amber-700' : 'text-[var(--fiori-text-primary)]'
                }`}
              >
                {toPersianDigits(diePm.summary.warningCount)}
              </div>
            </div>
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
              <div className="text-[11px] text-[var(--fiori-text-secondary)]">مجموع کل ضرب‌های ثبت‌شده</div>
              <div className="mt-1 text-xl font-bold text-[var(--fiori-brand)] tabular-nums">
                {toPersianDigits(formatNumber(diePm.summary.totalStrokesLogged))}
              </div>
            </div>
          </div>

          {/* Search & Alert Filter Bar */}
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-[var(--fiori-text-secondary)] absolute right-3 top-2.5" />
              <input
                type="text"
                value={dieSearch}
                onChange={e => setDieSearch(e.target.value)}
                placeholder="جستجوی کد قالب، نام قالب یا قطعه مرتبط..."
                className="w-full min-h-[38px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] pr-9 pl-3 text-xs"
              />
            </div>
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: 'ALL', label: 'همه قالب‌ها' },
                  { id: 'OVERDUE', label: 'سرویس فوری' },
                  { id: 'WARNING', label: 'نزدیک سرویس' },
                  { id: 'OK', label: 'عادی' },
                ] as const
              ).map(f => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setDieAlertFilter(f.id)}
                  className={`min-h-[36px] px-3 py-1 rounded-[var(--fiori-radius-sm)] text-xs font-semibold border cursor-pointer ${
                    dieAlertFilter === f.id
                      ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                      : 'bg-white text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {/* Dies PM Status Table */}
          {filteredDies.length === 0 ? (
            <EmptyState
              title="قالبی مطابق با فیلتر یافت نشد"
              description="فیلتر جستجو را پاک کنید یا قالب‌های جدید را در بخش اطلاعات پایه تعریف نمایید."
            />
          ) : (
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]">
                    <th className="py-2.5 px-3 text-right font-semibold">کد و نام قالب</th>
                    <th className="py-2.5 px-3 text-right font-semibold">قطعه مرتبط</th>
                    <th className="py-2.5 px-3 text-right font-semibold">وضعیت دوره سرویس (PM)</th>
                    <th className="py-2.5 px-3 text-right font-semibold">کارکرد کل / عمر هدف</th>
                    <th className="py-2.5 px-3 text-right font-semibold">آخرین سرویس</th>
                    <th className="py-2.5 px-3 text-left font-semibold">اقدامات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                  {filteredDies.map(die => {
                    const isExpanded = expandedDieId === die.id;
                    const barColor =
                      die.pmAlertLevel === 'OVERDUE'
                        ? 'bg-rose-600'
                        : die.pmAlertLevel === 'WARNING'
                          ? 'bg-amber-500'
                          : 'bg-emerald-600';

                    return (
                      <React.Fragment key={die.id}>
                        <tr className="hover:bg-[var(--fiori-bg-hover)]">
                          <td className="py-3 px-3 align-top">
                            <div className="font-bold text-[var(--fiori-text-primary)]">{die.name}</div>
                            <div className="text-[11px] text-[var(--fiori-text-secondary)] font-mono">
                              {die.code} · {die.location}
                            </div>
                          </td>
                          <td className="py-3 px-3 align-top">
                            {die.partName || die.partCode ? (
                              <div>
                                <div className="font-medium text-[var(--fiori-text-primary)]">
                                  {formatPartLabel(die.partId, die.partCode, die.partName)}
                                </div>
                                {die.partCode && (
                                  <div className="text-[11px] font-mono text-[var(--fiori-text-secondary)]">
                                    {die.partCode}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-[var(--fiori-text-secondary)]">—</span>
                            )}
                          </td>
                          <td className="py-3 px-3 align-top min-w-[230px]">
                            <div className="flex items-center justify-between gap-2 text-[11px] tabular-nums mb-1">
                              <span className="font-semibold text-[var(--fiori-text-primary)]">
                                {toPersianDigits(formatNumber(die.strokesSinceLastPm))} /{' '}
                                {toPersianDigits(formatNumber(die.pmIntervalStrokes))} ضرب
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded font-bold border text-[10px] ${
                                  die.pmAlertLevel === 'OVERDUE'
                                    ? 'bg-rose-50 text-rose-800 border-rose-300'
                                    : die.pmAlertLevel === 'WARNING'
                                      ? 'bg-amber-50 text-amber-800 border-amber-300'
                                      : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                }`}
                              >
                                {toPersianDigits(die.pmUsagePercent)}٪
                              </span>
                            </div>
                            <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                              <div
                                className={`h-full ${barColor} transition-all`}
                                style={{ width: `${Math.min(100, die.pmUsagePercent)}%` }}
                              />
                            </div>
                            <div className="mt-1 text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                              {die.remainingUntilPm > 0
                                ? `باقیمانده تا سرویس: ${toPersianDigits(formatNumber(die.remainingUntilPm))} ضرب`
                                : `تاخیر سرویس: ${toPersianDigits(
                                    formatNumber(Math.abs(die.remainingUntilPm)),
                                  )} ضرب`}
                            </div>
                          </td>
                          <td className="py-3 px-3 align-top tabular-nums">
                            <div className="font-semibold text-[var(--fiori-text-primary)]">
                              {toPersianDigits(formatNumber(die.currentStrokes))} ضرب
                            </div>
                            <div className="text-[11px] text-[var(--fiori-text-secondary)]">
                              سقف کل: {toPersianDigits(formatNumber(die.totalStrokeTarget))} ({toPersianDigits(die.lifeUsagePercent)}٪)
                            </div>
                          </td>
                          <td className="py-3 px-3 align-top">
                            {die.lastPmDate ? (
                              <div>
                                <div className="font-medium text-[var(--fiori-text-primary)] tabular-nums">
                                  {formatToJalali(die.lastPmDate)}
                                </div>
                                <div className="text-[11px] text-[var(--fiori-text-secondary)]">
                                  {die.lastPmBy || 'قالب‌سازی'}
                                </div>
                              </div>
                            ) : (
                              <span className="text-[var(--fiori-text-secondary)]">ثبت نشده</span>
                            )}
                          </td>
                          <td className="py-3 px-3 align-top text-left whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setPmModalDie(die);
                                  setPmNewInterval(String(die.pmIntervalStrokes));
                                }}
                                className="min-h-[34px] px-2.5 py-1 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)] hover:opacity-95 text-white text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Wrench className="w-3.5 h-3.5" />
                                <span>ثبت سرویس PM</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setConfigModalDie(die);
                                  setConfigInterval(String(die.pmIntervalStrokes));
                                  setConfigCurrentStrokes(String(die.currentStrokes));
                                }}
                                className="min-h-[34px] px-2 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)] text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                                title="تنظیم دوره سرویس و کالیبراسیون ضرب"
                              >
                                <Settings2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setExpandedDieId(isExpanded ? null : die.id)}
                                className="min-h-[34px] px-2 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-secondary)] inline-flex items-center gap-1 text-[11px] cursor-pointer"
                                title="تاریخچه سرویس‌های قالب"
                              >
                                <span>سوابق ({toPersianDigits(die.history.length)})</span>
                                {isExpanded ? (
                                  <ChevronUp className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-[var(--fiori-bg-subtle)]">
                            <td colSpan={6} className="px-4 py-3">
                              <div className="text-[11px] font-bold text-[var(--fiori-text-primary)] mb-2">
                                تاریخچه سرویس و تیزکاری قالب {die.code}
                              </div>
                              {die.history.length === 0 ? (
                                <div className="text-[11px] text-[var(--fiori-text-secondary)]">
                                  هنوز سابقه سرویسی برای این قالب ثبت نشده است.
                                </div>
                              ) : (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                  {die.history.map(h => (
                                    <div
                                      key={h.id}
                                      className="bg-white border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-2.5 text-[11px] flex items-start justify-between gap-2"
                                    >
                                      <div>
                                        <div className="font-bold text-[var(--fiori-text-primary)]">
                                          {h.serviceTypeFa}
                                        </div>
                                        <div className="text-[var(--fiori-text-secondary)] mt-0.5">
                                          مجری: {h.performedBy} · در ضرب{' '}
                                          <span className="tabular-nums font-semibold">
                                            {toPersianDigits(formatNumber(h.strokesAtService))}
                                          </span>
                                        </div>
                                        {h.notes && (
                                          <div className="text-[var(--fiori-text-secondary)] mt-1">{h.notes}</div>
                                        )}
                                      </div>
                                      <span className="text-[10px] text-[var(--fiori-text-secondary)] tabular-nums shrink-0">
                                        {formatToJalali(h.performedAt)}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* SUB-TAB 3: SHIFT OPERATOR SCORECARD & FAI / DOWNTIME AUDIT         */}
      {/* ================================================================== */}
      {subTab === 'SHIFT_SCORECARD' && (
        <div className="space-y-3">
          {/* Filters + Export / Print Bar */}
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-2.5 flex flex-wrap items-center justify-between gap-2 print:hidden">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-[var(--fiori-text-secondary)]">از تاریخ:</span>
                <input
                  type="date"
                  value={scoreDateFrom}
                  onChange={e => setScoreDateFrom(e.target.value)}
                  className="bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1.5 text-xs"
                />
              </div>
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-[var(--fiori-text-secondary)]">تا تاریخ:</span>
                <input
                  type="date"
                  value={scoreDateTo}
                  onChange={e => setScoreDateTo(e.target.value)}
                  className="bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1.5 text-xs"
                />
              </div>
              <select
                value={scoreShiftFilter}
                onChange={e => setScoreShiftFilter(e.target.value)}
                className="bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs font-semibold"
              >
                <option value="ALL">همه شیفت‌ها</option>
                <option value="صبح">شیفت صبح</option>
                <option value="عصر">شیفت عصر</option>
                <option value="شب">شیفت شب</option>
              </select>
              <button
                type="button"
                onClick={() => void fetchScorecard(scoreDateFrom, scoreDateTo, scoreShiftFilter)}
                className="min-h-[34px] px-3 py-1 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)] text-white text-xs font-semibold cursor-pointer"
              >
                اعمال فیلتر
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleExportScorecardCsv}
                disabled={!scorecard || scorecard.operators.length === 0}
                className="min-h-[34px] px-3 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white hover:bg-[var(--fiori-bg-hover)] text-xs font-semibold text-[var(--fiori-text-primary)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>خروجی CSV</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="min-h-[34px] px-3 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white hover:bg-[var(--fiori-bg-hover)] text-xs font-semibold text-[var(--fiori-text-primary)] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>چاپ A4</span>
              </button>
            </div>
          </div>

          {scorecard && (
            <>
              {/* 4-Column Flat Summary KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">کل تولید سالم شیفت‌ها</div>
                  <div className="mt-1 text-xl font-bold text-emerald-700 tabular-nums">
                    {toPersianDigits(formatNumber(scorecard.summary.totalGoodQty))}{' '}
                    <span className="text-xs font-normal text-[var(--fiori-text-secondary)]">عدد</span>
                  </div>
                </div>
                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">ضایعات کل و نرخ کیفی</div>
                  <div className="mt-1 flex items-baseline justify-between tabular-nums">
                    <span className="text-xl font-bold text-rose-700">
                      {toPersianDigits(formatNumber(scorecard.summary.totalScrapQty))}
                    </span>
                    <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">
                      {toPersianDigits(scorecard.summary.overallScrapRatePercent)}٪ ضایعات
                    </span>
                  </div>
                </div>
                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">مجموع توقفات ثبت‌شده</div>
                  <div className="mt-1 flex items-baseline justify-between tabular-nums">
                    <span className="text-xl font-bold text-[var(--fiori-text-primary)]">
                      {toPersianDigits(formatNumber(scorecard.summary.totalDowntimeMinutes))} دقیقه
                    </span>
                    <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                      {toPersianDigits(scorecard.summary.totalDowntimeEvents)} رخداد
                    </span>
                  </div>
                </div>
                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">تاییدیه‌های قطعه اول (FAI)</div>
                  <div className="mt-1 flex items-baseline justify-between tabular-nums">
                    <span className="text-xl font-bold text-[var(--fiori-brand)]">
                      {toPersianDigits(scorecard.summary.faiApprovedCount)} /{' '}
                      {toPersianDigits(scorecard.summary.totalFaiCount)}
                    </span>
                    <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                      {toPersianDigits(scorecard.summary.activeOperatorsCount)} اپراتور فعال
                    </span>
                  </div>
                </div>
              </div>

              {/* Per-Shift Comparison Cards */}
              {scorecard.shifts.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {scorecard.shifts.map(sh => (
                    <div
                      key={sh.shiftName}
                      className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5 space-y-2"
                    >
                      <div className="flex items-center justify-between border-b border-[var(--fiori-border-subtle)] pb-2">
                        <span className="text-sm font-bold text-[var(--fiori-text-primary)]">
                          {sh.shiftName}
                        </span>
                        <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                          {toPersianDigits(sh.reportsCount)} گزارش ثبت‌شده
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
                        <div>
                          <div className="text-[10px] text-[var(--fiori-text-secondary)]">تولید سالم</div>
                          <div className="text-sm font-bold text-emerald-700">
                            {toPersianDigits(formatNumber(sh.goodQty))}
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-[var(--fiori-text-secondary)]">نرخ ضایعات</div>
                          <div className="text-sm font-bold text-rose-700">
                            {toPersianDigits(sh.scrapRatePercent)}٪
                          </div>
                        </div>
                        <div>
                          <div className="text-[10px] text-[var(--fiori-text-secondary)]">توقف (دقیقه)</div>
                          <div className="text-sm font-bold text-[var(--fiori-text-primary)]">
                            {toPersianDigits(formatNumber(sh.downtimeMinutes))}
                          </div>
                        </div>
                      </div>
                      <div className="pt-1.5 border-t border-[var(--fiori-border-subtle)] flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
                        <span>عمده‌ترین علت توقف: {sh.topDowntimeReason}</span>
                        <span className="tabular-nums">
                          FAI: {toPersianDigits(sh.faiApproved)}/{toPersianDigits(sh.faiTotal)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Operator Productivity Scorecard + Downtime Pareto */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                {/* Operator Scorecard Table (7 cols) */}
                <div className="lg:col-span-7 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
                  <div className="px-3.5 py-2.5 border-b border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between">
                    <span className="text-xs font-bold text-[var(--fiori-text-primary)] inline-flex items-center gap-1.5">
                      <Users className="w-4 h-4 text-[var(--fiori-brand)]" />
                      <span>کارنامه عملکرد و بهره‌وری اپراتورها</span>
                    </span>
                    <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                      مرتب‌شده بر اساس تیراژ سالم
                    </span>
                  </div>
                  {scorecard.operators.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[var(--fiori-text-secondary)]">
                      هنوز گزارشی در این بازه زمانی برای اپراتورها ثبت نشده است.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs border-collapse">
                        <thead>
                          <tr className="border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)] bg-white">
                            <th className="py-2 px-3 text-right font-semibold">اپراتور</th>
                            <th className="py-2 px-3 text-right font-semibold">شیفت</th>
                            <th className="py-2 px-3 text-right font-semibold">تولید سالم</th>
                            <th className="py-2 px-3 text-right font-semibold">ضایعات</th>
                            <th className="py-2 px-3 text-right font-semibold">توقف</th>
                            <th className="py-2 px-3 text-right font-semibold">امتیاز</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                          {scorecard.operators.map(op => (
                            <tr key={op.operatorName} className="hover:bg-[var(--fiori-bg-hover)]">
                              <td className="py-2.5 px-3">
                                <div className="font-bold text-[var(--fiori-text-primary)]">
                                  {op.operatorName}
                                </div>
                                {op.recentParts.length > 0 && (
                                  <div className="text-[10px] text-[var(--fiori-text-secondary)] truncate max-w-[180px]">
                                    {op.recentParts.join('، ')}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-[var(--fiori-text-secondary)]">
                                {op.primaryShift}
                              </td>
                              <td className="py-2.5 px-3 font-bold text-emerald-700 tabular-nums">
                                {toPersianDigits(formatNumber(op.goodQty))}
                              </td>
                              <td className="py-2.5 px-3 tabular-nums">
                                <span className="font-semibold text-rose-700">
                                  {toPersianDigits(formatNumber(op.scrapQty))}
                                </span>{' '}
                                <span className="text-[10px] text-[var(--fiori-text-secondary)]">
                                  ({toPersianDigits(op.scrapRatePercent)}٪)
                                </span>
                              </td>
                              <td className="py-2.5 px-3 tabular-nums text-[var(--fiori-text-primary)]">
                                {toPersianDigits(formatNumber(op.downtimeMinutes))} د
                              </td>
                              <td className="py-2.5 px-3 tabular-nums">
                                <div className="flex items-center gap-2">
                                  <div className="w-16 h-2 bg-slate-200 rounded-full overflow-hidden">
                                    <div
                                      className={`h-full ${
                                        op.productivityScore >= 85
                                          ? 'bg-emerald-600'
                                          : op.productivityScore >= 65
                                            ? 'bg-amber-500'
                                            : 'bg-rose-600'
                                      }`}
                                      style={{ width: `${op.productivityScore}%` }}
                                    />
                                  </div>
                                  <span className="font-bold">{toPersianDigits(op.productivityScore)}</span>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Downtime Pareto Analysis (5 cols) */}
                <div className="lg:col-span-5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5 space-y-3">
                  <div className="flex items-center justify-between border-b border-[var(--fiori-border-subtle)] pb-2">
                    <span className="text-xs font-bold text-[var(--fiori-text-primary)] inline-flex items-center gap-1.5">
                      <Clock className="w-4 h-4 text-rose-700" />
                      <span>پارتوی علل توقفات خط</span>
                    </span>
                    <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                      کل: {toPersianDigits(formatNumber(scorecard.summary.totalDowntimeMinutes))} دقیقه
                    </span>
                  </div>
                  {scorecard.downtimePareto.length === 0 ? (
                    <div className="py-6 text-center text-xs text-[var(--fiori-text-secondary)]">
                      توقفی در این بازه ثبت نشده است.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {scorecard.downtimePareto.map(item => (
                        <div key={item.reasonLabelFa} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-[var(--fiori-text-primary)]">
                              {item.reasonLabelFa}
                            </span>
                            <span className="tabular-nums text-[11px] text-[var(--fiori-text-secondary)]">
                              <strong>{toPersianDigits(formatNumber(item.totalMinutes))}</strong> دقیقه (
                              {toPersianDigits(item.sharePercent)}٪ · {toPersianDigits(item.eventCount)} بار)
                            </span>
                          </div>
                          <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                            <div
                              className="h-full bg-rose-600"
                              style={{ width: `${Math.min(100, item.sharePercent)}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Recent FAI & Recent Downtime Audit Trail */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {/* Recent FAI */}
                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
                  <div className="px-3.5 py-2.5 border-b border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] text-xs font-bold text-[var(--fiori-text-primary)]">
                    آخرین سوابق بازرسی قطعه اول (FAI)
                  </div>
                  {scorecard.recentFaiRecords.length === 0 ? (
                    <div className="p-5 text-center text-xs text-[var(--fiori-text-secondary)]">
                      سابقه بازرسی قطعه اول ثبت نشده است.
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--fiori-border-subtle)] max-h-[300px] overflow-y-auto">
                      {scorecard.recentFaiRecords.map(rec => (
                        <div key={rec.id} className="p-3 flex items-start justify-between gap-2 text-xs">
                          <div>
                            <div className="font-bold text-[var(--fiori-text-primary)]">
                              {formatPartLabel(rec.partId, rec.partCode, rec.partName)}
                            </div>
                            <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5 tabular-nums">
                              {rec.moNumber} · OP{toPersianDigits(rec.stepNumber)} ({rec.stepName}) · بازرس:{' '}
                              {rec.inspectorName}
                            </div>
                            {rec.notes && (
                              <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                                {rec.notes}
                              </div>
                            )}
                          </div>
                          <div className="text-left shrink-0">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                                rec.status === 'APPROVED'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : rec.status === 'CONDITIONAL'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : 'bg-rose-50 text-rose-800 border-rose-200'
                              }`}
                            >
                              {rec.status === 'APPROVED'
                                ? 'تایید کامل'
                                : rec.status === 'CONDITIONAL'
                                  ? 'تایید مشروط'
                                  : 'مردود'}
                            </span>
                            <div className="text-[10px] text-[var(--fiori-text-secondary)] mt-1 tabular-nums">
                              {formatToJalali(rec.inspectedAt)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Recent Downtime Events */}
                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
                  <div className="px-3.5 py-2.5 border-b border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] text-xs font-bold text-[var(--fiori-text-primary)]">
                    آخرین توقفات ثبت‌شده کف کارخانه
                  </div>
                  {scorecard.recentDowntimeEvents.length === 0 ? (
                    <div className="p-5 text-center text-xs text-[var(--fiori-text-secondary)]">
                      توقفی ثبت نشده است.
                    </div>
                  ) : (
                    <div className="divide-y divide-[var(--fiori-border-subtle)] max-h-[300px] overflow-y-auto">
                      {scorecard.recentDowntimeEvents.map(ev => (
                        <div key={ev.id} className="p-3 flex items-start justify-between gap-2 text-xs">
                          <div>
                            <div className="font-bold text-[var(--fiori-text-primary)]">
                              {ev.reasonLabelFa} — {ev.machineName}
                            </div>
                            <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                              {ev.shiftName} · اپراتور: {ev.operatorName}
                              {ev.moNumber ? ` · ${ev.moNumber}` : ''}
                            </div>
                            {ev.notes && (
                              <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                                {ev.notes}
                              </div>
                            )}
                          </div>
                          <div className="text-left shrink-0 tabular-nums">
                            <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 text-[11px] font-bold">
                              {toPersianDigits(ev.durationMinutes)} دقیقه
                            </span>
                            <div className="text-[10px] text-[var(--fiori-text-secondary)] mt-1">
                              {formatToJalali(ev.createdAt)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* MODAL 1: INLINE FIRST-ARTICLE INSPECTION (FAI) CHECKLIST           */}
      {/* ================================================================== */}
      {faiModalOpen && selectedItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
          dir="rtl"
        >
          <div className="bg-white border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[var(--fiori-brand)]" />
                <div>
                  <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                    بازرسی قطعه اول و صدور مجوز شروع خط (FAI)
                  </h3>
                  <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                    {selectedItem.mo.moNumber} · OP{toPersianDigits(selectedItem.op.stepNumber)} (
                    {selectedItem.op.stepName})
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFaiModalOpen(false)}
                className="p-1.5 rounded hover:bg-black/5 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitFai} className="p-4 space-y-3.5">
              <div className="space-y-2">
                <div className="text-xs font-bold text-[var(--fiori-text-primary)]">
                  چک‌لیست کنترل کیفی قطعه اول:
                </div>
                {(
                  [
                    { key: 'dimensionsOk', label: 'ابعاد بحرانی با کولیس / گیج کنترلی تایید شد' },
                    { key: 'surfaceOk', label: 'سطح قطعه بدون ترک، چروک و پلیسه غیرمجاز است' },
                    { key: 'punchingOk', label: 'سوراخ‌کاری، پانچ و فرم‌دهی کامل و تمیز است' },
                    { key: 'thicknessOk', label: 'ضخامت و جنس ورق منطبق با BOM دستور ساخت است' },
                  ] as const
                ).map(chk => (
                  <label
                    key={chk.key}
                    className="flex items-center gap-2.5 p-2.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] text-xs font-medium cursor-pointer select-none"
                  >
                    <input
                      type="checkbox"
                      checked={faiChecklist[chk.key]}
                      onChange={e =>
                        setFaiChecklist(prev => ({ ...prev, [chk.key]: e.target.checked }))
                      }
                      className="w-4 h-4 accent-[var(--fiori-brand)] cursor-pointer"
                    />
                    <span>{chk.label}</span>
                  </label>
                ))}
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-bold text-[var(--fiori-text-primary)]">نتیجه نهایی بازرسی:</div>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'APPROVED', label: 'تایید کامل (مجاز)', tone: 'emerald' },
                      { id: 'CONDITIONAL', label: 'تایید مشروط', tone: 'amber' },
                      { id: 'REJECTED', label: 'مردود (توقف)', tone: 'rose' },
                    ] as const
                  ).map(opt => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setFaiStatus(opt.id)}
                      className={`min-h-[42px] rounded-[var(--fiori-radius-sm)] border text-xs font-bold cursor-pointer ${
                        faiStatus === opt.id
                          ? opt.tone === 'emerald'
                            ? 'bg-emerald-700 text-white border-emerald-700'
                            : opt.tone === 'amber'
                              ? 'bg-amber-600 text-white border-amber-600'
                              : 'bg-rose-700 text-white border-rose-700'
                          : 'bg-white text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  نام بازرس QC یا سرپرست خط
                </label>
                <input
                  type="text"
                  required
                  value={faiInspector}
                  onChange={e => setFaiInspector(e.target.value)}
                  className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs font-semibold"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  توضیحات اندازه‌گیری یا اصلاحات (اختیاری)
                </label>
                <input
                  type="text"
                  value={faiNotes}
                  onChange={e => setFaiNotes(e.target.value)}
                  placeholder="مثلاً تلرانس سوراخ مرکزی +۰.۰۵ میلی‌متر..."
                  className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--fiori-border-subtle)]">
                <button
                  type="button"
                  onClick={() => setFaiModalOpen(false)}
                  className="min-h-[40px] px-4 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white text-xs font-semibold cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={submittingFai}
                  className="min-h-[40px] px-5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)] text-white text-xs font-bold cursor-pointer"
                >
                  {submittingFai ? 'در حال ثبت...' : 'ثبت بازرسی و صدور وضعیت'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* MODAL 2: RECORD DIE PM / SHARPENING SERVICE                        */}
      {/* ================================================================== */}
      {pmModalDie && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
          dir="rtl"
        >
          <div className="bg-white border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                  ثبت سرویس / تیزکاری قالب (PM)
                </h3>
                <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                  {pmModalDie.code} — {pmModalDie.name} (ضرب فعلی:{' '}
                  {toPersianDigits(formatNumber(pmModalDie.currentStrokes))})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPmModalDie(null)}
                className="p-1.5 rounded hover:bg-black/5 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleRecordDiePm} className="p-4 space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  نوع عملیات نت / قالب‌سازی
                </label>
                <select
                  value={pmServiceType}
                  onChange={e =>
                    setPmServiceType(e.target.value as DiePmServiceRecord['serviceType'])
                  }
                  className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs font-semibold"
                >
                  {SERVICE_TYPE_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  نام تکنسین / مسئول قالب‌سازی
                </label>
                <input
                  type="text"
                  required
                  value={pmPerformedBy}
                  onChange={e => setPmPerformedBy(e.target.value)}
                  className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  دوره سرویس بعدی (تعداد ضرب بین دو تیزکاری)
                </label>
                <input
                  type="number"
                  min={500}
                  step={500}
                  value={pmNewInterval}
                  onChange={e => setPmNewInterval(e.target.value)}
                  className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs font-bold tabular-nums"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  شرح کارهای انجام‌شده (اختیاری)
                </label>
                <input
                  type="text"
                  value={pmNotes}
                  onChange={e => setPmNotes(e.target.value)}
                  placeholder="مثلاً سنگ‌زنی سنبه پانچ و تعویض فنر پران..."
                  className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--fiori-border-subtle)]">
                <button
                  type="button"
                  onClick={() => setPmModalDie(null)}
                  className="min-h-[38px] px-4 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white text-xs font-semibold cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={submittingPm}
                  className="min-h-[38px] px-5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)] text-white text-xs font-bold cursor-pointer"
                >
                  {submittingPm ? 'در حال ثبت...' : 'ثبت سرویس و ریست شمارشگر دوره'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* MODAL 3: DIE PM INTERVAL & STROKE CALIBRATION                      */}
      {/* ================================================================== */}
      {configModalDie && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
          dir="rtl"
        >
          <div className="bg-white border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                  تنظیم دوره PM و کالیبراسیون ضرب قالب
                </h3>
                <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                  {configModalDie.code} — {configModalDie.name}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfigModalDie(null)}
                className="p-1.5 rounded hover:bg-black/5 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveDieConfig} className="p-4 space-y-3">
              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  بازه مجاز ضرب بین هر دو سرویس (PM Interval)
                </label>
                <input
                  type="number"
                  min={500}
                  step={500}
                  required
                  value={configInterval}
                  onChange={e => setConfigInterval(e.target.value)}
                  className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs font-bold tabular-nums"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[var(--fiori-text-secondary)] mb-1">
                  تعداد ضرب تجمعی فعلی قالب (کالیبراسیون شمارشگر)
                </label>
                <input
                  type="number"
                  min={0}
                  required
                  value={configCurrentStrokes}
                  onChange={e => setConfigCurrentStrokes(e.target.value)}
                  className="w-full min-h-[40px] bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-3 text-xs font-bold tabular-nums"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--fiori-border-subtle)]">
                <button
                  type="button"
                  onClick={() => setConfigModalDie(null)}
                  className="min-h-[38px] px-4 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-white text-xs font-semibold cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={submittingConfig}
                  className="min-h-[38px] px-5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)] text-white text-xs font-bold cursor-pointer"
                >
                  {submittingConfig ? 'در حال ذخیره...' : 'ذخیره تنظیمات'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
