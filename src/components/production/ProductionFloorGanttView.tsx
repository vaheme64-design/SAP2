import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Calendar,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Filter,
  Flame,
  Gauge,
  GitBranch,
  Layers,
  PauseCircle,
  Play,
  QrCode,
  RefreshCw,
  Save,
  Scissors,
  Search,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Machine, FactoryHall, ProcessType } from '../../types/inventory';
import {
  ManufacturingOrder,
  ManufacturingOperation,
  WipDashboardMetrics,
} from '../../types/productionWip';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { useErpRouter } from '../../context/RouterContext';
import { EmptyState } from '../common/EmptyState';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { MoTravelerPrintModal } from './MoTravelerPrintModal';
import {
  getPartShopFloorAlias,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';

export interface ProductionFloorGanttViewProps {
  /** Optional pre-loaded orders (when embedded inside WIP or Production Workbench). If omitted, fetched live from /api/wip/manufacturing-orders. */
  orders?: ManufacturingOrder[];
  /** Optional pre-loaded machines catalog. If omitted, fetched live from /api/machines. */
  machines?: Machine[];
  /** Optional factory halls list for hall filtering. */
  halls?: FactoryHall[];
  /** Optional refresh callback to keep parent synchronized. */
  onRefreshData?: () => Promise<void> | void;
  /** Optional callback when user clicks an MO to open its detail view or drawer. */
  onSelectMo?: (mo: ManufacturingOrder) => void;
  /** Compact header mode when embedded inside a tab bar. */
  embedded?: boolean;
}

type StageFamilyKey = 'ALL' | 'CUTTING' | 'PRESSING' | 'BENDING' | 'WELDING' | 'FINISH';
type GroupByMode = 'MACHINE' | 'ORDER';
type HorizonDays = 1 | 7 | 14 | 30;
type BottleneckLevel = 'CRITICAL' | 'WARNING' | 'NORMAL';

interface StageMeta {
  key: Exclude<StageFamilyKey, 'ALL'>;
  label: string;
  shortLabel: string;
  barBg: string;
  barFill: string;
  barBorder: string;
  textColor: string;
  dotColor: string;
}

const STAGE_META: Record<Exclude<StageFamilyKey, 'ALL'>, StageMeta> = {
  CUTTING: {
    key: 'CUTTING',
    label: 'برشکاری و بلنکینگ',
    shortLabel: 'برشکاری',
    barBg: '#E0F2FE',
    barFill: '#0284C7',
    barBorder: '#7DD3FC',
    textColor: '#0C4A6E',
    dotColor: '#0284C7',
  },
  PRESSING: {
    key: 'PRESSING',
    label: 'پرسکاری، کشش و پانچ',
    shortLabel: 'پرس و فرم',
    barBg: '#EDE9FE',
    barFill: '#4F46E5',
    barBorder: '#C4B5FD',
    textColor: '#312E81',
    dotColor: '#4F46E5',
  },
  BENDING: {
    key: 'BENDING',
    label: 'خمکاری و فرم‌دهی',
    shortLabel: 'خمکاری',
    barBg: '#FEF3C7',
    barFill: '#D97706',
    barBorder: '#FCD34D',
    textColor: '#78350F',
    dotColor: '#D97706',
  },
  WELDING: {
    key: 'WELDING',
    label: 'جوشکاری (نقطه‌ای / CO2)',
    shortLabel: 'جوشکاری',
    barBg: '#FFEDD5',
    barFill: '#EA580C',
    barBorder: '#FDBA74',
    textColor: '#7C2D12',
    dotColor: '#EA580C',
  },
  FINISH: {
    key: 'FINISH',
    label: 'مونتاژ، رنگ و کنترل کیفیت',
    shortLabel: 'مونتاژ و رنگ',
    barBg: '#DCFCE7',
    barFill: '#16A34A',
    barBorder: '#86EFAC',
    textColor: '#14532D',
    dotColor: '#16A34A',
  },
};

const STAGE_ORDER: Array<Exclude<StageFamilyKey, 'ALL'>> = [
  'CUTTING',
  'PRESSING',
  'BENDING',
  'WELDING',
  'FINISH',
];

function classifyStageFamily(
  processType?: ProcessType | string,
  stepName?: string,
  stepCode?: string,
  machineName?: string,
): Exclude<StageFamilyKey, 'ALL'> {
  const pt = String(processType || '').toUpperCase();
  const txt = `${pt} ${stepName || ''} ${stepCode || ''} ${machineName || ''}`.toLowerCase();

  if (
    pt === 'SPOT_WELD' ||
    pt === 'CO2_WELD' ||
    pt === 'WELDING' ||
    txt.includes('جوش') ||
    txt.includes('weld') ||
    txt.includes('co2') ||
    txt.includes('spot')
  ) {
    return 'WELDING';
  }
  if (
    pt === 'BENDING' ||
    txt.includes('خم') ||
    txt.includes('bend') ||
    txt.includes('برک') ||
    txt.includes('brake')
  ) {
    return 'BENDING';
  }
  if (
    pt === 'SHEARING' ||
    pt === 'BLANKING' ||
    txt.includes('برش') ||
    txt.includes('قیچی') ||
    txt.includes('گیوتین') ||
    txt.includes('بلنک') ||
    txt.includes('رول') ||
    txt.includes('نواربر') ||
    txt.includes('cut') ||
    txt.includes('shear') ||
    txt.includes('blank') ||
    txt.includes('slit')
  ) {
    return 'CUTTING';
  }
  if (
    pt === 'PAINT' ||
    pt === 'ASSEMBLY' ||
    pt === 'QC' ||
    txt.includes('رنگ') ||
    txt.includes('مونتاژ') ||
    txt.includes('بسته‌بندی') ||
    txt.includes('کنترل') ||
    txt.includes('بازرسی') ||
    txt.includes('paint') ||
    txt.includes('assem') ||
    txt.includes('qc')
  ) {
    return 'FINISH';
  }
  return 'PRESSING';
}

function parseSafeTimestamp(val?: string | null): number | null {
  if (!val) return null;
  const ts = new Date(val).getTime();
  return Number.isFinite(ts) ? ts : null;
}

function getStatusLabelFa(status: ManufacturingOperation['status']): string {
  switch (status) {
    case 'IN_PROGRESS':
      return 'در حال اجرا';
    case 'READY':
      return 'آماده / در صف';
    case 'COMPLETED':
      return 'تکمیل‌شده';
    case 'PENDING':
    default:
      return 'در انتظار مرحله قبل';
  }
}

function getMachineStatusInfo(status?: string): { label: string; tone: 'positive' | 'warning' | 'negative' | 'neutral' } {
  const s = String(status || 'ACTIVE').toUpperCase();
  if (s === 'DOWN' || s === 'BREAKDOWN') return { label: 'خرابی / متوقف', tone: 'negative' };
  if (s === 'MAINTENANCE') return { label: 'در حال تعمیر (PM)', tone: 'warning' };
  if (s === 'INACTIVE' || s === 'IDLE') return { label: 'آماده‌به‌کار', tone: 'neutral' };
  return { label: 'فعال در خط', tone: 'positive' };
}

interface GanttBarItem {
  id: string;
  moId: string;
  moNumber: string;
  moStatus: ManufacturingOrder['status'];
  partId: string;
  partCode: string;
  partName: string;
  op: ManufacturingOperation;
  stepNumber: number;
  stepCode: string;
  stepName: string;
  stageFamily: Exclude<StageFamilyKey, 'ALL'>;
  machineKey: string;
  machineCode: string;
  machineName: string;
  machineHall: string;
  machineStatus: string;
  startMs: number;
  endMs: number;
  durationHours: number;
  remainingHours: number;
  plannedQty: number;
  activeWipQty: number;
  waitingQty: number;
  inProgressQty: number;
  readyForTransferQty: number;
  goodOutputQty: number;
  scrapQty: number;
  progressPercent: number;
  agingHours: number;
  isOverdue: boolean;
  hasOverlap: boolean;
  bottleneckLevel: BottleneckLevel;
  bottleneckReasons: string[];
  subLaneIndex: number;
  moRef: ManufacturingOrder;
}

interface GanttSwimlane {
  key: string;
  title: string;
  subtitle: string;
  metaText: string;
  stageFamily: Exclude<StageFamilyKey, 'ALL'>;
  machineStatus?: string;
  totalActiveWip: number;
  totalWaitingQty: number;
  totalInProgressQty: number;
  totalBacklogHours: number;
  utilizationPercent: number;
  overlapCount: number;
  bottleneckLevel: BottleneckLevel;
  bottleneckReasonSummary: string;
  subLaneCount: number;
  bars: GanttBarItem[];
  moRef?: ManufacturingOrder;
}

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Assigns non-overlapping vertical sub-lanes inside a swimlane and marks colliding bars. */
function packSubLanes(bars: GanttBarItem[]): { subLaneCount: number; overlapCount: number } {
  const sorted = [...bars].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  const laneEndTimes: number[] = [];
  let overlapCount = 0;

  for (const bar of sorted) {
    let assigned = -1;
    for (let i = 0; i < laneEndTimes.length; i++) {
      if (laneEndTimes[i] <= bar.startMs) {
        assigned = i;
        break;
      }
    }
    if (assigned === -1) {
      assigned = laneEndTimes.length;
      laneEndTimes.push(bar.endMs);
    } else {
      laneEndTimes[assigned] = bar.endMs;
    }
    bar.subLaneIndex = assigned;
  }

  // Detect true temporal overlaps between active (non-completed) bars on the same machine
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      if (sorted[j].startMs < sorted[i].endMs) {
        if (sorted[i].op.status !== 'COMPLETED' && sorted[j].op.status !== 'COMPLETED') {
          sorted[i].hasOverlap = true;
          sorted[j].hasOverlap = true;
          overlapCount++;
        }
      }
    }
  }

  return {
    subLaneCount: Math.max(1, laneEndTimes.length),
    overlapCount,
  };
}

