import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  TrendingUp,
  Handshake,
  Gauge,
  Shuffle,
  GitBranch,
  ShoppingCart,
  RefreshCw,
  Send,
  Lock,
  Sparkles,
  ArrowUpLeft,
  CheckCircle2,
  AlertTriangle,
  Plus,
  Wrench,
  Clock,
  Zap,
} from 'lucide-react';
import {
  FioriIconTabBar,
  FioriIconTabItem,
  FioriKpiStrip,
  FioriDataTable,
  FioriTableColumn,
  FioriObjectStatus,
  FioriMessageStrip,
  FioriDialog,
  Code,
  DataStateView,
} from '../fiori/ui';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { useEnterpriseUx } from '../../context/EnterpriseUxContext';
import { useErpRouter, useRouteSubView, RouteNavigateParams } from '../../context/RouterContext';
import { PlanningExtensionsWorkbench } from './PlanningExtensionsWorkbench';

type SuiteTab =
  | 'forecast'
  | 'sop'
  | 'capacity'
  | 'smed_conwip'
  | 'mrp_pegging'
  | 'procurement_otif'
  | 'extensions';
type ForecastMethod = 'MOVING_AVG' | 'EXP_SMOOTHING' | 'SEASONAL';
type SopScenario = 'BASELINE' | 'OVERTIME' | 'SUBCONTRACT' | 'SHIFT_DEMAND';

interface ForecastRow {
  partId: string;
  partNumber: string;
  partName: string;
  category: string;
  method: ForecastMethod;
  alpha: number;
  suggestedAlpha: number;
  needsAutoAlphaFix: boolean;
  hasHistory?: boolean;
  observedHistoryMonths?: number;
  insufficientHistory?: boolean;
  mapePct: number | null;
  biasPct: number | null;
  next3Months: Array<{ month: string; forecastQty: number }>;
  nextMonthQty: number;
}

interface SopMonthRow {
  month: string;
  workingDays?: number;
  demandUnits: number;
  requiredHours: number;
  availableHours: number;
  capacityGapHours: number;
  utilizationPct: number;
  revenueMillionToman: number;
  costMillionToman: number;
  marginPct: number | null;
  hasGap: boolean;
}

interface SopCycleRecord {
  id: string;
  version: string;
  monthLabel: string;
  scenario: SopScenario;
  decisionText: string;
  ownerName: string;
  lockedAt: string;
  status: 'DRAFT' | 'LOCKED';
  totalDemandUnits: number;
  totalCapacityHours: number;
  projectedMarginPct: number | null;
}

interface ForecastSopResponse {
  summary: {
    trackedParts: number;
    partsWithSufficientHistory?: number;
    insufficientHistoryCount?: number;
    avgMapePct: number | null;
    avgBiasPct: number | null;
    autoFixNeededCount: number;
    lockedSopCount: number;
  };
  forecasts: ForecastRow[];
  pushedSnapshots: Array<{
    id: string;
    planNumber?: string;
    partNumber: string;
    partName: string;
    nextMonthQty: number;
    pushedAt: string;
    pushedBy: string;
  }>;
  sopSixMonthPlan: SopMonthRow[];
  sopCycles: SopCycleRecord[];
}

interface MovableOperationItem {
  productionOperationId: string;
  moId: string;
  moNumber: string;
  partNumber: string;
  partName: string;
  stepNumber: number;
  stepName: string;
  plannedDieId: string | null;
  plannedDieCode: string | null;
  remainingHours: number;
  eligibleTargetMachines: Array<{
    machineId: string;
    machineCode: string;
    machineName: string;
    hall: string;
    currentLoadPct: number;
  }>;
}

interface CapacitySmedConwipResponse {
  availableShifts?: Array<{
    id: string;
    code: string;
    name: string;
    startTime: string;
    endTime: string;
    productiveHours: number;
  }>;
  rccpByHall: Array<{
    hall: string;
    machineCount: number;
    availableMonthlyHours: number;
    loadHours: number;
    loadPct: number;
    status: 'OVERLOADED' | 'TIGHT' | 'BALANCED';
  }>;
  crpMachines: Array<{
    machineId: string;
    machineCode: string;
    machineName: string;
    hall: string;
    status: string;
    dailyShiftCapacityHours: number;
    dailyLoadHours: number;
    loadPct: number;
    isBottleneck: boolean;
  }>;
  finiteShifts: Array<{
    id: string;
    machineId?: string;
    machineCode: string;
    machineName: string;
    originalLoadPct: number;
    shiftedHours: number;
    newLoadPct: number;
    actionTaken: string;
    movableOperations?: MovableOperationItem[];
  }>;
  smed: {
    algorithm?: string;
    matrix: Array<{
      id: string;
      fromFamily: string;
      toFamily: string;
      changeoverMinutes: number;
      costPerMinuteToman: number;
    }>;
    originalSequence: Array<{ moId?: string; moNumber: string; partNumber: string; partName: string; family: string; qty: number }>;
    optimizedSequence: Array<{ moId?: string; moNumber: string; partNumber: string; partName: string; family: string; qty: number }>;
    originalMinutes: number;
    optimizedMinutes: number;
    savedMinutes: number;
    savedCostToman: number;
  };
  conwipLines: Array<{
    lineId: string;
    lineName: string;
    wipCap: number;
    releasePolicy: 'CONWIP' | 'KANBAN';
    currentWipCount: number;
    utilizationPct: number;
    gateStatus: 'OPEN' | 'HOLD';
    gateMessage: string;
  }>;
}

interface MrpPeggingResponse {
  summary: {
    totalExceptions: number;
    criticalCount: number;
    peggedChainsCount: number;
    uncoveredCount: number;
  };
  exceptions: Array<{
    id: string;
    code: 'EXPEDITE' | 'RESCHEDULE_OUT' | 'CANCEL_EXCESS' | 'SHORTAGE_URGENT';
    labelFa: string;
    severity: 'CRITICAL' | 'WARNING' | 'INFO';
    objectCode: string;
    partName: string;
    detail: string;
    recommendedAction: string;
    targetRoute: RouteNavigateParams;
  }>;
  peggingChains: Array<{
    id: string;
    customerName: string;
    customerOrderNumber: string;
    dueDateJalali: string;
    partNumber: string;
    partName: string;
    orderedQty: number;
    deliveredQty: number;
    mpsRef: string;
    supplyDocNumber: string;
    supplyType: 'MO' | 'PR' | 'PLANNED_ORDER';
    supplyStatus: string;
    receiptRef: string;
    peggingHealth: 'COVERED' | 'IN_PROGRESS' | 'UNCOVERED';
  }>;
}

interface PurchaseOrderRow {
  id: string;
  poNumber: string;
  prNumber?: string;
  supplierCode: string;
  supplierName: string;
  partId: string;
  partNumber: string;
  partName: string;
  orderedQty: number;
  unitPriceToman: number;
  promisedDateJalali: string;
  deliveredDateJalali: string;
  receivedQty: number;
  invoicedQty: number;
  invoicedUnitPriceToman: number;
  invoiceNumber?: string;
  threeWayStatus: 'PENDING_RECEIPT' | 'PARTIAL_RECEIPT' | 'MATCHED' | 'PRICE_VARIANCE' | 'QTY_VARIANCE';
  paymentStatus: 'UNPAID' | 'SCHEDULED' | 'PAID';
  totalAmountToman: number;
}

interface SupplierScorecardRow {
  supplierCode: string;
  supplierName: string;
  totalPos: number;
  onTimePct: number | null;
  inFullPct: number | null;
  otifPct: number | null;
  promisedLeadTimeDays: number;
  actualLeadTimeDays: number;
  leadTimeDriftDays: number;
  linkedPartIds: string[];
}

interface ProcurementOtifResponse {
  openPrs: Array<{
    id: string;
    prNumber: string;
    status: string;
    createdAtJalali: string;
    linesCount: number;
    firstPartNumber: string;
    firstPartName: string;
    totalRequestedQty: number;
  }>;
  purchaseOrders: PurchaseOrderRow[];
  unpaidCommitmentsToman: number;
  supplierScorecards: SupplierScorecardRow[];
}

const FORECAST_LABELS: Record<ForecastMethod, string> = {
  MOVING_AVG: 'میانگین متحرک',
  EXP_SMOOTHING: 'هموارسازی نمایی',
  SEASONAL: 'فصلی (Seasonal)',
};

const SOP_SCENARIO_LABELS: Record<SopScenario, string> = {
  BASELINE: 'حالت پایه (بدون تغییر ظرفیت)',
  OVERTIME: 'اضافه‌کاری شیفت شب و پنج‌شنبه',
  SUBCONTRACT: 'برون‌سپاری پیمانکاری پرس',
  SHIFT_DEMAND: 'تراز تقاضا و انتقال تحویل به ماه بعد',
};

const THREE_WAY_META: Record<
  PurchaseOrderRow['threeWayStatus'],
  { label: string; tone: 'positive' | 'critical' | 'negative' | 'info' }
