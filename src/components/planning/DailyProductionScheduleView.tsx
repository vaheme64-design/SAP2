import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Printer,
  Cpu,
  Building,
  User,
  RefreshCw,
  Plus,
  Calendar,
  Layers,
  AlertTriangle,
  CheckCircle2,
  Send,
  Trash2,
  ClipboardList,
} from 'lucide-react';
import { Part } from '../../types/inventory';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { SearchableSelect, SearchableOption } from '../common/SearchableSelect';
import { useErpRouter } from '../../context/RouterContext';
import {
  FioriDataTable,
  FioriDialog,
  FioriDynamicPage,
  FioriIconTabBar,
  FioriKpiStrip,
  FioriMessageStrip,
  FioriObjectStatus,
  FioriTableColumn,
  FioriToolbar,
} from '../fiori/ui';
import { EmptyState } from '../common/EmptyState';

type MpsHorizon = 'DAILY' | 'WEEKLY' | 'MONTHLY';
type ViewTabKey = 'DAILY_DISPATCH' | 'WEEKLY_MPS' | 'MONTHLY_MPS' | 'STANDALONE_MO';

interface MpsLinkedMo {
  id: string;
  moNumber: string;
  targetQty: number;
  completedQty: number;
  status: string;
}

interface MpsPlanLineDto {
  id: string;
  planId: string;
  planNumber: string;
  planTitle: string;
  horizon: MpsHorizon;
  partId: string;
  partCode: string;
  partName: string;
  materialGrade: string | null;
  customerOrderNumber: string | null;
  plannedQty: number;
  releasedQty: number;
  unissuedQty: number;
  actualProducedQty: number;
  actualScrapQty: number;
  remainingQty: number;
  achievementPercent: number;
  plannedStartDate: string;
  plannedEndDate: string;
  isCarryover: boolean;
  carryoverDays: number;
  priority: number;
  status: string;
  mrp: {
    requiredMaterialKg: number;
    availableMaterialKg: number;
    materialShortageKg: number;
    hasShortage: boolean;
  };
  linkedMos: MpsLinkedMo[];
}

interface MpsPlanDto {
  id: string;
  planNumber: string;
  title: string;
  horizon: MpsHorizon;
  startDate: string;
  endDate: string;
  status: string;
  notes: string | null;
  lines: MpsPlanLineDto[];
}

interface DailyOperationDto {
  id: string;
  operationId: string;
  moId: string;
  moNumber: string;
  planId: string | null;
  planNumber: string | null;
  planHorizon: MpsHorizon | 'STANDALONE';
  planSource: 'MPS_PLAN' | 'STANDALONE_MO';
  partId: string;
  partCode: string;
  partName: string;
  stepNumber: number;
  stepCode: string;
  stepName: string;
  machineCode: string;
  machineName: string;
  hallName: string;
  dieCode: string;
  dieName: string;
  shiftName: string;
  operatorName: string;
  scheduledStartDate: string;
  scheduledEndDate: string;
  isCarryover: boolean;
  carryoverDays: number;
  scheduledForSelectedDate: boolean;
  plannedQuantity: number;
  actualProducedQuantity: number;
  remainingQuantity: number;
  scrapQuantity: number;
  status: 'COMPLETED' | 'IN_PROGRESS' | 'SCHEDULED';
}

interface StandaloneMoDto {
  id: string;
  moNumber: string;
  partId: string;
  partCode: string;
  partName: string;
  targetQty: number;
  completedQty: number;
  scrapQty: number;
  remainingQty: number;
  achievementPercent: number;
  startDate: string;
  dueDate: string;
  status: string;
  isCarryover: boolean;
  carryoverDays: number;
}

interface UnifiedMpsPayload {
  selectedDate: string;
  plans: MpsPlanDto[];
  dailyOperations: DailyOperationDto[];
  standaloneMos: StandaloneMoDto[];
  summary: {
    totalPlans: number;
    monthlyPlansCount: number;
    weeklyPlansCount: number;
    dailyPlansCount: number;
    totalMpsPlannedQty: number;
    totalMpsProducedQty: number;
    totalStandaloneMoCount: number;
    totalStandaloneTargetQty: number;
    totalStandaloneProducedQty: number;
    carryoverOperationsCount: number;
    todayScheduledOperationsCount: number;
    materialShortageLinesCount: number;
  };
}

interface NewPlanDraftLine {
  key: string;
  partId: string;
  plannedQty: number;
}

const getIsoDateOffset = (daysOffset = 0): string => {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  return d.toISOString().slice(0, 10);
};

const horizonLabel = (h: MpsHorizon | 'STANDALONE'): string => {
  if (h === 'DAILY') return 'MPS روزانه';
  if (h === 'WEEKLY') return 'MPS هفتگی';
  if (h === 'MONTHLY') return 'MPS ماهانه';
  return 'دستور کار مستقل';
};

