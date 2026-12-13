import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Circle,
  Clock,
  Filter,
  Gauge,
  Hammer,
  Layers,
  LayoutGrid,
  Lock,
  PackagePlus,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  User,
  Wrench,
} from 'lucide-react';
import { formatDateTime, formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { getUomShortLabelFa } from '../../utils/uomConversion';
import {
  FioriDataTable,
  FioriDialog,
  FioriDynamicPage,
  FioriMessageStrip,
  FioriObjectStatus,
  FioriToolbar,
  type FioriStatusTone,
  type FioriTableColumn,
} from '../fiori/ui';
import { EmptyState } from '../common/EmptyState';
import {
  ACTIVITY_RESTORE_FILTERS_EVENT,
  notifyActivityDelta,
  recordActivity,
  updateActivityFilters,
} from '../../utils/activityTrackBridge';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { UnifiedMaterialLoadModal } from './UnifiedMaterialLoadModal';
import { WipStageBalanceRecoveryStrip } from '../wip/WipStageBalanceRecoveryStrip';
import { useErpRouter } from '../../context/RouterContext';
import {
  getProductionStatusRank,
  isCompletedProductionStatus,
  isCancelledProductionStatus,
  isoDateMatchesRange,
} from '../../utils/productionOrderSort';

interface ShopFloorOperationDto {
  id: string;
  moId: string;
  moNumber: string;
  partId: string;
  partCode: string;
  partName: string;
  partWeightGrossKg: number;
  partThicknessMm: number | null;
  planId: string | null;
  planNumber: string | null;
  planLineId: string | null;
  planLinePlannedQty: number;
  planLineProducedQty: number;
  moStatus: string;
  stepNumber: number;
  sequence: number;
  stepCode: string;
  stepName: string;
  processType: string;
  plannedQty: number;
  waitingInputQty: number;
  inProgressQty: number;
  readyForTransferQty?: number;
  availableStationQty: number;
  outputGoodQty: number;
  outputScrapQty: number;
  outputReworkQty: number;
  outputRejectedQty: number;
  remainingQty: number;
  completionPercent: number;
  status: string;
  executionState: 'PENDING' | 'READY' | 'IN_PROGRESS' | 'PAUSED' | 'COMPLETED' | 'SKIPPED';
  isPaused: boolean;
  lastPausedAt: string | null;
  lastPauseReason: string | null;
  lastPauseIsDowntime: boolean;
  actualStartedAt: string | null;
  startDate: string | null;
  endDate: string | null;
  scheduledDate?: string | null;
  scheduledEndDate?: string | null;
  isCarryover?: boolean;
  carryoverDays?: number;
  planSource?: 'MPS_PLAN' | 'STANDALONE_MO';
  lastActivityAt: string | null;
  version: number;
  plannedMachineId: string | null;
  machineId: string | null;
  machineCode: string | null;
  machineName: string | null;
  plannedDieId: string | null;
  dieCode: string | null;
  dieName: string | null;
  assignmentId: string | null;
  assignmentStatus: string | null;
  shiftId: string | null;
  shiftName: string | null;
  assignedDate: string | null;
  assignedOperatorId: string | null;
  assignedOperatorName: string | null;
  eligibleMachineIds: string[];
  predecessorBlocked: boolean;
  outstandingMaterialKg: number;
  stepBomMaterials?: BomMaterialAllocationItemDto[];
  moBomSummary?: {
    totalCount: number;
    allocatedCount: number;
    partialCount: number;
    pendingCount: number;
  };
  totalRunTimeMinutes: number;
  totalDowntimeMinutes: number;
  canLoadMaterial?: boolean;
  canStart: boolean;
  canPause: boolean;
  canResume: boolean;
  canReport: boolean;
  canComplete: boolean;
}

interface BomMaterialAllocationItemDto {
  id: string;
  componentPartId: string;
  componentPartCode: string;
  componentPartName: string;
  stageJoinedStepNumber: number | null;
  joiningProcess: string | null;
  matchedOperationId: string | null;
  matchedOperationCode: string | null;
  bomUnit: string;
  stockUnit: string;
  requiredPerUnit: number;
  requiredTotalQty: number;
  isReliableRequirement: boolean;
  scrapAllowancePercent: number;
  issuedQty: number;
  issuedWeightKg: number;
  issuedUnit: string;
  issuedCount: number;
  documentNumbers: string[];
  status: 'ALLOCATED' | 'PARTIAL' | 'PENDING';
}

interface BomMaterialSummaryDto {
  totalCount: number;
  allocatedCount: number;
  partialCount: number;
  pendingCount: number;
  items: BomMaterialAllocationItemDto[];
}

interface MaterialSourceOption {
  id: string;
  partId: string;
  partCode: string;
  partName: string;
  warehouseCode: string;
  warehouseName: string;
  locationCode: string | null;
  coilId?: string | null;
  coilPackNumber?: string | null;
  coilNumber?: string | null;
  lotNumber: string | null;
  unitCode?: string;
  unitSymbol?: string;
  ownership: string;
  quantityAvailable: number;
  weightKgAvailable: number;
}

interface ShopFloorWorkOrderDto {
  id: string;
  moNumber: string;
  partId: string;
  partCode: string;
  partName: string;
  planId: string | null;
  planNumber: string | null;
  planTitle: string | null;
  planStatus: string | null;
  planLineId: string | null;
  planLinePlannedQty: number;
  planLineProducedQty: number;
  planLineStatus: string | null;
  targetQty: number;
  initialInputQty: number;
  completedQty: number;
  scrapQty: number;
  totalReworkQty: number;
  totalRejectedQty: number;
  completionPercent: number;
  status: string;
  priority: number;
  scheduledStartDate: string | null;
  scheduledEndDate: string | null;
  actualStartDate: string | null;
  actualEndDate: string | null;
  totalIssuedMaterialKg: number;
  totalConsumedMaterialKg: number;
  totalOutstandingMaterialKg: number;
  bomMaterialSummary?: BomMaterialSummaryDto;
  version: number;
  operations: ShopFloorOperationDto[];
}

interface ShopFloorBoardData {
  source: string;
  workOrders: ShopFloorWorkOrderDto[];
  operationsQueue: ShopFloorOperationDto[];
  recentReports: Array<{
    id: string;
    reportNumber: string;
    moId: string;
    moNumber: string;
    partCode: string;
    partName: string;
    operationId: string;
    stepCode: string;
    stepName: string;
    machineId: string | null;
    machineCode: string;
    machineName: string;
    shiftId: string;
    shiftName: string;
    operatorUserId: string | null;
    operatorName: string;
    reportDate: string;
    goodQty: number;
    scrapQty: number;
    reworkQty: number;
    rejectedQty: number;
    scrapReason: string | null;
    runTimeMinutes: number;
    downtimeMinutes: number;
    downtimeReason: string | null;
    strokeCounterStart: number | null;
    strokeCounterEnd: number | null;
    actualMaterialConsumedKg: number | null;
  }>;
  downtimeEvents: Array<{
    id: string;
    source: string;
    machineId: string | null;
    machineCode: string;
    machineName: string;
    moId: string | null;
    moNumber: string | null;
    operationId: string | null;
    stepCode: string | null;
    shiftId: string | null;
    shiftName: string | null;
    reason: string;
    durationMinutes: number;
    recordedAt: string;
    recordedBy: string;
  }>;
  activityTimeline: Array<{
    id: string;
    moId: string;
    moNumber: string;
    operationId: string | null;
    stepNumber: number;
    stepName: string;
    activityType: string;
    quantity: number;
    goodQty: number | null;
    scrapQty: number | null;
    operatorName: string;
    machineId: string | null;
    notes: string | null;
    timestamp: string;
  }>;
  kpis: {
    workOrdersCount: number;
    activeWorkOrdersCount: number;
    completedWorkOrdersCount: number;
    readyOpsCount: number;
    inProgressOpsCount: number;
    pausedOpsCount: number;
    completedOpsCount: number;
    totalPlannedQty: number;
    totalActualGoodQty: number;
    totalScrapQty: number;
    totalReworkQty: number;
    totalRejectedQty: number;
    overallCompletionPercent: number;
    scrapRatePercent: number;
    machineUtilizationPercent: number;
    totalRunTimeMinutes: number;
    totalDowntimeMinutes: number;
    downtimeByReason: Array<{ reason: string; minutes: number; count: number }>;
    perMachine: Array<{
      machineId: string;
      machineCode: string;
      machineName: string;
      status: string;
      activeOpsCount: number;
      inProgressOpsCount: number;
      pausedOpsCount: number;
      runTimeMinutes: number;
      downtimeMinutes: number;
      availableMinutes: number;
      utilizationPercent: number;
      goodQty: number;
      scrapQty: number;
    }>;
  };
  masterData: {
    machines: Array<{
      id: string;
      code: string;
      name: string;
      hallLocation: string;
      machineType: string;
      tonnageCapacity: number | null;
      status: string;
      active: boolean;
    }>;
    shifts: Array<{
      id: string;
      code: string;
      name: string;
      startTime: string;
      endTime: string;
      productiveHours: number;
    }>;
    operators: Array<{
      id: string;
      username: string;
      fullName: string;
      personnelCode: string | null;
      active: boolean;
    }>;
  };
}

interface ShopFloorExecutionViewProps {
  onGlobalRefresh?: () => void;
}

const makeKey = (prefix: string) =>
  `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const STATE_META: Record<string, { label: string; tone: FioriStatusTone }> = {
  READY: { label: 'آماده شروع', tone: 'brand' },
  PENDING: { label: 'در صف انتظار', tone: 'neutral' },
  IN_PROGRESS: { label: 'در حال اجرا', tone: 'positive' },
  PAUSED: { label: 'متوقف موقت', tone: 'critical' },
  COMPLETED: { label: 'تکمیل شده', tone: 'positive' },
  SKIPPED: { label: 'رد شده', tone: 'neutral' },
};

const MO_STATUS_TONE: Record<string, { label: string; tone: FioriStatusTone }> = {
  RELEASED: { label: 'ابلاغ‌شده', tone: 'brand' },
  IN_PROGRESS: { label: 'در حال اجرا', tone: 'positive' },
  COMPLETED: { label: 'تکمیل‌شده', tone: 'positive' },
  PLANNED: { label: 'برنامه‌ریزی‌شده', tone: 'neutral' },
  ON_HOLD: { label: 'متوقف', tone: 'critical' },
  CANCELLED: { label: 'لغوشده', tone: 'negative' },
};

const ACTIVITY_LABELS: Record<string, string> = {
  OP_START: 'شروع عملیات',
  OP_PAUSE: 'توقف موقت',
  OP_RESUME: 'ازسرگیری عملیات',
  OP_COMPLETE: 'تکمیل عملیات',
  OP_PRODUCTION_REPORT: 'گزارش تولید',
  OP_DOWNTIME: 'ثبت توقف',
  OP_INPUT: 'ورود مواد/قطعه به ایستگاه',
  WIP_TRANSFER_DISPATCH: 'ارسال بین‌مرحله‌ای',
  WIP_TRANSFER_RECEIPT: 'وصول در ایستگاه بعد',
};

const DOWNTIME_PRESETS = [
  'خرابی مکانیکی / هیدرولیک ماشین',
  'تنظیم و تعویض قالب (Setup)',
  'کمبود ورق / کلاف خام پای خط',
  'عیب کیفی و بررسی نمونه اول',
  'قطع برق یا فشار باد',
];

export const ShopFloorExecutionView: React.FC<ShopFloorExecutionViewProps> = ({
  onGlobalRefresh,
}) => {
  const router = useErpRouter();
  const [board, setBoard] = useState<ShopFloorBoardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [subView, setSubView] = useState<'OPERATOR' | 'STATIONS_BOARD' | 'SUPERVISOR'>('OPERATOR');

  // Filters
  const [filterMoId, setFilterMoId] = useState<string>('ALL');
  const [filterMachineId, setFilterMachineId] = useState<string>('ALL');
  const [filterShiftId, setFilterShiftId] = useState<string>('ALL');
  const [filterExecState, setFilterExecState] = useState<string>('ALL');
  const [filterDate, setFilterDate] = useState<string>('');
  const [hideCompleted, setHideCompleted] = useState<boolean>(false);
  const [searchTerm, setSearchTerm] = useState<string>(() => router.route.docQuery || '');

  useEffect(() => {
    if (router.route.docQuery) {
      setSearchTerm(router.route.docQuery);
    }
  }, [router.route.docQuery]);

  // Keep active Activity Track entry synced with current Shop Floor filters
  useEffect(() => {
    const hasCustomFilters =
      filterMoId !== 'ALL' ||
      filterMachineId !== 'ALL' ||
      filterShiftId !== 'ALL' ||
      filterExecState !== 'ALL' ||
      Boolean(filterDate) ||
      hideCompleted ||
      Boolean(searchTerm.trim()) ||
      subView !== 'OPERATOR';
    if (!hasCustomFilters) return;
    updateActivityFilters('shop_floor', {
      subView,
      filterMoId,
      filterMachineId,
      filterShiftId,
      filterExecState,
      filterDate,
      hideCompleted,
      searchTerm,
    });
  }, [subView, filterMoId, filterMachineId, filterShiftId, filterExecState, filterDate, hideCompleted, searchTerm]);

  // Restore exact Shop Floor filters when navigating via Activity Track (click / Alt+[ / Alt+])
  useEffect(() => {
    const handleRestore = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.filterScope !== 'shop_floor' || !detail?.filtersSnapshot) return;
      const f = detail.filtersSnapshot;
      if (f.subView) setSubView(f.subView);
      if (f.filterMoId !== undefined) setFilterMoId(f.filterMoId);
      if (f.filterMachineId !== undefined) setFilterMachineId(f.filterMachineId);
      if (f.filterShiftId !== undefined) setFilterShiftId(f.filterShiftId);
      if (f.filterExecState !== undefined) setFilterExecState(f.filterExecState);
      if (f.filterDate !== undefined) setFilterDate(f.filterDate);
      if (typeof f.hideCompleted === 'boolean') setHideCompleted(f.hideCompleted);
      if (typeof f.searchTerm === 'string') setSearchTerm(f.searchTerm);
    };
    window.addEventListener(ACTIVITY_RESTORE_FILTERS_EVENT, handleRestore);
    return () => window.removeEventListener(ACTIVITY_RESTORE_FILTERS_EVENT, handleRestore);
  }, []);

  // Feedback banner
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Start modal
  const [startTarget, setStartTarget] = useState<ShopFloorOperationDto | null>(null);
  const [startMachineId, setStartMachineId] = useState<string>('');
  const [startShiftId, setStartShiftId] = useState<string>('');
  const [startOperatorId, setStartOperatorId] = useState<string>('');
  const [startNotes, setStartNotes] = useState<string>('');
  const [startKey, setStartKey] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  // Pause / Resume modals
  const [pauseTarget, setPauseTarget] = useState<ShopFloorOperationDto | null>(null);
  const [pauseReason, setPauseReason] = useState<string>('');
  const [pauseIsDowntime, setPauseIsDowntime] = useState<boolean>(false);
  const [pauseKey, setPauseKey] = useState<string>('');

  const [resumeTarget, setResumeTarget] = useState<ShopFloorOperationDto | null>(null);
  const [resumeMachineId, setResumeMachineId] = useState<string>('');
  const [resumeShiftId, setResumeShiftId] = useState<string>('');
  const [resumeDowntimeOverride, setResumeDowntimeOverride] = useState<string>('');
  const [resumeNotes, setResumeNotes] = useState<string>('');
  const [resumeKey, setResumeKey] = useState<string>('');

  // Complete modal
  const [completeTarget, setCompleteTarget] = useState<ShopFloorOperationDto | null>(null);
  const [completeNotes, setCompleteNotes] = useState<string>('');
  const [completeKey, setCompleteKey] = useState<string>('');

  // Production Report modal
  const [reportTarget, setReportTarget] = useState<ShopFloorOperationDto | null>(null);
  const [reportGoodQty, setReportGoodQty] = useState<string>('');
  const [reportScrapQty, setReportScrapQty] = useState<string>('0');
  const [reportScrapReason, setReportScrapReason] = useState<string>('');
  const [reportReworkQty, setReportReworkQty] = useState<string>('0');
  const [reportRejectedQty, setReportRejectedQty] = useState<string>('0');
  const [reportMaterialKg, setReportMaterialKg] = useState<string>('');
  const [reportRunTimeMin, setReportRunTimeMin] = useState<string>('60');
  const [reportDowntimeMin, setReportDowntimeMin] = useState<string>('0');
  const [reportDowntimeReason, setReportDowntimeReason] = useState<string>('');
  const [reportStrokeStart, setReportStrokeStart] = useState<string>('');
  const [reportStrokeEnd, setReportStrokeEnd] = useState<string>('');
  const [reportMachineId, setReportMachineId] = useState<string>('');
  const [reportShiftId, setReportShiftId] = useState<string>('');
  const [reportOperatorId, setReportOperatorId] = useState<string>('');
  const [reportAllowOverproduction, setReportAllowOverproduction] = useState<boolean>(false);
  const [reportNotes, setReportNotes] = useState<string>('');
  const [reportProductionDate, setReportProductionDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [reportKey, setReportKey] = useState<string>('');

  // Standalone Downtime modal
  const [downtimeModalOpen, setDowntimeModalOpen] = useState<boolean>(false);
  const [dtMachineId, setDtMachineId] = useState<string>('');
  const [dtShiftId, setDtShiftId] = useState<string>('');
  const [dtOpId, setDtOpId] = useState<string>('');
  const [dtDurationMin, setDtDurationMin] = useState<string>('30');
  const [dtReason, setDtReason] = useState<string>('');
  const [dtMarkBreakdown, setDtMarkBreakdown] = useState<boolean>(false);
  const [dtOperatorId, setDtOperatorId] = useState<string>('');
  const [dtNotes, setDtNotes] = useState<string>('');
  const [dtKey, setDtKey] = useState<string>('');

  // Load Material modal (for freshly released MOs or OP10 replenishment)
  const [loadMatTarget, setLoadMatTarget] = useState<ShopFloorOperationDto | null>(null);
  const [materialSources, setMaterialSources] = useState<MaterialSourceOption[]>([]);
  const [loadingSources, setLoadingSources] = useState<boolean>(false);
  const [loadMatSourceId, setLoadMatSourceId] = useState<string>('');
  const [loadMatQty, setLoadMatQty] = useState<string>('');
  const [loadMatWeightKg, setLoadMatWeightKg] = useState<string>('');
  const [loadMatOperatorId, setLoadMatOperatorId] = useState<string>('');
  const [loadMatNotes, setLoadMatNotes] = useState<string>('');
  const [loadMatKey, setLoadMatKey] = useState<string>('');

  const fetchBoard = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true);
    try {
      const params = new URLSearchParams();
      if (filterMoId !== 'ALL') params.set('moId', filterMoId);
      if (filterMachineId !== 'ALL') params.set('machineId', filterMachineId);
      if (filterShiftId !== 'ALL') params.set('shiftId', filterShiftId);
      if (filterExecState !== 'ALL' && filterExecState !== 'ACTIVE') {
        params.set('executionState', filterExecState);
      }
      if (searchTerm.trim()) params.set('search', searchTerm.trim());

      const res = await fetch(`/api/shop-floor/execution-board?${params.toString()}`);
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در دریافت داده‌های اجرای کارگاه');
      }
      setBoard(json);
    } catch (err) {
      setBanner({
        type: 'error',
        message: err instanceof Error ? err.message : 'خطا در بارگذاری تابلوی کارگاه',
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [filterMoId, filterMachineId, filterShiftId, filterExecState, searchTerm]);

  useEffect(() => {
    fetchBoard();
  }, [fetchBoard]);

  useEffect(() => {
    const handleLiveRefresh = () => {
      void fetchBoard(false);
    };
    window.addEventListener('kpims-wip-updated', handleLiveRefresh);
    window.addEventListener('kpims-master-data-updated', handleLiveRefresh);
    return () => {
      window.removeEventListener('kpims-wip-updated', handleLiveRefresh);
      window.removeEventListener('kpims-master-data-updated', handleLiveRefresh);
    };
  }, [fetchBoard]);

  const [definedOperators, setDefinedOperators] = useState<Array<{ id: string; fullName: string; personnelCode?: string; active?: boolean }>>([]);

  useEffect(() => {
    let active = true;
    fetch('/api/operators')
      .then(r => r.json())
      .then(json => {
        if (active && json.success && Array.isArray(json.data)) {
          setDefinedOperators(json.data.filter((o: any) => o.active !== false));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const masterMachines = board?.masterData?.machines || [];
  const masterShifts = board?.masterData?.shifts || [];
  const masterOperators = useMemo(() => {
    const boardOps = board?.masterData?.operators || [];
    const merged: Array<{ id: string; fullName: string; personnelCode?: string | null }> = [...boardOps];
    const seenNames = new Set(boardOps.map(o => String(o.fullName || '').trim().toLowerCase()));
    for (const op of definedOperators) {
      const key = String(op.fullName || '').trim().toLowerCase();
      if (key && !seenNames.has(key)) {
        seenNames.add(key);
        merged.push({ id: op.id, fullName: op.fullName, personnelCode: op.personnelCode });
      }
    }
    return merged;
  }, [board?.masterData?.operators, definedOperators]);

  const getOperatorName = (userId: string) =>
    userId ? masterOperators.find(o => o.id === userId)?.fullName || undefined : undefined;

  // Open Modal Handlers (fresh idempotency key per new action)
  const openStartModal = (op: ShopFloorOperationDto) => {
    const defaultMachine =
      op.machineId ||
      op.eligibleMachineIds[0] ||
      masterMachines.find(m => m.active && m.status === 'ACTIVE')?.id ||
      '';
    setStartTarget(op);
    setStartMachineId(defaultMachine);
    setStartShiftId(op.shiftId || masterShifts[0]?.id || '');
    setStartOperatorId(op.assignedOperatorId || '');
    setStartNotes('');
    setStartKey(makeKey('SF-START'));
    setBanner(null);
  };

  const openPauseModal = (op: ShopFloorOperationDto) => {
    setPauseTarget(op);
    setPauseReason('');
    setPauseIsDowntime(false);
    setPauseKey(makeKey('SF-PAUSE'));
    setBanner(null);
  };

  const openResumeModal = (op: ShopFloorOperationDto) => {
    setResumeTarget(op);
    setResumeMachineId(op.machineId || op.eligibleMachineIds[0] || '');
    setResumeShiftId(op.shiftId || masterShifts[0]?.id || '');
    setResumeDowntimeOverride('');
    setResumeNotes('');
    setResumeKey(makeKey('SF-RESUME'));
    setBanner(null);
  };

  const openCompleteModal = (op: ShopFloorOperationDto) => {
    setCompleteTarget(op);
    setCompleteNotes('');
    setCompleteKey(makeKey('SF-DONE'));
    setBanner(null);
  };

  const openReportModal = (op: ShopFloorOperationDto) => {
    const cap = op.remainingQty > 0 ? Math.min(op.availableStationQty, op.remainingQty) : op.availableStationQty;
    const suggestedQty = Math.max(0, cap);
    setReportTarget(op);
    setReportGoodQty(String(suggestedQty));
    setReportScrapQty('0');
    setReportScrapReason('');
    setReportReworkQty('0');
    setReportRejectedQty('0');
    setReportMaterialKg('');
    setReportRunTimeMin('60');
    setReportDowntimeMin('0');
    setReportDowntimeReason('');
    setReportStrokeStart('');
    setReportStrokeEnd('');
    setReportMachineId(op.machineId || op.eligibleMachineIds[0] || '');
    setReportShiftId(op.shiftId || masterShifts[0]?.id || '');
    setReportOperatorId(op.assignedOperatorId || '');
    setReportProductionDate(new Date().toISOString().slice(0, 10));
    setReportAllowOverproduction(false);
    setReportNotes('');
    setReportKey(makeKey('SF-RPT'));
    setBanner(null);

    const hasPrev = (op.outputGoodQty || 0) > 0;
    recordActivity({
      dedupeKey: `sf:op:${op.moNumber}:${op.stepCode || op.stepName}`,
      keyIdentifier: op.moNumber,
      subject: op.partName,
      actionContext: `${hasPrev ? 'ادامه کار و ثبت تولید' : 'ثبت تولید'} ${op.stepName}`,
      moduleLabel: 'کنسول کارگاه',
      entityType: 'mo',
      severity: op.executionState === 'PAUSED' ? 'delay' : 'normal',
      severityLabel: op.executionState === 'PAUSED' ? 'متوقف موقت' : undefined,
      filterScope: 'shop_floor',
      filtersSnapshot: {
        subView,
        filterMoId,
        filterMachineId,
        filterShiftId,
        filterExecState,
        filterDate,
        hideCompleted,
        searchTerm: searchTerm || op.moNumber,
      },
      copilotHint: {
        entityCode: op.moNumber,
        entityName: op.partName,
        metricSummary: `تولید قبلی: ${op.outputGoodQty || 0} | مانده: ${op.remainingQty || 0} | ایستگاه: ${op.machineCode || op.stepName}`,
        suggestedPrompt: `وضعیت عملیات ${op.stepName} از دستور ساخت ${op.moNumber} (${op.partName}) را بررسی کن و گلوگاه تولید یا تأخیر احتمالی را تحلیل کن`,
      },
    });
  };

  const openDowntimeModal = (op?: ShopFloorOperationDto) => {
    const resolvedMachineId = op?.machineId || masterMachines[0]?.id || '';
    const matchedMachine = masterMachines.find(m => m.id === resolvedMachineId);
    setDowntimeModalOpen(true);
    setDtMachineId(resolvedMachineId);
    setDtShiftId(op?.shiftId || masterShifts[0]?.id || '');
    setDtOpId(op?.id || '');
    setDtDurationMin('30');
    setDtReason('');
    setDtMarkBreakdown(false);
    setDtOperatorId(op?.assignedOperatorId || '');
    setDtNotes('');
    setDtKey(makeKey('SF-DT'));
    setBanner(null);

    const stationCode = op?.machineCode || matchedMachine?.code || 'ایستگاه خط';
    recordActivity({
      dedupeKey: `station:${stationCode}:downtime`,
      keyIdentifier: `ایستگاه ${stationCode}`,
      subject: op?.machineName || matchedMachine?.name || op?.partName,
      actionContext: 'ثبت توقف',
      moduleLabel: 'کنسول کارگاه',
      entityType: 'station',
      severity: 'delay',
      severityLabel: 'توقف ایستگاه',
      filterScope: 'shop_floor',
      filtersSnapshot: {
        subView,
        filterMoId,
        filterMachineId: resolvedMachineId || filterMachineId,
        filterShiftId,
        filterExecState,
        filterDate,
        hideCompleted,
        searchTerm,
      },
      copilotHint: {
        entityCode: stationCode,
        entityName: op?.machineName || matchedMachine?.name,
        metricSummary: op ? `درگیر در ${op.moNumber} (${op.partName})` : 'توقف برنامه‌ریزی‌نشده ایستگاه',
        suggestedPrompt: `توقف ایستگاه ${stationCode}${matchedMachine?.name ? ` (${matchedMachine.name})` : ''} و اثر آن بر برنامه شیفت و گلوگاه تولید را تحلیل کن`,
      },
    });
  };

  // Action Submitters
  const submitStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!startTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/shop-floor/operations/${encodeURIComponent(startTarget.id)}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: startKey,
          machineId: startMachineId || undefined,
          shiftId: startShiftId || undefined,
          operatorUserId: startOperatorId || undefined,
          operatorName: getOperatorName(startOperatorId),
          moveWaitingToInProgress: true,
          notes: startNotes.trim() || undefined,
          expectedVersion: startTarget.version,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در شروع عملیات');
      }
      setStartTarget(null);
      setBanner({ type: 'success', message: json.message || 'عملیات آغاز شد.' });
      await fetchBoard();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      onGlobalRefresh?.();
    } catch (err) {
      setBanner({ type: 'error', message: err instanceof Error ? err.message : 'خطا در شروع عملیات' });
    } finally {
      setSubmitting(false);
    }
  };

  const submitPause = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pauseTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/shop-floor/operations/${encodeURIComponent(pauseTarget.id)}/pause`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: pauseKey,
          reason: pauseReason.trim(),
          isDowntime: pauseIsDowntime,
          expectedVersion: pauseTarget.version,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در توقف عملیات');
      }
      setPauseTarget(null);
      setBanner({ type: 'success', message: json.message || 'عملیات متوقف شد.' });
      await fetchBoard();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      onGlobalRefresh?.();
    } catch (err) {
      setBanner({ type: 'error', message: err instanceof Error ? err.message : 'خطا در توقف عملیات' });
    } finally {
      setSubmitting(false);
    }
  };

  const submitResume = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resumeTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/shop-floor/operations/${encodeURIComponent(resumeTarget.id)}/resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: resumeKey,
          machineId: resumeMachineId || undefined,
          shiftId: resumeShiftId || undefined,
          downtimeMinutesOverride: resumeDowntimeOverride !== '' ? Number(resumeDowntimeOverride) : undefined,
          notes: resumeNotes.trim() || undefined,
          expectedVersion: resumeTarget.version,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در ازسرگیری عملیات');
      }
      setResumeTarget(null);
      setBanner({ type: 'success', message: json.message || 'عملیات از سر گرفته شد.' });
      await fetchBoard();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      onGlobalRefresh?.();
    } catch (err) {
      setBanner({ type: 'error', message: err instanceof Error ? err.message : 'خطا در ازسرگیری عملیات' });
    } finally {
      setSubmitting(false);
    }
  };

  const isFinalShopFloorOp = (op: ShopFloorOperationDto | null): boolean => {
    if (!op) return false;
    const wo = (board?.workOrders || []).find(w => w.id === op.moId);
    if (!wo || !wo.operations || wo.operations.length === 0) return false;
    const sorted = [...wo.operations].sort(
      (a, b) => (a.sequence ?? a.stepNumber) - (b.sequence ?? b.stepNumber) || a.stepNumber - b.stepNumber,
    );
    return sorted[sorted.length - 1]?.id === op.id;
  };

  const submitComplete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completeTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/shop-floor/operations/${encodeURIComponent(completeTarget.id)}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: completeKey,
          notes: completeNotes.trim() || undefined,
          expectedVersion: completeTarget.version,
          forceClose: true,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در پایان عملیات');
      }
      setCompleteTarget(null);
      setBanner({ type: 'success', message: json.message || 'عملیات پایان یافت.' });
      await fetchBoard();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      onGlobalRefresh?.();
    } catch (err) {
      setBanner({ type: 'error', message: err instanceof Error ? err.message : 'خطا در پایان عملیات' });
    } finally {
      setSubmitting(false);
    }
  };

  const submitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportTarget) return;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/shop-floor/operations/${encodeURIComponent(reportTarget.id)}/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          moId: reportTarget.moId,
          idempotencyKey: reportKey,
          machineId: reportMachineId || undefined,
          shiftId: reportShiftId,
          operatorUserId: reportOperatorId || undefined,
          operatorName: getOperatorName(reportOperatorId),
          goodQty: Number(reportGoodQty) || 0,
          scrapQty: Number(reportScrapQty) || 0,
          reworkQty: Number(reportReworkQty) || 0,
          rejectedQty: Number(reportRejectedQty) || 0,
          scrapReason: reportScrapReason.trim() || undefined,
          actualMaterialConsumedKg:
            reportMaterialKg.trim() !== '' ? Number(reportMaterialKg) : undefined,
          runTimeMinutes: reportRunTimeMin.trim() !== '' ? Number(reportRunTimeMin) : undefined,
          downtimeMinutes: reportDowntimeMin.trim() !== '' ? Number(reportDowntimeMin) : undefined,
          downtimeReason: reportDowntimeReason.trim() || undefined,
          strokeCounterStart:
            reportStrokeStart.trim() !== '' ? Number(reportStrokeStart) : undefined,
          strokeCounterEnd:
            reportStrokeEnd.trim() !== '' ? Number(reportStrokeEnd) : undefined,
          allowOverproduction: reportAllowOverproduction,
          notes: reportNotes.trim() || undefined,
          reportDate: reportProductionDate ? `${reportProductionDate}T12:00:00.000Z` : undefined,
          expectedVersion: reportTarget.version,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در ثبت گزارش تولید کارگاه');
      }
      const goodCount = Number(reportGoodQty) || 0;
      if (goodCount > 0 && reportTarget.moNumber) {
        notifyActivityDelta({
          entityNeedle: reportTarget.moNumber,
          deltaSummary: `تولید +${toPersianDigits(goodCount)} عدد ثبت شد`,
          tone: 'positive',
        });
      }
      setReportTarget(null);
      setBanner({ type: 'success', message: json.message || 'گزارش تولید با موفقیت ثبت شد.' });
      await fetchBoard();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      onGlobalRefresh?.();
    } catch (err) {
      setBanner({ type: 'error', message: err instanceof Error ? err.message : 'خطا در ثبت گزارش تولید' });
    } finally {
      setSubmitting(false);
    }
  };

  const submitDowntime = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetch('/api/shop-floor/downtime', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: dtKey,
          machineId: dtMachineId,
          shiftId: dtShiftId || undefined,
          productionOperationId: dtOpId || undefined,
          durationMinutes: Number(dtDurationMin),
          reason: dtReason.trim(),
          markMachineBreakdown: dtMarkBreakdown,
          operatorUserId: dtOperatorId || undefined,
          operatorName: getOperatorName(dtOperatorId),
          notes: dtNotes.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در ثبت توقف ماشین');
      }
      const matchedMachine = masterMachines.find(m => m.id === dtMachineId);
      const stationCode = matchedMachine?.code || dtMachineId || 'ایستگاه خط';
      recordActivity({
        dedupeKey: `station:${stationCode}:downtime`,
        keyIdentifier: `ایستگاه ${stationCode}`,
        subject: matchedMachine?.name,
        actionContext: `ثبت توقف (${toPersianDigits(Number(dtDurationMin) || 0)} دقیقه)`,
        moduleLabel: 'کنسول کارگاه',
        entityType: 'station',
        severity: 'delay',
        severityLabel: dtMarkBreakdown ? 'خرابی ایستگاه' : 'توقف ثبت‌شده',
        filterScope: 'shop_floor',
        filtersSnapshot: {
          subView,
          filterMoId,
          filterMachineId,
          filterShiftId,
          filterExecState,
          filterDate,
          hideCompleted,
          searchTerm,
        },
      });
      notifyActivityDelta({
        entityNeedle: stationCode,
        deltaSummary: `توقف ${toPersianDigits(Number(dtDurationMin) || 0)} دقیقه‌ای ثبت شد`,
        tone: 'warning',
        severity: 'delay',
      });
      setDowntimeModalOpen(false);
      setBanner({ type: 'success', message: json.message || 'توقف ماشین ثبت شد.' });
      await fetchBoard();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      onGlobalRefresh?.();
    } catch (err) {
      setBanner({ type: 'error', message: err instanceof Error ? err.message : 'خطا در ثبت توقف ماشین' });
    } finally {
      setSubmitting(false);
    }
  };

  const openLoadMaterialModal = (op: ShopFloorOperationDto) => {
    setBanner(null);
    setLoadMatTarget(op);
  };

  const submitLoadMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!loadMatTarget || submitting) return;
    setSubmitting(true);
    setBanner(null);
    try {
      const opUser = masterOperators.find(o => o.id === loadMatOperatorId);
      const qtyNum = Number(loadMatQty);
      if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
        throw new Error('تعداد بارگذاری مواد باید بزرگتر از صفر باشد.');
      }
      if (!loadMatSourceId) {
        throw new Error('انتخاب منبع موجودی انبار / کلاف برای بارگذاری الزامی است. ابتدا رسید ورود کالا را در انبار ثبت کنید.');
      }
      const res = await fetch(`/api/wip/manufacturing-orders/${loadMatTarget.moId}/load-material`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': loadMatKey,
        },
        body: JSON.stringify({
          operationId: loadMatTarget.id,
          quantity: qtyNum,
          sourceStockBalanceId: loadMatSourceId,
          sourceWeightKg: loadMatWeightKg !== '' ? Number(loadMatWeightKg) : undefined,
          createdByUserId: loadMatOperatorId || undefined,
          operatorName: opUser?.fullName || 'اپراتور خط',
          notes: loadMatNotes || undefined,
          expectedVersion: loadMatTarget.version,
          idempotencyKey: loadMatKey,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در بارگذاری مواد اولیه در دستور کار');
      }
      setLoadMatTarget(null);
      setBanner({ type: 'success', message: json.message || 'مواد اولیه با موفقیت در صف ایستگاه بارگذاری شد.' });
      await fetchBoard();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      onGlobalRefresh?.();
    } catch (err) {
      setBanner({ type: 'error', message: err instanceof Error ? err.message : 'خطا در بارگذاری مواد' });
    } finally {
      setSubmitting(false);
    }
  };

  const rawOperationsQueue = board?.operationsQueue || [];
  const rawWorkOrders = board?.workOrders || [];

  const completedWorkOrdersCount = useMemo(
    () => rawWorkOrders.filter(wo => wo.status === 'COMPLETED' || wo.status === 'CANCELLED').length,
    [rawWorkOrders],
  );

  const completedOpsCount = useMemo(
    () =>
      rawOperationsQueue.filter(
        op => op.executionState === 'COMPLETED' || op.executionState === 'SKIPPED',
      ).length,
    [rawOperationsQueue],
  );

  const workOrders = useMemo(() => {
    return rawWorkOrders
      .filter(wo => {
        if ((hideCompleted && filterExecState === 'ALL') || filterExecState === 'ACTIVE') {
          if (isCompletedProductionStatus(wo.status) || isCancelledProductionStatus(wo.status)) {
            return false;
          }
        }
        if (filterExecState === 'COMPLETED' && !isCompletedProductionStatus(wo.status)) {
          return false;
        }
        if (filterDate) {
          const matchesWoRange = isoDateMatchesRange(
            filterDate,
            wo.scheduledStartDate || wo.actualStartDate,
            wo.scheduledEndDate || wo.actualEndDate || wo.scheduledStartDate,
          );
          const matchesAnyOp = (wo.operations || []).some(op =>
            isoDateMatchesRange(
              filterDate,
              op.scheduledDate || op.assignedDate || op.startDate || op.actualStartedAt,
              op.scheduledEndDate || op.endDate || op.scheduledDate,
            ),
          );
          if (!matchesWoRange && !matchesAnyOp) return false;
        }
        return true;
      })
      .slice()
      .sort((a, b) => {
        const pa = getProductionStatusRank(a.status);
        const pb = getProductionStatusRank(b.status);
        if (pa !== pb) return pa - pb;
        const dateCmp = String(b.scheduledStartDate || '').localeCompare(
          String(a.scheduledStartDate || ''),
        );
        if (dateCmp !== 0) return dateCmp;
        return String(b.moNumber || '').localeCompare(String(a.moNumber || ''), undefined, {
          numeric: true,
        });
      });
  }, [rawWorkOrders, hideCompleted, filterExecState, filterDate]);

  const operationsQueue = useMemo(() => {
    return rawOperationsQueue
      .filter(op => {
        if ((hideCompleted && filterExecState === 'ALL') || filterExecState === 'ACTIVE') {
          if (
            isCompletedProductionStatus(op.executionState || op.status) ||
            isCancelledProductionStatus(op.executionState || op.status)
          ) {
            return false;
          }
        }
        if (filterDate) {
          const opMatch = isoDateMatchesRange(
            filterDate,
            op.scheduledDate || op.assignedDate || op.startDate || op.actualStartedAt,
            op.scheduledEndDate || op.endDate || op.scheduledDate,
          );
          if (!opMatch) return false;
        }
        return true;
      })
      .slice()
      .sort((a, b) => {
        const pa = getProductionStatusRank(a.executionState || a.status);
        const pb = getProductionStatusRank(b.executionState || b.status);
        if (pa !== pb) return pa - pb;
        const dateCmp = String(b.scheduledDate || '').localeCompare(String(a.scheduledDate || ''));
        if (dateCmp !== 0) return dateCmp;
        const moCmp = String(b.moNumber || '').localeCompare(String(a.moNumber || ''), undefined, {
          numeric: true,
        });
        if (moCmp !== 0) return moCmp;
        return (a.sequence || 0) - (b.sequence || 0);
      });
  }, [rawOperationsQueue, hideCompleted, filterExecState, filterDate]);

  const kpis = board?.kpis;

  const eligibleMachinesForTarget = useMemo(() => {
    const target = reportTarget || startTarget || resumeTarget;
    if (!target) return masterMachines;
    if (!target.eligibleMachineIds?.length) return masterMachines;
    const set = new Set(target.eligibleMachineIds);
    return masterMachines.filter(m => set.has(m.id) || m.id === target.machineId);
  }, [reportTarget, startTarget, resumeTarget, masterMachines]);

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (filterMoId !== 'ALL') count += 1;
    if (filterMachineId !== 'ALL') count += 1;
    if (filterShiftId !== 'ALL') count += 1;
    if (filterExecState !== 'ALL') count += 1;
    if (filterDate) count += 1;
    if (hideCompleted) count += 1;
    if (searchTerm.trim()) count += 1;
    return count;
  }, [filterMoId, filterMachineId, filterShiftId, filterExecState, filterDate, hideCompleted, searchTerm]);

  const handleResetFilters = () => {
    setFilterMoId('ALL');
    setFilterMachineId('ALL');
    setFilterShiftId('ALL');
    setFilterExecState('ALL');
    setFilterDate('');
    setHideCompleted(false);
    setSearchTerm('');
  };

  const workOrderColumns: FioriTableColumn<ShopFloorWorkOrderDto>[] = [
    {
      key: 'moNumber',
      header: 'شماره دستور / برنامه',
      sortable: true,
      sortValue: wo => wo.moNumber || '',
      render: wo => (
        <div>
          <div className="font-mono font-semibold text-[var(--fiori-brand)] fiori-ltr-code inline-block">
            {wo.moNumber}
          </div>
          <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5 flex items-center gap-1 flex-wrap">
            {wo.planNumber ? (
              <span className="font-mono text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-1 py-0.2">
                MPS: <span className="fiori-ltr-code">{wo.planNumber}</span>
              </span>
            ) : (
              <span className="text-sky-700 bg-sky-50 border border-sky-200 rounded px-1 py-0.2">
                MO مستقل
              </span>
            )}
            {wo.scheduledStartDate && (
              <span className="font-mono tabular-nums text-[10px] text-[var(--fiori-text-muted)]">
                {formatToJalali(wo.scheduledStartDate)}
                {wo.scheduledEndDate ? ` ← ${formatToJalali(wo.scheduledEndDate)}` : ''}
              </span>
            )}
          </div>
        </div>
      ),
    },
    {
      key: 'part',
      header: 'قطعه',
      sortable: true,
      sortValue: wo => wo.partName || '',
      render: wo => (
        <div>
          <div className="font-medium text-[var(--fiori-text-primary)]">{wo.partName}</div>
          <div className="text-[11px] font-mono text-[var(--fiori-text-secondary)] fiori-ltr-code inline-block">
            {wo.partCode}
          </div>
        </div>
      ),
    },
    {
      key: 'plannedQty',
      header: 'برنامه‌ریزی (خواندنی)',
      isMono: true,
      sortable: true,
      sortValue: wo => wo.planLinePlannedQty || 0,
      render: wo => formatNumber(wo.planLinePlannedQty),
    },
    {
      key: 'completedQty',
      header: 'سالم واقعی',
      isMono: true,
      sortable: true,
      sortValue: wo => wo.completedQty || 0,
      render: wo => (
        <span className="font-semibold text-[var(--fiori-positive)]">
          {formatNumber(wo.completedQty)}
        </span>
      ),
    },
    {
      key: 'scrapQty',
      header: 'ضایعات',
      isMono: true,
      sortable: true,
      sortValue: wo => wo.scrapQty || 0,
      render: wo => (
        <span className="text-[var(--fiori-negative)]">{formatNumber(wo.scrapQty)}</span>
      ),
    },
    {
      key: 'coil',
      header: 'وضعیت تخصیص مواد (BOM)',
      render: wo => {
        const summary = wo.bomMaterialSummary;
        const firstOp = wo.operations?.[0] || null;
        if (!summary || summary.totalCount === 0) {
          return (
            <div className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
              {wo.totalIssuedMaterialKg > 0 ? (
                <span className="font-mono text-[var(--fiori-positive)] font-semibold">
                  ✓ تحویلی: {formatNumber(wo.totalIssuedMaterialKg)} kg
                </span>
              ) : (
                <span className="text-[var(--fiori-text-muted)]">بدون BOM / تخصیص‌نشده</span>
              )}
            </div>
          );
        }

        const allAllocated = summary.allocatedCount === summary.totalCount;
        const hasAnyAllocated = summary.allocatedCount > 0 || summary.partialCount > 0;

        return (
          <div className="space-y-1 min-w-[210px]">
            <div className="flex items-center justify-between gap-2">
              <span
                className={`inline-flex items-center gap-1 text-[11px] font-bold tabular-nums ${
                  allAllocated
                    ? 'text-[var(--fiori-positive)]'
                    : hasAnyAllocated
                    ? 'text-[var(--fiori-brand)]'
                    : 'text-[var(--fiori-text-secondary)]'
                }`}
              >
                {allAllocated ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                ) : hasAnyAllocated ? (
                  <Clock className="w-3.5 h-3.5 shrink-0 text-[var(--fiori-critical)]" />
                ) : (
                  <Circle className="w-3.5 h-3.5 shrink-0 text-[var(--fiori-text-muted)]" />
                )}
                <span>
                  {toPersianDigits(summary.allocatedCount)} از {toPersianDigits(summary.totalCount)} قلم تخصیص‌یافته
                </span>
              </span>
              {firstOp && firstOp.canLoadMaterial && (
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation();
                    openLoadMaterialModal(firstOp);
                  }}
                  className="text-[10px] font-semibold text-[var(--fiori-brand)] hover:underline cursor-pointer shrink-0"
                >
                  {allAllocated ? 'مشاهده' : 'تخصیص مواد'}
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] tabular-nums">
              {summary.items.map(item => {
                const unitFa = getUomShortLabelFa(item.issuedUnit || item.stockUnit);
                const docHint =
                  item.documentNumbers.length > 0 ? ` — سند: ${item.documentNumbers.join(', ')}` : '';
                return (
                  <span
                    key={item.id}
                    title={`${item.componentPartCode} — ${item.componentPartName}${
                      item.issuedQty > 0
                        ? ` | تخصیص‌یافته: ${formatNumber(item.issuedQty)} ${unitFa}${docHint}`
                        : ' | هنوز حواله نشده'
                    }`}
                    className={`inline-flex items-center gap-0.5 ${
                      item.status === 'ALLOCATED'
                        ? 'text-[var(--fiori-positive)] font-semibold'
                        : item.status === 'PARTIAL'
                        ? 'text-[var(--fiori-critical)] font-semibold'
                        : 'text-[var(--fiori-text-muted)]'
                    }`}
                  >
                    {item.status === 'ALLOCATED' ? (
                      <CheckCircle2 className="w-3 h-3 shrink-0" />
                    ) : item.status === 'PARTIAL' ? (
                      <Clock className="w-3 h-3 shrink-0" />
                    ) : (
                      <Circle className="w-2.5 h-2.5 shrink-0" />
                    )}
                    <span className="font-mono fiori-ltr-code">{item.componentPartCode}</span>
                    {item.issuedQty > 0 && (
                      <span className="text-[var(--fiori-text-secondary)]">
                        ({formatNumber(item.issuedQty)} {unitFa})
                      </span>
                    )}
                  </span>
                );
              })}
            </div>
          </div>
        );
      },
    },
    {
      key: 'progress',
      header: 'پیشرفت',
      isMono: true,
      sortable: true,
      sortValue: wo => wo.completionPercent || 0,
      render: wo => (
        <div className="flex items-center gap-2">
          <div className="w-16 h-1.5 bg-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] overflow-hidden">
            <div
              className="h-full bg-[var(--fiori-brand)]"
              style={{ width: `${Math.min(100, wo.completionPercent)}%` }}
            />
          </div>
          <span>{toPersianDigits(wo.completionPercent)}٪</span>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'وضعیت',
      sortable: true,
      sortValue: wo => wo.status || '',
      render: wo => {
        const meta = MO_STATUS_TONE[wo.status] || { label: wo.status, tone: 'neutral' as const };
        return <FioriObjectStatus tone={meta.tone} label={meta.label} size="sm" />;
      },
    },
  ];

  const queueColumns: FioriTableColumn<ShopFloorOperationDto>[] = [
    {
      key: 'mo',
      header: 'دستور و قطعه',
      sortable: true,
      sortValue: op => `${op.moNumber} ${op.partName}`,
      cellClassName: 'align-top',
      render: op => (
        <div>
          <div className="font-mono font-semibold text-[var(--fiori-brand)] fiori-ltr-code inline-block">
            {op.moNumber}
          </div>
          <div className="text-[var(--fiori-text-primary)] font-medium mt-0.5">{op.partName}</div>
          <div className="text-[11px] font-mono text-[var(--fiori-text-secondary)] fiori-ltr-code inline-block">
            {op.partCode}
          </div>
        </div>
      ),
    },
    {
      key: 'step',
      header: 'مرحله عملیات',
      sortable: true,
      sortValue: op => op.stepNumber || 0,
      cellClassName: 'align-top',
      render: op => (
        <div>
          <div className="font-semibold text-[var(--fiori-text-primary)]">
            <span className="font-mono text-[var(--fiori-brand)] ml-1 fiori-ltr-code inline-block">
              {op.stepCode}
            </span>
            {op.stepName}
          </div>
          <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
            برنامه: <span className="font-mono tabular-nums">{formatNumber(op.plannedQty)}</span>
            {op.dieCode ? ` | قالب: ${op.dieCode}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'scheduleDate',
      header: 'تاریخ اجرا / انتقالی',
      sortable: true,
      sortValue: op => op.scheduledDate || op.assignedDate || op.startDate || '',
      cellClassName: 'align-top',
      render: op => {
        const effDate = op.scheduledDate || op.assignedDate || op.startDate;
        return (
          <div className="space-y-1">
            <div className="font-mono text-xs font-semibold text-[var(--fiori-text-primary)] tabular-nums">
              {effDate ? formatToJalali(effDate) : '—'}
            </div>
            {op.scheduledEndDate && op.scheduledEndDate !== effDate && (
              <div className="text-[10px] font-mono text-[var(--fiori-text-muted)] tabular-nums">
                موعد: {formatToJalali(op.scheduledEndDate)}
              </div>
            )}
            {op.isCarryover && (
              <span className="inline-block text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 rounded px-1.5 py-0.5 whitespace-nowrap">
                انتقالی ({toPersianDigits(op.carryoverDays || 1)} روز) · مانده {formatNumber(op.remainingQty)}
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: 'machine',
      header: 'ماشین / شیفت / اپراتور',
      sortable: true,
      sortValue: op => op.machineCode || 'ZZZ',
      cellClassName: 'align-top',
      render: op => (
        <div>
          <div className="font-medium text-[var(--fiori-text-primary)]">
            {op.machineCode ? `${op.machineCode} — ${op.machineName || ''}` : 'تعیین‌نشده'}
          </div>
          <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
            {op.shiftName || 'بدون شیفت'}
            {op.assignedOperatorName ? ` | ${op.assignedOperatorName}` : ''}
          </div>
        </div>
      ),
    },
    {
      key: 'wip',
      header: 'موجودی پای دستگاه (WIP)',
      isMono: true,
      sortable: true,
      sortValue: op => op.inProgressQty + op.waitingInputQty,
      cellClassName: 'align-top',
      render: op => (
        <div>
          <div className="text-[var(--fiori-text-primary)]">
            در حال کار: <span className="font-semibold">{formatNumber(op.inProgressQty)}</span>
          </div>
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">
            صف انتظار: {formatNumber(op.waitingInputQty)}
          </div>
        </div>
      ),
    },
    {
      key: 'output',
      header: 'تولید سالم / ضایعات',
      isMono: true,
      sortable: true,
      sortValue: op => op.outputGoodQty || 0,
      cellClassName: 'align-top',
      render: op => (
        <div>
          <div className="text-[var(--fiori-positive)] font-semibold">
            سالم: {formatNumber(op.outputGoodQty)}
          </div>
          <div className="text-[11px] text-[var(--fiori-negative)]">
            ضایعات: {formatNumber(op.outputScrapQty)} | باقیمانده: {formatNumber(op.remainingQty)}
          </div>
          <div className="flex items-center gap-1.5 mt-1">
            <div className="w-16 h-1.5 bg-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] overflow-hidden">
              <div
                className="h-full bg-[var(--fiori-positive)]"
                style={{ width: `${Math.min(100, op.completionPercent)}%` }}
              />
            </div>
            <span className="text-[10px] text-[var(--fiori-text-secondary)]">
              {toPersianDigits(op.completionPercent)}٪
            </span>
          </div>
        </div>
      ),
    },
    {
      key: 'coilKg',
      header: 'تخصیص مواد مرحله (BOM)',
      sortable: true,
      sortValue: op => {
        const items = op.stepBomMaterials || [];
        if (items.length === 0) return op.outstandingMaterialKg || 0;
        return items.filter(i => i.status === 'ALLOCATED').length * 100 - items.length;
      },
      cellClassName: 'align-top',
      render: op => {
        const items = op.stepBomMaterials || [];
        if (items.length === 0) {
          return op.outstandingMaterialKg > 0 ? (
            <span className="font-mono font-semibold text-[var(--fiori-brand)] tabular-nums">
              {formatNumber(op.outstandingMaterialKg)} kg
            </span>
          ) : (
            <span className="text-[11px] text-[var(--fiori-text-muted)]">بدون ماده مستقیم</span>
          );
        }

        return (
          <div className="space-y-1 min-w-[145px] tabular-nums">
            {items.map(item => {
              const unitFa = getUomShortLabelFa(item.issuedUnit || item.stockUnit);
              const isDone = item.status === 'ALLOCATED';
              const isPartial = item.status === 'PARTIAL';
              return (
                <div
                  key={item.id}
                  title={`${item.componentPartName}${
                    item.documentNumbers.length > 0 ? ` · سند: ${item.documentNumbers.join(', ')}` : ''
                  }`}
                  className="text-[11px] leading-tight"
                >
                  <div className="flex items-center gap-1">
                    {isDone ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--fiori-positive)] shrink-0" />
                    ) : isPartial ? (
                      <Clock className="w-3.5 h-3.5 text-[var(--fiori-critical)] shrink-0" />
                    ) : (
                      <Circle className="w-3 h-3 text-[var(--fiori-text-muted)] shrink-0" />
                    )}
                    <span className="font-mono fiori-ltr-code font-semibold text-[var(--fiori-text-primary)]">
                      {item.componentPartCode}
                    </span>
                    <span
                      className={`text-[10px] font-semibold ${
                        isDone
                          ? 'text-[var(--fiori-positive)]'
                          : isPartial
                          ? 'text-[var(--fiori-critical)]'
                          : 'text-[var(--fiori-text-muted)]'
                      }`}
                    >
                      {isDone
                        ? `${formatNumber(item.issuedQty)} ${unitFa}`
                        : isPartial
                        ? `${formatNumber(item.issuedQty)} / ${formatNumber(item.requiredTotalQty)} ${unitFa}`
                        : 'منتظر حواله'}
                    </span>
                  </div>
                  {isDone && item.documentNumbers.length > 0 && (
                    <div className="text-[10px] font-mono text-[var(--fiori-text-muted)] fiori-ltr-code pr-4 truncate max-w-[160px]">
                      {item.documentNumbers[0]}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        );
      },
    },
    {
      key: 'state',
      header: 'وضعیت اجرا',
      sortable: true,
      sortValue: op => op.executionState || '',
      cellClassName: 'align-top',
      render: op => {
        const meta = STATE_META[op.executionState] || STATE_META.PENDING;
        return (
          <div>
            <FioriObjectStatus tone={meta.tone} label={meta.label} variant="dot" size="sm" />
            {op.predecessorBlocked && (
              <div className="text-[11px] text-[var(--fiori-critical)] flex items-center gap-1 mt-1">
                <Lock className="w-3 h-3 shrink-0" />
                <span>منتظر خروجی مرحله قبل</span>
              </div>
            )}
            {op.isPaused && op.lastPauseReason && (
              <div className="text-[11px] text-[var(--fiori-critical)] mt-1">
                علت: {op.lastPauseReason}
              </div>
            )}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: 'اقدامات اپراتور',
      align: 'left',
      cellClassName: 'align-top',
      render: op => {
        const stepItems = op.stepBomMaterials || [];
        const stepAllAllocated =
          stepItems.length > 0 && stepItems.every(item => item.status === 'ALLOCATED');
        const stepHasPending =
          stepItems.length > 0 && stepItems.some(item => item.status !== 'ALLOCATED');
        const moAllAllocated =
          stepItems.length === 0 &&
          (op.moBomSummary?.totalCount || 0) > 0 &&
          op.moBomSummary?.allocatedCount === op.moBomSummary?.totalCount;
        const isMaterialAllocated = stepAllAllocated || moAllAllocated;

        return (
        <div className="flex items-center justify-end gap-1.5 flex-wrap">
          {op.canLoadMaterial && (
            <button
              type="button"
              onClick={() => openLoadMaterialModal(op)}
              title={
                isMaterialAllocated
                  ? 'مواد این مرحله قبلاً در انبار تخصیص داده شده است؛ برای مشاهده سند یا صدور حواله تکمیلی کلیک کنید.'
                  : 'تخصیص و بارگذاری مواد اولیه (حواله ۲۶۱)'
              }
              className={`px-2 py-1 rounded-[var(--fiori-radius-sm)] border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                isMaterialAllocated
                  ? 'border-[var(--fiori-positive)]/45 bg-[var(--fiori-positive-bg)] hover:bg-[var(--fiori-positive-bg)]/80 text-[var(--fiori-positive)]'
                  : stepHasPending || op.availableStationQty <= 0
                  ? 'border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)] hover:bg-[#d8ecfa] text-[var(--fiori-brand)]'
                  : 'border-[var(--fiori-border-input)] bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)]'
              }`}
            >
              {isMaterialAllocated ? (
                <>
                  <CheckCircle2 className="w-3 h-3" />
                  <span>مواد تخصیص‌یافته</span>
                </>
              ) : (
                <>
                  <PackagePlus className="w-3 h-3" />
                  <span>بارگذاری مواد</span>
                </>
              )}
            </button>
          )}
          {op.canStart && (
            <button
              type="button"
              onClick={() => openStartModal(op)}
              className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Play className="w-3 h-3" />
              <span>شروع</span>
            </button>
          )}
          {op.canPause && (
            <button
              type="button"
              onClick={() => openPauseModal(op)}
              className="px-2 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-critical-border)] bg-[var(--fiori-critical-bg)] hover:bg-[#ffe8cc] text-[var(--fiori-critical)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Pause className="w-3 h-3" />
              <span>توقف</span>
            </button>
          )}
          {op.canResume && (
            <button
              type="button"
              onClick={() => openResumeModal(op)}
              className="px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-positive-border)] bg-[var(--fiori-positive-bg)] hover:bg-[#d8eedb] text-[var(--fiori-positive)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Play className="w-3 h-3" />
              <span>ادامه</span>
            </button>
          )}
          {op.canReport && (
            <button
              type="button"
              onClick={() => openReportModal(op)}
              className="px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)] hover:bg-[#d0eaf7] text-[var(--fiori-brand)] text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
            >
              ثبت تولید و مصرف
            </button>
          )}
          {op.canComplete && (
            <button
              type="button"
              onClick={() => openCompleteModal(op)}
              className="px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-positive-border)] bg-[var(--fiori-positive-bg)] hover:bg-[#d8eedb] text-[var(--fiori-positive)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              title={
                isFinalShopFloorOp(op)
                  ? 'پایان مرحله آخر، بستن تمامی مراحل دستور ساخت و رسید به انبار'
                  : 'اعلام پایان عملیات این مرحله'
              }
            >
              <CheckCircle2 className="w-3 h-3" />
              <span>{isFinalShopFloorOp(op) ? 'پایان و رسید انبار' : 'پایان عملیات'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => openDowntimeModal(op)}
            title="ثبت توقف ماشین برای این عملیات"
            className="sap-btn-standard px-2 py-1 text-[11px] cursor-pointer whitespace-nowrap shrink-0"
          >
            <Wrench className="w-3 h-3" />
          </button>
        </div>
        );
      },
    },
  ];

  const machineColumns: FioriTableColumn<NonNullable<ShopFloorBoardData['kpis']>['perMachine'][number]>[] = [
    {
      key: 'machine',
      header: 'ماشین',
      sortable: true,
      sortValue: m => m.machineCode || '',
      render: m => (
        <div>
          <div className="font-mono font-semibold text-[var(--fiori-text-primary)] fiori-ltr-code inline-block">
            {m.machineCode}
          </div>
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">{m.machineName}</div>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'وضعیت',
      sortable: true,
      sortValue: m => m.status || '',
      render: m => (
        <FioriObjectStatus
          tone={m.status === 'BREAKDOWN' ? 'negative' : m.status === 'ACTIVE' ? 'positive' : 'critical'}
          label={m.status}
          variant="text"
          size="sm"
        />
      ),
    },
    {
      key: 'ops',
      header: 'در اجرا / متوقف',
      isMono: true,
      render: m => `${toPersianDigits(m.inProgressOpsCount)} / ${toPersianDigits(m.pausedOpsCount)}`,
    },
    {
      key: 'runTime',
      header: 'کارکرد (دقیقه)',
      isMono: true,
      sortable: true,
      sortValue: m => m.runTimeMinutes || 0,
      render: m => formatNumber(m.runTimeMinutes),
    },
    {
      key: 'downtime',
      header: 'توقف (دقیقه)',
      isMono: true,
      sortable: true,
      sortValue: m => m.downtimeMinutes || 0,
      render: m => (
        <span className="text-[var(--fiori-critical)]">{formatNumber(m.downtimeMinutes)}</span>
      ),
    },
    {
      key: 'util',
      header: 'بهره‌وری',
      isMono: true,
      sortable: true,
      sortValue: m => m.utilizationPercent || 0,
      render: m => (
        <span className="font-semibold text-[var(--fiori-brand)]">
          {toPersianDigits(m.utilizationPercent)}٪
        </span>
      ),
    },
    {
      key: 'qty',
      header: 'تولید سالم / ضایعات',
      isMono: true,
      render: m => (
        <>
          <span className="text-[var(--fiori-positive)]">{formatNumber(m.goodQty)}</span> /{' '}
          <span className="text-[var(--fiori-negative)]">{formatNumber(m.scrapQty)}</span>
        </>
      ),
    },
  ];

  const downtimeReasonColumns: FioriTableColumn<NonNullable<ShopFloorBoardData['kpis']>['downtimeByReason'][number]>[] = [
    {
      key: 'reason',
      header: 'علت توقف',
      render: item => <span className="text-[var(--fiori-text-primary)]">{item.reason}</span>,
    },
    {
      key: 'count',
      header: 'تعداد',
      isMono: true,
      sortable: true,
      sortValue: item => item.count || 0,
      render: item => toPersianDigits(item.count),
    },
    {
      key: 'minutes',
      header: 'مدت (دقیقه)',
      isMono: true,
      sortable: true,
      sortValue: item => item.minutes || 0,
      render: item => (
        <span className="font-semibold text-[var(--fiori-critical)]">
          {formatNumber(item.minutes)}
        </span>
      ),
    },
  ];

  const recentReportColumns: FioriTableColumn<ShopFloorBoardData['recentReports'][number]>[] = [
    {
      key: 'doc',
      header: 'شماره / دستور',
      sortable: true,
      sortValue: r => r.moNumber || '',
      render: r => (
        <div>
          <div className="font-mono text-[var(--fiori-brand)] font-semibold fiori-ltr-code inline-block">
            {r.moNumber}
          </div>
          <div className="text-[11px] font-mono text-[var(--fiori-text-secondary)] fiori-ltr-code">
            {r.reportNumber}
          </div>
        </div>
      ),
    },
    {
      key: 'step',
      header: 'مرحله / ماشین',
      render: r => (
        <div>
          <div className="font-medium text-[var(--fiori-text-primary)]">
            {r.stepCode} — {r.stepName}
          </div>
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">
            {r.machineCode || '—'} | {r.shiftName}
          </div>
        </div>
      ),
    },
    {
      key: 'qty',
      header: 'سالم / ضایعات',
      isMono: true,
      render: r => (
        <>
          <span className="text-[var(--fiori-positive)] font-semibold">{formatNumber(r.goodQty)}</span> /{' '}
          <span className="text-[var(--fiori-negative)]">{formatNumber(r.scrapQty)}</span>
        </>
      ),
    },
    {
      key: 'coil',
      header: 'مصرف کلاف (kg)',
      isMono: true,
      render: r => (r.actualMaterialConsumedKg != null ? formatNumber(r.actualMaterialConsumedKg) : '—'),
    },
    {
      key: 'operator',
      header: 'اپراتور / زمان',
      render: r => (
        <div>
          <div>{r.operatorName}</div>
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">
            {formatDateTime(r.reportDate)}
          </div>
        </div>
      ),
    },
  ];

  const activeOpsCount = operationsQueue.filter(o => o.executionState !== 'COMPLETED').length;

  return (
    <FioriDynamicPage
      title="کنسول اجرای کارگاه، کنترل عملیات خط و پایش سرپرست (Shop Floor Control)"
      subtitle="تبدیل برنامه‌های ابلاغ‌شده به صف اجرای اپراتور، کنترل توالی عملیات، ثبت تولید و ضایعات، مصرف کلاف و توقفات ماشین‌آلات"
      status={
        <FioriObjectStatus
          tone={activeOpsCount > 0 ? 'positive' : 'neutral'}
          label={`${toPersianDigits(activeOpsCount)} عملیات فعال`}
          variant="dot"
          size="sm"
        />
      }
      activeFiltersCount={activeFiltersCount}
      onResetFilters={handleResetFilters}
      headerActions={
        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <div className="inline-flex border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] overflow-hidden bg-[var(--fiori-bg-subtle)]">
            <button
              type="button"
              onClick={() => setSubView('OPERATOR')}
              className={`px-3 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap transition ${
                subView === 'OPERATOR'
                  ? 'bg-[var(--fiori-brand)] text-white'
                  : 'text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)]'
              }`}
            >
              کنسول جدولی اپراتور ({toPersianDigits(activeOpsCount)})
            </button>
            <button
              type="button"
              onClick={() => setSubView('STATIONS_BOARD')}
              className={`px-3 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap transition inline-flex items-center gap-1.5 border-x border-[var(--fiori-border-input)] ${
                subView === 'STATIONS_BOARD'
                  ? 'bg-[var(--fiori-brand)] text-white'
                  : 'text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)]'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>نمای زنده ایستگاه‌ها ({toPersianDigits(operationsQueue.length)})</span>
            </button>
            <button
              type="button"
              onClick={() => setSubView('SUPERVISOR')}
              className={`px-3 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap transition ${
                subView === 'SUPERVISOR'
                  ? 'bg-[var(--fiori-brand)] text-white'
                  : 'text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)]'
              }`}
            >
              پایش سرپرست و شاخص‌های KPI
            </button>
          </div>

          <button
            type="button"
            onClick={() => openDowntimeModal()}
            className="px-3 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-critical-border)] bg-[var(--fiori-critical-bg)] hover:bg-[#ffe8cc] text-[var(--fiori-critical)] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>ثبت توقف ماشین</span>
          </button>

          <button
            type="button"
            onClick={() => fetchBoard(true)}
            disabled={refreshing}
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>بروزرسانی</span>
          </button>
        </div>
      }
      filterBar={
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 text-xs items-center">
          <div className="lg:col-span-3 relative">
            <Search className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] absolute right-2.5 top-2" />
            <input
              type="text"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              placeholder="جستجوی دستور ساخت، قطعه، OP یا ماشین..."
              className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] pr-8 pl-2.5 py-1.5 text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
            />
          </div>

          <div className="lg:col-span-2">
            <select
              value={filterMoId}
              onChange={e => setFilterMoId(e.target.value)}
              className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1.5 text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
            >
              <option value="ALL">همه دستورات ({toPersianDigits(workOrders.length)})</option>
              {workOrders.map(w => (
                <option key={w.id} value={w.id}>
                  {w.moNumber} — {w.partCode}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              value={filterMachineId}
              onChange={e => setFilterMachineId(e.target.value)}
              className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1.5 text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
            >
              <option value="ALL">همه ماشین‌آلات</option>
              {masterMachines.map(m => (
                <option key={m.id} value={m.id}>
                  {m.code} — {m.name}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-1">
            <select
              value={filterShiftId}
              onChange={e => setFilterShiftId(e.target.value)}
              className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1.5 text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
            >
              <option value="ALL">همه شیفت‌ها</option>
              {masterShifts.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              value={filterExecState}
              onChange={e => setFilterExecState(e.target.value)}
              className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1.5 text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
            >
              <option value="ALL">همه (تکمیل‌شده در پایین)</option>
              <option value="ACTIVE">فعال (حین تولید و برنامه‌ریزی)</option>
              <option value="IN_PROGRESS">در حال اجرا</option>
              <option value="PAUSED">متوقف موقت</option>
              <option value="READY">آماده شروع</option>
              <option value="PENDING">در صف انتظار</option>
              <option value="COMPLETED">تکمیل شده ({toPersianDigits(completedWorkOrdersCount)})</option>
            </select>
          </div>

          <div className="lg:col-span-2">
            <JalaliDatePicker
              value={filterDate}
              onChange={(_jalali, iso) => setFilterDate(iso)}
              placeholder="فیلتر تاریخ (اختیاری)..."
              className="w-full"
            />
          </div>
        </div>
      }
      kpiStrip={
        board && kpis ? (
          subView === 'OPERATOR' || subView === 'STATIONS_BOARD' ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3 py-2">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">دستورات فعال</div>
                <div className="text-sm font-bold font-mono tabular-nums text-[var(--fiori-brand)] mt-0.5">
                  {toPersianDigits(kpis.activeWorkOrdersCount)} / {toPersianDigits(kpis.workOrdersCount)}
                </div>
              </div>
              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3 py-2">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">آماده شروع</div>
                <div className="text-sm font-bold font-mono tabular-nums text-[var(--fiori-brand)] mt-0.5">
                  {toPersianDigits(kpis.readyOpsCount)}
                </div>
              </div>
              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3 py-2">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">در حال اجرا</div>
                <div className="text-sm font-bold font-mono tabular-nums text-[var(--fiori-positive)] mt-0.5">
                  {toPersianDigits(kpis.inProgressOpsCount)}
                </div>
              </div>
              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3 py-2">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">متوقف موقت</div>
                <div className="text-sm font-bold font-mono tabular-nums text-[var(--fiori-critical)] mt-0.5">
                  {toPersianDigits(kpis.pausedOpsCount)}
                </div>
              </div>
              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3 py-2">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">تحقق تولید کل</div>
                <div className="flex items-center gap-2 mt-0.5">
                  <span className="text-sm font-bold font-mono tabular-nums text-[var(--fiori-positive)]">
                    {toPersianDigits(kpis.overallCompletionPercent)}٪
                  </span>
                  <div className="flex-1 h-1.5 bg-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--fiori-positive)]"
                      style={{ width: `${Math.min(100, kpis.overallCompletionPercent)}%` }}
                    />
                  </div>
                </div>
              </div>
              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3 py-2">
                <div className="text-[11px] text-[var(--fiori-text-secondary)]">نرخ ضایعات</div>
                <div className="text-sm font-bold font-mono tabular-nums text-[var(--fiori-negative)] mt-0.5">
                  {toPersianDigits(kpis.scrapRatePercent)}٪
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">برنامه‌ریزی در برابر واقعی</div>
                <div className="mt-1 flex items-baseline gap-1.5 font-mono tabular-nums">
                  <span className="text-lg font-bold text-[var(--fiori-brand)]">
                    {formatNumber(kpis.totalActualGoodQty)}
                  </span>
                  <span className="text-xs text-[var(--fiori-text-secondary)]">
                    / {formatNumber(kpis.totalPlannedQty)}
                  </span>
                </div>
                <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-1">
                  دستور فعال: {toPersianDigits(kpis.activeWorkOrdersCount)} از {toPersianDigits(kpis.workOrdersCount)}
                </div>
              </div>

              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">درصد تکمیل و تحقق</div>
                <div className="mt-1 text-lg font-bold font-mono tabular-nums text-[var(--fiori-positive)]">
                  {toPersianDigits(kpis.overallCompletionPercent)}٪
                </div>
                <div className="w-full h-1.5 bg-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] mt-2 overflow-hidden">
                  <div
                    className="h-full bg-[var(--fiori-positive)]"
                    style={{ width: `${Math.min(100, kpis.overallCompletionPercent)}%` }}
                  />
                </div>
              </div>

              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">نرخ ضایعات (Scrap Rate)</div>
                <div className="mt-1 text-lg font-bold font-mono tabular-nums text-[var(--fiori-negative)]">
                  {toPersianDigits(kpis.scrapRatePercent)}٪
                </div>
                <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-1 font-mono tabular-nums">
                  ضایعات: {formatNumber(kpis.totalScrapQty)} | دوباره‌کاری: {formatNumber(kpis.totalReworkQty)}
                </div>
              </div>

              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium flex items-center gap-1">
                  <Gauge className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                  <span>کارکرد و بهره‌وری ماشین‌ها</span>
                </div>
                <div className="mt-1 text-lg font-bold font-mono tabular-nums text-[var(--fiori-brand)]">
                  {toPersianDigits(kpis.machineUtilizationPercent)}٪
                </div>
                <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-1 font-mono tabular-nums">
                  زمان کارکرد ثبت‌شده: {formatNumber(kpis.totalRunTimeMinutes)} دقیقه
                </div>
              </div>

              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
                <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-[var(--fiori-critical)]" />
                  <span>مجموع توقفات کارگاه</span>
                </div>
                <div className="mt-1 text-lg font-bold font-mono tabular-nums text-[var(--fiori-critical)]">
                  {formatNumber(kpis.totalDowntimeMinutes)} دقیقه
                </div>
                <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-1 font-mono tabular-nums">
                  ایستگاه متوقف فعلی: {toPersianDigits(kpis.pausedOpsCount)} | رویدادها: {toPersianDigits(board.downtimeEvents.length)}
                </div>
              </div>
            </div>
          )
        ) : undefined
      }
    >
      {/* Feedback Banner */}
      {banner && (
        <FioriMessageStrip
          tone={banner.type === 'error' ? 'error' : 'success'}
          onClose={() => setBanner(null)}
        >
          {banner.message}
        </FioriMessageStrip>
      )}

      {loading && !board ? (
        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-8 text-center text-xs text-[var(--fiori-text-secondary)]">
          در حال بارگذاری اطلاعات اجرای کارگاه...
        </div>
      ) : null}

      {/* ================================================================== */}
      {/* VIEW 1: OPERATOR CONSOLE                                           */}
      {/* ================================================================== */}
      {board && subView === 'OPERATOR' && (
        <div className="space-y-3.5">
          {/* Released Work Orders Summary */}
          <FioriDataTable
            columns={workOrderColumns}
            data={workOrders}
            rowKey={wo => wo.id}
            onRowClick={wo => setFilterMoId(filterMoId === wo.id ? 'ALL' : wo.id)}
            rowClassName={wo =>
              `${filterMoId === wo.id ? 'bg-[var(--fiori-bg-selected)]/70' : ''} ${
                wo.status === 'COMPLETED' ? 'opacity-70' : ''
              }`.trim()
            }
            loading={refreshing}
            toolbar={
              <FioriToolbar
                variant="table"
                title="دستورات ساخت ابلاغ‌شده و در حال اجرا"
                count={workOrders.length}
                startContent={<Layers className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />}
                endContent={
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {filterExecState === 'ALL' && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--fiori-text-secondary)] cursor-pointer select-none px-2 py-0.5 rounded border border-[var(--fiori-border-subtle)] bg-white hover:bg-[var(--fiori-bg-hover)]">
                        <input
                          type="checkbox"
                          checked={hideCompleted}
                          onChange={e => setHideCompleted(e.target.checked)}
                          className="accent-[var(--fiori-brand)] w-3.5 h-3.5 cursor-pointer"
                        />
                        <span>
                          مخفی‌سازی تکمیل‌شده‌ها ({toPersianDigits(completedWorkOrdersCount)})
                        </span>
                      </label>
                    )}
                    {filterMoId !== 'ALL' && (
                      <button
                        type="button"
                        onClick={() => setFilterMoId('ALL')}
                        className="text-[11px] text-[var(--fiori-brand)] hover:underline cursor-pointer"
                      >
                        نمایش همه دستورات
                      </button>
                    )}
                  </div>
                }
              />
            }
            emptyState={
              <EmptyState
                variant="NO_DATA"
                title="دستور ساخت ابلاغ‌شده یا فعالی یافت نشد"
                compact
              />
            }
          />

          {/* Shop-Floor Operations Queue */}
          <FioriDataTable
            columns={queueColumns}
            data={operationsQueue}
            rowKey={op => op.id}
            rowClassName={op => (op.executionState === 'COMPLETED' ? 'opacity-70' : '')}
            loading={refreshing}
            toolbar={
              <FioriToolbar
                variant="table"
                title="صف اجرای عملیات ایستگاه‌ها"
                count={operationsQueue.length}
                startContent={<Filter className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />}
                endContent={
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {filterExecState === 'ALL' && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--fiori-text-secondary)] cursor-pointer select-none px-2 py-0.5 rounded border border-[var(--fiori-border-subtle)] bg-white hover:bg-[var(--fiori-bg-hover)]">
                        <input
                          type="checkbox"
                          checked={hideCompleted}
                          onChange={e => setHideCompleted(e.target.checked)}
                          className="accent-[var(--fiori-brand)] w-3.5 h-3.5 cursor-pointer"
                        />
                        <span>مخفی‌سازی تکمیل‌شده‌ها ({toPersianDigits(completedOpsCount)})</span>
                      </label>
                    )}
                    <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                      قفل توالی بین مراحل و سقف مصرف کلاف به‌صورت خودکار کنترل می‌شود
                    </span>
                  </div>
                }
              />
            }
            emptyState={
              <EmptyState
                variant={activeFiltersCount > 0 ? 'FILTER_NO_MATCH' : 'NO_DATA'}
                title="عملیاتی مطابق فیلتر انتخاب‌شده یافت نشد"
                actionLabel={activeFiltersCount > 0 ? 'پاکسازی فیلترها' : undefined}
                onAction={activeFiltersCount > 0 ? handleResetFilters : undefined}
                compact
              />
            }
          />
        </div>
      )}

      {/* ================================================================== */}
      {/* VIEW 1B: PRODSMART LIVE STATIONS BOARD                             */}
      {/* ================================================================== */}
      {board && subView === 'STATIONS_BOARD' && (
        <div className="space-y-3">
          {/* Interactive Status Filter Legend Strip */}
          <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: 'ALL', label: 'همه (تکمیل‌شده در پایین)', dot: 'bg-[var(--fiori-text-secondary)]' },
                  { key: 'ACTIVE', label: 'فقط فعال', dot: 'bg-[#0a6ed1]' },
                  { key: 'IN_PROGRESS', label: 'در حال اجرا', dot: 'bg-[#256f3a]' },
                  { key: 'PAUSED', label: 'متوقف موقت', dot: 'bg-[#d97706]' },
                  { key: 'READY', label: 'آماده شروع', dot: 'bg-[#475569]' },
                  { key: 'PENDING', label: 'در صف انتظار', dot: 'bg-[#94a3b8]' },
                  { key: 'COMPLETED', label: 'تکمیل‌شده', dot: 'bg-[#0070f2]' },
                ] as const
              ).map(item => {
                const isSelected = filterExecState === item.key;
                const count =
                  item.key === 'ALL'
                    ? rawOperationsQueue.length
                    : item.key === 'ACTIVE'
                    ? rawOperationsQueue.filter(
                        o =>
                          !isCompletedProductionStatus(o.executionState || o.status) &&
                          !isCancelledProductionStatus(o.executionState || o.status),
                      ).length
                    : rawOperationsQueue.filter(o => o.executionState === item.key).length;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setFilterExecState(item.key)}
                    className={`px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border text-[11px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                      isSelected
                        ? 'border-[var(--fiori-brand)] bg-[var(--fiori-bg-selected)] text-[var(--fiori-brand)] font-semibold'
                        : 'border-[var(--fiori-border-subtle)] bg-white text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)]'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${item.dot}`} />
                    <span>{item.label}</span>
                    <span className="font-mono tabular-nums text-[10px] text-[var(--fiori-text-muted)]">
                      ({toPersianDigits(count)})
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2.5 flex-wrap">
              {filterExecState === 'ALL' && (
                <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--fiori-text-secondary)] cursor-pointer select-none px-2 py-0.5 rounded border border-[var(--fiori-border-subtle)] bg-white hover:bg-[var(--fiori-bg-hover)]">
                  <input
                    type="checkbox"
                    checked={hideCompleted}
                    onChange={e => setHideCompleted(e.target.checked)}
                    className="accent-[var(--fiori-brand)] w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>مخفی‌سازی تکمیل‌شده‌ها ({toPersianDigits(completedOpsCount)})</span>
                </label>
              )}
              <div className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                نمایش {toPersianDigits(operationsQueue.length)} ایستگاه عملیاتی
              </div>
            </div>
          </div>

          {operationsQueue.length === 0 ? (
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-6">
              <EmptyState
                variant={activeFiltersCount > 0 ? 'FILTER_NO_MATCH' : 'NO_DATA'}
                title="ایستگاه عملیاتی مطابق فیلتر انتخاب‌شده یافت نشد"
                actionLabel={activeFiltersCount > 0 ? 'پاکسازی فیلترها' : undefined}
                onAction={activeFiltersCount > 0 ? handleResetFilters : undefined}
                compact
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3">
              {operationsQueue.map(op => {
                const headerBgClass =
                  op.executionState === 'IN_PROGRESS'
                    ? 'bg-[#256f3a] text-white'
                    : op.executionState === 'PAUSED'
                    ? 'bg-[#d97706] text-white'
                    : op.executionState === 'COMPLETED'
                    ? 'bg-[#0070f2] text-white'
                    : op.executionState === 'READY'
                    ? 'bg-[#475569] text-white'
                    : 'bg-[#64748b] text-white';

                const progressBarClass =
                  op.executionState === 'IN_PROGRESS'
                    ? 'bg-[#256f3a]'
                    : op.executionState === 'PAUSED'
                    ? 'bg-[#d97706]'
                    : op.executionState === 'COMPLETED'
                    ? 'bg-[#0070f2]'
                    : 'bg-[#475569]';

                const stateMeta = STATE_META[op.executionState] || STATE_META.PENDING;
                const stepItems = op.stepBomMaterials || [];
                const stepAllAllocated =
                  stepItems.length > 0 && stepItems.every(item => item.status === 'ALLOCATED');
                const stepHasPending =
                  stepItems.length > 0 && stepItems.some(item => item.status !== 'ALLOCATED');
                const moAllAllocated =
                  stepItems.length === 0 &&
                  (op.moBomSummary?.totalCount || 0) > 0 &&
                  op.moBomSummary?.allocatedCount === op.moBomSummary?.totalCount;
                const isMaterialAllocated = stepAllAllocated || moAllAllocated;

                const tooltipLines = [
                  `ایستگاه: ${op.stepCode} — ${op.stepName}`,
                  `دستور ساخت: ${op.moNumber} (${op.partCode})`,
                  `ماشین: ${op.machineCode ? `${op.machineCode} — ${op.machineName || ''}` : 'تعیین نشده'}`,
                  `اپراتور: ${op.assignedOperatorName || 'تخصیص نیافته'} | شیفت: ${op.shiftName || '—'}`,
                  op.dieCode ? `قالب: ${op.dieCode} (${op.dieName || ''})` : null,
                  op.scheduledDate ? `تاریخ برنامه: ${formatToJalali(op.scheduledDate)}` : null,
                  `کارکرد: ${toPersianDigits(op.totalRunTimeMinutes)} دقیقه | توقف: ${toPersianDigits(op.totalDowntimeMinutes)} دقیقه`,
                ]
                  .filter(Boolean)
                  .join('\n');

                return (
                  <div
                    key={op.id}
                    className={`bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden flex flex-col justify-between transition-colors hover:border-[var(--fiori-brand)]/60 ${
                      op.executionState === 'COMPLETED' ? 'opacity-75' : ''
                    }`}
                  >
                    {/* Prodsmart Solid Color-Coded Station Header */}
                    <div
                      title={tooltipLines}
                      className={`px-3 py-2 flex items-center justify-between gap-2 ${headerBgClass}`}
                    >
                      <div className="min-w-0 flex items-center gap-1.5">
                        <span className="font-mono text-[11px] font-bold fiori-ltr-code shrink-0 bg-black/15 px-1.5 py-0.5 rounded-[3px]">
                          {op.stepCode}
                        </span>
                        <span className="text-xs font-bold truncate">{op.stepName}</span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 text-[11px] font-mono tabular-nums">
                        <span className="font-semibold opacity-95">{stateMeta.label}</span>
                        <span className="bg-black/15 px-1.5 py-0.5 rounded-[3px] font-bold">
                          {toPersianDigits(op.completionPercent)}٪
                        </span>
                      </div>
                    </div>

                    {/* Station Operational Body */}
                    <div className="p-3 space-y-2.5 flex-1">
                      {/* MO & Part */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <button
                              type="button"
                              onClick={() => setFilterMoId(filterMoId === op.moId ? 'ALL' : op.moId)}
                              title="فیلتر روی این دستور ساخت"
                              className="text-xs font-bold font-mono fiori-ltr-code text-[var(--fiori-brand)] hover:underline cursor-pointer"
                            >
                              {op.moNumber}
                            </button>
                            <span className="text-[11px] text-[var(--fiori-text-muted)]">·</span>
                            <span className="text-[11px] font-mono fiori-ltr-code font-semibold text-[var(--fiori-text-primary)]">
                              {op.partCode}
                            </span>
                          </div>
                          <div className="text-xs text-[var(--fiori-text-secondary)] truncate mt-0.5" title={op.partName}>
                            {op.partName}
                          </div>
                        </div>
                        {op.scheduledDate && (
                          <span className="text-[10px] font-mono tabular-nums text-[var(--fiori-text-muted)] shrink-0">
                            {formatToJalali(op.scheduledDate)}
                          </span>
                        )}
                      </div>

                      {/* Machine, Operator, Shift & Die Info */}
                      <div
                        title={tooltipLines}
                        className="px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)]/70 border border-[var(--fiori-border-subtle)] text-[11px] space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1 text-[var(--fiori-text-primary)] font-medium truncate">
                            <Hammer className="w-3 h-3 text-[var(--fiori-brand)] shrink-0" />
                            <span className="truncate">
                              {op.machineCode
                                ? `${op.machineCode} — ${op.machineName || ''}`
                                : 'ماشین تعیین نشده'}
                            </span>
                          </span>
                          {op.dieCode && (
                            <span className="font-mono text-[10px] text-[var(--fiori-text-muted)] fiori-ltr-code shrink-0">
                              قالب: {op.dieCode}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--fiori-text-secondary)]">
                          <span className="inline-flex items-center gap-1 truncate">
                            <User className="w-3 h-3 text-[var(--fiori-text-muted)] shrink-0" />
                            <span className="truncate">{op.assignedOperatorName || 'اپراتور تخصیص نیافته'}</span>
                          </span>
                          <span className="shrink-0">{op.shiftName || 'بدون شیفت'}</span>
                        </div>
                      </div>

                      {/* Live BOM Material Allocation Sync */}
                      {stepItems.length > 0 ? (
                        <div className="space-y-1 border-t border-[var(--fiori-border-subtle)] pt-2">
                          <div className="text-[10px] font-semibold text-[var(--fiori-text-secondary)] flex items-center justify-between">
                            <span>مواد BOM این مرحله (حواله ۲۶۱)</span>
                            <span className="font-mono tabular-nums">
                              {toPersianDigits(stepItems.filter(i => i.status === 'ALLOCATED').length)} /{' '}
                              {toPersianDigits(stepItems.length)}
                            </span>
                          </div>
                          {stepItems.map(item => {
                            const isDone = item.status === 'ALLOCATED';
                            const isPartial = item.status === 'PARTIAL';
                            const unitFa = getUomShortLabelFa(item.issuedUnit || item.stockUnit || item.bomUnit);
                            return (
                              <div
                                key={item.id}
                                title={`${item.componentPartName}${
                                  item.documentNumbers.length > 0
                                    ? ` · سند: ${item.documentNumbers.join(', ')}`
                                    : ''
                                }`}
                                className="flex items-center justify-between gap-1.5 text-[11px]"
                              >
                                <span className="inline-flex items-center gap-1 min-w-0">
                                  {isDone ? (
                                    <CheckCircle2 className="w-3.5 h-3.5 text-[var(--fiori-positive)] shrink-0" />
                                  ) : isPartial ? (
                                    <Clock className="w-3.5 h-3.5 text-[var(--fiori-critical)] shrink-0" />
                                  ) : (
                                    <Circle className="w-3 h-3 text-[var(--fiori-text-muted)] shrink-0" />
                                  )}
                                  <span className="font-mono fiori-ltr-code font-semibold text-[var(--fiori-text-primary)] shrink-0">
                                    {item.componentPartCode}
                                  </span>
                                  <span className="text-[10px] text-[var(--fiori-text-muted)] truncate">
                                    {item.componentPartName}
                                  </span>
                                </span>
                                <span
                                  className={`font-mono tabular-nums text-[10px] font-semibold shrink-0 ${
                                    isDone
                                      ? 'text-[var(--fiori-positive)]'
                                      : isPartial
                                      ? 'text-[var(--fiori-critical)]'
                                      : 'text-[var(--fiori-text-muted)]'
                                  }`}
                                >
                                  {isDone
                                    ? `${formatNumber(item.issuedQty)} ${unitFa}`
                                    : isPartial
                                    ? `${formatNumber(item.issuedQty)}/${formatNumber(item.requiredTotalQty)} ${unitFa}`
                                    : 'منتظر حواله'}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      ) : op.moBomSummary && op.moBomSummary.totalCount > 0 ? (
                        <div className="border-t border-[var(--fiori-border-subtle)] pt-2 flex items-center justify-between text-[11px]">
                          <span className="text-[var(--fiori-text-secondary)]">وضعیت کل مواد دستور</span>
                          <span
                            className={`font-mono tabular-nums font-semibold ${
                              op.moBomSummary.allocatedCount === op.moBomSummary.totalCount
                                ? 'text-[var(--fiori-positive)]'
                                : 'text-[var(--fiori-text-primary)]'
                            }`}
                          >
                            {toPersianDigits(op.moBomSummary.allocatedCount)} از{' '}
                            {toPersianDigits(op.moBomSummary.totalCount)} قلم تخصیص‌یافته
                          </span>
                        </div>
                      ) : null}

                      {/* Output Progress Bar & Live WIP */}
                      <div className="border-t border-[var(--fiori-border-subtle)] pt-2 space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                          <span className="text-[var(--fiori-text-secondary)]">
                            تولید سالم:{' '}
                            <strong className="text-[var(--fiori-text-primary)]">
                              {formatNumber(op.outputGoodQty)}
                            </strong>{' '}
                            / {formatNumber(op.plannedQty)}
                          </span>
                          <span className="text-[10px] text-[var(--fiori-brand)] font-semibold">
                            WIP پای خط: {formatNumber(op.availableStationQty)}
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-[var(--fiori-border-subtle)] rounded-[2px] overflow-hidden">
                          <div
                            className={`h-full transition-all ${progressBarClass}`}
                            style={{ width: `${Math.min(100, op.completionPercent)}%` }}
                          />
                        </div>
                        {(op.outputScrapQty > 0 || op.outputReworkQty > 0) && (
                          <div className="flex items-center gap-3 text-[10px] font-mono tabular-nums text-[var(--fiori-text-muted)]">
                            {op.outputScrapQty > 0 && (
                              <span className="text-[var(--fiori-negative)]">
                                ضایعات: {formatNumber(op.outputScrapQty)}
                              </span>
                            )}
                            {op.outputReworkQty > 0 && (
                              <span className="text-[var(--fiori-critical)]">
                                دوباره‌کاری: {formatNumber(op.outputReworkQty)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Contextual Pause / Predecessor Notice */}
                      {op.isPaused && op.lastPauseReason && (
                        <div className="text-[11px] text-[var(--fiori-critical)] bg-[var(--fiori-critical-bg)] border border-[var(--fiori-critical-border)] rounded-[var(--fiori-radius-sm)] px-2 py-1">
                          علت توقف: {op.lastPauseReason}
                        </div>
                      )}
                      {op.predecessorBlocked && (
                        <div className="text-[11px] text-[var(--fiori-critical)] flex items-center gap-1">
                          <Lock className="w-3 h-3 shrink-0" />
                          <span>منتظر خروجی مرحله قبل</span>
                        </div>
                      )}
                    </div>

                    {/* Direct 1-Click Operator Action Footer */}
                    <div className="px-3 py-2 border-t border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/40 flex items-center justify-between gap-1.5 flex-wrap">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {op.canLoadMaterial && (
                          <button
                            type="button"
                            onClick={() => openLoadMaterialModal(op)}
                            className={`px-2 py-1 rounded-[var(--fiori-radius-sm)] border text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                              isMaterialAllocated
                                ? 'border-[var(--fiori-positive)]/45 bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)]'
                                : stepHasPending || op.availableStationQty <= 0
                                ? 'border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)]'
                                : 'border-[var(--fiori-border-input)] bg-white text-[var(--fiori-text-primary)]'
                            }`}
                          >
                            {isMaterialAllocated ? (
                              <>
                                <CheckCircle2 className="w-3 h-3" />
                                <span>مواد تخصیص‌یافته</span>
                              </>
                            ) : (
                              <>
                                <PackagePlus className="w-3 h-3" />
                                <span>بارگذاری مواد</span>
                              </>
                            )}
                          </button>
                        )}
                        {op.canStart && (
                          <button
                            type="button"
                            onClick={() => openStartModal(op)}
                            className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3 h-3" />
                            <span>شروع</span>
                          </button>
                        )}
                        {op.canPause && (
                          <button
                            type="button"
                            onClick={() => openPauseModal(op)}
                            className="px-2 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-critical-border)] bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <Pause className="w-3 h-3" />
                            <span>توقف</span>
                          </button>
                        )}
                        {op.canResume && (
                          <button
                            type="button"
                            onClick={() => openResumeModal(op)}
                            className="px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-positive-border)] bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3 h-3" />
                            <span>ادامه</span>
                          </button>
                        )}
                        {op.canReport && (
                          <button
                            type="button"
                            onClick={() => openReportModal(op)}
                            className="px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] text-[11px] font-semibold cursor-pointer whitespace-nowrap"
                          >
                            ثبت تولید
                          </button>
                        )}
                        {op.canComplete && (
                          <button
                            type="button"
                            onClick={() => openCompleteModal(op)}
                            className="px-2 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-positive-border)] bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            title={
                              isFinalShopFloorOp(op)
                                ? 'پایان مرحله آخر، بستن تمامی مراحل دستور ساخت و رسید به انبار'
                                : 'اعلام پایان عملیات این مرحله'
                            }
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>{isFinalShopFloorOp(op) ? 'پایان و رسید انبار' : 'پایان عملیات'}</span>
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => openDowntimeModal(op)}
                        title="ثبت توقف ماشین برای این عملیات"
                        className="sap-btn-standard px-2 py-1 text-[11px] cursor-pointer shrink-0"
                      >
                        <Wrench className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* VIEW 2: SUPERVISOR PROGRESS & KPI DASHBOARD                        */}
      {/* ================================================================== */}
      {board && subView === 'SUPERVISOR' && kpis && (
        <div className="space-y-3.5">
          {/* Machine Utilization + Downtime Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
            <div className="lg:col-span-7">
              <FioriDataTable
                columns={machineColumns}
                data={kpis.perMachine}
                rowKey={m => m.machineId}
                toolbar={
                  <FioriToolbar
                    variant="table"
                    title="وضعیت و بهره‌وری ماشین‌آلات خط"
                    count={kpis.perMachine.length}
                  />
                }
                emptyState={<EmptyState variant="NO_DATA" title="ماشینی یافت نشد" compact />}
              />
            </div>

            <div className="lg:col-span-5">
              <FioriDataTable
                columns={downtimeReasonColumns}
                data={kpis.downtimeByReason}
                rowKey={item => item.reason}
                toolbar={
                  <FioriToolbar
                    variant="table"
                    title="تحلیل توقفات بر اساس علت"
                    count={kpis.downtimeByReason.length}
                  />
                }
                emptyState={<EmptyState variant="NO_DATA" title="توقفی ثبت نشده است" compact />}
              />
            </div>
          </div>

          {/* Recent Production Reports & Downtime Events */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
            <div className="lg:col-span-7">
              <FioriDataTable
                columns={recentReportColumns}
                data={board.recentReports.slice(0, 20)}
                rowKey={r => r.id}
                toolbar={
                  <FioriToolbar
                    variant="table"
                    title="آخرین گزارش‌های تولید ثبت‌شده"
                    count={board.recentReports.length}
                  />
                }
                emptyState={
                  <EmptyState variant="NO_DATA" title="هنوز گزارش تولیدی ثبت نشده است" compact />
                }
              />
            </div>

            <div className="lg:col-span-5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] overflow-hidden">
              <FioriToolbar
                variant="table"
                title="تاریخچه رخدادهای خط و توقفات"
                count={board.activityTimeline.length}
                startContent={<Activity className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />}
              />
              <div className="divide-y divide-[var(--fiori-border-subtle)] max-h-80 overflow-y-auto">
                {board.activityTimeline.length === 0 && board.downtimeEvents.length === 0 ? (
                  <EmptyState variant="NO_DATA" title="رخدادی ثبت نشده است" compact />
                ) : (
                  board.activityTimeline.slice(0, 20).map(ev => (
                    <div key={ev.id} className="px-3.5 py-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--fiori-text-primary)]">
                          {ACTIVITY_LABELS[ev.activityType] || ev.activityType}
                        </span>
                        <span className="text-[11px] font-mono text-[var(--fiori-brand)] fiori-ltr-code">
                          {ev.moNumber}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                        {ev.stepName || `مرحله ${ev.stepNumber}`} — {ev.operatorName}
                        {ev.notes ? ` | ${ev.notes}` : ''}
                      </div>
                      <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5">
                        {formatDateTime(ev.timestamp)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: START OPERATION */}
      <FioriDialog
        isOpen={Boolean(startTarget)}
        onClose={() => setStartTarget(null)}
        title={startTarget ? `شروع عملیات ${startTarget.stepCode} (${startTarget.moNumber})` : ''}
        icon={<Play className="w-4 h-4" />}
        tone="brand"
        size="sm"
        disableClose={submitting}
        footer={
          <>
            <button
              type="button"
              onClick={() => setStartTarget(null)}
              disabled={submitting}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="sf-start-form"
              disabled={submitting}
              className="sap-btn-emphasized px-3.5 py-1.5 text-xs cursor-pointer"
            >
              {submitting ? 'در حال ثبت...' : 'تایید شروع عملیات'}
            </button>
          </>
        }
      >
        {startTarget && (
          <form id="sf-start-form" onSubmit={submitStart} className="space-y-2.5 text-xs">
            {startTarget.availableStationQty <= 0 && (
              <WipStageBalanceRecoveryStrip
                moId={startTarget.moId}
                operationId={startTarget.id}
                title="موجودی قابل پردازش پای این ایستگاه ۰ عدد است"
                fallbackMessage="برای شروع و پردازش این عملیات، ابتدا باید موجودی مواد اولیه (حواله ۲۶۱) روی ایستگاه بارگذاری یا همگام‌سازی شود."
                onOpenMaterialLoad={
                  startTarget.canLoadMaterial
                    ? () => {
                        const target = startTarget;
                        setStartTarget(null);
                        setLoadMatTarget(target);
                      }
                    : undefined
                }
                onReconciled={async qty => {
                  if (qty > 0) {
                    setStartTarget(prev =>
                      prev
                        ? {
                            ...prev,
                            waitingInputQty: (prev.waitingInputQty || 0) + qty,
                            availableStationQty: (prev.availableStationQty || 0) + qty,
                          }
                        : prev,
                    );
                  }
                  await fetchBoard();
                  window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
                }}
              />
            )}
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">ماشین مجاز</label>
              <select
                required
                value={startMachineId}
                onChange={e => setStartMachineId(e.target.value)}
                className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
              >
                <option value="">انتخاب ماشین...</option>
                {eligibleMachinesForTarget.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.code} — {m.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">شیفت</label>
                <select
                  value={startShiftId}
                  onChange={e => setStartShiftId(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
                >
                  {masterShifts.map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">اپراتور (اختیاری)</label>
                <select
                  value={startOperatorId}
                  onChange={e => setStartOperatorId(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
                >
                  <option value="">— اختیاری / انتخاب نشده —</option>
                  {masterOperators.map(o => (
                    <option key={o.id} value={o.id}>
                      {o.fullName}
                      {o.personnelCode ? ` (${o.personnelCode})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">یادداشت شروع (اختیاری)</label>
              <input
                type="text"
                value={startNotes}
                onChange={e => setStartNotes(e.target.value)}
                className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
                placeholder="تنظیم قالب و شروع تولید..."
              />
            </div>
          </form>
        )}
      </FioriDialog>

      {/* MODAL: PAUSE OPERATION */}
      <FioriDialog
        isOpen={Boolean(pauseTarget)}
        onClose={() => setPauseTarget(null)}
        title={pauseTarget ? `توقف موقت عملیات ${pauseTarget.stepCode} (${pauseTarget.moNumber})` : ''}
        icon={<Pause className="w-4 h-4" />}
        tone="warning"
        size="sm"
        disableClose={submitting}
        footer={
          <>
            <button
              type="button"
              onClick={() => setPauseTarget(null)}
              disabled={submitting}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="sf-pause-form"
              disabled={submitting}
              className="px-3.5 py-1.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-critical)] text-white text-xs font-semibold cursor-pointer"
            >
              {submitting ? 'در حال ثبت...' : 'تایید توقف موقت'}
            </button>
          </>
        }
      >
        {pauseTarget && (
          <form id="sf-pause-form" onSubmit={submitPause} className="space-y-2.5 text-xs">
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">علت توقف (الزامی)</label>
              <input
                required
                type="text"
                value={pauseReason}
                onChange={e => setPauseReason(e.target.value)}
                className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
                placeholder="علت توقف خط یا تنظیم قالب را وارد کنید..."
              />
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {DOWNTIME_PRESETS.slice(0, 3).map(preset => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setPauseReason(preset)}
                    className="text-[11px] px-2 py-0.5 border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer"
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={pauseIsDowntime}
                onChange={e => setPauseIsDowntime(e.target.checked)}
              />
              <span>ثبت خودکار زمان توقف ماشین هنگام ازسرگیری (Resume)</span>
            </label>
          </form>
        )}
      </FioriDialog>

      {/* MODAL: RESUME OPERATION */}
      <FioriDialog
        isOpen={Boolean(resumeTarget)}
        onClose={() => setResumeTarget(null)}
        title={resumeTarget ? `ازسرگیری عملیات ${resumeTarget.stepCode} (${resumeTarget.moNumber})` : ''}
        icon={<Play className="w-4 h-4" />}
        tone="brand"
        size="sm"
        disableClose={submitting}
        footer={
          <>
            <button
              type="button"
              onClick={() => setResumeTarget(null)}
              disabled={submitting}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="sf-resume-form"
              disabled={submitting}
              className="px-3.5 py-1.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-positive)] text-white text-xs font-semibold cursor-pointer"
            >
              {submitting ? 'در حال ثبت...' : 'ازسرگیری تولید'}
            </button>
          </>
        }
      >
        {resumeTarget && (
          <form id="sf-resume-form" onSubmit={submitResume} className="space-y-2.5 text-xs">
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">ماشین اجرا</label>
              <select
                value={resumeMachineId}
                onChange={e => setResumeMachineId(e.target.value)}
                className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
              >
                {eligibleMachinesForTarget.map(m => (
                  <option key={m.id} value={m.id}>{m.code} — {m.name}</option>
                ))}
              </select>
            </div>
            {resumeTarget.lastPauseIsDowntime && (
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                  دقایق توقف محاسبه‌شده (اختیاری — در صورت خالی بودن از زمان توقف حساب می‌شود)
                </label>
                <input
                  type="number"
                  min={0}
                  value={resumeDowntimeOverride}
                  onChange={e => setResumeDowntimeOverride(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
                  placeholder="مثلاً 15"
                />
              </div>
            )}
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">یادداشت</label>
              <input
                type="text"
                value={resumeNotes}
                onChange={e => setResumeNotes(e.target.value)}
                className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
              />
            </div>
          </form>
        )}
      </FioriDialog>

      {/* MODAL: COMPLETE OPERATION */}
      <FioriDialog
        isOpen={Boolean(completeTarget)}
        onClose={() => setCompleteTarget(null)}
        title={
          completeTarget
            ? isFinalShopFloorOp(completeTarget)
              ? `پایان مرحله آخر، بستن دستور ساخت و رسید انبار — ${completeTarget.stepCode} (${completeTarget.moNumber})`
              : `پایان عملیات ${completeTarget.stepCode} (${completeTarget.moNumber})`
            : ''
        }
        icon={<CheckCircle2 className="w-4 h-4" />}
        tone={isFinalShopFloorOp(completeTarget) ? 'positive' : 'brand'}
        size="md"
        disableClose={submitting}
        footer={
          <>
            <button
              type="button"
              onClick={() => setCompleteTarget(null)}
              disabled={submitting}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="sf-complete-form"
              disabled={submitting}
              className="px-3.5 py-1.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-positive)] text-white text-xs font-semibold cursor-pointer"
            >
              {submitting
                ? 'در حال ثبت...'
                : isFinalShopFloorOp(completeTarget)
                ? 'تأیید پایان مرحله آخر و رسید به انبار'
                : 'تأیید پایان عملیات'}
            </button>
          </>
        }
      >
        {completeTarget && (
          <form id="sf-complete-form" onSubmit={submitComplete} className="space-y-3 text-xs">
            <p className="text-[var(--fiori-text-secondary)]">
              تولید سالم ثبت‌شده:{' '}
              <span className="font-mono font-bold text-[var(--fiori-positive)]">
                {formatNumber(completeTarget.outputGoodQty)}
              </span>{' '}
              از <span className="font-mono">{formatNumber(completeTarget.plannedQty)}</span>.
              {completeTarget.availableStationQty > 0 && (
                <>
                  {' '}مانده صف/پای دستگاه:{' '}
                  <span className="font-mono font-bold text-[var(--fiori-critical)]">
                    {formatNumber(completeTarget.availableStationQty)}
                  </span>{' '}
                  عدد (با بستن عملیات تسویه می‌شود).
                </>
              )}
            </p>
            {isFinalShopFloorOp(completeTarget) && (
              <FioriMessageStrip tone="success" compact>
                این مرحله <strong>آخرین عملیات</strong> مسیر تولید است. با تأیید، تمامی مراحل دستور ساخت{' '}
                <strong>{completeTarget.moNumber}</strong> بسته شده و مقدار{' '}
                <strong>{formatNumber(completeTarget.outputGoodQty)} عدد</strong> قطعه سالم با سند رسمی رسید تولید به انبار رسید می‌شود.
              </FioriMessageStrip>
            )}
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">توضیحات پایانی (اختیاری)</label>
              <input
                type="text"
                value={completeNotes}
                onChange={e => setCompleteNotes(e.target.value)}
                className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
              />
            </div>
          </form>
        )}
      </FioriDialog>

      {/* MODAL: PRODUCTION & MATERIAL CONSUMPTION REPORT */}
      <FioriDialog
        isOpen={Boolean(reportTarget)}
        onClose={() => setReportTarget(null)}
        title={reportTarget ? `ثبت گزارش تولید، ضایعات و مصرف مواد — ${reportTarget.stepCode} (${reportTarget.moNumber})` : ''}
        subtitle={
          reportTarget ? (
            <span>
              مقدار برنامه: <span className="font-mono font-bold">{formatNumber(reportTarget.plannedQty)}</span> |{' '}
              آماده در ایستگاه: <span className="font-mono font-bold">{formatNumber(reportTarget.availableStationQty)}</span> |{' '}
              باقیمانده برنامه: <span className="font-mono font-bold">{formatNumber(reportTarget.remainingQty)}</span>
            </span>
          ) : undefined
        }
        icon={<Hammer className="w-4 h-4" />}
        tone="brand"
        size="lg"
        disableClose={submitting}
        footer={
          <>
            <button
              type="button"
              onClick={() => setReportTarget(null)}
              disabled={submitting}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="sf-report-form"
              disabled={submitting}
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer"
            >
              {submitting ? 'در حال ثبت...' : 'ثبت قطعی گزارش تولید'}
            </button>
          </>
        }
      >
        {reportTarget && (
          <form id="sf-report-form" onSubmit={submitReport} className="space-y-3 text-xs">
            {/* 4-Metric Plan vs Station Balance Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] text-center tabular-nums">
              <div>
                <span className="block text-[10px] text-[var(--fiori-text-secondary)]">۱. مقدار برنامه (هدف)</span>
                <strong className="font-mono text-xs text-[var(--fiori-text-primary)]">
                  {formatNumber(reportTarget.plannedQty)} عدد
                </strong>
              </div>
              <div>
                <span className="block text-[10px] text-[var(--fiori-text-secondary)]">۲. تولید قبلی</span>
                <strong className="font-mono text-xs text-[var(--fiori-positive)]">
                  {formatNumber(reportTarget.outputGoodQty)} عدد
                </strong>
              </div>
              <div>
                <span className="block text-[10px] text-[var(--fiori-text-secondary)]">۳. مانده تا برنامه</span>
                <strong className="font-mono text-xs text-[var(--fiori-critical)]">
                  {formatNumber(reportTarget.remainingQty)} عدد
                </strong>
              </div>
              <div>
                <span className="block text-[10px] text-[var(--fiori-text-secondary)]">۴. آماده پای ایستگاه</span>
                <strong
                  className={`font-mono text-xs ${
                    reportTarget.availableStationQty > 0
                      ? 'text-[var(--fiori-brand)]'
                      : 'text-[var(--fiori-negative)]'
                  }`}
                >
                  {formatNumber(reportTarget.availableStationQty)} عدد
                </strong>
              </div>
            </div>

            {reportTarget.availableStationQty <= 0 && (
              <WipStageBalanceRecoveryStrip
                moId={reportTarget.moId}
                operationId={reportTarget.id}
                title="موجودی قابل پردازش پای این ایستگاه ۰ عدد است"
                fallbackMessage="برای ثبت گزارش تولید در این مرحله، ابتدا باید مواد اولیه (حواله ۲۶۱) روی ایستگاه بارگذاری شود."
                onOpenMaterialLoad={
                  reportTarget.canLoadMaterial
                    ? () => {
                        const target = reportTarget;
                        setReportTarget(null);
                        setLoadMatTarget(target);
                      }
                    : undefined
                }
                onReconciled={async qty => {
                  if (qty > 0) {
                    setReportTarget(prev =>
                      prev
                        ? {
                            ...prev,
                            waitingInputQty: (prev.waitingInputQty || 0) + qty,
                            availableStationQty: (prev.availableStationQty || 0) + qty,
                          }
                        : prev,
                    );
                  }
                  await fetchBoard();
                  window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
                }}
              />
            )}

            <div className="p-2.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center">
              <JalaliDatePicker
                label="تاریخ انجام واقعی تولید (قابل تنظیم برای ثبت معوق)"
                value={reportProductionDate}
                onChange={(_jalali, iso) => {
                  if (iso) setReportProductionDate(iso);
                }}
                required
              />
              <div className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed">
                اگر این تولید مربوط به روزها یا هفته‌های گذشته است، تاریخ واقعی انجام تولید را انتخاب کنید؛ آمار OEE، کاردکس و گزارش‌های روزانه دقیقاً در تاریخ انتخابی ثبت می‌شوند (نه تاریخ امروز ثبت سند).
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <div className="flex items-center justify-between gap-1 mb-1">
                  <label className="block font-semibold text-[var(--fiori-positive)]">تعداد سالم (Good)</label>
                  {reportTarget.availableStationQty > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        const cap =
                          reportTarget.remainingQty > 0
                            ? Math.min(reportTarget.availableStationQty, reportTarget.remainingQty)
                            : reportTarget.availableStationQty;
                        setReportGoodQty(String(Math.max(0, cap)));
                      }}
                      className="text-[10px] font-semibold text-[var(--fiori-brand)] hover:underline cursor-pointer"
                    >
                      حداکثر مجاز (
                      {formatNumber(
                        reportTarget.remainingQty > 0
                          ? Math.min(reportTarget.availableStationQty, reportTarget.remainingQty)
                          : reportTarget.availableStationQty
                      )}
                      )
                    </button>
                  )}
                </div>
                <input
                  required
                  type="number"
                  min={0}
                  step="any"
                  value={reportGoodQty}
                  onChange={e => setReportGoodQty(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-negative)] mb-1">تعداد ضایعات (Scrap)</label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={reportScrapQty}
                  onChange={e => setReportScrapQty(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">دوباره‌کاری (Rework)</label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={reportReworkQty}
                  onChange={e => setReportReworkQty(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">مردود کیفی (Reject)</label>
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={reportRejectedQty}
                  onChange={e => setReportRejectedQty(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
                />
              </div>
            </div>

            {Number(reportScrapQty) > 0 && (
              <div>
                <label className="block font-semibold text-[var(--fiori-negative)] mb-1">علت ضایعات (الزامی)</label>
                <input
                  required
                  type="text"
                  value={reportScrapReason}
                  onChange={e => setReportScrapReason(e.target.value)}
                  className="w-full border border-[var(--fiori-negative-border)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
                  placeholder="مثلاً پارگی ورق، خطای پانچ یا سرکلاف..."
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                  مصرف واقعی کلاف (kg)
                  {reportTarget.outstandingMaterialKg > 0 && (
                    <span className="text-[10px] text-[var(--fiori-brand)] mr-1 font-mono">
                      (مانده: {formatNumber(reportTarget.outstandingMaterialKg)})
                    </span>
                  )}
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={reportMaterialKg}
                  onChange={e => setReportMaterialKg(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
                  placeholder="اختیاری (کیلوگرم)"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                  مدت کارکرد واقعی (دقیقه)
                  <span className="text-[10px] font-normal text-[var(--fiori-text-secondary)] mr-1">(مبنای کارایی)</span>
                </label>
                <input
                  type="number"
                  min={0}
                  value={reportRunTimeMin}
                  onChange={e => setReportRunTimeMin(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">توقف حین شیفت (دقیقه)</label>
                <input
                  type="number"
                  min={0}
                  value={reportDowntimeMin}
                  onChange={e => setReportDowntimeMin(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
                />
              </div>
            </div>

            {Number(reportDowntimeMin) > 0 && (
              <div>
                <label className="block font-semibold text-[var(--fiori-critical)] mb-1">علت توقف حین تولید (الزامی)</label>
                <input
                  required
                  type="text"
                  value={reportDowntimeReason}
                  onChange={e => setReportDowntimeReason(e.target.value)}
                  className="w-full border border-[var(--fiori-critical-border)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
                  placeholder="علت توقف ماشین در این شیفت..."
                />
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">ماشین</label>
                <select
                  value={reportMachineId}
                  onChange={e => setReportMachineId(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
                >
                  {eligibleMachinesForTarget.map(m => (
                    <option key={m.id} value={m.id}>{m.code} — {m.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">شیفت (الزامی)</label>
                <select
                  required
                  value={reportShiftId}
                  onChange={e => setReportShiftId(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
                >
                  {masterShifts.map(s => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">اپراتور (اختیاری)</label>
                <select
                  value={reportOperatorId}
                  onChange={e => setReportOperatorId(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
                >
                  <option value="">— اختیاری / انتخاب نشده —</option>
                  {masterOperators.map(o => (
                    <option key={o.id} value={o.id}>
                      {o.fullName}
                      {o.personnelCode ? ` (${o.personnelCode})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">شمارنده ضربه شروع (اختیاری)</label>
                <input
                  type="number"
                  min={0}
                  value={reportStrokeStart}
                  onChange={e => setReportStrokeStart(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">شمارنده ضربه پایان (اختیاری)</label>
                <input
                  type="number"
                  min={0}
                  value={reportStrokeEnd}
                  onChange={e => setReportStrokeEnd(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">توضیحات</label>
                <input
                  type="text"
                  value={reportNotes}
                  onChange={e => setReportNotes(e.target.value)}
                  className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-[var(--fiori-text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={reportAllowOverproduction}
                onChange={e => setReportAllowOverproduction(e.target.checked)}
              />
              <span>مجوز سرپرست برای تولید مازاد بر سقف برنامه عملیاتی (بدون تغییر برنامه اصلی)</span>
            </label>
          </form>
        )}
      </FioriDialog>

      {/* MODAL: STANDALONE DOWNTIME EVENT */}
      <FioriDialog
        isOpen={downtimeModalOpen}
        onClose={() => setDowntimeModalOpen(false)}
        title="ثبت توقف ماشین / ایستگاه کارگاه"
        icon={<ShieldAlert className="w-4 h-4" />}
        tone="warning"
        size="md"
        disableClose={submitting}
        footer={
          <>
            <button
              type="button"
              onClick={() => setDowntimeModalOpen(false)}
              disabled={submitting}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="sf-downtime-form"
              disabled={submitting}
              className="px-3.5 py-1.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-critical)] text-white text-xs font-semibold cursor-pointer"
            >
              {submitting ? 'در حال ثبت...' : 'ثبت توقف ماشین'}
            </button>
          </>
        }
      >
        <form id="sf-downtime-form" onSubmit={submitDowntime} className="space-y-2.5 text-xs">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">ماشین (الزامی)</label>
              <select
                required
                value={dtMachineId}
                onChange={e => setDtMachineId(e.target.value)}
                className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
              >
                {masterMachines.map(m => (
                  <option key={m.id} value={m.id}>{m.code} — {m.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">مدت توقف (دقیقه)</label>
              <input
                required
                type="number"
                min={1}
                value={dtDurationMin}
                onChange={e => setDtDurationMin(e.target.value)}
                className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 font-mono"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">شیفت</label>
              <select
                value={dtShiftId}
                onChange={e => setDtShiftId(e.target.value)}
                className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
              >
                {masterShifts.map(s => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">اپراتور (اختیاری)</label>
              <select
                value={dtOperatorId}
                onChange={e => setDtOperatorId(e.target.value)}
                className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
              >
                <option value="">— اختیاری / انتخاب نشده —</option>
                {masterOperators.map(o => (
                  <option key={o.id} value={o.id}>
                    {o.fullName}
                    {o.personnelCode ? ` (${o.personnelCode})` : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">عملیات مرتبط (اختیاری)</label>
            <select
              value={dtOpId}
              onChange={e => setDtOpId(e.target.value)}
              className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
            >
              <option value="">توقف عمومی ماشین (بدون اتصال به OP خاص)</option>
              {operationsQueue.map(op => (
                <option key={op.id} value={op.id}>
                  {op.moNumber} — {op.stepCode} ({op.stepName})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">علت توقف (الزامی)</label>
            <input
              required
              type="text"
              value={dtReason}
              onChange={e => setDtReason(e.target.value)}
              className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
              placeholder="علت توقف را وارد یا از گزینه‌های زیر انتخاب کنید..."
            />
            <div className="flex flex-wrap gap-1.5 mt-1.5">
              {DOWNTIME_PRESETS.map(p => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setDtReason(p)}
                  className="text-[11px] px-2 py-0.5 border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">توضیحات تکمیلی</label>
            <input
              type="text"
              value={dtNotes}
              onChange={e => setDtNotes(e.target.value)}
              className="w-full border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5"
            />
          </div>
          <label className="flex items-center gap-2 cursor-pointer text-[var(--fiori-negative)] font-medium">
            <input
              type="checkbox"
              checked={dtMarkBreakdown}
              onChange={e => setDtMarkBreakdown(e.target.checked)}
            />
            <span>تغییر وضعیت ماشین به خراب (BREAKDOWN)</span>
          </label>
        </form>
      </FioriDialog>

      {/* UNIFIED BOM-DRIVEN MULTI-STEP MATERIAL LOAD MODAL */}
      {loadMatTarget && (
        <UnifiedMaterialLoadModal
          isOpen={Boolean(loadMatTarget)}
          onClose={() => setLoadMatTarget(null)}
          moId={loadMatTarget.moId}
          moNumber={loadMatTarget.moNumber}
          partId={loadMatTarget.partId}
          partCode={loadMatTarget.partCode}
          partName={loadMatTarget.partName}
          plannedQty={loadMatTarget.plannedQty}
          targetOperation={{
            id: loadMatTarget.id,
            stepNumber: loadMatTarget.stepNumber,
            stepCode: loadMatTarget.stepCode,
            stepName: loadMatTarget.stepName,
            availableStationQty: loadMatTarget.availableStationQty,
            version: loadMatTarget.version,
          }}
          operations={(board?.operationsQueue || [])
            .filter(o => o.moId === loadMatTarget.moId)
            .map(o => ({
              id: o.id,
              stepNumber: o.stepNumber,
              stepCode: o.stepCode,
              stepName: o.stepName,
              availableStationQty: o.availableStationQty,
              version: o.version,
            }))}
          operators={masterOperators}
          defaultOperatorId={loadMatTarget.assignedOperatorId || masterOperators[0]?.id}
          onSuccess={async msg => {
            setBanner({ type: 'success', message: msg });
            await fetchBoard();
            window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
            onGlobalRefresh?.();
          }}
        />
      )}
    </FioriDynamicPage>
  );
};