> = {
  PENDING_RECEIPT: { label: 'در انتظار رسید', tone: 'info' },
  PARTIAL_RECEIPT: { label: 'رسید جزئی', tone: 'critical' },
  MATCHED: { label: 'تطبیق کامل سه‌طرفه', tone: 'positive' },
  PRICE_VARIANCE: { label: 'اختلاف قیمت فاکتور', tone: 'negative' },
  QTY_VARIANCE: { label: 'اختلاف مقدار رسید/فاکتور', tone: 'negative' },
};

export const AdvancedPlanningSuiteView: React.FC = () => {
  const { runOptimisticMutation, showUndoToast } = useEnterpriseUx();
  const { navigate } = useErpRouter();

  const [activeTab, setActiveTab] = useRouteSubView<SuiteTab>('forecast', [
    'forecast',
    'sop',
    'capacity',
    'smed_conwip',
    'mrp_pegging',
    'procurement_otif',
    'extensions',
  ]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [forecastSop, setForecastSop] = useState<ForecastSopResponse | null>(null);
  const [capSmedConwip, setCapSmedConwip] = useState<CapacitySmedConwipResponse | null>(null);
  const [mrpPegging, setMrpPegging] = useState<MrpPeggingResponse | null>(null);
  const [procurementOtif, setProcurementOtif] = useState<ProcurementOtifResponse | null>(null);

  // S&OP Form State
  const [sopMonth, setSopMonth] = useState('فروردین ۱۴۰۵');
  const [sopScenario, setSopScenario] = useState<SopScenario>('OVERTIME');
  const [sopDecisionText, setSopDecisionText] = useState('');
  const [sopOwner, setSopOwner] = useState('مدیر برنامه‌ریزی و عملیات');
  const [lockingSop, setLockingSop] = useState(false);

  // New PO Form State
  const [poSupplierName, setPoSupplierName] = useState('فولاد مبارکه اصفهان');
  const [poPartNumber, setPoPartNumber] = useState('SAPCO-COIL-DC04');
  const [poPartName, setPoPartName] = useState('کویل ورق روغنی DC04');
  const [poQty, setPoQty] = useState('5000');
  const [poUnitPrice, setPoUnitPrice] = useState('49000');
  const [poLeadTime, setPoLeadTime] = useState('7');
  const [creatingPo, setCreatingPo] = useState(false);

  // 3-Way Match Dialog State
  const [matchingPo, setMatchingPo] = useState<PurchaseOrderRow | null>(null);
  const [matchReceivedQty, setMatchReceivedQty] = useState('');
  const [matchInvoicedQty, setMatchInvoicedQty] = useState('');
  const [matchInvoicePrice, setMatchInvoicePrice] = useState('');
  const [matchInvoiceNumber, setMatchInvoiceNumber] = useState('');
  const [matchMarkPaid, setMatchMarkPaid] = useState(false);

  // PL-07 SMED Apply Queue State & PL-06 Finite Move State
  const [applyingSmed, setApplyingSmed] = useState(false);
  const [movingOp, setMovingOp] = useState<MovableOperationItem | null>(null);
  const [moveTargetMachineId, setMoveTargetMachineId] = useState('');
  const [moveTargetShiftId, setMoveTargetShiftId] = useState('');
  const [moveAssignedDate, setMoveAssignedDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [moveReason, setMoveReason] = useState('');
  const [submittingMove, setSubmittingMove] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [fsRes, csRes, mpRes, poRes] = await Promise.all([
        fetch('/api/planning-control/forecast-sop').then(r => r.json()),
        fetch('/api/planning-control/capacity-smed-conwip').then(r => r.json()),
        fetch('/api/planning-control/mrp-pegging').then(r => r.json()),
        fetch('/api/planning-control/procurement-otif-kpi').then(r => r.json()),
      ]);
      if (!fsRes.success) throw new Error(fsRes.error || 'خطا در پیش‌بینی تقاضا و S&OP');
      if (!csRes.success) throw new Error(csRes.error || 'خطا در ظرفیت سه‌مرحله‌ای و SMED');
      if (!mpRes.success) throw new Error(mpRes.error || 'خطا در استثناهای MRP');
      if (!poRes.success) throw new Error(poRes.error || 'خطا در تدارکات و OTIF');

      setForecastSop(fsRes.data);
      setCapSmedConwip(csRes.data);
      setMrpPegging(mpRes.data);
      setProcurementOtif(poRes.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطای ارتباط با سرور برنامه‌ریزی پیشرفته');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // PL-04 Actions
  const handleForecastUpdate = useCallback(
    async (row: ForecastRow, method: ForecastMethod, alpha: number) => {
      const prev = forecastSop;
      await runOptimisticMutation({
        applyOptimistic: () => {
          setForecastSop(cur =>
            cur
              ? {
                  ...cur,
                  forecasts: cur.forecasts.map(f =>
                    f.partId === row.partId ? { ...f, method, alpha } : f
                  ),
                }
              : cur
          );
        },
        rollback: () => setForecastSop(prev),
        request: async () => {
          const res = await fetch(`/api/planning-control/forecast/${encodeURIComponent(row.partId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ method, alpha }),
          }).then(r => r.json());
          if (!res.success) throw new Error(res.error || 'خطا در به‌روزرسانی مدل پیش‌بینی');
          await loadAll();
        },
        successTitle: `مدل پیش‌بینی ${row.partNumber} به‌روزرسانی شد`,
        successDetail: `${FORECAST_LABELS[method]} (α=${toPersianDigits(alpha)})`,
      });
    },
    [forecastSop, runOptimisticMutation, loadAll]
  );

  const handlePushToMps = useCallback(
    async (row: ForecastRow) => {
      const res = await fetch('/api/planning-control/forecast/push-mps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partId: row.partId,
          partNumber: row.partNumber,
          partName: row.partName,
          nextMonthQty: row.nextMonthQty,
          pushedBy: 'واحد برنامه‌ریزی تولید',
        }),
      }).then(r => r.json());
      if (res.success) {
        showUndoToast({
          title: `پیش‌بینی ${row.partNumber} به MPS ارسال شد`,
          detail: `شماره برنامه پیش‌نویس: ${res.data?.planNumber || 'DRAFT'} — مقدار: ${formatNumber(row.nextMonthQty)} عدد`,
          variant: 'success',
        });
        await loadAll();
      } else {
        setError(res.error || 'خطا در ارسال پیش‌بینی به MPS');
      }
    },
    [loadAll, showUndoToast]
  );

  // PL-05 Lock S&OP
  const handleLockSop = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sopDecisionText.trim() || !forecastSop) return;
    setLockingSop(true);
    try {
      const totalDemandUnits = forecastSop.sopSixMonthPlan.reduce((s, m) => s + m.demandUnits, 0);
      const totalCapacityHours = forecastSop.sopSixMonthPlan.reduce((s, m) => s + m.availableHours, 0);
      const validMargins = forecastSop.sopSixMonthPlan
        .map(m => m.marginPct)
        .filter((v): v is number => v !== null && v !== undefined);
      const projectedMarginPct =
        validMargins.length > 0
          ? Math.round((validMargins.reduce((s, v) => s + v, 0) / validMargins.length) * 100) / 100
          : null;

      const res = await fetch('/api/planning-control/sop/lock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          monthLabel: sopMonth,
          scenario: sopScenario,
          decisionText: sopDecisionText.trim(),
          ownerName: sopOwner.trim() || 'مدیر برنامه‌ریزی و عملیات',
          totalDemandUnits,
          totalCapacityHours,
          projectedMarginPct,
        }),
      }).then(r => r.json());
      if (!res.success) throw new Error(res.error || 'خطا در قفل‌گذاری S&OP');
      setSopDecisionText('');
      showUndoToast({
        title: `نسخه ${res.data?.version || 'MPS'} قفل و تصویب شد`,
        detail: `${sopMonth} — ${SOP_SCENARIO_LABELS[sopScenario]}`,
        variant: 'success',
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ثبت مصوبه S&OP');
    } finally {
      setLockingSop(false);
    }
  };

  // PL-07 SMED Rule Update
  const handleSaveSmedRule = useCallback(
    async (
      rule: CapacitySmedConwipResponse['smed']['matrix'][number],
      newMinutes: number
    ) => {
      const prev = capSmedConwip;
      await runOptimisticMutation({
        applyOptimistic: () => {
          setCapSmedConwip(cur =>
            cur
              ? {
                  ...cur,
                  smed: {
                    ...cur.smed,
                    matrix: cur.smed.matrix.map(m =>
                      m.id === rule.id ? { ...m, changeoverMinutes: newMinutes } : m
                    ),
                  },
                }
              : cur
          );
        },
        rollback: () => setCapSmedConwip(prev),
        request: async () => {
          const res = await fetch('/api/planning-control/smed/rule', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...rule, changeoverMinutes: newMinutes }),
          }).then(r => r.json());
          if (!res.success) throw new Error(res.error || 'خطا در ذخیره زمان تعویض قالب');
          await loadAll();
        },
        successTitle: 'زمان تعویض قالب SMED به‌روزرسانی شد',
        successDetail: `${rule.fromFamily} ← ${rule.toFamily}: ${toPersianDigits(newMinutes)} دقیقه`,
      });
    },
    [capSmedConwip, runOptimisticMutation, loadAll]
  );

  // PL-07 Apply SMED Optimized Sequence to live ManufacturingOrder / ProductionOperation queue
  const handleApplySmedSequence = useCallback(async () => {
    if (!capSmedConwip) return;
    const orderedMoIds = capSmedConwip.smed.optimizedSequence
      .map(item => item.moId)
      .filter((id): id is string => Boolean(id));
    if (orderedMoIds.length === 0) return;

    setApplyingSmed(true);
    try {
      const res = await fetch('/api/planning-control/smed/apply-sequence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderedMoIds,
          actorName: 'برنامه‌ریز تولید',
        }),
      }).then(r => r.json());
      if (!res.success) throw new Error(res.error || 'خطا در اعمال ترتیب بهینه SMED');
      showUndoToast({
        title: 'توالی بهینه SMED روی صف واقعی عملیات‌ها اعمال شد',
        detail: `${toPersianDigits(res.data?.updatedMoCount || orderedMoIds.length)} دستور ساخت و ${toPersianDigits(res.data?.updatedOpCount || 0)} عملیات بازچیدمان شد`,
        variant: 'success',
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در اعمال ترتیب بهینه SMED');
    } finally {
      setApplyingSmed(false);
    }
  }, [capSmedConwip, loadAll, showUndoToast]);

  // PL-06 Move Bottleneck Operation to Compatible Machine & Shift
  const handleMoveFiniteOp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movingOp || !moveTargetMachineId || !moveTargetShiftId || !moveAssignedDate) return;
    setSubmittingMove(true);
    try {
      const res = await fetch('/api/planning-control/finite-scheduling/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productionOperationId: movingOp.productionOperationId,
          targetMachineId: moveTargetMachineId,
          targetShiftId: moveTargetShiftId,
          assignedDate: moveAssignedDate,
          reason: moveReason.trim() || undefined,
          actorName: 'برنامه‌ریز تولید',
        }),
      }).then(r => r.json());
      if (!res.success) throw new Error(res.error || 'خطا در انتقال عملیات گلوگاه');
      showUndoToast({
        title: `عملیات ${movingOp.moNumber} منتقل شد`,
        detail: `به ماشین ${res.data?.targetMachineCode || ''} در شیفت ${res.data?.targetShiftName || ''} (${res.data?.assignedDateJalali || ''})`,
        variant: 'success',
      });
      setMovingOp(null);
      setMoveReason('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در انتقال عملیات گلوگاه');
    } finally {
      setSubmittingMove(false);
    }
  };

  // PL-08 CONWIP Cap & Gate Update
  const handleSaveConwipCap = useCallback(
    async (
      line: CapacitySmedConwipResponse['conwipLines'][number],
      wipCap: number,
      releasePolicy: 'CONWIP' | 'KANBAN',
      gateStatus?: 'OPEN' | 'HOLD'
    ) => {
      const nextGate = gateStatus ?? line.gateStatus;
      const prev = capSmedConwip;
      await runOptimisticMutation({
        applyOptimistic: () => {
          setCapSmedConwip(cur =>
            cur
              ? {
                  ...cur,
                  conwipLines: cur.conwipLines.map(l =>
                    l.lineId === line.lineId
                      ? {
                          ...l,
                          wipCap,
                          releasePolicy,
                          gateStatus: nextGate,
                        }
                      : l
                  ),
                }
              : cur
          );
        },
        rollback: () => setCapSmedConwip(prev),
        request: async () => {
          const res = await fetch('/api/planning-control/conwip/cap', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              lineId: line.lineId,
              lineName: line.lineName,
              wipCap,
              releasePolicy,
              gateStatus: nextGate,
            }),
          }).then(r => r.json());
          if (!res.success) throw new Error(res.error || 'خطا در به‌روزرسانی سقف CONWIP');
          await loadAll();
        },
        successTitle: `دروازه CONWIP خط «${line.lineName}» ذخیره شد`,
        successDetail: `سقف: ${toPersianDigits(wipCap)} سفارش · وضعیت: ${nextGate === 'HOLD' ? 'HOLD (قفل صدور)' : 'OPEN (آزاد)'}`,
      });
    },
    [capSmedConwip, runOptimisticMutation, loadAll]
  );

  // PL-13 Create PO
  const handleCreatePo = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingPo(true);
    try {
      const res = await fetch('/api/planning-control/procurement/po', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierCode: `SUP-${poSupplierName.slice(0, 4)}`,
          supplierName: poSupplierName.trim(),
          partId: `PART-${poPartNumber.trim()}`,
          partNumber: poPartNumber.trim(),
          partName: poPartName.trim(),
          orderedQty: Number(poQty),
          unitPriceToman: Number(poUnitPrice),
          leadTimeDays: Number(poLeadTime),
        }),
      }).then(r => r.json());
      if (!res.success) throw new Error(res.error || 'خطا در صدور سفارش خرید');
      showUndoToast({
        title: `سفارش خرید ${res.data?.poNumber} صادر شد`,
        detail: `${poPartName} — ${formatNumber(Number(poQty))} واحد`,
        variant: 'success',
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ثبت PO');
    } finally {
      setCreatingPo(false);
    }
  };

  // PL-13 3-Way Match Submit
  const handleSubmitThreeWayMatch = async () => {
    if (!matchingPo) return;
    try {
      const res = await fetch('/api/planning-control/procurement/three-way-match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          poId: matchingPo.id,
          receivedQty: Number(matchReceivedQty),
          invoicedQty: Number(matchInvoicedQty),
          invoicedUnitPriceToman: Number(matchInvoicePrice),
          invoiceNumber: matchInvoiceNumber.trim(),
          markPaid: matchMarkPaid,
        }),
      }).then(r => r.json());
      if (!res.success) throw new Error(res.error || 'خطا در تطبیق سه‌طرفه');
      setMatchingPo(null);
      showUndoToast({
        title: `تطبیق سه‌طرفه ${matchingPo.poNumber} ثبت شد`,
        detail: THREE_WAY_META[res.data?.threeWayStatus as PurchaseOrderRow['threeWayStatus']]?.label || '',
        variant: 'success',
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در تطبیق سه‌طرفه');
    }
  };

  // PL-14 Apply Supplier Actual Lead Time to MRP
  const handleApplyLeadTime = async (sup: SupplierScorecardRow) => {
    const res = await fetch('/api/planning-control/suppliers/apply-leadtime', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        supplierCode: sup.supplierCode,
        actualLeadTimeDays: Math.max(1, Math.round(sup.actualLeadTimeDays)),
        partIds: sup.linkedPartIds.length > 0 ? sup.linkedPartIds : ['P1'],
      }),
    }).then(r => r.json());
    if (res.success) {
      showUndoToast({
        title: `زمان تأمین واقعی «${sup.supplierName}» در MRP اعمال شد`,
        detail: `${toPersianDigits(res.data.appliedLeadTimeDays)} روز روی ${toPersianDigits(res.data.updatedPartsCount)} قلم کالا`,
        variant: 'success',
      });
    }
  };

  const tabItems: FioriIconTabItem[] = useMemo(
    () => [
      {
        id: 'forecast',
        label: 'پیش‌بینی تقاضا',
        icon: <TrendingUp className="w-4 h-4" />,
        count: forecastSop?.summary.autoFixNeededCount,
        badgeTone: (forecastSop?.summary.autoFixNeededCount || 0) > 0 ? 'critical' : 'positive',
      },
      {
        id: 'sop',
        label: 'چرخه S&OP ماهانه',
        icon: <Handshake className="w-4 h-4" />,
        count: forecastSop?.summary.lockedSopCount,
      },
      {
        id: 'capacity',
        label: 'ظرفیت سه‌مرحله‌ای',
        icon: <Gauge className="w-4 h-4" />,
        count: capSmedConwip?.finiteShifts.length,
        badgeTone: (capSmedConwip?.finiteShifts.length || 0) > 0 ? 'critical' : 'positive',
      },
      {
        id: 'smed_conwip',
        label: 'SMED و CONWIP',
        icon: <Shuffle className="w-4 h-4" />,
        count: capSmedConwip?.conwipLines.filter(l => l.gateStatus === 'HOLD').length,
        badgeTone:
          (capSmedConwip?.conwipLines.filter(l => l.gateStatus === 'HOLD').length || 0) > 0
            ? 'negative'
            : 'positive',
      },
      {
        id: 'mrp_pegging',
        label: 'استثناهای MRP و Pegging',
        icon: <GitBranch className="w-4 h-4" />,
        count: mrpPegging?.summary.criticalCount,
        badgeTone: (mrpPegging?.summary.criticalCount || 0) > 0 ? 'negative' : 'neutral',
      },
      {
        id: 'procurement_otif',
        label: 'تدارکات، تطبیق و OTIF',
        icon: <ShoppingCart className="w-4 h-4" />,
        count: procurementOtif?.purchaseOrders.length,
      },
      {
        id: 'extensions',
        label: 'MRP خالص-تغییر، سناریو، ساپکو و بورد درگ',
        icon: <Zap className="w-4 h-4" />,
      },
    ],
    [forecastSop, capSmedConwip, mrpPegging, procurementOtif]
  );

  const forecastColumns: FioriTableColumn<ForecastRow>[] = useMemo(
    () => [
      {
        key: 'partNumber',
        header: 'کد قطعه',
        exportValue: r => r.partNumber,
        render: r => <Code value={r.partNumber} />,
      },
      {
        key: 'partName',
        header: 'نام قطعه',
        exportValue: r => r.partName,
        render: r => <span className="font-semibold">{r.partName}</span>,
      },
      {
        key: 'method',
        header: 'الگوریتم پیش‌بینی',
        exportValue: r => FORECAST_LABELS[r.method],
        render: r => (
          <select
            aria-label={`مدل پیش‌بینی ${r.partNumber}`}
            value={r.method}
            onChange={e => handleForecastUpdate(r, e.target.value as ForecastMethod, r.alpha)}
            className="fiori-input h-7 py-0 px-2 text-xs min-w-[130px]"
          >
            {(Object.keys(FORECAST_LABELS) as ForecastMethod[]).map(m => (
              <option key={m} value={m}>
                {FORECAST_LABELS[m]}
              </option>
            ))}
          </select>
        ),
      },
      {
        key: 'alpha',
        header: 'ضریب α',
        align: 'center',
        exportValue: r => r.alpha,
        editable: {
          type: 'number',
          getValue: r => r.alpha,
          validate: v => {
            const n = Number(v);
            return !Number.isFinite(n) || n < 0.05 || n > 0.95 ? 'بین 0.05 تا 0.95' : null;
          },
          onCommit: (row, v) => handleForecastUpdate(row, row.method, Number(v)),
        },
        render: r => <span className="tabular-nums font-medium">{toPersianDigits(r.alpha)}</span>,
      },
      {
        key: 'historyMonths',
        header: 'سابقه واقعی (۶ ماه جلالی)',
        align: 'center',
        exportValue: r => `${r.observedHistoryMonths ?? 0} ماه`,
        render: r =>
          r.insufficientHistory ? (
            <FioriObjectStatus
              tone="critical"
              label={`تاریخچه ناکافی (${toPersianDigits(r.observedHistoryMonths ?? 0)} ماه)`}
              icon={false}
            />
          ) : (
            <FioriObjectStatus
              tone="positive"
              label={`${toPersianDigits(r.observedHistoryMonths ?? 0)} ماه سابقه`}
              icon={false}
            />
          ),
      },
      {
        key: 'mapePct',
        header: 'خطا (MAPE)',
        align: 'center',
        sortable: true,
        sortValue: r => r.mapePct ?? 999,
        exportValue: r => (r.mapePct === null ? 'بدون سابقه' : `${r.mapePct}%`),
        render: r =>
          r.mapePct === null ? (
            <span className="text-xs text-[var(--fiori-text-muted)]">بدون سابقه</span>
          ) : (
            <FioriObjectStatus
              tone={r.mapePct <= 10 ? 'positive' : r.mapePct <= 15 ? 'critical' : 'negative'}
              label={`${toPersianDigits(r.mapePct)}٪`}
              icon={false}
            />
          ),
      },
      {
        key: 'biasPct',
        header: 'انحراف (Bias)',
        align: 'center',
        exportValue: r => (r.biasPct === null ? 'بدون سابقه' : `${r.biasPct}%`),
        render: r =>
          r.biasPct === null ? (
            <span className="text-xs text-[var(--fiori-text-muted)]">—</span>
          ) : (
            <span
              className={`tabular-nums text-xs font-semibold ${
                Math.abs(r.biasPct) > 8 ? 'text-[var(--fiori-negative)]' : 'text-[var(--fiori-text-primary)]'
              }`}
            >
              {r.biasPct > 0 ? '+' : ''}
              {toPersianDigits(r.biasPct)}٪
            </span>
          ),
      },
      {
        key: 'next3',
        header: 'پیش‌بینی ۳ ماه آینده',
        exportValue: r => r.next3Months.map(x => `${x.month}:${x.forecastQty}`).join(' / '),
        render: r => (
          <div className="flex items-center gap-2 text-[11px] tabular-nums">
            {r.next3Months.map(m => (
              <span key={m.month} className="whitespace-nowrap">
                <span className="text-[var(--fiori-text-muted)]">{m.month}: </span>
                <strong>{formatNumber(m.forecastQty)}</strong>
              </span>
            ))}
          </div>
        ),
      },
      {
        key: 'actions',
        header: 'اقدام',
        render: r => (
          <div className="flex items-center gap-1.5">
            {r.needsAutoAlphaFix && (
              <button
                type="button"
                onClick={() => handleForecastUpdate(r, r.method, r.suggestedAlpha)}
                className="sap-btn-default px-2 py-1 text-[11px] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                title={`اصلاح خودکار آلفا به ${r.suggestedAlpha}`}
              >
                <Sparkles className="w-3 h-3 text-[var(--fiori-critical)]" />
                <span>اصلاح α</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => handlePushToMps(r)}
              className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Send className="w-3 h-3" />
              <span>ارسال به MPS</span>
            </button>
          </div>
        ),
      },
    ],
    [handleForecastUpdate, handlePushToMps]
  );

  return (
    <div className="space-y-4">
      <div className="fiori-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[var(--fiori-text-primary)]">
            مرکز یکپارچه برنامه‌ریزی پیشرفته، S&OP، ظرفیت، SMED و تدارکات
          </h2>
          <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
            پیش‌بینی تقاضا (PL-04) · S&OP ماهانه (PL-05) · RCCP/CRP/Finite (PL-06) · SMED & CONWIP (PL-07/08) · MRP Pegging (PL-09) · تدارکات و OTIF (PL-13/14)
          </p>
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>بروزرسانی داده‌ها</span>
        </button>
      </div>

      <FioriIconTabBar
        tabs={tabItems}
        activeTab={activeTab}
        onChange={k => setActiveTab(k as SuiteTab)}
      />

      <DataStateView
        loading={loading && !forecastSop}
        error={error}
        errorCode="ERR-PLAN-SUITE"
        onRetry={loadAll}
      >
        {/* TAB 1: Demand Forecasting (PL-04) */}
        {activeTab === 'forecast' && forecastSop && (
          <div className="space-y-4">
            <FioriKpiStrip
              items={[
                {
                  id: 'fc-parts',
                  label: 'اقلام تحت پیش‌بینی ماهانه',
                  value: formatNumber(forecastSop.summary.trackedParts),
                  tone: 'brand',
                },
                {
                  id: 'fc-mape',
                  label: 'میانگین خطای پیش‌بینی (MAPE)',
                  value:
                    forecastSop.summary.avgMapePct === null
                      ? 'بدون سابقه'
                      : `${toPersianDigits(forecastSop.summary.avgMapePct)}٪`,
                  tone:
                    forecastSop.summary.avgMapePct === null
                      ? 'neutral'
                      : forecastSop.summary.avgMapePct <= 12
                      ? 'positive'
                      : 'critical',
                },
                {
                  id: 'fc-bias',
                  label: 'میانگین سوگیری (Bias)',
                  value:
                    forecastSop.summary.avgBiasPct === null
                      ? 'بدون سابقه'
                      : `${forecastSop.summary.avgBiasPct > 0 ? '+' : ''}${toPersianDigits(forecastSop.summary.avgBiasPct)}٪`,
                  tone:
                    forecastSop.summary.avgBiasPct === null
                      ? 'neutral'
                      : Math.abs(forecastSop.summary.avgBiasPct) <= 6
                      ? 'positive'
                      : 'critical',
                },
                {
                  id: 'fc-fix',
                  label: 'نیازمند اصلاح خودکار ضریب α',
                  value: formatNumber(forecastSop.summary.autoFixNeededCount),
                  tone: forecastSop.summary.autoFixNeededCount > 0 ? 'critical' : 'positive',
                },
              ]}
            />

            <FioriDataTable
              viewId="plan-demand-forecast"
              exportFileName="demand-forecast-mape-bias"
              enableViewControls
              columns={forecastColumns}
              data={forecastSop.forecasts}
              rowKey={r => r.partId}
              autoPaginate
              defaultPageSize={10}
            />

            {forecastSop.pushedSnapshots.length > 0 && (
              <div className="fiori-card p-4 space-y-2">
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                  آخرین ارسال‌های پیش‌بینی به برنامه جامع تولید (MPS)
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
                  {forecastSop.pushedSnapshots.slice(0, 6).map(s => (
                    <div
                      key={s.id}
                      className="p-2.5 rounded border border-[var(--fiori-border-subtle)] bg-[var(--fiori-surface-subtle)] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <Code value={s.partNumber} />
                        <div className="truncate font-semibold mt-0.5">{s.partName}</div>
                      </div>
                      <div className="text-left shrink-0 tabular-nums">
                        <div className="font-bold text-[var(--fiori-brand)]">{formatNumber(s.nextMonthQty)}</div>
                        <div className="text-[10.5px] text-[var(--fiori-text-muted)]">{s.pushedBy}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: Digital Monthly S&OP (PL-05) */}
        {activeTab === 'sop' && forecastSop && (
          <div className="space-y-4">
            <FioriDataTable
              viewId="plan-sop-6month"
              exportFileName="sop-six-month-reconciliation"
              enableViewControls
              data={forecastSop.sopSixMonthPlan}
              rowKey={r => r.month}
              columns={[
                { key: 'month', header: 'ماه افق برنامه‌ریزی', render: r => <span className="font-bold">{r.month}</span> },
                {
                  key: 'demand',
                  header: 'تقاضای تجمیعی (عدد)',
                  align: 'center',
                  exportValue: r => r.demandUnits,
                  render: r => <span className="tabular-nums font-semibold">{formatNumber(r.demandUnits)}</span>,
                },
                {
                  key: 'reqH',
                  header: 'ظرفیت موردنیاز (ساعت)',
                  align: 'center',
                  exportValue: r => r.requiredHours,
                  render: r => <span className="tabular-nums">{formatNumber(r.requiredHours)}</span>,
                },
                {
                  key: 'availH',
                  header: 'ظرفیت در دسترس (ساعت)',
                  align: 'center',
                  exportValue: r => r.availableHours,
                  render: r => <span className="tabular-nums">{formatNumber(r.availableHours)}</span>,
                },
                {
                  key: 'gap',
                  header: 'شکاف ظرفیت',
                  align: 'center',
                  exportValue: r => r.capacityGapHours,
                  render: r => (
                    <FioriObjectStatus
                      tone={r.hasGap ? 'negative' : 'positive'}
                      label={
                        r.hasGap
                          ? `کمبود ${formatNumber(r.capacityGapHours)} ساعت (${toPersianDigits(r.utilizationPct)}٪)`
                          : `متوازن (${toPersianDigits(r.utilizationPct)}٪)`
                      }
                    />
                  ),
                },
                {
                  key: 'workingDays',
                  header: 'روز کاری',
                  align: 'center',
                  exportValue: r => r.workingDays ?? 0,
                  render: r => <span className="tabular-nums">{toPersianDigits(r.workingDays ?? 0)} روز</span>,
                },
                {
                  key: 'rev',
                  header: 'درآمد برآوردی (م.تومان)',
                  align: 'center',
                  exportValue: r => r.revenueMillionToman,
                  render: r => <span className="tabular-nums">{formatNumber(r.revenueMillionToman)}</span>,
                },
                {
                  key: 'margin',
                  header: 'حاشیه سود عملیاتی',
                  align: 'center',
                  exportValue: r => (r.marginPct === null ? '—' : `${r.marginPct}%`),
                  render: r =>
                    r.marginPct === null ? (
                      <span className="text-xs text-[var(--fiori-text-muted)]">—</span>
                    ) : (
                      <span className="tabular-nums font-bold text-[var(--fiori-positive)]">
                        {toPersianDigits(r.marginPct)}٪
                      </span>
                    ),
                },
              ]}
            />

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <form onSubmit={handleLockSop} className="lg:col-span-6 fiori-card p-4 space-y-3">
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                  <Lock className="w-4 h-4 text-[var(--fiori-brand)]" />
                  تصویب جلسه S&OP و قفل نسخه MPS ماهانه
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold mb-1">دوره ماهانه S&OP</label>
                    <input
                      type="text"
                      required
                      value={sopMonth}
                      onChange={e => setSopMonth(e.target.value)}
                      className="fiori-input w-full h-9 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold mb-1">سناریوی بستن شکاف ظرفیت</label>
                    <select
                      value={sopScenario}
                      onChange={e => setSopScenario(e.target.value as SopScenario)}
                      className="fiori-input w-full h-9 text-xs"
                    >
                      {(Object.keys(SOP_SCENARIO_LABELS) as SopScenario[]).map(k => (
                        <option key={k} value={k}>
                          {SOP_SCENARIO_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold mb-1">مسئول تصویب</label>
                  <input
                    type="text"
                    value={sopOwner}
                    onChange={e => setSopOwner(e.target.value)}
                    className="fiori-input w-full h-9 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold mb-1">شرح مصوبه اجرایی جلسه S&OP</label>
                  <textarea
                    rows={3}
                    required
                    value={sopDecisionText}
                    onChange={e => setSopDecisionText(e.target.value)}
                    placeholder="مثال: تصویب ۲ شیفت اضافه‌کاری پنج‌شنبه‌ها در سالن پرس سنگین و قفل برنامه MPS فروردین"
                    className="fiori-input w-full text-xs py-2"
                  />
                </div>
                <button
                  type="submit"
                  disabled={lockingSop || !sopDecisionText.trim()}
                  className="sap-btn-emphasized px-4 py-2 text-xs inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>{lockingSop ? 'در حال ثبت...' : 'تصویب و قفل نسخه MPS'}</span>
                </button>
              </form>

              <div className="lg:col-span-6 fiori-card p-4 space-y-2.5">
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                  نسخه‌های قفل‌شده و مصوبات جلسات S&OP
                </h3>
                {forecastSop.sopCycles.length === 0 ? (
                  <p className="text-xs text-[var(--fiori-text-secondary)] py-8 text-center">
                    هنوز نسخه قفل‌شده‌ای ثبت نشده است. اولین مصوبه ماهانه را از فرم روبرو قفل کنید.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-[320px] overflow-y-auto">
                    {forecastSop.sopCycles.map(c => (
                      <div
                        key={c.id}
                        className="p-3 rounded border border-[var(--fiori-border-subtle)] bg-[var(--fiori-surface-subtle)] text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <Code value={c.version} />
                          <FioriObjectStatus tone="positive" label={`قفل‌شده · ${c.monthLabel}`} />
                        </div>
                        <div className="font-semibold text-[var(--fiori-text-primary)]">
                          {SOP_SCENARIO_LABELS[c.scenario]}
                        </div>
                        <p className="text-[var(--fiori-text-secondary)] leading-relaxed">{c.decisionText}</p>
                        <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-muted)] pt-1">
                          <span>مسئول: {c.ownerName}</span>
                          <span className="tabular-nums">حاشیه سود: {toPersianDigits(c.projectedMarginPct)}٪</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: 3-Stage Capacity Check (PL-06) */}
        {activeTab === 'capacity' && capSmedConwip && (
          <div className="space-y-4">
            {/* Stage 1: RCCP */}
            <div className="fiori-card p-4 space-y-3">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                مرحله ۱ — بررسی ظرفیت کلان ماهانه بر اساس سالن تولید (RCCP)
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {capSmedConwip.rccpByHall.map(h => (
                  <div
                    key={h.hall}
                    className="p-3 rounded border border-[var(--fiori-border)] bg-[var(--fiori-surface-subtle)] space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-xs">{h.hall}</span>
                      <FioriObjectStatus
                        tone={h.status === 'OVERLOADED' ? 'negative' : h.status === 'TIGHT' ? 'critical' : 'positive'}
                        label={`${toPersianDigits(h.loadPct)}٪`}
                        icon={false}
                      />
                    </div>
                    <div className="h-2 rounded-full bg-[var(--fiori-border-subtle)] overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          h.status === 'OVERLOADED'
                            ? 'bg-[var(--fiori-negative)]'
                            : h.status === 'TIGHT'
                            ? 'bg-[var(--fiori-critical)]'
                            : 'bg-[var(--fiori-positive)]'
                        }`}
                        style={{ width: `${Math.min(100, h.loadPct)}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                      <span>بار: {formatNumber(h.loadHours)} ساعت</span>
                      <span>ظرفیت: {formatNumber(h.availableMonthlyHours)} ساعت ({toPersianDigits(h.machineCount)} دستگاه)</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Stage 2: CRP */}
            <div className="fiori-card p-4 space-y-2">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                مرحله ۲ — تقویم ظرفیت روزانه به تفکیک ماشین و شیفت (CRP)
              </h3>
              <FioriDataTable
                viewId="plan-crp-machines"
                exportFileName="crp-daily-capacity"
                data={capSmedConwip.crpMachines}
                rowKey={r => r.machineId}
                compact
                columns={[
                  { key: 'code', header: 'کد ماشین', render: r => <Code value={r.machineCode} /> },
                  { key: 'name', header: 'نام دستگاه', render: r => <span className="font-semibold">{r.machineName}</span> },
                  { key: 'hall', header: 'سالن', render: r => <span>{r.hall}</span> },
                  {
                    key: 'cap',
                    header: 'ظرفیت شیفت (ساعت)',
                    align: 'center',
                    render: r => <span className="tabular-nums">{toPersianDigits(r.dailyShiftCapacityHours)}</span>,
                  },
                  {
                    key: 'load',
                    header: 'بار روزانه (ساعت)',
                    align: 'center',
                    render: r => <span className="tabular-nums font-semibold">{toPersianDigits(r.dailyLoadHours)}</span>,
                  },
                  {
                    key: 'pct',
                    header: 'درصد بارگذاری',
                    align: 'center',
                    render: r => (
                      <FioriObjectStatus
                        tone={r.isBottleneck ? 'negative' : r.loadPct > 85 ? 'critical' : 'positive'}
                        label={r.isBottleneck ? `گلوگاه · ${toPersianDigits(r.loadPct)}٪` : `${toPersianDigits(r.loadPct)}٪`}
                      />
                    ),
                  },
                ]}
              />
            </div>

            {/* Stage 3: Finite Scheduling */}
            <div className="fiori-card p-4 space-y-2">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                <Wrench className="w-4 h-4 text-[var(--fiori-brand)]" />
                مرحله ۳ — زمان‌بندی با ظرفیت محدود (Finite Scheduling) و جابه‌جایی گلوگاه‌ها
              </h3>
              {capSmedConwip.finiteShifts.length === 0 ? (
                <FioriMessageStrip
                  tone="success"
                  title="تمام ایستگاه‌ها در محدوده ظرفیت مجاز هستند"
                >
                  در افق شیفت جاری هیچ گلوگاه بالای ۱۰۰٪ یا خرابی اضطراری نیازمند جابه‌جایی زمان‌بندی شناسایی نشد.
                </FioriMessageStrip>
              ) : (
                <FioriDataTable
                  viewId="plan-finite-shifts"
                  exportFileName="finite-scheduling-shifts"
                  data={capSmedConwip.finiteShifts}
                  rowKey={r => r.id}
                  compact
                  columns={[
                    { key: 'code', header: 'ماشین گلوگاه', render: r => <Code value={r.machineCode} /> },
                    { key: 'name', header: 'عنوان ایستگاه', render: r => <span className="font-semibold">{r.machineName}</span> },
                    {
                      key: 'orig',
                      header: 'بار اولیه',
                      align: 'center',
                      render: r => <span className="tabular-nums text-[var(--fiori-negative)] font-bold">{toPersianDigits(r.originalLoadPct)}٪</span>,
                    },
                    {
                      key: 'shift',
                      header: 'ساعت منتقل‌شده',
                      align: 'center',
                      render: r => <span className="tabular-nums font-semibold">{toPersianDigits(r.shiftedHours)} ساعت</span>,
                    },
                    {
                      key: 'newLoad',
                      header: 'بار پس از Finite',
                      align: 'center',
                      render: r => <span className="tabular-nums text-[var(--fiori-positive)] font-bold">{toPersianDigits(r.newLoadPct)}٪</span>,
                    },
                    { key: 'action', header: 'اقدام زمان‌بندی محدود', render: r => <span className="text-xs">{r.actionTaken}</span> },
                    {
                      key: 'moveBtn',
                      header: 'انتقال عملیات',
                      align: 'center',
                      render: r => {
                        const firstMovable = (r.movableOperations || []).find(
                          op => op.eligibleTargetMachines.length > 0
                        ) || (r.movableOperations || [])[0];
                        if (!firstMovable) {
                          return <span className="text-[11px] text-[var(--fiori-text-muted)]">—</span>;
                        }
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              setMovingOp(firstMovable);
                              setMoveTargetMachineId(firstMovable.eligibleTargetMachines[0]?.machineId || '');
                              setMoveTargetShiftId(capSmedConwip.availableShifts?.[0]?.id || '');
                            }}
                            className="sap-btn-default px-2.5 py-1 text-[11px] whitespace-nowrap cursor-pointer"
                          >
                            انتقال عملیات ({toPersianDigits((r.movableOperations || []).length)})
                          </button>
                        );
                      },
                    },
                  ]}
                />
              )}

              {movingOp && (
                <form
                  onSubmit={handleMoveFiniteOp}
                  className="mt-3 p-3.5 rounded border border-[var(--fiori-border)] bg-[var(--fiori-surface-subtle)] space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-bold text-[var(--fiori-text-primary)]">
                      انتقال واقعی عملیات گلوگاه — {movingOp.moNumber} (مرحله {toPersianDigits(movingOp.stepNumber)}: {movingOp.stepName})
                    </div>
                    <button
                      type="button"
                      onClick={() => setMovingOp(null)}
                      className="text-xs text-[var(--fiori-text-secondary)] hover:underline cursor-pointer"
                    >
                      بستن
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
                    <div>
                      <label className="block text-[11px] font-semibold mb-1">ماشین جایگزین سازگار</label>
                      <select
                        required
                        value={moveTargetMachineId}
                        onChange={e => setMoveTargetMachineId(e.target.value)}
                        className="fiori-input w-full h-8 text-xs"
                      >
                        <option value="">انتخاب ماشین...</option>
                        {movingOp.eligibleTargetMachines.map(m => (
                          <option key={m.machineId} value={m.machineId}>
                            {m.machineCode} — {m.machineName} ({toPersianDigits(m.currentLoadPct)}٪)
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold mb-1">شیفت اجرایی</label>
                      <select
                        required
                        value={moveTargetShiftId}
                        onChange={e => setMoveTargetShiftId(e.target.value)}
                        className="fiori-input w-full h-8 text-xs"
                      >
                        <option value="">انتخاب شیفت...</option>
                        {(capSmedConwip.availableShifts || []).map(sh => (
                          <option key={sh.id} value={sh.id}>
                            {sh.name} ({sh.startTime}-{sh.endTime})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold mb-1">تاریخ تخصیص</label>
                      <input
                        type="date"
                        required
                        value={moveAssignedDate}
                        onChange={e => setMoveAssignedDate(e.target.value)}
                        className="fiori-input w-full h-8 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold mb-1">توضیح جابه‌جایی</label>
                      <input
                        type="text"
                        value={moveReason}
                        onChange={e => setMoveReason(e.target.value)}
                        placeholder="رفع گلوگاه پرس..."
                        className="fiori-input w-full h-8 text-xs"
                      />
                    </div>
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="submit"
                      disabled={submittingMove || !moveTargetMachineId || !moveTargetShiftId}
                      className="sap-btn-emphasized px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50"
                    >
                      {submittingMove ? 'در حال ثبت انتقال...' : 'ثبت قطعی انتقال و MachineAssignment'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: SMED Die Changeover & CONWIP WIP Caps (PL-07 & PL-08) */}
        {activeTab === 'smed_conwip' && capSmedConwip && (
          <div className="space-y-4">
            <FioriKpiStrip
              items={[
                {
                  id: 'smed-orig',
                  label: 'زمان تعویض قالب در صف فعلی',
                  value: `${toPersianDigits(capSmedConwip.smed.originalMinutes)} دقیقه`,
                  tone: 'critical',
                },
                {
                  id: 'smed-opt',
                  label: 'زمان پس از گروه‌بندی خانواده (SMED)',
                  value: `${toPersianDigits(capSmedConwip.smed.optimizedMinutes)} دقیقه`,
                  tone: 'positive',
                },
                {
                  id: 'smed-save-min',
                  label: 'صرفه‌جویی مستقیم زمان تعویض قالب',
                  value: `${toPersianDigits(capSmedConwip.smed.savedMinutes)} دقیقه`,
                  tone: 'brand',
                },
                {
                  id: 'smed-save-cost',
                  label: 'صرفه‌جویی هزینه توقف قالب‌گذاری',
                  value: `${formatNumber(capSmedConwip.smed.savedCostToman)} ت`,
                  tone: 'positive',
                },
              ]}
            />

            {/* CONWIP Live Gates (PL-08) */}
            <div className="fiori-card p-4 space-y-3">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                سقف کار در جریان خطوط تولید (CONWIP / Kanban Release Gates — PL-08)
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {capSmedConwip.conwipLines.map(line => (
                  <div
                    key={line.lineId}
                    className="p-3.5 rounded border border-[var(--fiori-border)] bg-[var(--fiori-surface)] space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-bold text-xs text-[var(--fiori-text-primary)]">{line.lineName}</div>
                        <div className="text-[11px] text-[var(--fiori-text-secondary)]">
                          سیاست: {line.releasePolicy}
                        </div>
                      </div>
                      <FioriObjectStatus
                        tone={line.gateStatus === 'HOLD' ? 'negative' : 'positive'}
                        label={line.gateStatus === 'HOLD' ? 'HOLD — قفل صدور' : 'OPEN — آزاد'}
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs tabular-nums">
                      <span>WIP فعال: <strong>{toPersianDigits(line.currentWipCount)}</strong></span>
                      <div className="flex items-center gap-1.5">
                        <label htmlFor={`cap-${line.lineId}`} className="text-[11px] text-[var(--fiori-text-secondary)]">
                          سقف مجاز:
                        </label>
                        <input
                          id={`cap-${line.lineId}`}
                          type="number"
                          min={1}
                          max={100}
                          defaultValue={line.wipCap}
                          onBlur={e => {
                            const val = Number(e.target.value);
                            if (Number.isFinite(val) && val >= 1 && val !== line.wipCap) {
                              handleSaveConwipCap(line, val, line.releasePolicy);
                            }
                          }}
                          className="fiori-input w-16 h-7 text-center text-xs tabular-nums"
                        />
                      </div>
                    </div>
                    <p className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed">
                      {line.gateMessage}
                    </p>
                    <div className="flex items-center justify-end pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          handleSaveConwipCap(
                            line,
                            line.wipCap,
                            line.releasePolicy,
                            line.gateStatus === 'HOLD' ? 'OPEN' : 'HOLD'
                          )
                        }
                        className="sap-btn-default px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Lock className="w-3 h-3" />
                        <span>
                          {line.gateStatus === 'HOLD' ? 'آزادسازی دروازه (OPEN)' : 'فعال‌سازی قفل (HOLD)'}
                        </span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* SMED Sequence Comparison & Editable Matrix (PL-07) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-6 fiori-card p-4 space-y-2">
                <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-[var(--fiori-brand)]" />
                  ماتریس زمان تعویض قالب (دابل‌کلیک برای ویرایش دقیقه)
                </h3>
                <FioriDataTable
                  viewId="plan-smed-matrix"
                  exportFileName="smed-changeover-matrix"
                  data={capSmedConwip.smed.matrix}
                  rowKey={r => r.id}
                  compact
                  columns={[
                    { key: 'from', header: 'از خانواده قالب', render: r => <span className="font-medium">{r.fromFamily}</span> },
                    { key: 'to', header: 'به خانواده قالب', render: r => <span className="font-medium">{r.toFamily}</span> },
                    {
                      key: 'min',
                      header: 'زمان تعویض (دقیقه)',
                      align: 'center',
                      editable: {
                        type: 'number',
                        getValue: r => r.changeoverMinutes,
                        validate: v => (Number(v) < 1 || Number(v) > 600 ? 'بین ۱ تا ۶۰۰' : null),
                        onCommit: (row, v) => handleSaveSmedRule(row, Number(v)),
                      },
                      render: r => <span className="tabular-nums font-bold">{toPersianDigits(r.changeoverMinutes)}</span>,
                    },
                  ]}
                />
              </div>

              <div className="lg:col-span-6 fiori-card p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-[var(--fiori-positive)]" />
                    توالی بهینه‌شده SMED (الگوریتم Greedy + 2-Opt)
                  </h3>
                  <button
                    type="button"
                    disabled={applyingSmed || capSmedConwip.smed.optimizedSequence.length === 0}
                    onClick={handleApplySmedSequence}
                    className="sap-btn-emphasized px-3 py-1 text-xs inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{applyingSmed ? 'در حال اعمال...' : 'اعمال ترتیب بهینه روی صف عملیات‌ها'}</span>
                  </button>
                </div>
                <FioriDataTable
                  viewId="plan-smed-queue"
                  exportFileName="smed-optimized-sequence"
                  data={capSmedConwip.smed.optimizedSequence}
                  rowKey={(r, i) => `${r.moNumber}-${i}`}
                  compact
                  columns={[
                    { key: 'ord', header: 'ترتیب', align: 'center', render: (_r, i) => <span className="tabular-nums font-bold">{toPersianDigits(i + 1)}</span> },
                    { key: 'mo', header: 'دستور ساخت', render: r => <Code value={r.moNumber} /> },
                    { key: 'part', header: 'قطعه', render: r => <span>{r.partName}</span> },
                    { key: 'fam', header: 'خانواده قالب', render: r => <span className="font-semibold text-[var(--fiori-brand)]">{r.family}</span> },
                  ]}
                />
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: MRP Exception Messages & Full Demand Pegging Chain (PL-09) */}
        {activeTab === 'mrp_pegging' && mrpPegging && (
          <div className="space-y-4">
            <FioriKpiStrip
              items={[
                {
                  id: 'mrp-exc-all',
                  label: 'کل پیام‌های استثنای MRP',
                  value: formatNumber(mrpPegging.summary.totalExceptions),
                  tone: 'brand',
                },
                {
                  id: 'mrp-exc-crit',
                  label: 'استثناهای بحرانی (Expedite / Shortage)',
                  value: formatNumber(mrpPegging.summary.criticalCount),
                  tone: mrpPegging.summary.criticalCount > 0 ? 'negative' : 'positive',
                },
                {
                  id: 'mrp-peg-all',
                  label: 'زنجیره‌های ردیابی تقاضا (Pegging)',
                  value: formatNumber(mrpPegging.summary.peggedChainsCount),
                  tone: 'neutral',
                },
                {
                  id: 'mrp-peg-uncov',
                  label: 'سفارشات بدون پوشش تولید/خرید',
                  value: formatNumber(mrpPegging.summary.uncoveredCount),
                  tone: mrpPegging.summary.uncoveredCount > 0 ? 'critical' : 'positive',
                },
              ]}
            />

            <div className="fiori-card p-4 space-y-2">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-[var(--fiori-critical)]" />
                پیام‌های استثنای MRP با اقدام مستقیم (Expedite / Reschedule / Shortage)
              </h3>
              <FioriDataTable
                viewId="plan-mrp-exceptions"
                exportFileName="mrp-exception-messages"
                enableViewControls
                data={mrpPegging.exceptions}
                rowKey={r => r.id}
                autoPaginate
                defaultPageSize={8}
                columns={[
                  {
                    key: 'type',
                    header: 'نوع استثنا',
                    render: r => (
                      <FioriObjectStatus
                        tone={r.severity === 'CRITICAL' ? 'negative' : r.severity === 'WARNING' ? 'critical' : 'info'}
                        label={r.labelFa}
                      />
                    ),
                  },
                  { key: 'obj', header: 'کد سند/قطعه', render: r => <Code value={r.objectCode} /> },
                  { key: 'part', header: 'قطعه', render: r => <span className="font-semibold">{r.partName}</span> },
                  { key: 'detail', header: 'شرح انحراف', render: r => <span className="text-xs">{r.detail}</span> },
                  {
                    key: 'cta',
                    header: 'اقدام مستقیم',
                    render: r => (
                      <button
                        type="button"
                        onClick={() => navigate(r.targetRoute)}
                        className="sap-btn-default px-2.5 py-1 text-[11px] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <span>{r.recommendedAction}</span>
                        <ArrowUpLeft className="w-3 h-3" />
                      </button>
                    ),
                  },
                ]}
              />
            </div>

            <div className="fiori-card p-4 space-y-2">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                زنجیره ردیابی کامل تقاضا تا تأمین (Demand Pegging: سفارش مشتری ← MPS ← MO/PR ← رسید)
              </h3>
              <FioriDataTable
                viewId="plan-demand-pegging"
                exportFileName="demand-pegging-chain"
                enableViewControls
                data={mrpPegging.peggingChains}
                rowKey={r => r.id}
                autoPaginate
                defaultPageSize={10}
                columns={[
                  { key: 'co', header: 'سفارش مشتری', render: r => <Code value={r.customerOrderNumber} /> },
                  { key: 'cust', header: 'مشتری / موعد', render: r => <div className="text-xs"><div className="font-semibold">{r.customerName}</div><div className="text-[var(--fiori-text-muted)]">{r.dueDateJalali}</div></div> },
                  { key: 'part', header: 'قطعه', render: r => <div><Code value={r.partNumber} /><div className="text-xs mt-0.5">{r.partName}</div></div> },
                  { key: 'mps', header: 'مرجع MPS', render: r => <Code value={r.mpsRef} /> },
                  { key: 'sup', header: 'سند تأمین (MO/PR)', render: r => <Code value={r.supplyDocNumber} /> },
                  { key: 'rec', header: 'رسید انبار', render: r => <span className="text-xs">{r.receiptRef}</span> },
                  {
                    key: 'health',
                    header: 'وضعیت پوشش',
                    align: 'center',
                    render: r => (
                      <FioriObjectStatus
                        tone={r.peggingHealth === 'COVERED' ? 'positive' : r.peggingHealth === 'IN_PROGRESS' ? 'info' : 'negative'}
                        label={r.peggingHealth === 'COVERED' ? 'پوشش کامل' : r.peggingHealth === 'IN_PROGRESS' ? 'در جریان تأمین' : 'بدون پوشش'}
                      />
                    ),
                  },
                ]}
              />
            </div>
          </div>
        )}

        {/* TAB 6: Full Procurement Cycle (3-Way Match) & Supplier OTIF (PL-13 & PL-14) */}
        {activeTab === 'procurement_otif' && procurementOtif && (
          <div className="space-y-4">
            <FioriKpiStrip
              items={[
                {
                  id: 'proc-prs',
                  label: 'درخواست‌های خرید باز (PR)',
                  value: formatNumber(procurementOtif.openPrs.length),
                  tone: 'brand',
                },
                {
                  id: 'proc-pos',
                  label: 'سفارشات خرید فعال (PO)',
                  value: formatNumber(procurementOtif.purchaseOrders.length),
                  tone: 'neutral',
                },
                {
                  id: 'proc-unpaid',
                  label: 'تعهدات پرداخت‌نشده تدارکات',
                  value: `${formatNumber(procurementOtif.unpaidCommitmentsToman)} ت`,
                  tone: 'critical',
                },
                {
                  id: 'proc-sup',
                  label: 'تأمین‌کنندگان ارزیابی‌شده (OTIF)',
                  value: formatNumber(procurementOtif.supplierScorecards.length),
                  tone: 'positive',
                },
              ]}
            />

            {/* Create PO Form */}
            <form onSubmit={handleCreatePo} className="fiori-card p-4 space-y-3">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-[var(--fiori-brand)]" />
                صدور سفارش خرید جدید (PO) از چرخه تدارکات
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end">
                <div className="md:col-span-3">
                  <label className="block text-[11px] font-semibold mb-1">تأمین‌کننده</label>
                  <input value={poSupplierName} onChange={e => setPoSupplierName(e.target.value)} required className="fiori-input w-full h-8 text-xs" />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-semibold mb-1">کد کالا</label>
                  <input value={poPartNumber} onChange={e => setPoPartNumber(e.target.value)} required className="fiori-input w-full h-8 text-xs" dir="ltr" />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-semibold mb-1">شرح کالا</label>
                  <input value={poPartName} onChange={e => setPoPartName(e.target.value)} required className="fiori-input w-full h-8 text-xs" />
                </div>
                <div className="md:col-span-1">
                  <label className="block text-[11px] font-semibold mb-1">تعداد</label>
                  <input type="number" min={1} value={poQty} onChange={e => setPoQty(e.target.value)} required className="fiori-input w-full h-8 text-xs tabular-nums" />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-semibold mb-1">نرخ واحد (تومان)</label>
                  <input type="number" min={1} value={poUnitPrice} onChange={e => setPoUnitPrice(e.target.value)} required className="fiori-input w-full h-8 text-xs tabular-nums" />
                </div>
                <div className="md:col-span-1">
                  <label className="block text-[11px] font-semibold mb-1">تحویل (روز)</label>
                  <input type="number" min={1} value={poLeadTime} onChange={e => setPoLeadTime(e.target.value)} required className="fiori-input w-full h-8 text-xs tabular-nums" />
                </div>
                <div className="md:col-span-1">
                  <button
                    type="submit"
                    disabled={creatingPo}
                    className="sap-btn-emphasized w-full h-8 text-xs whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    {creatingPo ? '...' : 'ثبت PO'}
                  </button>
                </div>
              </div>
            </form>

            {/* POs & 3-Way Match Table */}
            <FioriDataTable
              viewId="plan-procurement-pos"
              exportFileName="purchase-orders-three-way-match"
              enableViewControls
              data={procurementOtif.purchaseOrders}
              rowKey={r => r.id}
              columns={[
                { key: 'po', header: 'شماره PO', render: r => <Code value={r.poNumber} /> },
                { key: 'sup', header: 'تأمین‌کننده', render: r => <span className="font-semibold">{r.supplierName}</span> },
                { key: 'part', header: 'کالا', render: r => <div><Code value={r.partNumber} /><div className="text-xs mt-0.5">{r.partName}</div></div> },
                {
                  key: 'qty',
                  header: 'سفارش / رسید / فاکتور',
                  align: 'center',
                  render: r => (
                    <span className="tabular-nums text-xs">
                      {formatNumber(r.orderedQty)} / <strong>{formatNumber(r.receivedQty)}</strong> / {formatNumber(r.invoicedQty)}
                    </span>
                  ),
                },
                {
                  key: 'match',
                  header: 'تطبیق سه‌طرفه (3-Way)',
                  align: 'center',
                  render: r => (
                    <FioriObjectStatus
                      tone={THREE_WAY_META[r.threeWayStatus].tone}
                      label={THREE_WAY_META[r.threeWayStatus].label}
                    />
                  ),
                },
                {
                  key: 'pay',
                  header: 'پرداخت',
                  align: 'center',
                  render: r => (
                    <span className="text-xs font-semibold">
                      {r.paymentStatus === 'PAID' ? 'تسویه‌شده' : r.paymentStatus === 'SCHEDULED' ? 'زمان‌بندی پرداخت' : 'پرداخت‌نشده'}
                    </span>
                  ),
                },
                {
                  key: 'act',
                  header: 'عملیات',
                  render: r => (
                    <button
                      type="button"
                      onClick={() => {
                        setMatchingPo(r);
                        setMatchReceivedQty(String(r.receivedQty || r.orderedQty));
                        setMatchInvoicedQty(String(r.invoicedQty || r.orderedQty));
                        setMatchInvoicePrice(String(r.invoicedUnitPriceToman || r.unitPriceToman));
                        setMatchInvoiceNumber(r.invoiceNumber || `INV-${Date.now().toString().slice(-5)}`);
                        setMatchMarkPaid(r.paymentStatus === 'PAID');
                      }}
                      className="sap-btn-default px-2.5 py-1 text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      رسید و تطبیق سه‌طرفه
                    </button>
                  ),
                },
              ]}
            />

            {/* Supplier OTIF Scorecard (PL-14) */}
            <div className="fiori-card p-4 space-y-2">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                کارت امتیاز تأمین‌کنندگان (OTIF) و بازخورد زمان تأمین واقعی به MRP (PL-14)
              </h3>
              <FioriDataTable
                viewId="plan-supplier-otif"
                exportFileName="supplier-otif-scorecard"
                enableViewControls
                data={procurementOtif.supplierScorecards}
                rowKey={r => r.supplierCode}
                columns={[
                  { key: 'code', header: 'کد تأمین‌کننده', render: r => <Code value={r.supplierCode} /> },
                  { key: 'name', header: 'نام تأمین‌کننده', render: r => <span className="font-semibold">{r.supplierName}</span> },
                  {
                    key: 'ot',
                    header: 'به‌موقع (On-Time)',
                    align: 'center',
                    render: r => (
                      <span className="tabular-nums">
                        {r.onTimePct === null ? '—' : `${toPersianDigits(r.onTimePct)}٪`}
                      </span>
                    ),
                  },
                  {
                    key: 'if',
                    header: 'کامل (In-Full)',
                    align: 'center',
                    render: r => (
                      <span className="tabular-nums">
                        {r.inFullPct === null ? '—' : `${toPersianDigits(r.inFullPct)}٪`}
                      </span>
                    ),
                  },
                  {
                    key: 'otif',
                    header: 'شاخص OTIF',
                    align: 'center',
                    render: r =>
                      r.otifPct === null ? (
                        <span className="text-xs text-[var(--fiori-text-muted)]">بدون رسید</span>
                      ) : (
                        <FioriObjectStatus
                          tone={r.otifPct >= 90 ? 'positive' : r.otifPct >= 70 ? 'critical' : 'negative'}
                          label={`${toPersianDigits(r.otifPct)}٪`}
                        />
                      ),
                  },
                  {
                    key: 'lt',
                    header: 'زمان تأمین تعهدی / واقعی',
                    align: 'center',
                    render: r => (
                      <span className="tabular-nums text-xs">
                        {toPersianDigits(r.promisedLeadTimeDays)} روز / <strong>{toPersianDigits(r.actualLeadTimeDays)} روز</strong>
                      </span>
                    ),
                  },
                  {
                    key: 'fb',
                    header: 'بازخورد به MRP',
                    render: r => (
                      <button
                        type="button"
                        onClick={() => handleApplyLeadTime(r)}
                        className="sap-btn-emphasized px-2.5 py-1 text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        اعمال زمان واقعی به MRP
                      </button>
                    ),
                  },
                ]}
              />
            </div>
          </div>
        )}

        {/* TAB 7: PLN-1/8/9 & UX-3/4/8 Extensions Workbench */}
        {activeTab === 'extensions' && (
          <PlanningExtensionsWorkbench crpMachines={capSmedConwip?.crpMachines} />
        )}
      </DataStateView>

      {/* 3-Way Match Dialog */}
      <FioriDialog
        isOpen={Boolean(matchingPo)}
        onClose={() => setMatchingPo(null)}
        title={`تطبیق سه‌طرفه (PO ← رسید ← فاکتور) — ${matchingPo?.poNumber || ''}`}
        size="md"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setMatchingPo(null)}
              className="sap-btn-default px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="button"
              onClick={handleSubmitThreeWayMatch}
              className="sap-btn-emphasized px-3.5 py-1.5 text-xs cursor-pointer"
            >
              ثبت تطبیق سه‌طرفه
            </button>
          </div>
        }
      >
        {matchingPo && (
          <div className="space-y-3 text-xs">
            <div className="p-2.5 rounded bg-[var(--fiori-surface-subtle)] flex justify-between tabular-nums">
              <span>تعداد سفارش PO: <strong>{formatNumber(matchingPo.orderedQty)}</strong></span>
              <span>نرخ مصوب PO: <strong>{formatNumber(matchingPo.unitPriceToman)} تومان</strong></span>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-semibold mb-1">مقدار رسید انبار (چندمرحله‌ای)</label>
                <input
                  type="number"
                  min={0}
                  value={matchReceivedQty}
                  onChange={e => setMatchReceivedQty(e.target.value)}
                  className="fiori-input w-full h-9 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">مقدار درج‌شده در فاکتور</label>
                <input
                  type="number"
                  min={0}
                  value={matchInvoicedQty}
                  onChange={e => setMatchInvoicedQty(e.target.value)}
                  className="fiori-input w-full h-9 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">نرخ واحد فاکتور (تومان)</label>
                <input
                  type="number"
                  min={0}
                  value={matchInvoicePrice}
                  onChange={e => setMatchInvoicePrice(e.target.value)}
                  className="fiori-input w-full h-9 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1">شماره فاکتور تأمین‌کننده</label>
                <input
                  type="text"
                  value={matchInvoiceNumber}
                  onChange={e => setMatchInvoiceNumber(e.target.value)}
                  className="fiori-input w-full h-9 text-xs"
                  dir="ltr"
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={matchMarkPaid}
                onChange={e => setMatchMarkPaid(e.target.checked)}
              />
              <span>تسویه حساب انجام شده است (خروج از تعهدات پرداخت‌نشده)</span>
            </label>
          </div>
        )}
      </FioriDialog>
    </div>
  );
};