export const ProductionFloorGanttView: React.FC<ProductionFloorGanttViewProps> = ({
  orders: propOrders,
  machines: propMachines,
  halls: propHalls = [],
  onRefreshData,
  onSelectMo,
  embedded = false,
}) => {
  const router = useErpRouter();
  const { mode: partDisplayMode } = usePartDisplayMode();
  const timelineScrollRef = useRef<HTMLDivElement | null>(null);

  const [fetchedOrders, setFetchedOrders] = useState<ManufacturingOrder[]>([]);
  const [fetchedMachines, setFetchedMachines] = useState<Machine[]>([]);
  const [wipMetrics, setWipMetrics] = useState<WipDashboardMetrics | null>(null);
  const [loading, setLoading] = useState<boolean>(!propOrders);
  const [error, setError] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number>(() => Date.now());

  // Interactive View Controls
  const [groupBy, setGroupBy] = useState<GroupByMode>('MACHINE');
  const [horizonDays, setHorizonDays] = useState<HorizonDays>(7);
  const [windowOffsetDays, setWindowOffsetDays] = useState<number>(0);
  const [stageFilter, setStageFilter] = useState<StageFamilyKey>('ALL');
  const [hallFilter, setHallFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [onlyBottlenecks, setOnlyBottlenecks] = useState<boolean>(false);
  const [showCompleted, setShowCompleted] = useState<boolean>(false);
  const [selectedBarId, setSelectedBarId] = useState<string | null>(null);
  const [hoveredBarId, setHoveredBarId] = useState<string | null>(null);

  // Interactive Rescheduling, Machine Reassignment & MO Traveler Print state
  const [editMachineId, setEditMachineId] = useState<string>('');
  const [editStartDateIso, setEditStartDateIso] = useState<string>('');
  const [savingSchedule, setSavingSchedule] = useState<boolean>(false);
  const [scheduleNotice, setScheduleNotice] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);
  const [travelerOrder, setTravelerOrder] = useState<ManufacturingOrder | null>(null);
  const [dragState, setDragState] = useState<{
    barId: string;
    opId: string;
    originStartMs: number;
    originEndMs: number;
    startClientX: number;
    trackWidthPx: number;
    deltaDays: number;
    moved: boolean;
  } | null>(null);
  const suppressNextClickRef = useRef<boolean>(false);

  const loadLiveFloorData = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      const qs = force ? '?fresh=1' : '';
      const requests: Promise<any>[] = [
        fetch(`/api/wip/dashboard${qs}`).then(r => r.json()).catch(() => ({ success: false })),
      ];
      const needOrders = !propOrders || force;
      const needMachines = !propMachines || propMachines.length === 0 || force;
      if (needOrders) {
        requests.push(
          fetch(`/api/wip/manufacturing-orders${qs}`).then(r => r.json()).catch(() => ({ success: false })),
        );
      } else {
        requests.push(Promise.resolve(null));
      }
      if (needMachines) {
        requests.push(
          fetch(`/api/machines${qs}`).then(r => r.json()).catch(() => ({ success: false })),
        );
      } else {
        requests.push(Promise.resolve(null));
      }

      const [dashRes, moRes, machRes] = await Promise.all(requests);
      if (dashRes?.success && dashRes.data) {
        setWipMetrics(dashRes.data);
      }
      if (moRes?.success && Array.isArray(moRes.data)) {
        setFetchedOrders(moRes.data);
      }
      if (machRes?.success && Array.isArray(machRes.data)) {
        setFetchedMachines(machRes.data);
      }
      setLastSyncedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در دریافت اطلاعات زنده کارگاه');
    } finally {
      setLoading(false);
    }
  }, [propOrders, propMachines]);

  useEffect(() => {
    loadLiveFloorData(false);
  }, [loadLiveFloorData]);

  const handleManualRefresh = async () => {
    await Promise.all([
      loadLiveFloorData(true),
      onRefreshData ? Promise.resolve(onRefreshData()) : Promise.resolve(),
    ]);
  };

  const effectiveOrders = useMemo<ManufacturingOrder[]>(() => {
    if (fetchedOrders.length > 0) return fetchedOrders;
    return Array.isArray(propOrders) ? propOrders : [];
  }, [fetchedOrders, propOrders]);

  const effectiveMachines = useMemo<Machine[]>(() => {
    if (fetchedMachines.length > 0) return fetchedMachines;
    return Array.isArray(propMachines) ? propMachines : [];
  }, [fetchedMachines, propMachines]);

  const machineMap = useMemo(() => {
    const map = new Map<string, Machine>();
    for (const m of effectiveMachines) {
      if (m.id) map.set(m.id, m);
      if (m.code) map.set(String(m.code).toUpperCase(), m);
    }
    return map;
  }, [effectiveMachines]);

  const nowMs = lastSyncedAt;

  // Timeline window bounds (anchored around Today + windowOffsetDays)
  const { windowStartMs, windowEndMs, ticks } = useMemo(() => {
    const anchor = new Date(nowMs);
    anchor.setHours(0, 0, 0, 0);
    const leadDays = horizonDays === 1 ? 0 : horizonDays === 7 ? 1 : horizonDays === 14 ? 2 : 4;
    const startMs = anchor.getTime() + (windowOffsetDays - leadDays) * DAY_MS;
    const endMs = startMs + horizonDays * DAY_MS;

    const generatedTicks: Array<{ ms: number; label: string; subLabel?: string; isToday?: boolean }> = [];
    if (horizonDays === 1) {
      // 2-hour intervals across 24h (3 shifts: صبح 06-14, عصر 14-22, شب 22-06)
      for (let h = 0; h < 24; h += 2) {
        const ms = startMs + h * HOUR_MS;
        const shiftTag = h === 6 ? 'شیفت صبح' : h === 14 ? 'شیفت عصر' : h === 22 ? 'شیفت شب' : undefined;
        generatedTicks.push({
          ms,
          label: `${toPersianDigits(String(h).padStart(2, '0'))}:۰۰`,
          subLabel: shiftTag,
          isToday: h === new Date(nowMs).getHours() - (new Date(nowMs).getHours() % 2),
        });
      }
    } else {
      const todayKey = new Date(nowMs).toISOString().slice(0, 10);
      const stepDays = horizonDays === 30 ? 2 : 1;
      for (let d = 0; d < horizonDays; d += stepDays) {
        const ms = startMs + d * DAY_MS;
        const iso = new Date(ms).toISOString().slice(0, 10);
        const jalali = formatToJalali(iso);
        const parts = jalali.split('/');
        const shortJalali = parts.length === 3 ? `${parts[1]}/${parts[2]}` : jalali;
        const weekdayFa = new Date(ms).toLocaleDateString('fa-IR', { weekday: 'short' });
        generatedTicks.push({
          ms,
          label: shortJalali,
          subLabel: weekdayFa,
          isToday: iso === todayKey,
        });
      }
    }

    return { windowStartMs: startMs, windowEndMs: endMs, ticks: generatedTicks };
  }, [nowMs, horizonDays, windowOffsetDays]);

  const windowSpanMs = Math.max(HOUR_MS, windowEndMs - windowStartMs);
  const nowPercent = ((nowMs - windowStartMs) / windowSpanMs) * 100;

  // Build normalized Gantt bar items from all real ManufacturingOrders + Operations
  const allBars = useMemo<GanttBarItem[]>(() => {
    const items: GanttBarItem[] = [];

    for (const mo of effectiveOrders) {
      if (mo.status === 'CANCELLED') continue;
      if (!showCompleted && mo.status === 'COMPLETED') continue;

      const ops = Array.isArray(mo.operations)
        ? [...mo.operations].sort((a, b) => (a.stepNumber || a.sequence) - (b.stepNumber || b.sequence))
        : [];
      if (ops.length === 0) continue;

      const moStartMs =
        parseSafeTimestamp(mo.actualStartDate) ??
        parseSafeTimestamp(mo.startDate) ??
        parseSafeTimestamp(mo.createdAt) ??
        nowMs - 4 * HOUR_MS;
      const moDueMs = parseSafeTimestamp(mo.dueDate) ?? moStartMs + 3 * DAY_MS;

      let cursorMs = moStartMs;

      for (const op of ops) {
        if (!showCompleted && op.status === 'COMPLETED' && mo.status !== 'IN_PROGRESS' && mo.status !== 'RELEASED') {
          continue;
        }

        const matchedMachine =
          (op.machineId && machineMap.get(op.machineId)) ||
          (op.machineCode && machineMap.get(String(op.machineCode).toUpperCase())) ||
          undefined;

        const machineCode = matchedMachine?.code || op.machineCode || 'UNASSIGNED';
        const machineName = matchedMachine?.name || op.machineName || 'ایستگاه عمومی (بدون تخصیص ماشین)';
        const machineKey = matchedMachine?.id || op.machineId || `STAGE:${classifyStageFamily(op.processType, op.stepName, op.stepCode, machineName)}`;
        const machineHall = matchedMachine?.location || op.warehouseLocation || 'سالن تولید';
        const machineStatus = String(matchedMachine?.status || 'ACTIVE').toUpperCase();

        const stageFamily = classifyStageFamily(
          op.processType || matchedMachine?.processType,
          op.stepName,
          op.stepCode,
          machineName,
        );

        const plannedQty = Math.max(1, Number(op.plannedQty || op.moTargetQuantity || mo.targetQuantity || 1));
        const waitingQty = Math.max(0, Number(op.waitingInputQty || 0));
        const inProgressQty = Math.max(0, Number(op.inProgressQty || 0));
        const readyForTransferQty = Math.max(0, Number(op.readyForTransferQty || 0));
        const goodOutputQty = Math.max(0, Number(op.goodOutputQty || 0));
        const scrapQty = Math.max(0, Number(op.scrapQty || 0));
        const activeWipQty = waitingQty + inProgressQty + readyForTransferQty;

        const cycleSec = Math.max(5, Number(op.standardCycleTimeSec || 35));
        const totalDurationHours = Math.max(1.5, Math.min(120, (plannedQty * cycleSec) / 3600 + 0.5));
        const remainingQty = Math.max(0, plannedQty - goodOutputQty - scrapQty);
        const remainingHours =
          op.status === 'COMPLETED'
            ? 0
            : Math.max(
                activeWipQty > 0 ? 0.5 : 0,
                ((activeWipQty > 0 ? waitingQty + inProgressQty : remainingQty) * cycleSec) / 3600,
              );

        const explicitStart =
          parseSafeTimestamp(op.startDate) ??
          parseSafeTimestamp(op.assignedDate);
        const explicitEnd = parseSafeTimestamp(op.endDate);

        let startMs = explicitStart ?? cursorMs;
        if (op.status === 'IN_PROGRESS' && !explicitStart) {
          startMs = Math.min(cursorMs, nowMs - Math.min(totalDurationHours * 0.4, 4) * HOUR_MS);
        }
        let endMs = explicitEnd && explicitEnd > startMs
          ? explicitEnd
          : startMs + totalDurationHours * HOUR_MS;

        // Ensure minimum visible span of 2 hours so bars remain clickable & legible
        if (endMs - startMs < 2 * HOUR_MS) {
          endMs = startMs + 2 * HOUR_MS;
        }

        // Advance chained cursor with realistic overlap transfer (staggered batch flow)
        cursorMs = Math.max(cursorMs + 2 * HOUR_MS, startMs + (endMs - startMs) * 0.55);

        const lastActMs = parseSafeTimestamp(op.lastActivityAt) ?? startMs;
        const agingHours =
          op.status === 'COMPLETED' ? 0 : Math.max(0, Math.round(((nowMs - lastActMs) / HOUR_MS) * 10) / 10);

        const isOverdue =
          op.status !== 'COMPLETED' &&
          (Boolean(op.isCarryover) || Boolean(mo.isOverdue) || endMs < nowMs || moDueMs < nowMs);

        const progressPercent = Math.min(100, Math.round((goodOutputQty / plannedQty) * 100));

        // Real bottleneck rules
        const bottleneckReasons: string[] = [];
        let bottleneckLevel: BottleneckLevel = 'NORMAL';

        if (op.status !== 'COMPLETED') {
          if ((machineStatus === 'DOWN' || machineStatus === 'BREAKDOWN') && (waitingQty > 0 || inProgressQty > 0)) {
            bottleneckLevel = 'CRITICAL';
            bottleneckReasons.push(`ماشین ${machineName} در وضعیت خرابی/توقف است با ${formatNumber(waitingQty + inProgressQty)} عدد WIP معطل`);
          } else if (machineStatus === 'MAINTENANCE' && (waitingQty > 0 || inProgressQty > 0)) {
            bottleneckLevel = 'CRITICAL';
            bottleneckReasons.push(`ماشین ${machineName} در تعمیرات PM است و صف قطعه متوقف شده`);
          }

          if (remainingHours >= 14 || (waitingQty > 0 && waitingQty >= plannedQty * 0.65 && agingHours >= 8)) {
            bottleneckLevel = 'CRITICAL';
            bottleneckReasons.push(
              `انباشت بحرانی صف (${formatNumber(waitingQty)} عدد · ${toPersianDigits(remainingHours.toFixed(1))} ساعت بار کاری)`,
            );
          } else if (remainingHours >= 6 || (waitingQty > 0 && agingHours >= 6)) {
            if (bottleneckLevel !== 'CRITICAL') bottleneckLevel = 'WARNING';
            bottleneckReasons.push(
              `تجمع صف در انتظار (${formatNumber(waitingQty)} عدد · قدمت ${toPersianDigits(agingHours)} ساعت)`,
            );
          }

          if (isOverdue) {
            if (bottleneckLevel !== 'CRITICAL') bottleneckLevel = 'WARNING';
            bottleneckReasons.push('تاخیر نسبت به برنامه زمان‌بندی / سررسید دستور کار');
          }

          if (readyForTransferQty > 0 && readyForTransferQty >= plannedQty * 0.3) {
            if (bottleneckLevel === 'NORMAL') bottleneckLevel = 'WARNING';
            bottleneckReasons.push(`${formatNumber(readyForTransferQty)} عدد خروجی سالم معطل انتقال به مرحله بعد`);
          }
        }

        items.push({
          id: `${mo.id}::${op.id || op.stepNumber}`,
          moId: mo.id,
          moNumber: mo.moNumber,
          moStatus: mo.status,
          partId: mo.partId,
          partCode: mo.partCode,
          partName: resolvePartDisplayName(
            { partId: mo.partId, partCode: mo.partCode, partName: mo.partName },
            partDisplayMode,
          ),
          op,
          stepNumber: op.stepNumber,
          stepCode: op.stepCode || `OP${op.stepNumber}`,
          stepName: op.stepName || `مرحله ${op.stepNumber}`,
          stageFamily,
          machineKey,
          machineCode,
          machineName,
          machineHall,
          machineStatus,
          startMs,
          endMs,
          durationHours: Math.round(totalDurationHours * 10) / 10,
          remainingHours: Math.round(remainingHours * 10) / 10,
          plannedQty,
          activeWipQty,
          waitingQty,
          inProgressQty,
          readyForTransferQty,
          goodOutputQty,
          scrapQty,
          progressPercent,
          agingHours,
          isOverdue,
          hasOverlap: false,
          bottleneckLevel,
          bottleneckReasons,
          subLaneIndex: 0,
          moRef: mo,
        });
      }
    }

    return items;
  }, [effectiveOrders, machineMap, nowMs, showCompleted, partDisplayMode]);

  // Unique halls for filter dropdown
  const uniqueHalls = useMemo(() => {
    const set = new Set<string>();
    for (const h of propHalls) {
      if (h.name) set.add(h.name);
    }
    for (const b of allBars) {
      if (b.machineHall) set.add(b.machineHall);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'fa'));
  }, [propHalls, allBars]);

  // Stage Pipeline Summary (for interactive top stage strip)
  const stagePipelineStats = useMemo(() => {
    return STAGE_ORDER.map(stageKey => {
      const stageBars = allBars.filter(b => b.stageFamily === stageKey && b.op.status !== 'COMPLETED');
      const totalWip = stageBars.reduce((acc, b) => acc + b.activeWipQty, 0);
      const waitingWip = stageBars.reduce((acc, b) => acc + b.waitingQty, 0);
      const inProgWip = stageBars.reduce((acc, b) => acc + b.inProgressQty, 0);
      const backlogHours = stageBars.reduce((acc, b) => acc + b.remainingHours, 0);
      const criticalCount = stageBars.filter(b => b.bottleneckLevel === 'CRITICAL').length;
      const warningCount = stageBars.filter(b => b.bottleneckLevel === 'WARNING').length;
      return {
        ...STAGE_META[stageKey],
        activeOpsCount: stageBars.length,
        totalWip,
        waitingWip,
        inProgWip,
        backlogHours: Math.round(backlogHours * 10) / 10,
        criticalCount,
        warningCount,
      };
    });
  }, [allBars]);

  // Filter bars & construct swimlanes (by Machine or by MO/Part)
  const swimlanes = useMemo<GanttSwimlane[]>(() => {
    const q = searchQuery.trim().toLowerCase();

    const filteredBars = allBars.filter(bar => {
      if (stageFilter !== 'ALL' && bar.stageFamily !== stageFilter) return false;
      if (hallFilter !== 'ALL' && bar.machineHall !== hallFilter) return false;
      if (q) {
        const alias = getPartShopFloorAlias({ partId: bar.partId, partCode: bar.partCode });
        const officialName = bar.moRef?.partName || '';
        const hay = `${bar.partCode} ${bar.partName} ${officialName} ${alias} ${bar.moNumber} ${bar.machineCode} ${bar.machineName} ${bar.stepCode} ${bar.stepName} ${bar.machineHall}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const grouped = new Map<string, GanttBarItem[]>();
    for (const bar of filteredBars) {
      const key = groupBy === 'MACHINE' ? bar.machineKey : bar.moId;
      const list = grouped.get(key) || [];
      // Clone bar to safely compute packing & overlap flags per grouping mode
      list.push({ ...bar, bottleneckReasons: [...bar.bottleneckReasons] });
      grouped.set(key, list);
    }

    const lanes: GanttSwimlane[] = [];

    for (const [key, laneBars] of grouped.entries()) {
      const { subLaneCount, overlapCount } = packSubLanes(laneBars);

      // Promote machine-overlap bars to WARNING/CRITICAL
      if (groupBy === 'MACHINE' && overlapCount > 0) {
        for (const b of laneBars) {
          if (b.hasOverlap) {
            if (!b.bottleneckReasons.some(r => r.includes('تداخل'))) {
              b.bottleneckReasons.unshift(`تداخل همزمان با ${toPersianDigits(overlapCount)} سفارش دیگر روی این ماشین`);
            }
            if (b.bottleneckLevel === 'NORMAL') {
              b.bottleneckLevel = overlapCount >= 2 ? 'CRITICAL' : 'WARNING';
            }
          }
        }
      }

      const first = laneBars[0];
      const totalActiveWip = laneBars.reduce((s, b) => s + b.activeWipQty, 0);
      const totalWaitingQty = laneBars.reduce((s, b) => s + b.waitingQty, 0);
      const totalInProgressQty = laneBars.reduce((s, b) => s + b.inProgressQty, 0);
      const totalBacklogHours = Math.round(laneBars.reduce((s, b) => s + b.remainingHours, 0) * 10) / 10;

      // Capacity benchmark: 16h/day across 2 active shifts * horizon window (capped at 7d for realistic load %)
      const shiftCapacityHours = Math.min(horizonDays, 7) * 16;
      const utilizationPercent = Math.min(180, Math.round((totalBacklogHours / Math.max(8, shiftCapacityHours)) * 100));

      let laneBottleneck: BottleneckLevel = 'NORMAL';
      if (
        laneBars.some(b => b.bottleneckLevel === 'CRITICAL') ||
        (groupBy === 'MACHINE' && (utilizationPercent >= 100 || overlapCount >= 2))
      ) {
        laneBottleneck = 'CRITICAL';
      } else if (
        laneBars.some(b => b.bottleneckLevel === 'WARNING') ||
        (groupBy === 'MACHINE' && (utilizationPercent >= 75 || overlapCount >= 1))
      ) {
        laneBottleneck = 'WARNING';
      }

      if (onlyBottlenecks && laneBottleneck === 'NORMAL') {
        continue;
      }

      const reasonParts: string[] = [];
      if (groupBy === 'MACHINE' && (first.machineStatus === 'DOWN' || first.machineStatus === 'BREAKDOWN')) {
        reasonParts.push('توقف ماشین');
      } else if (groupBy === 'MACHINE' && first.machineStatus === 'MAINTENANCE') {
        reasonParts.push('در تعمیر PM');
      }
      if (groupBy === 'MACHINE' && overlapCount > 0) {
        reasonParts.push(`${toPersianDigits(overlapCount)} تداخل صف`);
      }
      if (totalWaitingQty > 0) {
        reasonParts.push(`${formatNumber(totalWaitingQty)} در صف`);
      }
      if (totalBacklogHours > 0) {
        reasonParts.push(`${toPersianDigits(totalBacklogHours)} ساعت بار`);
      }

      lanes.push({
        key,
        title: groupBy === 'MACHINE' ? first.machineName : first.partName,
        subtitle:
          groupBy === 'MACHINE'
            ? `${first.machineCode} · ${first.machineHall}`
            : `${first.moNumber} · ${first.partCode}`,
        metaText:
          groupBy === 'MACHINE'
            ? STAGE_META[first.stageFamily].shortLabel
            : `هدف: ${formatNumber(first.moRef.targetQuantity)} عدد · ${toPersianDigits(laneBars.length)} مرحله`,
        stageFamily: first.stageFamily,
        machineStatus: groupBy === 'MACHINE' ? first.machineStatus : undefined,
        totalActiveWip,
        totalWaitingQty,
        totalInProgressQty,
        totalBacklogHours,
        utilizationPercent,
        overlapCount,
        bottleneckLevel: laneBottleneck,
        bottleneckReasonSummary: reasonParts.join(' · ') || 'جریان عادی',
        subLaneCount,
        bars: laneBars,
        moRef: groupBy === 'ORDER' ? first.moRef : undefined,
      });
    }

    // Sort: CRITICAL bottlenecks first, then WARNING, then highest backlog hours
    const rank = (lvl: BottleneckLevel) => (lvl === 'CRITICAL' ? 0 : lvl === 'WARNING' ? 1 : 2);
    lanes.sort(
      (a, b) =>
        rank(a.bottleneckLevel) - rank(b.bottleneckLevel) ||
        b.totalBacklogHours - a.totalBacklogHours ||
        b.totalActiveWip - a.totalActiveWip,
    );

    return lanes;
  }, [allBars, groupBy, stageFilter, hallFilter, searchQuery, onlyBottlenecks, horizonDays]);

  // Global KPI summary computed from visible lanes/bars
  const summaryKpis = useMemo(() => {
    const visibleBars = swimlanes.flatMap(l => l.bars);
    const activeBars = visibleBars.filter(b => b.op.status !== 'COMPLETED');
    const totalWipQty = activeBars.reduce((s, b) => s + b.activeWipQty, 0);
    const totalBacklogHours = Math.round(activeBars.reduce((s, b) => s + b.remainingHours, 0) * 10) / 10;
    const criticalLanes = swimlanes.filter(l => l.bottleneckLevel === 'CRITICAL');
    const warningLanes = swimlanes.filter(l => l.bottleneckLevel === 'WARNING');
    const overlapTotal = swimlanes.reduce((s, l) => s + l.overlapCount, 0);
    const overdueCount = activeBars.filter(b => b.isOverdue).length;
    const topBottleneckLane = criticalLanes[0] || warningLanes[0] || null;
    const uniqueMos = new Set(activeBars.map(b => b.moId)).size;

    return {
      totalWipQty,
      uniqueMos,
      totalBacklogHours,
      criticalCount: criticalLanes.length,
      warningCount: warningLanes.length,
      overlapTotal,
      overdueCount,
      topBottleneckLane,
    };
  }, [swimlanes]);

  const selectedBar = useMemo<GanttBarItem | null>(() => {
    if (!selectedBarId) return null;
    for (const lane of swimlanes) {
      const found = lane.bars.find(b => b.id === selectedBarId);
      if (found) return found;
    }
    return null;
  }, [swimlanes, selectedBarId]);

  // Sync inspector reschedule controls whenever selected bar changes
  useEffect(() => {
    if (!selectedBar) {
      setEditMachineId('');
      setEditStartDateIso('');
      return;
    }
    setEditMachineId(selectedBar.op.machineId || '');
    setEditStartDateIso(new Date(selectedBar.startMs).toISOString().slice(0, 10));
  }, [selectedBar?.id, selectedBar?.op.machineId, selectedBar?.startMs]);

  // Compute live load hours & overlap status per machine for smart reassignment
  const machineLoadIndex = useMemo(() => {
    const stats = new Map<
      string,
      { backlogHours: number; activeBars: GanttBarItem[] }
    >();
    for (const b of allBars) {
      if (b.op.status === 'COMPLETED') continue;
      const mId = b.op.machineId || b.machineKey;
      const entry = stats.get(mId) || { backlogHours: 0, activeBars: [] };
      entry.backlogHours = Math.round((entry.backlogHours + b.remainingHours) * 10) / 10;
      entry.activeBars.push(b);
      stats.set(mId, entry);
    }
    return stats;
  }, [allBars]);

  // Compatible active machines ranked for the currently selected operation
  const rankedMachinesForSelected = useMemo(() => {
    if (!selectedBar) return [];
    const targetStage = selectedBar.stageFamily;
    const targetProcess = String(selectedBar.op.processType || '').toUpperCase();

    return effectiveMachines
      .map(m => {
        const mStatus = String(m.status || 'ACTIVE').toUpperCase();
        const isOperational = mStatus !== 'DOWN' && mStatus !== 'BREAKDOWN' && mStatus !== 'MAINTENANCE';
        const mStage = classifyStageFamily(
          Array.isArray((m as any).supportedProcesses) ? (m as any).supportedProcesses[0] : (m as any).type,
          m.name,
          m.code,
          m.name,
        );
        const supportsExactProcess =
          Array.isArray((m as any).supportedProcesses) &&
          targetProcess &&
          (m as any).supportedProcesses.some((p: string) => String(p).toUpperCase() === targetProcess);
        const isStageCompatible = supportsExactProcess || mStage === targetStage;

        const load = machineLoadIndex.get(m.id) || { backlogHours: 0, activeBars: [] };
        const hasConflictInWindow = load.activeBars.some(
          other =>
            other.id !== selectedBar.id &&
            other.startMs < selectedBar.endMs &&
            other.endMs > selectedBar.startMs,
        );

        return {
          machine: m,
          isOperational,
          isStageCompatible,
          backlogHours: load.backlogHours,
          hasConflictInWindow,
          isCurrent: m.id === selectedBar.op.machineId,
        };
      })
      .sort((a, b) => {
        if (a.isStageCompatible !== b.isStageCompatible) return a.isStageCompatible ? -1 : 1;
        if (a.isOperational !== b.isOperational) return a.isOperational ? -1 : 1;
        if (a.hasConflictInWindow !== b.hasConflictInWindow) return a.hasConflictInWindow ? 1 : -1;
        return a.backlogHours - b.backlogHours;
      });
  }, [selectedBar, effectiveMachines, machineLoadIndex]);

  // One-click smart recommendation when a bar has CRITICAL or WARNING bottleneck
  const smartBottleneckSuggestion = useMemo(() => {
    if (!selectedBar || selectedBar.op.status === 'COMPLETED') return null;
    if (selectedBar.bottleneckLevel === 'NORMAL') return null;
    const candidate = rankedMachinesForSelected.find(
      item =>
        !item.isCurrent &&
        item.isOperational &&
        item.isStageCompatible &&
        !item.hasConflictInWindow,
    ) || rankedMachinesForSelected.find(
      item => !item.isCurrent && item.isOperational && item.isStageCompatible,
    );
    return candidate || null;
  }, [selectedBar, rankedMachinesForSelected]);

  const persistOperationSchedule = useCallback(
    async (
      operationId: string,
      payload: { startDate?: string; endDate?: string; machineId?: string | null },
      successMessage: string,
    ) => {
      setSavingSchedule(true);
      setScheduleNotice(null);
      try {
        const res = await fetch(`/api/wip/operations/${encodeURIComponent(operationId)}/schedule`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const json = await res.json();
        if (!res.ok || !json?.success) {
          throw new Error(json?.error || 'خطا در ذخیره تغییر زمان‌بندی عملیات');
        }
        setScheduleNotice({ tone: 'success', text: successMessage });
        await Promise.all([
          loadLiveFloorData(true),
          onRefreshData ? Promise.resolve(onRefreshData()) : Promise.resolve(),
        ]);
      } catch (err) {
        setScheduleNotice({
          tone: 'error',
          text: err instanceof Error ? err.message : 'خطا در ثبت تغییرات زمان‌بندی',
        });
      } finally {
        setSavingSchedule(false);
      }
    },
    [loadLiveFloorData, onRefreshData],
  );

  // Global pointer listeners for horizontal drag-to-reschedule on Gantt bars
  useEffect(() => {
    if (!dragState) return;
    const handlePointerMove = (e: PointerEvent) => {
      const dx = e.clientX - dragState.startClientX;
      if (!dragState.moved && Math.abs(dx) < 6) return;
      const msPerPx = windowSpanMs / Math.max(200, dragState.trackWidthPx);
      const rawDeltaDays = Math.round((dx * msPerPx) / DAY_MS);
      setDragState(prev =>
        prev
          ? {
              ...prev,
              moved: true,
              deltaDays: rawDeltaDays,
            }
          : null,
      );
    };

    const handlePointerUp = () => {
      const finished = dragState;
      setDragState(null);
      if (finished.moved) {
        suppressNextClickRef.current = true;
        window.setTimeout(() => {
          suppressNextClickRef.current = false;
        }, 120);
        if (finished.deltaDays !== 0) {
          const nextStartIso = new Date(finished.originStartMs + finished.deltaDays * DAY_MS)
            .toISOString()
            .slice(0, 10);
          const nextEndIso = new Date(finished.originEndMs + finished.deltaDays * DAY_MS)
            .toISOString()
            .slice(0, 10);
          const signLabel = finished.deltaDays > 0 ? `+${toPersianDigits(finished.deltaDays)}` : `${toPersianDigits(finished.deltaDays)}`;
          void persistOperationSchedule(
            finished.opId,
            { startDate: nextStartIso, endDate: nextEndIso },
            `عملیات به تاریخ ${formatToJalali(nextStartIso)} (${signLabel} روز) جابه‌جا و در پایگاه داده ذخیره شد.`,
          );
        }
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [dragState, windowSpanMs, persistOperationSchedule]);

  const hoveredBar = useMemo<GanttBarItem | null>(() => {
    if (!hoveredBarId) return null;
    for (const lane of swimlanes) {
      const found = lane.bars.find(b => b.id === hoveredBarId);
      if (found) return found;
    }
    return null;
  }, [swimlanes, hoveredBarId]);

  const hasActiveFilters =
    stageFilter !== 'ALL' || hallFilter !== 'ALL' || searchQuery.trim() !== '' || onlyBottlenecks;

  const clearFilters = () => {
    setStageFilter('ALL');
    setHallFilter('ALL');
    setSearchQuery('');
    setOnlyBottlenecks(false);
  };

  // Compute CSS left/width % for a bar within the current timeline window (LTR time axis left→right)
  const getBarGeometry = (startMs: number, endMs: number) => {
    const clampedStart = Math.max(windowStartMs, startMs);
    const clampedEnd = Math.min(windowEndMs, endMs);
    const isVisible = endMs > windowStartMs && startMs < windowEndMs;
    const leftPct = ((clampedStart - windowStartMs) / windowSpanMs) * 100;
    const widthPct = Math.max(2.2, ((clampedEnd - clampedStart) / windowSpanMs) * 100);
    return {
      isVisible,
      leftPct: Math.min(97.5, Math.max(0, leftPct)),
      widthPct: Math.min(100 - Math.max(0, leftPct), widthPct),
      clippedLeft: startMs < windowStartMs,
      clippedRight: endMs > windowEndMs,
    };
  };

  const timelineMinWidthPx = horizonDays === 1 ? 920 : horizonDays === 7 ? 840 : horizonDays === 14 ? 1050 : 1200;
  const subLaneHeightPx = 44;

  return (
    <div className="space-y-4 text-right font-sans" dir="rtl">
      {/* Top Header Strip */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-4 py-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Gauge className="w-5 h-5 text-[var(--fiori-brand)] shrink-0" />
              <h2 className="text-base sm:text-lg font-bold text-[var(--fiori-text-primary)] tracking-tight">
                گانت‌چارت زنده کارگاه تولید و پایش گلوگاه‌ها
              </h2>
            </div>
            <p className="text-xs text-[var(--fiori-text-secondary)] mt-1">
              ردیابی بصری جریان قطعات کار در جریان (WIP) در مراحل برشکاری، پرسکاری، خمکاری و جوشکاری روی ماشین‌آلات مشخص جهت شناسایی سریع صف‌ها و گلوگاه‌ها
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {/* Group-by Segmented Switch */}
            <div className="inline-flex items-center p-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)]">
              <button
                type="button"
                onClick={() => setGroupBy('MACHINE')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-[var(--fiori-radius-sm)] transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 ${
                  groupBy === 'MACHINE'
                    ? 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-brand)] shadow-xs'
                    : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                }`}
              >
                <Cpu className="w-3.5 h-3.5" />
                <span>بر اساس ماشین‌آلات</span>
              </button>
              <button
                type="button"
                onClick={() => setGroupBy('ORDER')}
                className={`px-3 py-1.5 text-xs font-semibold rounded-[var(--fiori-radius-sm)] transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 ${
                  groupBy === 'ORDER'
                    ? 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-brand)] shadow-xs'
                    : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                }`}
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>بر اساس قطعه و MO</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={loading}
              className="sap-btn-standard inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>بروزرسانی زنده</span>
            </button>
          </div>
        </div>

        {/* 4-Column Flat KPI Summary Row (Zero Nested Card Sandwiches) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-[var(--fiori-border-subtle)] border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] overflow-hidden mt-3.5">
          <div className="bg-[var(--fiori-bg-surface)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">
              موجودی کار در جریان (WIP فعال)
            </div>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="text-xl font-bold font-mono tabular-nums text-[var(--fiori-text-primary)]">
                {formatNumber(summaryKpis.totalWipQty)}
              </span>
              <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                عدد · {toPersianDigits(summaryKpis.uniqueMos)} دستور کار فعال
              </span>
            </div>
          </div>

          <div className="bg-[var(--fiori-bg-surface)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">
              گلوگاه‌های بحرانی و هشدار
            </div>
            <div className="flex items-baseline gap-2 mt-1">
              <span
                className={`text-xl font-bold font-mono tabular-nums ${
                  summaryKpis.criticalCount > 0
                    ? 'text-[#DC2626]'
                    : summaryKpis.warningCount > 0
                      ? 'text-[#D97706]'
                      : 'text-[#16A34A]'
                }`}
              >
                {toPersianDigits(summaryKpis.criticalCount)}
              </span>
              <span className="text-[11px] text-[var(--fiori-text-secondary)] truncate">
                بحرانی · {toPersianDigits(summaryKpis.warningCount)} هشدار
                {summaryKpis.topBottleneckLane ? ` (${summaryKpis.topBottleneckLane.title})` : ''}
              </span>
            </div>
          </div>

          <div className="bg-[var(--fiori-bg-surface)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">
              مجموع بار صف ماشین‌آلات
            </div>
            <div className="flex items-baseline gap-2 mt-1">
              <span className="text-xl font-bold font-mono tabular-nums text-[var(--fiori-brand)]">
                {toPersianDigits(summaryKpis.totalBacklogHours)}
              </span>
              <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                ساعت ماشین‌کاری باقی‌مانده
              </span>
            </div>
          </div>

          <div className="bg-[var(--fiori-bg-surface)] px-3.5 py-2.5">
            <div className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">
              تداخل ماشین و مراحل دارای تاخیر
            </div>
            <div className="flex items-baseline gap-2 mt-1">
              <span
                className={`text-xl font-bold font-mono tabular-nums ${
                  summaryKpis.overlapTotal > 0 || summaryKpis.overdueCount > 0
                    ? 'text-[#D97706]'
                    : 'text-[var(--fiori-text-primary)]'
                }`}
              >
                {toPersianDigits(summaryKpis.overlapTotal)}
              </span>
              <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                تداخل همزمان · {toPersianDigits(summaryKpis.overdueCount)} مرحله با تاخیر
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Stage Flow Heat Strip (Interactive Stage Selector: Cutting -> Press -> Bending -> Welding -> Assembly) */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3">
        <div className="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
          <div className="text-xs font-semibold text-[var(--fiori-text-primary)]">
            توزیع جریان WIP بر اساس مراحل فرآیندی کارگاه
          </div>
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">
            برای فیلتر مستقیم گانت‌چارت روی هر مرحله کلیک کنید
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          <button
            type="button"
            onClick={() => setStageFilter('ALL')}
            className={`text-right px-3 py-2 rounded-[var(--fiori-radius-sm)] border transition-colors cursor-pointer ${
              stageFilter === 'ALL'
                ? 'border-[var(--fiori-brand)] bg-[var(--fiori-brand-bg)]'
                : 'border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-surface)] hover:bg-[var(--fiori-bg-subtle)]'
            }`}
          >
            <div className="text-xs font-semibold text-[var(--fiori-text-primary)] truncate">
              همه مراحل کارگاه
            </div>
            <div className="text-[11px] text-[var(--fiori-text-secondary)] font-mono tabular-nums mt-1">
              {toPersianDigits(allBars.filter(b => b.op.status !== 'COMPLETED').length)} عملیات فعال
            </div>
          </button>

          {stagePipelineStats.map(st => {
            const isActive = stageFilter === st.key;
            return (
              <button
                key={st.key}
                type="button"
                onClick={() => setStageFilter(isActive ? 'ALL' : st.key)}
                className={`text-right px-3 py-2 rounded-[var(--fiori-radius-sm)] border transition-colors cursor-pointer ${
                  isActive
                    ? 'border-[var(--fiori-brand)] bg-[var(--fiori-brand-bg)]'
                    : st.criticalCount > 0
                      ? 'border-[#FCA5A5] bg-[#FEF2F2]/60 hover:bg-[#FEF2F2]'
                      : 'border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-surface)] hover:bg-[var(--fiori-bg-subtle)]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-[var(--fiori-text-primary)] truncate">
                    {st.shortLabel}
                  </span>
                  {st.criticalCount > 0 ? (
                    <span className="text-[10px] font-bold text-[#DC2626] whitespace-nowrap shrink-0 tabular-nums">
                      {toPersianDigits(st.criticalCount)} گلوگاه
                    </span>
                  ) : st.warningCount > 0 ? (
                    <span className="text-[10px] font-semibold text-[#D97706] whitespace-nowrap shrink-0 tabular-nums">
                      {toPersianDigits(st.warningCount)} هشدار
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center justify-between gap-1 text-[11px] text-[var(--fiori-text-secondary)] font-mono tabular-nums mt-1">
                  <span>{formatNumber(st.totalWip)} عدد</span>
                  <span>{toPersianDigits(st.backlogHours)} ساعت</span>
                </div>
                <div className="h-1 w-full bg-[var(--fiori-border-subtle)] rounded-full overflow-hidden mt-1.5">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(st.activeOpsCount > 0 ? 12 : 0, Math.round((st.backlogHours / 24) * 100)))}%`,
                      backgroundColor: st.criticalCount > 0 ? '#DC2626' : st.barFill,
                    }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Filter & Time Horizon Toolbar */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3.5 py-2.5 flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
        <div className="flex items-center gap-2 flex-wrap flex-1">
          <div className="relative min-w-[210px] flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] absolute right-2.5 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="جستجوی قطعه، شماره MO، ماشین یا OP..."
              className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] pr-8 pl-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
            />
          </div>

          <select
            value={hallFilter}
            onChange={e => setHallFilter(e.target.value)}
            className="bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)] cursor-pointer focus:outline-none focus:border-[var(--fiori-border-focus)]"
            aria-label="فیلتر سالن"
          >
            <option value="ALL">همه سالن‌ها</option>
            {uniqueHalls.map(h => (
              <option key={h} value={h}>
                {h}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setOnlyBottlenecks(v => !v)}
            className={`px-3 py-1.5 rounded-[var(--fiori-radius-sm)] border text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              onlyBottlenecks
                ? 'bg-[#FEF2F2] border-[#DC2626] text-[#DC2626]'
                : 'bg-white border-[var(--fiori-border-input)] text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>فقط گلوگاه‌ها و هشدارها</span>
          </button>

          <label className="inline-flex items-center gap-1.5 text-xs text-[var(--fiori-text-secondary)] cursor-pointer select-none px-1 whitespace-nowrap">
            <input
              type="checkbox"
              checked={showCompleted}
              onChange={e => setShowCompleted(e.target.checked)}
              className="accent-[var(--fiori-brand)] w-3.5 h-3.5 cursor-pointer"
            />
            <span>نمایش تکمیل‌شده‌ها</span>
          </label>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="text-xs font-semibold text-[var(--fiori-brand)] hover:underline px-1.5 py-1 cursor-pointer whitespace-nowrap"
            >
              پاکسازی فیلترها
            </button>
          )}
        </div>

        {/* Time Horizon & Navigation Controls */}
        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <div className="inline-flex items-center p-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)]">
            {(
              [
                { days: 1 as HorizonDays, label: '۲۴ ساعته (شیفتی)' },
                { days: 7 as HorizonDays, label: '۷ روزه' },
                { days: 14 as HorizonDays, label: '۱۴ روزه' },
                { days: 30 as HorizonDays, label: '۳۰ روزه' },
              ] as const
            ).map(item => (
              <button
                key={item.days}
                type="button"
                onClick={() => setHorizonDays(item.days)}
                className={`px-2.5 py-1 text-[11px] font-semibold rounded-[var(--fiori-radius-sm)] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  horizonDays === item.days
                    ? 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-brand)] shadow-xs'
                    : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] bg-white overflow-hidden">
            <button
              type="button"
              onClick={() => setWindowOffsetDays(d => d - (horizonDays === 1 ? 1 : Math.max(2, Math.floor(horizonDays / 2))))}
              className="px-2 py-1.5 text-xs text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-subtle)] cursor-pointer"
              title="بازه زمانی قبل"
            >
              قبلی
            </button>
            <button
              type="button"
              onClick={() => setWindowOffsetDays(0)}
              className="px-2.5 py-1.5 text-xs font-semibold text-[var(--fiori-brand)] border-x border-[var(--fiori-border-subtle)] hover:bg-[var(--fiori-brand-bg)] cursor-pointer whitespace-nowrap"
            >
              امروز
            </button>
            <button
              type="button"
              onClick={() => setWindowOffsetDays(d => d + (horizonDays === 1 ? 1 : Math.max(2, Math.floor(horizonDays / 2))))}
              className="px-2 py-1.5 text-xs text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-subtle)] cursor-pointer"
              title="بازه زمانی بعد"
            >
              بعدی
            </button>
          </div>
        </div>
      </div>

      {/* Error / Schedule Save Feedback Strip */}
      {error && (
        <div className="bg-[#FEF2F2] border border-[#FCA5A5] rounded-[var(--fiori-radius-md)] px-4 py-3 flex items-center justify-between gap-3 text-xs text-[#991B1B]">
          <span>{error}</span>
          <button
            type="button"
            onClick={handleManualRefresh}
            className="font-semibold underline cursor-pointer whitespace-nowrap"
          >
            تلاش مجدد
          </button>
        </div>
      )}

      {scheduleNotice && (
        <div
          className={`rounded-[var(--fiori-radius-md)] px-4 py-2.5 border flex items-center justify-between gap-3 text-xs ${
            scheduleNotice.tone === 'success'
              ? 'bg-[#F0FDF4] border-[#86EFAC] text-[#166534]'
              : 'bg-[#FEF2F2] border-[#FCA5A5] text-[#991B1B]'
          }`}
        >
          <span className="font-medium">{scheduleNotice.text}</span>
          <button
            type="button"
            onClick={() => setScheduleNotice(null)}
            className="p-0.5 hover:opacity-75 cursor-pointer"
            aria-label="بستن پیام"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Gantt Workspace + Optional Side Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        <div
          className={`${
            selectedBar ? 'xl:col-span-8' : 'xl:col-span-12'
          } bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden`}
        >
          {/* Compact Legend Bar */}
          <div className="px-4 py-2 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/60 flex items-center justify-between gap-3 flex-wrap text-[11px] text-[var(--fiori-text-secondary)]">
            <div className="flex items-center gap-4 flex-wrap">
              <span className="font-semibold text-[var(--fiori-text-primary)]">
                {groupBy === 'MACHINE'
                  ? `${toPersianDigits(swimlanes.length)} ماشین / ایستگاه فعال`
                  : `${toPersianDigits(swimlanes.length)} دستور کار در جریان`}
              </span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#0284C7] inline-block" />
                <span>برشکاری</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#4F46E5] inline-block" />
                <span>پرس و فرم</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#D97706] inline-block" />
                <span>خمکاری</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#EA580C] inline-block" />
                <span>جوشکاری</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-[#16A34A] inline-block" />
                <span>مونتاژ و رنگ</span>
              </span>
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <span className="inline-flex items-center gap-1 text-[#DC2626] font-semibold">
                <AlertTriangle className="w-3 h-3" />
                <span>کادر قرمز = گلوگاه بحرانی / تداخل</span>
              </span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 text-[var(--fiori-brand)] font-medium">
                <span>خط عمودی آبی = لحظه اکنون</span>
              </span>
            </div>
          </div>

          {/* Loading Skeleton */}
          {loading && swimlanes.length === 0 ? (
            <div className="p-5 space-y-3">
              {[1, 2, 3, 4, 5].map(i => (
                <div key={i} className="flex items-center gap-3 animate-pulse">
                  <div className="w-56 h-11 bg-[var(--fiori-bg-subtle)] rounded-[var(--fiori-radius-sm)] shrink-0" />
                  <div className="flex-1 h-11 bg-[var(--fiori-bg-subtle)]/70 rounded-[var(--fiori-radius-sm)]" />
                </div>
              ))}
            </div>
          ) : swimlanes.length === 0 ? (
            <div className="p-8">
              <EmptyState
                variant={hasActiveFilters ? 'FILTER_NO_MATCH' : 'NO_DATA'}
                title={
                  hasActiveFilters
                    ? 'هیچ عملیات یا ماشینی با فیلتر فعلی منطبق نیست'
                    : 'دستور کار فعالی روی خط تولید ثبت نشده است'
                }
                description={
                  hasActiveFilters
                    ? 'فیلتر مرحله، سالن یا گزینه «فقط گلوگاه‌ها» را پاک کنید تا تمامی خطوط نمایش داده شوند.'
                    : 'پس از صدور دستور ساخت (MO) و بارگذاری مواد در کارگاه، نوارهای زمان‌بندی ماشین‌آلات و صف WIP به‌صورت زنده در این گانت‌چارت نمایش داده می‌شوند.'
                }
                actionLabel={hasActiveFilters ? 'پاکسازی فیلترها' : 'صدور دستور کار جدید (MO)'}
                onAction={hasActiveFilters ? clearFilters : () => router.openCreateMoModal()}
              />
            </div>
          ) : (
            <div className="overflow-x-auto" ref={timelineScrollRef}>
              <div style={{ minWidth: `${timelineMinWidthPx + 270}px` }}>
                {/* Timeline Header Row */}
                <div className="flex border-b border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)]/80 sticky top-0 z-20">
                  <div className="w-[270px] shrink-0 px-3.5 py-2.5 border-l border-[var(--fiori-border-default)] flex items-center justify-between text-xs font-bold text-[var(--fiori-text-primary)]">
                    <span>{groupBy === 'MACHINE' ? 'ماشین / ایستگاه کاری' : 'قطعه / دستور ساخت (MO)'}</span>
                    <span className="text-[11px] font-medium text-[var(--fiori-text-secondary)]">
                      بار / وضعیت
                    </span>
                  </div>

                  {/* LTR Time Axis Header */}
                  <div className="flex-1 relative h-11" dir="ltr">
                    <div className="grid h-full" style={{ gridTemplateColumns: `repeat(${ticks.length}, minmax(0, 1fr))` }}>
                      {ticks.map((tick, idx) => (
                        <div
                          key={tick.ms}
                          className={`px-2 py-1 border-r border-[var(--fiori-border-subtle)] flex flex-col justify-center ${
                            tick.isToday ? 'bg-[var(--fiori-brand-bg)]/70' : ''
                          } ${idx === ticks.length - 1 ? 'border-r-0' : ''}`}
                        >
                          <span
                            className={`text-[11px] font-mono tabular-nums leading-tight ${
                              tick.isToday
                                ? 'font-bold text-[var(--fiori-brand)]'
                                : 'font-semibold text-[var(--fiori-text-primary)]'
                            }`}
                          >
                            {tick.label}
                          </span>
                          {tick.subLabel && (
                            <span className="text-[10px] text-[var(--fiori-text-secondary)] truncate leading-tight">
                              {tick.subLabel}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>

                    {/* Now Marker Cap */}
                    {nowPercent >= 0 && nowPercent <= 100 && (
                      <div
                        className="absolute top-0 bottom-0 w-px bg-[var(--fiori-brand)] z-10 pointer-events-none"
                        style={{ left: `${nowPercent}%` }}
                      >
                        <div className="absolute -top-0.5 -translate-x-1/2 px-1.5 py-0.5 bg-[var(--fiori-brand)] text-white text-[9px] font-bold rounded-b-xs whitespace-nowrap">
                          اکنون
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Swimlane Rows */}
                <div className="divide-y divide-[var(--fiori-border-subtle)]">
                  {swimlanes.map(lane => {
                    const rowHeightPx = Math.max(58, lane.subLaneCount * subLaneHeightPx + 14);
                    const machineStatusInfo = lane.machineStatus ? getMachineStatusInfo(lane.machineStatus) : null;
                    const isCritical = lane.bottleneckLevel === 'CRITICAL';
                    const isWarning = lane.bottleneckLevel === 'WARNING';

                    return (
                      <div
                        key={lane.key}
                        className={`flex transition-colors ${
                          isCritical
                            ? 'bg-[#FEF2F2]/35 hover:bg-[#FEF2F2]/55'
                            : isWarning
                              ? 'bg-[#FFFBEB]/35 hover:bg-[#FFFBEB]/55'
                              : 'hover:bg-[var(--fiori-bg-subtle)]/40'
                        }`}
                      >
                        {/* Sticky Right Resource Column (RTL) */}
                        <div className="w-[270px] shrink-0 px-3.5 py-2.5 border-l border-[var(--fiori-border-default)] flex flex-col justify-center gap-1">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-[var(--fiori-text-primary)] truncate" title={lane.title}>
                                {lane.title}
                              </div>
                              <div className="text-[11px] text-[var(--fiori-text-secondary)] truncate font-mono">
                                {lane.subtitle}
                              </div>
                            </div>

                            {/* Explicit Status / Load Indicator (Color + Text, Zero Pill Clutter) */}
                            <div className="text-left shrink-0">
                              {isCritical ? (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#DC2626] whitespace-nowrap">
                                  <AlertTriangle className="w-3 h-3" />
                                  <span>گلوگاه</span>
                                </span>
                              ) : isWarning ? (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-[#D97706] whitespace-nowrap">
                                  <Clock className="w-3 h-3" />
                                  <span>هشدار صف</span>
                                </span>
                              ) : (
                                <span className="text-[10px] font-semibold text-[#16A34A] whitespace-nowrap">
                                  عادی
                                </span>
                              )}
                              {groupBy === 'MACHINE' && (
                                <div className="text-[10px] font-mono tabular-nums text-[var(--fiori-text-secondary)]">
                                  بار {toPersianDigits(lane.utilizationPercent)}٪
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--fiori-text-secondary)]">
                            <span className="truncate">{lane.bottleneckReasonSummary}</span>
                            {machineStatusInfo && machineStatusInfo.tone !== 'positive' && (
                              <span
                                className={`font-semibold whitespace-nowrap shrink-0 ${
                                  machineStatusInfo.tone === 'negative'
                                    ? 'text-[#DC2626]'
                                    : machineStatusInfo.tone === 'warning'
                                      ? 'text-[#D97706]'
                                      : 'text-[var(--fiori-text-secondary)]'
                                }`}
                              >
                                {machineStatusInfo.label}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Timeline Track (LTR Left-to-Right Chronological Axis) */}
                        <div
                          className="flex-1 relative"
                          dir="ltr"
                          style={{ height: `${rowHeightPx}px` }}
                        >
                          {/* Background Grid Columns */}
                          <div
                            className="absolute inset-0 grid pointer-events-none"
                            style={{ gridTemplateColumns: `repeat(${ticks.length}, minmax(0, 1fr))` }}
                          >
                            {ticks.map((tick, idx) => (
                              <div
                                key={tick.ms}
                                className={`h-full border-r border-[var(--fiori-border-subtle)]/70 ${
                                  tick.isToday ? 'bg-[var(--fiori-brand-bg)]/20' : ''
                                } ${idx === ticks.length - 1 ? 'border-r-0' : ''}`}
                              />
                            ))}
                          </div>

                          {/* Current Time Vertical Line */}
                          {nowPercent >= 0 && nowPercent <= 100 && (
                            <div
                              className="absolute top-0 bottom-0 w-px bg-[var(--fiori-brand)]/70 z-10 pointer-events-none"
                              style={{ left: `${nowPercent}%` }}
                            />
                          )}

                          {/* Sequential Flow Connector Lines in ORDER mode */}
                          {groupBy === 'ORDER' && lane.bars.length > 1 && (
                            <svg className="absolute inset-0 w-full h-full pointer-events-none z-0">
                              {lane.bars.slice(0, -1).map((bar, i) => {
                                const next = lane.bars[i + 1];
                                const g1 = getBarGeometry(bar.startMs, bar.endMs);
                                const g2 = getBarGeometry(next.startMs, next.endMs);
                                if (!g1.isVisible && !g2.isVisible) return null;
                                const y1 = 7 + bar.subLaneIndex * subLaneHeightPx + 18;
                                const y2 = 7 + next.subLaneIndex * subLaneHeightPx + 18;
                                return (
                                  <line
                                    key={`${bar.id}->${next.id}`}
                                    x1={`${g1.leftPct + g1.widthPct}%`}
                                    y1={y1}
                                    x2={`${g2.leftPct}%`}
                                    y2={y2}
                                    stroke="#94A3B8"
                                    strokeWidth="1.25"
                                    strokeDasharray="3 2"
                                  />
                                );
                              })}
                            </svg>
                          )}

                          {/* Gantt Operation Bars */}
                          {lane.bars.map(bar => {
                            const isDraggingThis = dragState?.barId === bar.id;
                            const previewStartMs = isDraggingThis
                              ? bar.startMs + dragState.deltaDays * DAY_MS
                              : bar.startMs;
                            const previewEndMs = isDraggingThis
                              ? bar.endMs + dragState.deltaDays * DAY_MS
                              : bar.endMs;
                            const geom = getBarGeometry(previewStartMs, previewEndMs);
                            if (!geom.isVisible) return null;

                            const stage = STAGE_META[bar.stageFamily];
                            const isSelected = selectedBarId === bar.id;
                            const isHovered = hoveredBarId === bar.id;
                            const isBarCritical = bar.bottleneckLevel === 'CRITICAL';
                            const isBarWarning = bar.bottleneckLevel === 'WARNING';
                            const isCompleted = bar.op.status === 'COMPLETED';
                            const topPx = 7 + bar.subLaneIndex * subLaneHeightPx;

                            const borderColor = isSelected || isDraggingThis
                              ? 'var(--fiori-brand)'
                              : isBarCritical
                                ? '#DC2626'
                                : isBarWarning
                                  ? '#D97706'
                                  : isCompleted
                                    ? '#86EFAC'
                                    : stage.barBorder;

                            const bgColor = isCompleted
                              ? '#F0FDF4'
                              : isBarCritical
                                ? '#FEE2E2'
                                : stage.barBg;

                            const fillColor = isCompleted
                              ? '#16A34A'
                              : isBarCritical
                                ? '#DC2626'
                                : stage.barFill;

                            return (
                              <button
                                key={bar.id}
                                type="button"
                                onPointerDown={e => {
                                  if (isCompleted || e.button !== 0) return;
                                  const trackEl = e.currentTarget.parentElement;
                                  const trackWidthPx = trackEl ? trackEl.getBoundingClientRect().width : 800;
                                  setDragState({
                                    barId: bar.id,
                                    opId: bar.op.id,
                                    originStartMs: bar.startMs,
                                    originEndMs: bar.endMs,
                                    startClientX: e.clientX,
                                    trackWidthPx,
                                    deltaDays: 0,
                                    moved: false,
                                  });
                                }}
                                onClick={() => {
                                  if (suppressNextClickRef.current) return;
                                  setSelectedBarId(isSelected ? null : bar.id);
                                }}
                                onMouseEnter={() => setHoveredBarId(bar.id)}
                                onMouseLeave={() => setHoveredBarId(prev => (prev === bar.id ? null : prev))}
                                style={{
                                  left: `${geom.leftPct}%`,
                                  width: `${geom.widthPct}%`,
                                  top: `${topPx}px`,
                                  height: '36px',
                                  backgroundColor: bgColor,
                                  borderColor,
                                }}
                                className={`absolute z-10 rounded-[5px] border text-right overflow-hidden select-none transition-transform duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--fiori-brand)] ${
                                  isCompleted ? 'cursor-pointer' : isDraggingThis ? 'cursor-grabbing ring-2 ring-[var(--fiori-brand)] shadow-lg z-30' : 'cursor-grab'
                                } ${
                                  isSelected
                                    ? 'ring-2 ring-[var(--fiori-brand)] z-20'
                                    : isHovered
                                      ? 'z-20 shadow-md -translate-y-px'
                                      : ''
                                }`}
                                title={
                                  isDraggingThis && dragState.deltaDays !== 0
                                    ? `انتقال به ${formatToJalali(new Date(previewStartMs).toISOString().slice(0, 10))}`
                                    : `${bar.partName} (${bar.moNumber}) · ${bar.stepCode} ${bar.stepName} · ${bar.machineName} · پیشرفت ${bar.progressPercent}% (برای جابه‌جایی تاریخ بکشید)`
                                }
                              >
                                {/* Progress Fill Underlay */}
                                <div
                                  className="absolute inset-y-0 left-0 opacity-22 pointer-events-none"
                                  style={{
                                    width: `${Math.max(bar.op.status === 'IN_PROGRESS' ? 8 : 0, bar.progressPercent)}%`,
                                    backgroundColor: fillColor,
                                  }}
                                />

                                {/* Bottom Progress Hairline */}
                                <div
                                  className="absolute bottom-0 left-0 h-[3px] pointer-events-none"
                                  style={{
                                    width: `${bar.progressPercent}%`,
                                    backgroundColor: fillColor,
                                  }}
                                />

                                {/* Bar Content (RTL inner layout for Persian readability) */}
                                <div
                                  dir="rtl"
                                  className="relative h-full px-2 flex items-center justify-between gap-1.5 text-[11px] leading-none"
                                  style={{ color: isBarCritical ? '#7F1D1D' : stage.textColor }}
                                >
                                  <div className="flex items-center gap-1 min-w-0">
                                    {isBarCritical ? (
                                      <AlertTriangle className="w-3 h-3 text-[#DC2626] shrink-0" />
                                    ) : bar.op.status === 'IN_PROGRESS' ? (
                                      <Play className="w-2.5 h-2.5 fill-current shrink-0" />
                                    ) : isCompleted ? (
                                      <CheckCircle2 className="w-3 h-3 text-[#16A34A] shrink-0" />
                                    ) : (
                                      <Clock className="w-2.5 h-2.5 shrink-0 opacity-75" />
                                    )}
                                    <span className="font-mono font-bold shrink-0">
                                      OP{toPersianDigits(bar.stepNumber)}
                                    </span>
                                    <span className="font-semibold truncate">
                                      {groupBy === 'MACHINE' ? bar.partName : `${bar.stepName} (${bar.machineCode})`}
                                    </span>
                                  </div>

                                  <span className="font-mono tabular-nums text-[10px] font-bold shrink-0 opacity-90">
                                    {bar.activeWipQty > 0
                                      ? `${formatNumber(bar.activeWipQty)} WIP`
                                      : `${toPersianDigits(bar.progressPercent)}٪`}
                                  </span>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Subtle Hover Preview Footer Strip (Shows live hovered bar details without layout shift) */}
          {hoveredBar && !selectedBar && (
            <div className="px-4 py-2 border-t border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/70 flex items-center justify-between gap-3 flex-wrap text-[11px] text-[var(--fiori-text-secondary)]">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-[var(--fiori-text-primary)]">{hoveredBar.partName}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{hoveredBar.moNumber}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {hoveredBar.stepCode} ({hoveredBar.stepName})
                </span>
                <span aria-hidden="true">·</span>
                <span>ماشین: {hoveredBar.machineName}</span>
              </div>
              <div className="flex items-center gap-3 font-mono tabular-nums">
                <span>صف: {formatNumber(hoveredBar.waitingQty)}</span>
                <span>پای دستگاه: {formatNumber(hoveredBar.inProgressQty)}</span>
                <span>سالم: {formatNumber(hoveredBar.goodOutputQty)}/{formatNumber(hoveredBar.plannedQty)}</span>
                <span className="text-[var(--fiori-brand)] font-sans font-semibold">برای جزئیات کلیک کنید</span>
              </div>
            </div>
          )}
        </div>

        {/* Selected Operation Detail Inspector Panel */}
        {selectedBar && (
          <aside className="xl:col-span-4 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--fiori-border-subtle)] flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] text-[var(--fiori-text-secondary)] font-mono">
                  {selectedBar.moNumber} · {selectedBar.partCode}
                </div>
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] mt-0.5 truncate">
                  {selectedBar.partName}
                </h3>
                <div className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
                  OP{toPersianDigits(selectedBar.stepNumber)} — {selectedBar.stepName} · {STAGE_META[selectedBar.stageFamily].label}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBarId(null)}
                className="p-1 text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] rounded-[var(--fiori-radius-sm)] cursor-pointer"
                aria-label="بستن جزئیات"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-4 text-xs">
              {/* Bottleneck Diagnosis */}
              {selectedBar.bottleneckReasons.length > 0 ? (
                <div
                  className={`p-3 rounded-[var(--fiori-radius-sm)] border ${
                    selectedBar.bottleneckLevel === 'CRITICAL'
                      ? 'bg-[#FEF2F2] border-[#FCA5A5] text-[#991B1B]'
                      : 'bg-[#FFFBEB] border-[#FCD34D] text-[#92400E]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-bold mb-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      {selectedBar.bottleneckLevel === 'CRITICAL'
                        ? 'تشخیص گلوگاه بحرانی روی ایستگاه'
                        : 'هشدار تراکم صف / تاخیر زمان‌بندی'}
                    </span>
                  </div>
                  <ul className="space-y-1 pr-4 list-disc">
                    {selectedBar.bottleneckReasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="p-2.5 rounded-[var(--fiori-radius-sm)] bg-[#F0FDF4] border border-[#BBF7D0] text-[#166534] flex items-center gap-2 font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>این مرحله در وضعیت عادی و بدون گلوگاه است ({getStatusLabelFa(selectedBar.op.status)}).</span>
                </div>
              )}

              {/* Smart One-Click Bottleneck Reassignment Suggestion */}
              {smartBottleneckSuggestion && (
                <div className="p-3 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)]/60 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--fiori-brand)]">
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span>پیشنهاد جابه‌جایی هوشمند به ماشین آزاد</span>
                  </div>
                  <div className="text-[11px] text-[var(--fiori-text-primary)] leading-relaxed">
                    ماشین سازگار <span className="font-bold">{smartBottleneckSuggestion.machine.name}</span>{' '}
                    (<span className="font-mono">{smartBottleneckSuggestion.machine.code}</span>) با بار صف فقط{' '}
                    <span className="font-mono font-bold tabular-nums">
                      {toPersianDigits(smartBottleneckSuggestion.backlogHours)} ساعت
                    </span>{' '}
                    {smartBottleneckSuggestion.hasConflictInWindow ? 'کمترین تراکم را دارد.' : 'در این بازه بدون تداخل آزاد است.'}
                  </div>
                  <button
                    type="button"
                    disabled={savingSchedule}
                    onClick={() =>
                      persistOperationSchedule(
                        selectedBar.op.id,
                        { machineId: smartBottleneckSuggestion.machine.id },
                        `عملیات OP${toPersianDigits(selectedBar.stepNumber)} با موفقیت به ماشین «${smartBottleneckSuggestion.machine.name}» منتقل شد.`,
                      )
                    }
                    className="sap-btn-emphasized w-full py-1.5 px-3 text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                    <span>
                      {savingSchedule
                        ? 'در حال انتقال برنامه...'
                        : `انتقال فوری به ${smartBottleneckSuggestion.machine.name}`}
                    </span>
                  </button>
                </div>
              )}

              {/* Interactive Machine Reassignment & Date Reschedule Panel */}
              {selectedBar.op.status !== 'COMPLETED' && (
                <div className="p-3 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)]/50 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-[var(--fiori-text-primary)] inline-flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                      <span>تغییر برنامه روی ماشین و تاریخ اجرا</span>
                    </span>
                    <span className="text-[10px] text-[var(--fiori-text-secondary)]">
                      یا نوار را افقی بکشید
                    </span>
                  </div>

                  <div>
                    <label className="block text-[10.5px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                      ماشین تخصیص‌یافته (ماشین‌های سازگار در اولویت بالا)
                    </label>
                    <select
                      value={editMachineId}
                      onChange={e => setEditMachineId(e.target.value)}
                      className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)] cursor-pointer"
                    >
                      <option value="">تخصیص آزاد (بدون ماشین مشخص)</option>
                      {rankedMachinesForSelected.map(item => (
                        <option key={item.machine.id} value={item.machine.id}>
                          {item.isStageCompatible ? '★ ' : ''}
                          {item.machine.name} ({item.machine.code}) — بار {toPersianDigits(item.backlogHours)}س
                          {!item.isOperational ? ' [توقف/تعمیر]' : item.hasConflictInWindow ? ' [تداخل]' : ' [آزاد]'}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-[10.5px] font-medium text-[var(--fiori-text-secondary)]">
                      تاریخ شروع عملیات (شمسی)
                    </label>
                    <JalaliDatePicker
                      value={editStartDateIso}
                      onChange={(_jalali, iso) => {
                        if (iso) setEditStartDateIso(iso);
                      }}
                      placeholder="انتخاب تاریخ شروع..."
                      className="w-full"
                    />
                    <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                      {[
                        { label: '۱ روز قبل', delta: -1 },
                        { label: 'امروز', delta: 0 },
                        { label: '+۱ روز', delta: 1 },
                        { label: '+۲ روز', delta: 2 },
                      ].map(btn => (
                        <button
                          key={btn.label}
                          type="button"
                          onClick={() => {
                            if (btn.delta === 0) {
                              setEditStartDateIso(new Date().toISOString().slice(0, 10));
                            } else {
                              const base = new Date(`${editStartDateIso || new Date().toISOString().slice(0, 10)}T08:00:00Z`);
                              base.setUTCDate(base.getUTCDate() + btn.delta);
                              setEditStartDateIso(base.toISOString().slice(0, 10));
                            }
                          }}
                          className="px-2 py-0.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-input)] bg-white hover:bg-[var(--fiori-brand-bg)] hover:text-[var(--fiori-brand)] text-[10.5px] font-medium cursor-pointer"
                        >
                          {btn.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={savingSchedule}
                    onClick={() => {
                      const durationMs = Math.max(HOUR_MS * 4, selectedBar.endMs - selectedBar.startMs);
                      const nextStartMs = editStartDateIso
                        ? new Date(`${editStartDateIso}T08:00:00Z`).getTime()
                        : selectedBar.startMs;
                      const nextEndIso = new Date(nextStartMs + durationMs).toISOString().slice(0, 10);
                      void persistOperationSchedule(
                        selectedBar.op.id,
                        {
                          machineId: editMachineId || null,
                          startDate: editStartDateIso || undefined,
                          endDate: nextEndIso,
                        },
                        `برنامه OP${toPersianDigits(selectedBar.stepNumber)} (${selectedBar.moNumber}) با موفقیت بروزرسانی شد.`,
                      );
                    }}
                    className="sap-btn-standard w-full py-1.5 px-3 text-xs inline-flex items-center justify-center gap-1.5 text-[var(--fiori-brand)] border-[var(--fiori-brand-border)] bg-white hover:bg-[var(--fiori-brand-bg)] cursor-pointer font-semibold"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingSchedule ? 'در حال ذخیره...' : 'ذخیره تغییر برنامه روی خط'}</span>
                  </button>
                </div>
              )}

              {/* Machine & Schedule Metadata */}
              <div className="grid grid-cols-2 gap-3 pb-3 border-b border-[var(--fiori-border-subtle)]">
                <div>
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">ماشین تخصیص‌یافته</div>
                  <div className="font-bold text-[var(--fiori-text-primary)] mt-0.5">{selectedBar.machineName}</div>
                  <div className="text-[11px] text-[var(--fiori-text-secondary)] font-mono">
                    {selectedBar.machineCode} · {selectedBar.machineHall}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-[var(--fiori-text-secondary)]">وضعیت اجرا و بار کاری</div>
                  <div className="font-bold text-[var(--fiori-text-primary)] mt-0.5">
                    {getStatusLabelFa(selectedBar.op.status)}
                  </div>
                  <div className="text-[11px] text-[var(--fiori-text-secondary)] font-mono tabular-nums">
                    زمان باقی‌مانده: {toPersianDigits(selectedBar.remainingHours)} ساعت · سیکل{' '}
                    {toPersianDigits(selectedBar.op.standardCycleTimeSec || 0)} ثانیه
                  </div>
                </div>
              </div>

              {/* WIP Conservation Breakdown */}
              <div>
                <div className="flex items-center justify-between text-[11px] mb-1.5">
                  <span className="font-semibold text-[var(--fiori-text-primary)]">پیشرفت و تراز WIP این مرحله</span>
                  <span className="font-mono font-bold tabular-nums text-[var(--fiori-brand)]">
                    {toPersianDigits(selectedBar.progressPercent)}٪ تکمیل
                  </span>
                </div>
                <div className="h-2 w-full bg-[var(--fiori-bg-subtle)] rounded-full overflow-hidden mb-3">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${selectedBar.progressPercent}%`,
                      backgroundColor:
                        selectedBar.bottleneckLevel === 'CRITICAL'
                          ? '#DC2626'
                          : STAGE_META[selectedBar.stageFamily].barFill,
                    }}
                  />
                </div>

                <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                  <div className="p-2 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)]/70">
                    <div className="text-[10px] font-sans text-[var(--fiori-text-secondary)]">در صف ورودی</div>
                    <div className="text-sm font-bold text-[var(--fiori-text-primary)] mt-0.5">
                      {formatNumber(selectedBar.waitingQty)}
                    </div>
                  </div>
                  <div className="p-2 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)]/70">
                    <div className="text-[10px] font-sans text-[var(--fiori-text-secondary)]">در حال ساخت</div>
                    <div className="text-sm font-bold text-[var(--fiori-brand)] mt-0.5">
                      {formatNumber(selectedBar.inProgressQty)}
                    </div>
                  </div>
                  <div className="p-2 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)]/70">
                    <div className="text-[10px] font-sans text-[var(--fiori-text-secondary)]">آماده انتقال</div>
                    <div className="text-sm font-bold text-[#D97706] mt-0.5">
                      {formatNumber(selectedBar.readyForTransferQty)}
                    </div>
                  </div>
                  <div className="p-2 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)]/70">
                    <div className="text-[10px] font-sans text-[var(--fiori-text-secondary)]">تولید سالم</div>
                    <div className="text-sm font-bold text-[#16A34A] mt-0.5">
                      {formatNumber(selectedBar.goodOutputQty)}
                    </div>
                  </div>
                  <div className="p-2 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)]/70">
                    <div className="text-[10px] font-sans text-[var(--fiori-text-secondary)]">تیراژ برنامه</div>
                    <div className="text-sm font-bold text-[var(--fiori-text-primary)] mt-0.5">
                      {formatNumber(selectedBar.plannedQty)}
                    </div>
                  </div>
                  <div className="p-2 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)]/70">
                    <div className="text-[10px] font-sans text-[var(--fiori-text-secondary)]">ضایعات ثبت‌شده</div>
                    <div className="text-sm font-bold text-[#DC2626] mt-0.5">
                      {formatNumber(selectedBar.scrapQty)}
                    </div>
                  </div>
                </div>
              </div>

              {/* All Stages of This MO Mini-Stepper */}
              <div className="pt-2 border-t border-[var(--fiori-border-subtle)]">
                <div className="text-[11px] font-semibold text-[var(--fiori-text-primary)] mb-2">
                  توالی مراحل دستور ساخت {selectedBar.moNumber}
                </div>
                <div className="space-y-1.5">
                  {[...(selectedBar.moRef.operations || [])]
                    .sort((a, b) => a.stepNumber - b.stepNumber)
                    .map(step => {
                      const isCurrent = step.id === selectedBar.op.id || step.stepNumber === selectedBar.stepNumber;
                      const stepWip = (step.waitingInputQty || 0) + (step.inProgressQty || 0) + (step.readyForTransferQty || 0);
                      return (
                        <div
                          key={step.id || step.stepNumber}
                          className={`px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] flex items-center justify-between gap-2 text-[11px] ${
                            isCurrent
                              ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] font-semibold'
                              : 'bg-[var(--fiori-bg-subtle)]/50 text-[var(--fiori-text-secondary)]'
                          }`}
                        >
                          <span className="truncate">
                            OP{toPersianDigits(step.stepNumber)} · {step.stepName}
                          </span>
                          <span className="font-mono tabular-nums whitespace-nowrap shrink-0">
                            {step.status === 'COMPLETED'
                              ? 'تکمیل'
                              : `${formatNumber(stepWip)} WIP`}
                          </span>
                        </div>
                      );
                    })}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="pt-2 border-t border-[var(--fiori-border-subtle)] flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    if (onSelectMo) {
                      onSelectMo(selectedBar.moRef);
                    } else {
                      router.openMoDrawer(selectedBar.moId);
                    }
                  }}
                  className="sap-btn-emphasized flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs cursor-pointer whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>پرونده دستور ساخت</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTravelerOrder(selectedBar.moRef)}
                  className="sap-btn-standard inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs cursor-pointer whitespace-nowrap text-[var(--fiori-brand)]"
                  title="چاپ کارت همراه دستور ساخت با بارکد و QR"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>کارت همراه</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    router.navigate({
                      tab: 'master_data',
                      masterSubSection: 'ROUTINGS',
                      docQuery: selectedBar.partCode,
                    })
                  }
                  className="sap-btn-standard inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs cursor-pointer whitespace-nowrap"
                >
                  <GitBranch className="w-3.5 h-3.5" />
                  <span>مسیر</span>
                </button>
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* Printable MO Traveler Modal */}
      <MoTravelerPrintModal
        isOpen={Boolean(travelerOrder)}
        onClose={() => setTravelerOrder(null)}
        order={travelerOrder}
      />
    </div>
  );
};