export const DailyProductionScheduleView: React.FC<{
  embedded?: boolean;
  parts?: Part[];
  onGlobalRefresh?: () => Promise<void> | void;
}> = ({ embedded = false, parts = [], onGlobalRefresh }) => {
  const { traceDocument, navigate } = useErpRouter();
  const [activeTab, setActiveTab] = useState<ViewTabKey>('DAILY_DISPATCH');
  const [selectedIsoDate, setSelectedIsoDate] = useState<string>(() => getIsoDateOffset(0));
  const [selectedHall, setSelectedHall] = useState<string>('ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'MPS_PLAN' | 'STANDALONE_MO'>('ALL');
  const [showCarryoverOnly, setShowCarryoverOnly] = useState<boolean>(false);

  const [data, setData] = useState<UnifiedMpsPayload | null>(null);
  const [fetchedParts, setFetchedParts] = useState<Part[]>([]);
  const [loading, setLoading] = useState(true);
  const [issuingLineId, setIssuingLineId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);

  // Create MPS Plan modal state
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [planHorizon, setPlanHorizon] = useState<MpsHorizon>('WEEKLY');
  const [planTitle, setPlanTitle] = useState('');
  const [planStartDate, setPlanStartDate] = useState<string>(() => getIsoDateOffset(0));
  const [planEndDate, setPlanEndDate] = useState<string>(() => getIsoDateOffset(6));
  const [planNotes, setPlanNotes] = useState('');
  const [autoIssueMo, setAutoIssueMo] = useState(true);
  const [draftLines, setDraftLines] = useState<NewPlanDraftLine[]>([
    { key: 'line-1', partId: '', plannedQty: 500 },
  ]);
  const [creatingPlan, setCreatingPlan] = useState(false);

  const effectiveParts = parts.length > 0 ? parts : fetchedParts;

  const partOptions: SearchableOption[] = useMemo(
    () =>
      effectiveParts.map(p => {
        const partCode = p.code || (p as unknown as { partNumber?: string }).partNumber || '';
        return {
          value: p.id,
          label: `${p.name} (${partCode})`,
          sublabel: [p.carModel, p.materialGrade].filter(Boolean).join(' · '),
          badge: p.category || undefined,
        };
      }),
    [effectiveParts],
  );

  const loadSchedule = useCallback(async (isoDate: string) => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/planning/mps-schedule?horizon=ALL&date=${encodeURIComponent(isoDate)}`,
      ).then(r => r.json());
      if (res?.success && res.data) {
        setData(res.data);
      } else {
        setBanner({
          tone: 'error',
          text: res?.error || 'خطا در دریافت برنامه تولید یکپارچه (MPS/MO) از پایگاه داده.',
        });
      }
    } catch (err) {
      console.error('Failed to load unified MPS schedule:', err);
      setBanner({
        tone: 'error',
        text: 'خطا در ارتباط با سرور برای دریافت برنامه تولید.',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSchedule(selectedIsoDate);
  }, [loadSchedule, selectedIsoDate]);

  useEffect(() => {
    if (parts.length > 0) return;
    fetch('/api/parts?limit=2500')
      .then(r => r.json())
      .then(res => {
        if (res?.success && Array.isArray(res.data)) {
          setFetchedParts(res.data);
        }
      })
      .catch(() => {});
  }, [parts.length]);

  // Listen for Shop Floor / WIP updates so MPS & Daily Schedule stay 100% live-synced
  useEffect(() => {
    const onExternalUpdate = () => {
      loadSchedule(selectedIsoDate);
    };
    window.addEventListener('kpims-wip-updated', onExternalUpdate);
    window.addEventListener('kpims-master-data-updated', onExternalUpdate);
    return () => {
      window.removeEventListener('kpims-wip-updated', onExternalUpdate);
      window.removeEventListener('kpims-master-data-updated', onExternalUpdate);
    };
  }, [loadSchedule, selectedIsoDate]);

  const notifySystemSync = useCallback(async () => {
    window.dispatchEvent(new Event('kpims-wip-updated'));
    window.dispatchEvent(new Event('kpims-master-data-updated'));
    await loadSchedule(selectedIsoDate);
    if (onGlobalRefresh) {
      await onGlobalRefresh();
    }
  }, [loadSchedule, onGlobalRefresh, selectedIsoDate]);

  const handleOpenCreateModal = (defaultHorizon: MpsHorizon) => {
    setPlanHorizon(defaultHorizon);
    const start = selectedIsoDate || getIsoDateOffset(0);
    const offset = defaultHorizon === 'DAILY' ? 0 : defaultHorizon === 'WEEKLY' ? 6 : 29;
    const endDateObj = new Date(`${start}T00:00:00Z`);
    endDateObj.setUTCDate(endDateObj.getUTCDate() + offset);
    const end = endDateObj.toISOString().slice(0, 10);
    setPlanStartDate(start);
    setPlanEndDate(end);
    setPlanTitle(
      defaultHorizon === 'DAILY'
        ? `برنامه تولید روزانه ${toPersianDigits(formatToJalali(start))}`
        : defaultHorizon === 'WEEKLY'
        ? `برنامه تولید هفتگی از ${toPersianDigits(formatToJalali(start))}`
        : `برنامه تولید ماهانه از ${toPersianDigits(formatToJalali(start))}`,
    );
    setPlanNotes('');
    setAutoIssueMo(true);
    setDraftLines([{ key: `line-${Date.now()}`, partId: '', plannedQty: 500 }]);
    setIsCreateModalOpen(true);
  };

  const handleHorizonChangeInModal = (h: MpsHorizon) => {
    setPlanHorizon(h);
    const offset = h === 'DAILY' ? 0 : h === 'WEEKLY' ? 6 : 29;
    const endDateObj = new Date(`${planStartDate}T00:00:00Z`);
    endDateObj.setUTCDate(endDateObj.getUTCDate() + offset);
    setPlanEndDate(endDateObj.toISOString().slice(0, 10));
    setPlanTitle(
      h === 'DAILY'
        ? `برنامه تولید روزانه ${toPersianDigits(formatToJalali(planStartDate))}`
        : h === 'WEEKLY'
        ? `برنامه تولید هفتگی از ${toPersianDigits(formatToJalali(planStartDate))}`
        : `برنامه تولید ماهانه از ${toPersianDigits(formatToJalali(planStartDate))}`,
    );
  };

  const handleCreateMpsPlan = async () => {
    const validLines = draftLines.filter(l => l.partId && Number(l.plannedQty) > 0);
    if (validLines.length === 0) {
      setBanner({ tone: 'warning', text: 'حداقل یک قطعه با تیراژ معتبر انتخاب کنید.' });
      return;
    }
    setCreatingPlan(true);
    setBanner(null);
    try {
      const res = await fetch('/api/planning/mps-plans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: planTitle.trim(),
          horizon: planHorizon,
          startDate: planStartDate,
          endDate: planEndDate,
          notes: planNotes.trim() || undefined,
          autoApprove: true,
          autoIssueMo,
          lines: validLines.map(l => ({
            partId: l.partId,
            plannedQty: Number(l.plannedQty),
            plannedStartDate: planStartDate,
            plannedEndDate: planEndDate,
          })),
        }),
      }).then(r => r.json());

      if (!res?.success) {
        throw new Error(res?.error || 'ثبت برنامه تولید در پایگاه داده ناموفق بود.');
      }

      const issuedCount = Array.isArray(res.data?.issuedMos) ? res.data.issuedMos.length : 0;
      const warnings: string[] = Array.isArray(res.data?.moWarnings) ? res.data.moWarnings : [];
      setIsCreateModalOpen(false);
      setBanner({
        tone: warnings.length > 0 ? 'warning' : 'success',
        text:
          warnings.length > 0
            ? `برنامه «${res.data.plan.planNumber}» ثبت شد (${toPersianDigits(issuedCount)} دستور کار صادر شد). هشدار: ${warnings[0]}`
            : `برنامه «${res.data.plan.planNumber}» با موفقیت ثبت شد${issuedCount > 0 ? ` و ${toPersianDigits(issuedCount)} دستور کار (MO) به کارگاه ابلاغ گردید.` : '.'}`,
      });

      if (planHorizon === 'MONTHLY') setActiveTab('MONTHLY_MPS');
      else if (planHorizon === 'WEEKLY') setActiveTab('WEEKLY_MPS');
      else setActiveTab('DAILY_DISPATCH');

      await notifySystemSync();
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در ثبت برنامه تولید (MPS).',
      });
    } finally {
      setCreatingPlan(false);
    }
  };

  const handleIssueMoFromLine = async (line: MpsPlanLineDto) => {
    setIssuingLineId(line.id);
    setBanner(null);
    try {
      const qtyToIssue = line.unissuedQty > 0 ? line.unissuedQty : line.remainingQty || line.plannedQty;
      const res = await fetch(`/api/planning/mps-plans/${encodeURIComponent(line.id)}/issue-mo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          quantity: qtyToIssue,
          startDate: line.plannedStartDate,
          dueDate: line.plannedEndDate,
        }),
      }).then(r => r.json());

      if (!res?.success) {
        throw new Error(res?.error || 'صدور دستور کار از ردیف MPS ناموفق بود.');
      }
      setBanner({
        tone: 'success',
        text: `دستور کار «${res.data?.moNumber || ''}» برای قطعه «${line.partName}» به تعداد ${formatNumber(qtyToIssue)} عدد صادر و با کارگاه، OP و گزارش برنامه همگام شد.`,
      });
      await notifySystemSync();
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در صدور دستور کار از برنامه MPS.',
      });
    } finally {
      setIssuingLineId(null);
    }
  };

  const dailyOperations = data?.dailyOperations || [];
  const allPlans = data?.plans || [];
  const standaloneMos = data?.standaloneMos || [];
  const summary = data?.summary;

  const availableHalls = useMemo(() => {
    const names = new Set<string>();
    dailyOperations.forEach(op => {
      if (op.hallName) names.add(op.hallName);
    });
    return Array.from(names);
  }, [dailyOperations]);

  const filteredDailyOps = useMemo(
    () =>
      dailyOperations.filter(item => {
        if (selectedHall !== 'ALL' && item.hallName !== selectedHall) return false;
        if (sourceFilter !== 'ALL' && item.planSource !== sourceFilter) return false;
        if (showCarryoverOnly && !item.isCarryover) return false;
        return true;
      }),
    [dailyOperations, selectedHall, sourceFilter, showCarryoverOnly],
  );

  const weeklyPlanLines = useMemo(
    () => allPlans.filter(p => p.horizon === 'WEEKLY' || p.horizon === 'DAILY').flatMap(p => p.lines),
    [allPlans],
  );

  const monthlyPlanLines = useMemo(
    () => allPlans.filter(p => p.horizon === 'MONTHLY').flatMap(p => p.lines),
    [allPlans],
  );

  const dailyTotalPlanned = useMemo(
    () => filteredDailyOps.reduce((acc, i) => acc + i.plannedQuantity, 0),
    [filteredDailyOps],
  );
  const dailyTotalProduced = useMemo(
    () => filteredDailyOps.reduce((acc, i) => acc + i.actualProducedQuantity, 0),
    [filteredDailyOps],
  );
  const dailyAchievementRate =
    dailyTotalPlanned > 0 ? Math.round((dailyTotalProduced / dailyTotalPlanned) * 100) : 0;

  // --- Columns: Tab 1 (Daily Dispatch + Carryover) ---
  const dailyColumns: FioriTableColumn<DailyOperationDto>[] = useMemo(
    () => [
      {
        key: 'schedule',
        header: 'تاریخ اجرا / انتقالی',
        width: '9.5rem',
        render: item => (
          <div className="space-y-0.5">
            <div className="font-mono font-semibold text-[var(--fiori-text-primary)] tabular-nums">
              {toPersianDigits(formatToJalali(item.scheduledStartDate))}
            </div>
            <div className="text-[10px] text-[var(--fiori-text-secondary)]">{item.shiftName}</div>
            {item.isCarryover && (
              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border border-[var(--fiori-critical-border)] text-[10px] font-semibold">
                انتقالی ({toPersianDigits(item.carryoverDays)} روز)
              </span>
            )}
          </div>
        ),
      },
      {
        key: 'source',
        header: 'منبع برنامه',
        width: '8.5rem',
        render: item => (
          <div className="space-y-0.5">
            <FioriObjectStatus
              tone={item.planSource === 'MPS_PLAN' ? 'brand' : 'neutral'}
              label={horizonLabel(item.planHorizon)}
              size="sm"
            />
            {item.planNumber && (
              <div className="text-[10px] font-mono text-[var(--fiori-text-muted)] fiori-ltr-code">
                {item.planNumber}
              </div>
            )}
          </div>
        ),
      },
      {
        key: 'mo',
        header: 'دستور کار / مرحله',
        render: item => (
          <div>
            <button
              type="button"
              onClick={() => traceDocument(item.moNumber, 'WIP_TRACEABILITY')}
              className="sap-doc-link font-mono font-semibold fiori-ltr-code cursor-pointer"
              title="رهگیری دستور کار در جریان ساخت"
            >
              {item.moNumber}
            </button>
            <div className="text-[11px] text-[var(--fiori-text-secondary)]">
              <span className="fiori-ltr-code">{item.stepCode}</span> — {item.stepName}
            </div>
          </div>
        ),
      },
      {
        key: 'part',
        header: 'قطعه',
        render: item => (
          <div>
            <div className="font-semibold text-[var(--fiori-text-primary)]">{item.partName}</div>
            <button
              type="button"
              onClick={() => traceDocument(item.partCode, 'INVENTORY_LEDGER')}
              className="sap-doc-link text-[11px] font-mono fiori-ltr-code cursor-pointer"
            >
              {item.partCode}
            </button>
          </div>
        ),
      },
      {
        key: 'machine',
        header: 'سالن و ماشین',
        render: item => (
          <div>
            <div className="font-semibold text-[var(--fiori-text-primary)] flex items-center gap-1">
              <Cpu className="w-3.5 h-3.5 text-[var(--fiori-brand)] shrink-0" />
              <span>{item.machineName}</span>
            </div>
            <div className="text-[11px] text-[var(--fiori-text-secondary)]">{item.hallName}</div>
          </div>
        ),
      },
      {
        key: 'plannedQuantity',
        header: 'هدف / سالم / مانده',
        align: 'center',
        isMono: true,
        render: item => (
          <div className="text-[11px] tabular-nums space-y-0.5">
            <div>
              <span className="font-semibold text-[var(--fiori-text-primary)]">
                {formatNumber(item.plannedQuantity)}
              </span>
              <span className="text-[var(--fiori-text-muted)]"> / </span>
              <span className="font-semibold text-[var(--fiori-positive)]">
                {formatNumber(item.actualProducedQuantity)}
              </span>
            </div>
            {item.remainingQuantity > 0 && (
              <div className="text-[10px] text-[var(--fiori-critical)] font-semibold">
                مانده: {formatNumber(item.remainingQuantity)}
              </div>
            )}
          </div>
        ),
      },
      {
        key: 'operatorName',
        header: 'اپراتور',
        hideBelow: 'md',
        render: item => (
          <span className="inline-flex items-center gap-1 text-[var(--fiori-text-primary)]">
            <User className="w-3 h-3 text-[var(--fiori-text-muted)] shrink-0" />
            <span>{item.operatorName}</span>
          </span>
        ),
      },
      {
        key: 'status',
        header: 'وضعیت',
        align: 'center',
        render: item => {
          if (item.status === 'COMPLETED') {
            return <FioriObjectStatus tone="positive" label="تکمیل" icon size="sm" />;
          }
          if (item.status === 'IN_PROGRESS') {
            return <FioriObjectStatus tone="critical" label="در حال تولید" size="sm" />;
          }
          return <FioriObjectStatus tone="neutral" label="برنامه‌ریزی‌شده" size="sm" />;
        },
      },
    ],
    [traceDocument],
  );

  // --- Columns: Tab 2 & 3 (Weekly & Monthly MPS Lines with Live MRP + Issue MO) ---
  const mpsLineColumns: FioriTableColumn<MpsPlanLineDto>[] = useMemo(
    () => [
      {
        key: 'plan',
        header: 'برنامه MPS / افق',
        render: line => (
          <div className="space-y-0.5">
            <div className="font-semibold text-[var(--fiori-text-primary)]">{line.planTitle}</div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-mono text-[10px] text-[var(--fiori-text-secondary)] fiori-ltr-code">
                {line.planNumber}
              </span>
              <FioriObjectStatus tone="brand" label={horizonLabel(line.horizon)} size="sm" />
            </div>
          </div>
        ),
      },
      {
        key: 'period',
        header: 'بازه اجرا (شمسی)',
        width: '9rem',
        render: line => (
          <div className="text-[11px] font-mono tabular-nums space-y-0.5">
            <div className="text-[var(--fiori-text-primary)]">
              {toPersianDigits(formatToJalali(line.plannedStartDate))}
            </div>
            <div className="text-[var(--fiori-text-muted)]">
              تا {toPersianDigits(formatToJalali(line.plannedEndDate))}
            </div>
            {line.isCarryover && (
              <span className="inline-flex px-1.5 py-0.5 rounded bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border border-[var(--fiori-critical-border)] text-[10px] font-semibold">
                انتقالی ({toPersianDigits(line.carryoverDays)} روز)
              </span>
            )}
          </div>
        ),
      },
      {
        key: 'part',
        header: 'قطعه و جنس ورق',
        render: line => (
          <div>
            <div className="font-semibold text-[var(--fiori-text-primary)]">{line.partName}</div>
            <div className="text-[10px] text-[var(--fiori-text-secondary)] flex items-center gap-1.5">
              <span className="font-mono fiori-ltr-code">{line.partCode}</span>
              {line.materialGrade && <span>· {line.materialGrade}</span>}
            </div>
          </div>
        ),
      },
      {
        key: 'qty',
        header: 'برنامه / ابلاغ / تولید',
        align: 'center',
        isMono: true,
        render: line => (
          <div className="text-[11px] tabular-nums space-y-0.5">
            <div>
              برنامه: <strong className="text-[var(--fiori-text-primary)]">{formatNumber(line.plannedQty)}</strong>
            </div>
            <div className="text-[10px]">
              ابلاغ MO: <span className="text-[var(--fiori-brand)] font-semibold">{formatNumber(line.releasedQty)}</span>
              {' · '}
              سالم: <span className="text-[var(--fiori-positive)] font-semibold">{formatNumber(line.actualProducedQty)}</span>
            </div>
            <div className="text-[10px] text-[var(--fiori-text-muted)]">
              تحقق: {toPersianDigits(line.achievementPercent)}٪
            </div>
          </div>
        ),
      },
      {
        key: 'mrp',
        header: 'بررسی مواد اولیه (MRP)',
        render: line => (
          <div className="text-[11px] space-y-0.5">
            {line.mrp.hasShortage ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] border border-[var(--fiori-negative-border)] text-[10px] font-semibold">
                <AlertTriangle className="w-3 h-3" />
                کسری: {formatNumber(line.mrp.materialShortageKg)} کیلوگرم
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border border-[var(--fiori-positive-border)] text-[10px] font-semibold">
                <CheckCircle2 className="w-3 h-3" />
                مواد کافی ({formatNumber(line.mrp.requiredMaterialKg)} ک‌گ)
              </span>
            )}
            <div className="text-[10px] text-[var(--fiori-text-muted)] font-mono tabular-nums">
              موجودی انبار: {formatNumber(line.mrp.availableMaterialKg)} ک‌گ
            </div>
          </div>
        ),
      },
      {
        key: 'linkedMos',
        header: 'دستورات کار متصل (MO)',
        render: line => (
          <div className="flex flex-wrap gap-1">
            {line.linkedMos.length === 0 ? (
              <span className="text-[11px] text-[var(--fiori-text-muted)]">هنوز MO صادر نشده</span>
            ) : (
              line.linkedMos.map(m => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => traceDocument(m.moNumber, 'WIP_TRACEABILITY')}
                  className="sap-doc-link text-[10px] font-mono px-1.5 py-0.5 rounded bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] fiori-ltr-code cursor-pointer"
                  title={`تعداد: ${formatNumber(m.targetQty)} | تولید: ${formatNumber(m.completedQty)}`}
                >
                  {m.moNumber}
                </button>
              ))
            )}
          </div>
        ),
      },
      {
        key: 'action',
        header: 'ابلاغ به کارگاه',
        align: 'left',
        width: '9rem',
        nowrap: true,
        render: line => {
          const canIssueMore = line.unissuedQty > 0 || line.linkedMos.length === 0;
          return (
            <button
              type="button"
              disabled={issuingLineId === line.id}
              onClick={() => handleIssueMoFromLine(line)}
              className={`px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                canIssueMore ? 'sap-btn-emphasized' : 'sap-btn-standard'
              }`}
            >
              <Send className="w-3 h-3" />
              <span>
                {issuingLineId === line.id
                  ? 'در حال صدور...'
                  : canIssueMore
                  ? 'صدور MO به کارگاه'
                  : 'صدور MO تکمیلی'}
              </span>
            </button>
          );
        },
      },
    ],
    [issuingLineId, traceDocument],
  );

  // --- Columns: Tab 4 (Standalone MOs synced with Daily Schedule & Reports) ---
  const standaloneColumns: FioriTableColumn<StandaloneMoDto>[] = useMemo(
    () => [
      {
        key: 'moNumber',
        header: 'شماره دستور کار مستقل',
        render: mo => (
          <button
            type="button"
            onClick={() => traceDocument(mo.moNumber, 'WIP_TRACEABILITY')}
            className="sap-doc-link font-mono font-semibold fiori-ltr-code cursor-pointer"
          >
            {mo.moNumber}
          </button>
        ),
      },
      {
        key: 'part',
        header: 'قطعه',
        render: mo => (
          <div>
            <div className="font-semibold text-[var(--fiori-text-primary)]">{mo.partName}</div>
            <div className="text-[11px] font-mono text-[var(--fiori-text-muted)] fiori-ltr-code">
              {mo.partCode}
            </div>
          </div>
        ),
      },
      {
        key: 'dates',
        header: 'بازه اجرا (شمسی)',
        render: mo => (
          <div className="text-[11px] font-mono tabular-nums space-y-0.5">
            <div>
              {toPersianDigits(formatToJalali(mo.startDate))} تا {toPersianDigits(formatToJalali(mo.dueDate))}
            </div>
            {mo.isCarryover && (
              <span className="inline-flex px-1.5 py-0.5 rounded bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border border-[var(--fiori-critical-border)] text-[10px] font-semibold">
                انتقالی ({toPersianDigits(mo.carryoverDays)} روز)
              </span>
            )}
          </div>
        ),
      },
      {
        key: 'targetQty',
        header: 'هدف دستور کار',
        align: 'center',
        isMono: true,
        render: mo => <span className="font-semibold tabular-nums">{formatNumber(mo.targetQty)}</span>,
      },
      {
        key: 'completedQty',
        header: 'تولید سالم',
        align: 'center',
        isMono: true,
        render: mo => (
          <span className="font-semibold text-[var(--fiori-positive)] tabular-nums">
            {formatNumber(mo.completedQty)}
          </span>
        ),
      },
      {
        key: 'remainingQty',
        header: 'مانده',
        align: 'center',
        isMono: true,
        render: mo => (
          <span
            className={`font-semibold tabular-nums ${
              mo.remainingQty > 0 ? 'text-[var(--fiori-critical)]' : 'text-[var(--fiori-text-muted)]'
            }`}
          >
            {formatNumber(mo.remainingQty)}
          </span>
        ),
      },
      {
        key: 'achievement',
        header: 'تحقق',
        align: 'center',
        render: mo => (
          <FioriObjectStatus
            tone={mo.achievementPercent >= 100 ? 'positive' : mo.achievementPercent > 0 ? 'brand' : 'neutral'}
            label={`${toPersianDigits(mo.achievementPercent)}٪`}
            size="sm"
          />
        ),
      },
    ],
    [traceDocument],
  );

  const activeFiltersCount =
    (selectedHall !== 'ALL' ? 1 : 0) +
    (sourceFilter !== 'ALL' ? 1 : 0) +
    (showCarryoverOnly ? 1 : 0);

  return (
    <FioriDynamicPage
      embedded={embedded}
      title="مرکز برنامه‌ریزی یکپارچه تولید (MPS ماهانه / هفتگی / روزانه + همگام‌سازی MRP و MO)"
      subtitle="زنجیره پیوسته MPS ← بررسی کسری ورق MRP ← صدور دستور کار (MO) ← صف اجرای روزانه و انتقال خودکار مانده‌ها (همگام با دستورات کار مستقل و گزارش برنامه در برابر تولید واقعی)"
      status={
        <FioriObjectStatus
          tone="info"
          label={`تحقق برنامه روز ${toPersianDigits(formatToJalali(selectedIsoDate))}: ${toPersianDigits(dailyAchievementRate)}٪`}
          size="sm"
        />
      }
      activeFiltersCount={activeFiltersCount}
      onResetFilters={() => {
        setSelectedHall('ALL');
        setSourceFilter('ALL');
        setShowCarryoverOnly(false);
      }}
      headerActions={
        <div className="flex items-center gap-2 flex-wrap no-print">
          <button
            type="button"
            onClick={() => handleOpenCreateModal(activeTab === 'MONTHLY_MPS' ? 'MONTHLY' : activeTab === 'WEEKLY_MPS' ? 'WEEKLY' : 'DAILY')}
            className="sap-btn-emphasized flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>ثبت برنامه جدید MPS</span>
          </button>
          <button
            type="button"
            onClick={() => navigate({ tab: 'production' })}
            className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <ClipboardList className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>کنسول کارگاه و OP</span>
          </button>
          <button
            type="button"
            onClick={() => loadSchedule(selectedIsoDate)}
            disabled={loading}
            className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                loading ? 'animate-spin text-[var(--fiori-brand)]' : 'text-[var(--fiori-text-secondary)]'
              }`}
            />
            <span>بروزرسانی</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>چاپ</span>
          </button>
        </div>
      }
    >
      <div className="space-y-3.5">
        {banner && (
          <FioriMessageStrip
            tone={banner.tone}
            onClose={() => setBanner(null)}
          >
            {banner.text}
          </FioriMessageStrip>
        )}

        {/* Executive KPI Strip */}
        <FioriKpiStrip
          items={[
            {
              id: 'mps-plans',
              label: 'برنامه‌های MPS فعال',
              value: toPersianDigits(summary?.totalPlans ?? 0),
              subtext: `ماهانه: ${toPersianDigits(summary?.monthlyPlansCount ?? 0)} | هفتگی: ${toPersianDigits(summary?.weeklyPlansCount ?? 0)} | روزانه: ${toPersianDigits(summary?.dailyPlansCount ?? 0)}`,
              tone: 'brand',
            },
            {
              id: 'daily-ops',
              label: 'عملیات روز + انتقالی',
              value: toPersianDigits(dailyOperations.length),
              subtext: `انتقالی از روزهای قبل: ${toPersianDigits(summary?.carryoverOperationsCount ?? 0)} مرحله`,
              tone: (summary?.carryoverOperationsCount ?? 0) > 0 ? 'critical' : 'positive',
            },
            {
              id: 'standalone-mos',
              label: 'دستورات کار مستقل (MO)',
              value: toPersianDigits(summary?.totalStandaloneMoCount ?? 0),
              subtext: `تولید ${formatNumber(summary?.totalStandaloneProducedQty ?? 0)} از ${formatNumber(summary?.totalStandaloneTargetQty ?? 0)}`,
              tone: 'neutral',
            },
            {
              id: 'mrp-shortage',
              label: 'ردیف‌های دارای کسری ورق (MRP)',
              value: toPersianDigits(summary?.materialShortageLinesCount ?? 0),
              subtext: 'محاسبه زنده بر اساس موجودی انبار مواد اولیه',
              tone: (summary?.materialShortageLinesCount ?? 0) > 0 ? 'negative' : 'positive',
            },
          ]}
        />

        {/* Sub-Tabs for Daily / Weekly MPS / Monthly MPS / Standalone MOs */}
        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)]">
          <FioriIconTabBar
            ariaLabel="افق‌های برنامه‌ریزی تولید"
            activeTab={activeTab}
            onChange={id => setActiveTab(id as ViewTabKey)}
            tabs={[
              {
                id: 'DAILY_DISPATCH',
                label: 'برنامه روزانه و انتقالی‌ها (Daily)',
                count: dailyOperations.length,
              },
              {
                id: 'WEEKLY_MPS',
                label: 'برنامه هفتگی / روزانه (MPS)',
                count: weeklyPlanLines.length,
              },
              {
                id: 'MONTHLY_MPS',
                label: 'برنامه ماهانه (Monthly MPS)',
                count: monthlyPlanLines.length,
              },
              {
                id: 'STANDALONE_MO',
                label: 'دستورات کار مستقل (همگام)',
                count: standaloneMos.length,
              },
            ]}
          />
        </div>

        {/* TAB 1: DAILY DISPATCH + CARRYOVER */}
        {activeTab === 'DAILY_DISPATCH' && (
          <div className="space-y-3">
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3 flex flex-wrap items-center justify-between gap-2.5 text-xs no-print">
              <div className="flex flex-wrap items-center gap-2">
                {[
                  { label: 'دیروز', offset: -1 },
                  { label: 'امروز', offset: 0 },
                  { label: 'فردا', offset: 1 },
                ].map(btn => {
                  const iso = getIsoDateOffset(btn.offset);
                  const active = selectedIsoDate === iso;
                  return (
                    <button
                      key={btn.label}
                      type="button"
                      onClick={() => setSelectedIsoDate(iso)}
                      className={`px-2.5 py-1 rounded border text-xs font-medium cursor-pointer transition ${
                        active
                          ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                          : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:border-[var(--fiori-brand)]'
                      }`}
                    >
                      {btn.label} ({toPersianDigits(formatToJalali(iso))})
                    </button>
                  );
                })}

                <div className="w-40">
                  <JalaliDatePicker
                    value={selectedIsoDate}
                    onChange={(_jalali, iso) => {
                      if (iso) setSelectedIsoDate(iso);
                    }}
                  />
                </div>

                <div className="inline-flex items-center gap-1.5 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded px-2.5 py-1">
                  <Building className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                  <select
                    value={selectedHall}
                    onChange={e => setSelectedHall(e.target.value)}
                    className="bg-transparent font-semibold text-[var(--fiori-text-primary)] focus:outline-none cursor-pointer"
                  >
                    <option value="ALL">همه سالن‌ها</option>
                    {availableHalls.map(h => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="inline-flex items-center gap-1.5 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded px-2.5 py-1">
                  <Layers className="w-3.5 h-3.5 text-[var(--fiori-text-muted)]" />
                  <select
                    value={sourceFilter}
                    onChange={e => setSourceFilter(e.target.value as 'ALL' | 'MPS_PLAN' | 'STANDALONE_MO')}
                    className="bg-transparent font-semibold text-[var(--fiori-text-primary)] focus:outline-none cursor-pointer"
                  >
                    <option value="ALL">همه منابع (MPS + MO مستقل)</option>
                    <option value="MPS_PLAN">فقط صادرشده از برنامه MPS</option>
                    <option value="STANDALONE_MO">فقط دستورات کار مستقل (MO)</option>
                  </select>
                </div>

                <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[var(--fiori-critical-bg)] border border-[var(--fiori-critical-border)] text-[var(--fiori-critical)] font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={showCarryoverOnly}
                    onChange={e => setShowCarryoverOnly(e.target.checked)}
                    className="cursor-pointer"
                  />
                  <span>فقط کارهای انتقالی</span>
                </label>
              </div>

              <div className="flex items-center gap-3 font-mono tabular-nums text-xs">
                <span className="text-[var(--fiori-text-secondary)]">
                  هدف: <strong className="text-[var(--fiori-text-primary)]">{formatNumber(dailyTotalPlanned)}</strong>
                </span>
                <span className="text-[var(--fiori-positive)]">
                  سالم: <strong>{formatNumber(dailyTotalProduced)}</strong> ({toPersianDigits(dailyAchievementRate)}٪)
                </span>
              </div>
            </div>

            <FioriDataTable
              columns={dailyColumns}
              data={filteredDailyOps}
              rowKey={item => item.id}
              loading={loading && !data}
              compact
              bordered
              toolbar={
                <FioriToolbar
                  variant="table"
                  title={`صف اجرای روزانه تاریخ ${toPersianDigits(formatToJalali(selectedIsoDate))} (شامل انتقالی‌های ناتمام)`}
                  count={filteredDailyOps.length}
                  countLabel="مرحله عملیاتی"
                />
              }
              emptyState={
                <EmptyState
                  variant={activeFiltersCount > 0 ? 'FILTER_NO_MATCH' : 'NO_SCHEDULE'}
                  compact
                  title="هیچ عملیات برنامه‌ریزی‌شده یا انتقالی برای این تاریخ یافت نشد"
                  actionLabel={activeFiltersCount > 0 ? 'پاک‌کردن فیلترها' : 'ثبت برنامه روزانه جدید'}
                  onAction={
                    activeFiltersCount > 0
                      ? () => {
                          setSelectedHall('ALL');
                          setSourceFilter('ALL');
                          setShowCarryoverOnly(false);
                        }
                      : () => handleOpenCreateModal('DAILY')
                  }
                />
              }
            />
          </div>
        )}

        {/* TAB 2: WEEKLY / DAILY MPS */}
        {activeTab === 'WEEKLY_MPS' && (
          <FioriDataTable
            columns={mpsLineColumns}
            data={weeklyPlanLines}
            rowKey={line => line.id}
            loading={loading && !data}
            compact
            bordered
            toolbar={
              <FioriToolbar
                variant="table"
                title="برنامه‌های تولید هفتگی و روزانه (MPS) همراه با کنترل کسری ورق (MRP) و صدور MO"
                count={weeklyPlanLines.length}
                countLabel="ردیف برنامه"
                endContent={
                  <button
                    type="button"
                    onClick={() => handleOpenCreateModal('WEEKLY')}
                    className="sap-btn-emphasized inline-flex items-center gap-1 px-2.5 py-1 text-xs cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>ثبت برنامه هفتگی جدید</span>
                  </button>
                }
              />
            }
            emptyState={
              <EmptyState
                variant="NO_SCHEDULE"
                compact
                title="هنوز برنامه هفتگی یا روزانه (MPS) ثبت نشده است"
                actionLabel="ثبت اولین برنامه هفتگی MPS"
                onAction={() => handleOpenCreateModal('WEEKLY')}
              />
            }
          />
        )}

        {/* TAB 3: MONTHLY MPS */}
        {activeTab === 'MONTHLY_MPS' && (
          <FioriDataTable
            columns={mpsLineColumns}
            data={monthlyPlanLines}
            rowKey={line => line.id}
            loading={loading && !data}
            compact
            bordered
            toolbar={
              <FioriToolbar
                variant="table"
                title="برنامه‌های تولید ماهانه (Monthly MPS) همراه با بررسی مواد اولیه MRP و صدور MO"
                count={monthlyPlanLines.length}
                countLabel="ردیف ماهانه"
                endContent={
                  <button
                    type="button"
                    onClick={() => handleOpenCreateModal('MONTHLY')}
                    className="sap-btn-emphasized inline-flex items-center gap-1 px-2.5 py-1 text-xs cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>ثبت برنامه ماهانه جدید</span>
                  </button>
                }
              />
            }
            emptyState={
              <EmptyState
                variant="NO_SCHEDULE"
                compact
                title="هنوز برنامه تولید ماهانه (Monthly MPS) ثبت نشده است"
                actionLabel="ثبت اولین برنامه ماهانه MPS"
                onAction={() => handleOpenCreateModal('MONTHLY')}
              />
            }
          />
        )}

        {/* TAB 4: STANDALONE MOs */}
        {activeTab === 'STANDALONE_MO' && (
          <div className="space-y-2.5">
            <FioriMessageStrip tone="info">
              دستورات کاری که مستقیماً از کنسول کارگاه یا بخش MO (بدون برنامه MPS) صادر شده‌اند، به‌صورت خودکار در صف اجرای روزانه، تاریخ‌های انتقالی و «گزارش برنامه در برابر تولید واقعی» لحاظ می‌شوند.
            </FioriMessageStrip>
            <FioriDataTable
              columns={standaloneColumns}
              data={standaloneMos}
              rowKey={mo => mo.id}
              loading={loading && !data}
              compact
              bordered
              toolbar={
                <FioriToolbar
                  variant="table"
                  title="دستورات کار مستقل (صادرشده خارج از MPS — همگام با کارگاه و گزارش‌ها)"
                  count={standaloneMos.length}
                  countLabel="دستور کار"
                />
              }
              emptyState={
                <EmptyState
                  variant="NO_SCHEDULE"
                  compact
                  title="تمامی دستورات کار فعال به برنامه‌های MPS متصل هستند یا دستور کار مستقلی وجود ندارد"
                />
              }
            />
          </div>
        )}
      </div>

      {/* Create MPS Plan Modal */}
      <FioriDialog
        isOpen={isCreateModalOpen}
        onClose={() => !creatingPlan && setIsCreateModalOpen(false)}
        title="ثبت برنامه تولید جدید (MPS ماهانه / هفتگی / روزانه)"
        subtitle="برنامه در پایگاه داده PostgreSQL ثبت شده و در صورت انتخاب، دستور کار رسمی (MO) به‌صورت خودکار به کارگاه و OP ابلاغ می‌شود."
        icon={<Calendar className="w-4 h-4" />}
        tone="brand"
        size="lg"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={creatingPlan}
              onClick={() => setIsCreateModalOpen(false)}
              className="sap-btn-standard px-3.5 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="button"
              disabled={creatingPlan}
              onClick={handleCreateMpsPlan}
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer"
            >
              {creatingPlan ? 'در حال ثبت و همگام‌سازی...' : 'ثبت برنامه MPS'}
            </button>
          </div>
        }
      >
        <div className="space-y-4 text-xs">
          {/* Horizon selector */}
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'MONTHLY', label: 'برنامه ماهانه (Monthly MPS)' },
                { id: 'WEEKLY', label: 'برنامه هفتگی (Weekly MPS)' },
                { id: 'DAILY', label: 'برنامه روزانه (Daily MPS)' },
              ] as const
            ).map(opt => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleHorizonChangeInModal(opt.id)}
                className={`py-2 px-3 rounded border font-semibold cursor-pointer transition ${
                  planHorizon === opt.id
                    ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                    : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:border-[var(--fiori-brand)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-3">
              <label className="block font-semibold text-[var(--fiori-text-secondary)] mb-1">
                عنوان برنامه تولید
              </label>
              <input
                type="text"
                value={planTitle}
                onChange={e => setPlanTitle(e.target.value)}
                placeholder="مثلاً برنامه تولید هفتگی خط پرس"
                className="w-full bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded px-3 py-1.5 text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
              />
            </div>

            <div>
              <label className="block font-semibold text-[var(--fiori-text-secondary)] mb-1">
                تاریخ شروع (شمسی)
              </label>
              <JalaliDatePicker
                value={planStartDate}
                onChange={(_j, iso) => {
                  if (iso) setPlanStartDate(iso);
                }}
              />
            </div>

            <div>
              <label className="block font-semibold text-[var(--fiori-text-secondary)] mb-1">
                تاریخ پایان (شمسی)
              </label>
              <JalaliDatePicker
                value={planEndDate}
                onChange={(_j, iso) => {
                  if (iso) setPlanEndDate(iso);
                }}
              />
            </div>

            <div>
              <label className="block font-semibold text-[var(--fiori-text-secondary)] mb-1">
                توضیحات (اختیاری)
              </label>
              <input
                type="text"
                value={planNotes}
                onChange={e => setPlanNotes(e.target.value)}
                placeholder="اولویت یا پروژه..."
                className="w-full bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded px-3 py-1.5 text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
              />
            </div>
          </div>

          {/* Lines */}
          <div className="space-y-2 border-t border-[var(--fiori-border-default)] pt-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--fiori-text-primary)]">
                اقلام و تیراژ برنامه تولید
              </span>
              <button
                type="button"
                onClick={() =>
                  setDraftLines(prev => [
                    ...prev,
                    { key: `line-${Date.now()}-${prev.length}`, partId: '', plannedQty: 500 },
                  ])
                }
                className="sap-btn-standard inline-flex items-center gap-1 px-2.5 py-1 text-[11px] cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>افزودن ردیف قطعه</span>
              </button>
            </div>

            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {draftLines.map(row => (
                <div key={row.key} className="grid grid-cols-12 gap-2 items-center">
                  <div className="col-span-8">
                    <SearchableSelect
                      options={partOptions}
                      value={row.partId}
                      onChange={val =>
                        setDraftLines(prev =>
                          prev.map(item => (item.key === row.key ? { ...item, partId: val } : item)),
                        )
                      }
                      placeholder="انتخاب قطعه از کاتالوگ..."
                      searchPlaceholder="جستجو با نام یا کد فنی قطعه..."
                    />
                  </div>
                  <div className="col-span-3">
                    <input
                      type="number"
                      min={1}
                      value={row.plannedQty}
                      onChange={e =>
                        setDraftLines(prev =>
                          prev.map(item =>
                            item.key === row.key ? { ...item, plannedQty: Number(e.target.value) || 0 } : item,
                          ),
                        )
                      }
                      placeholder="تیراژ"
                      className="w-full bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded px-2.5 py-1.5 text-xs font-mono text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
                    />
                  </div>
                  <div className="col-span-1 flex justify-end">
                    {draftLines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setDraftLines(prev => prev.filter(item => item.key !== row.key))}
                        className="p-1.5 rounded text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] cursor-pointer"
                        title="حذف ردیف"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 p-2.5 rounded bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] font-medium cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoIssueMo}
              onChange={e => setAutoIssueMo(e.target.checked)}
              className="cursor-pointer"
            />
            <span>
              صدور هم‌زمان دستور کار رسمی (MO) و ارسال فوری به کنسول اجرای کارگاه و جدول مراحل تولید (OP)
            </span>
          </label>
        </div>
      </FioriDialog>
    </FioriDynamicPage>
  );
};
