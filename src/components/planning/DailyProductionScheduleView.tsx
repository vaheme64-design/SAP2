import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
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
  ArrowRight,
  Copy,
  RotateCcw,
  FilePlus2,
  Scale,
} from 'lucide-react';
import { Part } from '../../types/inventory';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { SearchableSelect, SearchableOption } from '../common/SearchableSelect';
import { useErpRouter } from '../../context/RouterContext';
import {
  PersistedMpsDraftLine,
  PersistedMpsTabKey,
  getViewScrollPosition,
  readPersistedMpsState,
  savePersistedMpsState,
  saveViewScrollPosition,
} from '../../utils/workbenchSessionStorage';
import { invalidateErpCacheTags } from '../../utils/erpDataCacheTags';
import {
  FioriDataTable,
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
type ViewTabKey = PersistedMpsTabKey;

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
    bomExploded?: boolean;
    bomVersion?: string | null;
    bomItemsCount?: number;
    shortageItemsCount?: number;
    bomRequirements?: Array<{
      partId: string;
      partCode: string;
      partName: string;
      componentType: string;
      unit: string;
      requiredQty: number;
      requiredWeightKg: number;
      availableQty: number;
      shortageQty: number;
      hasShortage: boolean;
    }>;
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

const getIsoDateOffset = (daysOffset = 0): string => {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  return d.toISOString().slice(0, 10);
};

const addDaysToIso = (isoDate: string, daysOffset: number): string => {
  const base = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(base.getTime())) return getIsoDateOffset(daysOffset);
  base.setUTCDate(base.getUTCDate() + daysOffset);
  return base.toISOString().slice(0, 10);
};

const buildDefaultTitle = (h: MpsHorizon, startIso: string): string => {
  const jalali = toPersianDigits(formatToJalali(startIso));
  if (h === 'DAILY') return `برنامه تولید روزانه ${jalali}`;
  if (h === 'WEEKLY') return `برنامه تولید هفتگی از ${jalali}`;
  return `برنامه تولید ماهانه از ${jalali}`;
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
  const persisted = useMemo(() => readPersistedMpsState(), []);

  const [activeTab, setActiveTab] = useState<ViewTabKey>(
    () => persisted?.activeTab || 'DAILY_DISPATCH',
  );
  const [returnTabAfterCreate, setReturnTabAfterCreate] = useState<Exclude<ViewTabKey, 'CREATE_MPS'>>(
    () =>
      persisted?.activeTab && persisted.activeTab !== 'CREATE_MPS'
        ? persisted.activeTab
        : 'WEEKLY_MPS',
  );
  const [selectedIsoDate, setSelectedIsoDate] = useState<string>(
    () => persisted?.selectedIsoDate || getIsoDateOffset(0),
  );
  const [selectedHall, setSelectedHall] = useState<string>(() => persisted?.selectedHall || 'ALL');
  const [sourceFilter, setSourceFilter] = useState<'ALL' | 'MPS_PLAN' | 'STANDALONE_MO'>(
    () => persisted?.sourceFilter || 'ALL',
  );
  const [showCarryoverOnly, setShowCarryoverOnly] = useState<boolean>(
    () => persisted?.showCarryoverOnly ?? false,
  );

  const [data, setData] = useState<UnifiedMpsPayload | null>(null);
  const [fetchedParts, setFetchedParts] = useState<Part[]>([]);
  const [loading, setLoading] = useState(true);
  const [issuingLineId, setIssuingLineId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);

  // Full-Page Independent MPS Plan Builder State (Persisted in localStorage so reloads & clicks never lose work)
  const [planHorizon, setPlanHorizon] = useState<MpsHorizon>(
    () => persisted?.draft?.horizon || 'WEEKLY',
  );
  const [planStartDate, setPlanStartDate] = useState<string>(
    () => persisted?.draft?.startDate || getIsoDateOffset(0),
  );
  const [planEndDate, setPlanEndDate] = useState<string>(
    () => persisted?.draft?.endDate || getIsoDateOffset(6),
  );
  const [planTitle, setPlanTitle] = useState<string>(
    () => persisted?.draft?.title || buildDefaultTitle('WEEKLY', getIsoDateOffset(0)),
  );
  const [planNotes, setPlanNotes] = useState<string>(() => persisted?.draft?.notes || '');
  const [autoIssueMo, setAutoIssueMo] = useState<boolean>(() => persisted?.draft?.autoIssueMo ?? true);
  const [draftLines, setDraftLines] = useState<PersistedMpsDraftLine[]>(() =>
    persisted?.draft?.lines && persisted.draft.lines.length > 0
      ? persisted.draft.lines
      : [{ key: 'line-1', partId: '', plannedQty: 500 }],
  );
  const [creatingPlan, setCreatingPlan] = useState(false);

  const effectiveParts = parts.length > 0 ? parts : fetchedParts;

  const partLookup = useMemo(() => {
    const map = new Map<string, Part>();
    for (const p of effectiveParts) {
      map.set(p.id, p);
    }
    return map;
  }, [effectiveParts]);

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

  // Persist MPS dashboard session state + unsaved draft continuously to localStorage
  useEffect(() => {
    savePersistedMpsState({
      activeTab,
      selectedIsoDate,
      selectedHall,
      sourceFilter,
      showCarryoverOnly,
      draft: {
        horizon: planHorizon,
        title: planTitle,
        startDate: planStartDate,
        endDate: planEndDate,
        notes: planNotes,
        autoIssueMo,
        lines: draftLines,
        updatedAt: Date.now(),
      },
    });
  }, [
    activeTab,
    selectedIsoDate,
    selectedHall,
    sourceFilter,
    showCarryoverOnly,
    planHorizon,
    planTitle,
    planStartDate,
    planEndDate,
    planNotes,
    autoIssueMo,
    draftLines,
  ]);

  // Sub-tab specific scroll restoration so switching MPS sub-tabs or reloading returns to exact scrollY
  const mpsScrollKey = `planning:mps:${activeTab}`;
  const isRestoringSubScrollRef = useRef(false);

  useEffect(() => {
    let timer: number | null = null;
    const onScroll = () => {
      if (isRestoringSubScrollRef.current) return;
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        saveViewScrollPosition(mpsScrollKey, window.scrollY);
      }, 150);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (timer !== null) {
        window.clearTimeout(timer);
        saveViewScrollPosition(mpsScrollKey, window.scrollY);
      }
    };
  }, [mpsScrollKey]);

  useEffect(() => {
    const savedY = getViewScrollPosition(mpsScrollKey);
    if (savedY <= 0) return;
    isRestoringSubScrollRef.current = true;
    let userScrolled = false;
    const onUserScroll = () => {
      userScrolled = true;
      isRestoringSubScrollRef.current = false;
    };
    window.addEventListener('wheel', onUserScroll, { passive: true, once: true });
    window.addEventListener('touchstart', onUserScroll, { passive: true, once: true });

    const rafId = window.requestAnimationFrame(() => {
      if (!userScrolled) window.scrollTo({ top: savedY, behavior: 'auto' });
    });
    const lateId = window.setTimeout(() => {
      if (!userScrolled && Math.abs(window.scrollY - savedY) > 40) {
        window.scrollTo({ top: savedY, behavior: 'auto' });
      }
      isRestoringSubScrollRef.current = false;
    }, 320);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(lateId);
      window.removeEventListener('wheel', onUserScroll);
      window.removeEventListener('touchstart', onUserScroll);
      isRestoringSubScrollRef.current = false;
    };
  }, [mpsScrollKey]);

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
    // Incremental cache-tag invalidation: only re-fetch affected planning/summary slices
    invalidateErpCacheTags(['plans', 'summary']);
    window.dispatchEvent(new Event('kpims-wip-updated'));
    await loadSchedule(selectedIsoDate);
    if (onGlobalRefresh) {
      await onGlobalRefresh();
    }
  }, [loadSchedule, onGlobalRefresh, selectedIsoDate]);

  const handleOpenFullPageBuilder = (defaultHorizon?: MpsHorizon) => {
    if (activeTab !== 'CREATE_MPS') {
      setReturnTabAfterCreate(activeTab);
    }
    if (defaultHorizon) {
      const start = selectedIsoDate || getIsoDateOffset(0);
      const offset = defaultHorizon === 'DAILY' ? 0 : defaultHorizon === 'WEEKLY' ? 6 : 29;
      setPlanHorizon(defaultHorizon);
      setPlanStartDate(start);
      setPlanEndDate(addDaysToIso(start, offset));
      // Only overwrite title if user hasn't started filling parts in a custom draft
      const hasFilledDraft = draftLines.some(l => Boolean(l.partId));
      if (!hasFilledDraft) {
        setPlanTitle(buildDefaultTitle(defaultHorizon, start));
      }
    }
    setActiveTab('CREATE_MPS');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleHorizonChangeInBuilder = (h: MpsHorizon) => {
    setPlanHorizon(h);
    const offset = h === 'DAILY' ? 0 : h === 'WEEKLY' ? 6 : 29;
    setPlanEndDate(addDaysToIso(planStartDate, offset));
    setPlanTitle(buildDefaultTitle(h, planStartDate));
  };

  const handleResetDraft = () => {
    const start = selectedIsoDate || getIsoDateOffset(0);
    const offset = planHorizon === 'DAILY' ? 0 : planHorizon === 'WEEKLY' ? 6 : 29;
    setPlanStartDate(start);
    setPlanEndDate(addDaysToIso(start, offset));
    setPlanTitle(buildDefaultTitle(planHorizon, start));
    setPlanNotes('');
    setAutoIssueMo(true);
    setDraftLines([{ key: `line-${Date.now()}`, partId: '', plannedQty: 500 }]);
  };

  const handleCreateMpsPlan = async () => {
    const validLines = draftLines.filter(l => l.partId && Number(l.plannedQty) > 0);
    if (validLines.length === 0) {
      setBanner({ tone: 'warning', text: 'حداقل یک قطعه با تیراژ معتبر انتخاب کنید.' });
      window.scrollTo({ top: 0, behavior: 'smooth' });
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
          lines: validLines.map(l => {
            const lineStart = l.plannedStartDate || planStartDate;
            const lineEnd = l.plannedEndDate && l.plannedEndDate >= lineStart ? l.plannedEndDate : planEndDate >= lineStart ? planEndDate : lineStart;
            return {
              partId: l.partId,
              plannedQty: Number(l.plannedQty),
              plannedStartDate: lineStart,
              plannedEndDate: lineEnd,
            };
          }),
        }),
      }).then(r => r.json());

      if (!res?.success) {
        throw new Error(res?.error || 'ثبت برنامه تولید در پایگاه داده ناموفق بود.');
      }

      const issuedCount = Array.isArray(res.data?.issuedMos) ? res.data.issuedMos.length : 0;
      const warnings: string[] = Array.isArray(res.data?.moWarnings) ? res.data.moWarnings : [];
      // Clear submitted draft cleanly
      setDraftLines([{ key: `line-${Date.now()}`, partId: '', plannedQty: 500 }]);
      setPlanNotes('');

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
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'خطا در ثبت برنامه تولید (MPS).',
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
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

  // Live summary stats for the Full-Page MPS Builder
  const draftStats = useMemo(() => {
    let validCount = 0;
    let totalQty = 0;
    let totalWeightKg = 0;
    for (const row of draftLines) {
      if (row.partId && row.plannedQty > 0) {
        validCount += 1;
        totalQty += Number(row.plannedQty) || 0;
        const part = partLookup.get(row.partId);
        const unitWeight = Number(part?.weightPerUnitKg || 0);
        totalWeightKg += unitWeight * (Number(row.plannedQty) || 0);
      }
    }
    return {
      validCount,
      totalQty,
      totalWeightKg: Math.round(totalWeightKg * 100) / 100,
    };
  }, [draftLines, partLookup]);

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
        header: 'انفجار BOM و بررسی مواد (MRP)',
        render: line => (
          <div className="text-[11px] space-y-0.5">
            {line.mrp.hasShortage ? (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] border border-[var(--fiori-negative-border)] text-[10px] font-semibold">
                <AlertTriangle className="w-3 h-3" />
                {line.mrp.shortageItemsCount && line.mrp.shortageItemsCount > 0
                  ? `کسری ${toPersianDigits(line.mrp.shortageItemsCount)} قلم BOM`
                  : `کسری: ${formatNumber(line.mrp.materialShortageKg)} کیلوگرم`}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border border-[var(--fiori-positive-border)] text-[10px] font-semibold">
                <CheckCircle2 className="w-3 h-3" />
                مواد کافی ({formatNumber(line.mrp.requiredMaterialKg)} ک‌گ)
              </span>
            )}
            <div className="text-[10px] text-[var(--fiori-text-muted)] font-mono tabular-nums">
              {line.mrp.bomExploded
                ? `BOM (${line.mrp.bomVersion || 'V1'}): ${toPersianDigits(line.mrp.bomItemsCount || 0)} جزء → متصل به MRP`
                : `موجودی انبار: ${formatNumber(line.mrp.availableMaterialKg)} ک‌گ (بدون BOM)`}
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
          {activeTab === 'CREATE_MPS' ? (
            <button
              type="button"
              onClick={() => setActiveTab(returnTabAfterCreate)}
              className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
            >
              <ArrowRight className="w-3.5 h-3.5" />
              <span>بازگشت به فهرست برنامه‌ها</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() =>
                handleOpenFullPageBuilder(
                  activeTab === 'MONTHLY_MPS'
                    ? 'MONTHLY'
                    : activeTab === 'WEEKLY_MPS'
                    ? 'WEEKLY'
                    : 'DAILY',
                )
              }
              className="sap-btn-emphasized flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>ثبت برنامه جدید MPS</span>
            </button>
          )}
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

        {/* Sub-Tabs for Daily / Weekly MPS / Monthly MPS / Standalone MOs / Full-Page MPS Builder */}
        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)]">
          <FioriIconTabBar
            ariaLabel="افق‌های برنامه‌ریزی تولید"
            activeTab={activeTab}
            onChange={id => {
              const next = id as ViewTabKey;
              if (next !== 'CREATE_MPS') {
                setReturnTabAfterCreate(next);
              }
              setActiveTab(next);
            }}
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
              {
                id: 'CREATE_MPS',
                label: 'ثبت برنامه جدید MPS (صفحه کامل)',
                count: draftStats.validCount > 0 ? draftStats.validCount : undefined,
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
                      : () => handleOpenFullPageBuilder('DAILY')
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
                    onClick={() => handleOpenFullPageBuilder('WEEKLY')}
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
                onAction={() => handleOpenFullPageBuilder('WEEKLY')}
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
                    onClick={() => handleOpenFullPageBuilder('MONTHLY')}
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
                onAction={() => handleOpenFullPageBuilder('MONTHLY')}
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

        {/* TAB 5: FULL-PAGE DEDICATED MPS PLAN BUILDER (NO MODAL CLIPPING, NO OUTSIDE-CLICK DISMISS) */}
        {activeTab === 'CREATE_MPS' && (
          <div className="space-y-4 pb-44">
            {/* Builder Top Header & Live Summary */}
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] p-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-[var(--fiori-border-default)] pb-3.5">
                <div className="flex items-start gap-2.5">
                  <div className="w-9 h-9 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] flex items-center justify-center shrink-0">
                    <FilePlus2 className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                      صفحه مستقل ثبت برنامه جامع تولید (MPS ماهانه / هفتگی / روزانه)
                    </h2>
                    <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
                      پیش‌نویس شما به‌صورت خودکار ذخیره می‌شود و با کلیک در خارج از فرم بسته نمی‌شود. لیست انتخاب قطعات با فضای کامل باز می‌شود.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <div className="inline-flex items-center gap-3 px-3 py-1.5 rounded bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] text-xs font-mono tabular-nums">
                    <span className="text-[var(--fiori-text-secondary)]">
                      اقلام معتبر:{' '}
                      <strong className="text-[var(--fiori-text-primary)]">
                        {toPersianDigits(draftStats.validCount)}
                      </strong>
                    </span>
                    <span className="text-[var(--fiori-border-strong)]">|</span>
                    <span className="text-[var(--fiori-text-secondary)]">
                      جمع تیراژ:{' '}
                      <strong className="text-[var(--fiori-brand)]">
                        {formatNumber(draftStats.totalQty)}
                      </strong>
                    </span>
                    <span className="text-[var(--fiori-border-strong)]">|</span>
                    <span className="inline-flex items-center gap-1 text-[var(--fiori-text-secondary)]">
                      <Scale className="w-3.5 h-3.5 text-[var(--fiori-text-muted)]" />
                      ورق تقریبی:{' '}
                      <strong className="text-[var(--fiori-text-primary)]">
                        {formatNumber(draftStats.totalWeightKg)} ک‌گ
                      </strong>
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleResetDraft}
                    disabled={creatingPlan}
                    className="sap-btn-standard inline-flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>پاک‌سازی پیش‌نویس</span>
                  </button>
                </div>
              </div>

              {/* Section 1: Plan Horizon & Period Metadata */}
              <div className="mt-4 space-y-4 text-xs">
                <div>
                  <label className="block font-semibold text-[var(--fiori-text-secondary)] mb-1.5">
                    ۱. انتخاب افق زمانی برنامه (MPS Horizon)
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {(
                      [
                        {
                          id: 'MONTHLY',
                          label: 'برنامه ماهانه (Monthly MPS)',
                          desc: 'افق ۳۰ روزه جهت برنامه‌ریزی کلان و تأمین ورق',
                        },
                        {
                          id: 'WEEKLY',
                          label: 'برنامه هفتگی (Weekly MPS)',
                          desc: 'افق ۷ روزه جهت توازن بار پرس‌ها و قالب‌ها',
                        },
                        {
                          id: 'DAILY',
                          label: 'برنامه روزانه (Daily MPS)',
                          desc: 'افق روزانه جهت ابلاغ مستقیم به شیفت و خط',
                        },
                      ] as const
                    ).map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleHorizonChangeInBuilder(opt.id)}
                        className={`text-right p-3 rounded-[var(--fiori-radius-sm)] border cursor-pointer transition ${
                          planHorizon === opt.id
                            ? 'bg-[var(--fiori-brand-bg)] border-[var(--fiori-brand)] ring-1 ring-[var(--fiori-brand)]'
                            : 'bg-[var(--fiori-bg-subtle)] border-[var(--fiori-border-default)] hover:border-[var(--fiori-brand)]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-bold text-[var(--fiori-text-primary)]">
                          <Calendar
                            className={`w-3.5 h-3.5 ${
                              planHorizon === opt.id
                                ? 'text-[var(--fiori-brand)]'
                                : 'text-[var(--fiori-text-muted)]'
                            }`}
                          />
                          <span>{opt.label}</span>
                        </div>
                        <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-1">
                          {opt.desc}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5">
                  <div className="md:col-span-5">
                    <label className="block font-semibold text-[var(--fiori-text-secondary)] mb-1">
                      عنوان برنامه تولید
                    </label>
                    <input
                      type="text"
                      value={planTitle}
                      onChange={e => setPlanTitle(e.target.value)}
                      placeholder="مثلاً برنامه تولید هفتگی خط پرس"
                      className="w-full bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded px-3 py-2 text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
                    />
                  </div>

                  <div className="md:col-span-2">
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

                  <div className="md:col-span-2">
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

                  <div className="md:col-span-3">
                    <label className="block font-semibold text-[var(--fiori-text-secondary)] mb-1">
                      توضیحات / اولویت (اختیاری)
                    </label>
                    <input
                      type="text"
                      value={planNotes}
                      onChange={e => setPlanNotes(e.target.value)}
                      placeholder="نام پروژه، قرارداد یا اولویت..."
                      className="w-full bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded px-3 py-2 text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2.5 p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] font-medium cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoIssueMo}
                    onChange={e => setAutoIssueMo(e.target.checked)}
                    className="w-4 h-4 cursor-pointer accent-[var(--fiori-brand)]"
                  />
                  <span>
                    صدور هم‌زمان دستور کار رسمی (MO) و ارسال فوری به کنسول اجرای کارگاه و جدول مراحل تولید (OP)
                  </span>
                </label>
              </div>
            </div>

            {/* Section 2: Full-Width Unclipped Part & Quantity Lines Card */}
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] p-4 overflow-visible">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--fiori-border-default)]">
                <div>
                  <h3 className="text-xs font-bold text-[var(--fiori-text-primary)]">
                    ۲. اقلام و تیراژ برنامه تولید ({toPersianDigits(draftLines.length)} ردیف)
                  </h3>
                  <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                    با جستجوی نام یا کد فنی، قطعات مورد نظر و تیراژ هدف هر ردیف را وارد کنید.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setDraftLines(prev => [
                      ...prev,
                      { key: `line-${Date.now()}-${prev.length}`, partId: '', plannedQty: 500 },
                    ])
                  }
                  className="sap-btn-emphasized inline-flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>افزودن ردیف قطعه جدید</span>
                </button>
              </div>

              {/* Column Header */}
              <div className="hidden lg:grid lg:grid-cols-12 gap-2.5 px-2 py-2 mt-2 bg-[var(--fiori-bg-subtle)] rounded text-[11px] font-semibold text-[var(--fiori-text-secondary)]">
                <div className="col-span-1 text-center">ردیف</div>
                <div className="col-span-4">انتخاب قطعه از کاتالوگ (جستجو با نام یا کد فنی)</div>
                <div className="col-span-1">تیراژ هدف</div>
                <div className="col-span-4">بازه تاریخ اجرای پیوسته (شروع ← پایان شمسی)</div>
                <div className="col-span-1">برآورد ورق</div>
                <div className="col-span-1 text-left">عملیات</div>
              </div>

              {/* Unclipped natural page-flow rows so SearchableSelect & JalaliDatePicker never get cut off */}
              <div className="mt-2 space-y-2.5 overflow-visible">
                {draftLines.map((row, idx) => {
                  const selectedPart = row.partId ? partLookup.get(row.partId) : undefined;
                  const unitWeight = Number(selectedPart?.weightPerUnitKg || 0);
                  const rowWeightKg = Math.round(unitWeight * (Number(row.plannedQty) || 0) * 100) / 100;
                  const rowStart = row.plannedStartDate || planStartDate;
                  const rowEnd = row.plannedEndDate || planEndDate;
                  const spanDays = Math.max(
                    1,
                    Math.round((new Date(rowEnd).getTime() - new Date(rowStart).getTime()) / 86400000) + 1,
                  );

                  return (
                    <div
                      key={row.key}
                      className="grid grid-cols-12 gap-2.5 items-center p-2.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)] hover:border-[var(--fiori-brand-border)] transition-colors overflow-visible"
                    >
                      <div className="col-span-2 lg:col-span-1 text-center font-mono font-bold text-xs text-[var(--fiori-text-secondary)]">
                        {toPersianDigits(idx + 1)}
                      </div>

                      <div className="col-span-10 lg:col-span-4 overflow-visible">
                        <SearchableSelect
                          options={partOptions}
                          value={row.partId}
                          onChange={val =>
                            setDraftLines(prev =>
                              prev.map(item => (item.key === row.key ? { ...item, partId: val } : item)),
                            )
                          }
                          placeholder="جستجو و انتخاب قطعه..."
                          searchPlaceholder="نام قطعه، کد فنی یا مدل خودرو را تایپ کنید..."
                          allowClear
                        />
                      </div>

                      <div className="col-span-4 lg:col-span-1">
                        <input
                          type="number"
                          min={1}
                          value={row.plannedQty}
                          onChange={e =>
                            setDraftLines(prev =>
                              prev.map(item =>
                                item.key === row.key
                                  ? { ...item, plannedQty: Math.max(0, Number(e.target.value) || 0) }
                                  : item,
                              ),
                            )
                          }
                          placeholder="تیراژ"
                          className="w-full bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded px-2.5 py-2 text-xs font-mono font-semibold text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
                        />
                      </div>

                      <div className="col-span-8 lg:col-span-4 grid grid-cols-2 gap-1.5 items-center overflow-visible">
                        <JalaliDatePicker
                          value={rowStart}
                          onChange={(_j, iso) => {
                            if (!iso) return;
                            setDraftLines(prev =>
                              prev.map(item =>
                                item.key === row.key
                                  ? {
                                      ...item,
                                      plannedStartDate: iso,
                                      plannedEndDate:
                                        (item.plannedEndDate || planEndDate) < iso
                                          ? iso
                                          : item.plannedEndDate || planEndDate,
                                    }
                                  : item,
                              ),
                            );
                          }}
                        />
                        <div className="flex items-center gap-1 overflow-visible">
                          <div className="flex-1 min-w-0">
                            <JalaliDatePicker
                              value={rowEnd}
                              onChange={(_j, iso) => {
                                if (!iso) return;
                                setDraftLines(prev =>
                                  prev.map(item =>
                                    item.key === row.key ? { ...item, plannedEndDate: iso } : item,
                                  ),
                                );
                              }}
                            />
                          </div>
                          <span className="shrink-0 px-1.5 py-1 rounded bg-[var(--fiori-info-bg)] text-[var(--fiori-brand)] border border-[var(--fiori-info-border)] text-[10px] font-bold tabular-nums">
                            {toPersianDigits(spanDays)} روز
                          </span>
                        </div>
                      </div>

                      <div className="col-span-8 lg:col-span-1 text-[11px]">
                        {selectedPart ? (
                          <div className="font-mono tabular-nums text-[var(--fiori-text-secondary)]">
                            <strong className="text-[var(--fiori-brand)] block">{formatNumber(rowWeightKg)} ک‌گ</strong>
                            <span className="text-[9px] truncate block">{selectedPart.materialGrade || 'ورق'}</span>
                          </div>
                        ) : (
                          <span className="text-[var(--fiori-text-muted)] text-[10px]">—</span>
                        )}
                      </div>

                      <div className="col-span-4 lg:col-span-1 flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setDraftLines(prev => [
                              ...prev.slice(0, idx + 1),
                              {
                                key: `line-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                                partId: row.partId,
                                plannedQty: row.plannedQty,
                                plannedStartDate: row.plannedStartDate,
                                plannedEndDate: row.plannedEndDate,
                              },
                              ...prev.slice(idx + 1),
                            ])
                          }
                          className="p-1.5 rounded text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-subtle)] hover:text-[var(--fiori-brand)] cursor-pointer"
                          title="کپی ردیف"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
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
                  );
                })}
              </div>

              <div className="mt-3 pt-3 border-t border-dashed border-[var(--fiori-border-default)] flex items-center justify-between flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setDraftLines(prev => [
                      ...prev,
                      {
                        key: `line-${Date.now()}-${prev.length}`,
                        partId: '',
                        plannedQty: 500,
                        plannedStartDate: planStartDate,
                        plannedEndDate: planEndDate,
                      },
                    ])
                  }
                  className="sap-btn-standard inline-flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>افزودن ردیف قطعه دیگر</span>
                </button>

                <div className="text-[11px] text-[var(--fiori-text-secondary)]">
                  تمامی ردیف‌ها و بازه‌های تاریخ پیوسته به‌صورت خودکار در حافظه مرورگر نگه داشته می‌شوند.
                </div>
              </div>
            </div>

            {/* Section 3: Visual Continuous Multi-Day Timeline Strip (Zero Weekday Columns) */}
            {draftLines.some(l => Boolean(l.partId)) && (() => {
              const filled = draftLines.filter(l => Boolean(l.partId));
              const allStarts = filled.map(l => l.plannedStartDate || planStartDate);
              const allEnds = filled.map(l => l.plannedEndDate || planEndDate);
              const minStartMs = Math.min(
                new Date(planStartDate).getTime(),
                ...allStarts.map(d => new Date(d).getTime()),
              );
              const maxEndMs = Math.max(
                new Date(planEndDate).getTime(),
                ...allEnds.map(d => new Date(d).getTime()),
              );
              const totalDays = Math.max(1, Math.round((maxEndMs - minStartMs) / 86400000) + 1);
              const axisTicks = Array.from({ length: Math.min(totalDays, 10) }, (_, i) => {
                const stepDays = totalDays <= 10 ? i : Math.round((i * (totalDays - 1)) / 9);
                const dIso = new Date(minStartMs + stepDays * 86400000).toISOString().slice(0, 10);
                return { dIso, pct: (stepDays / totalDays) * 100 };
              });

              return (
                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] p-4 space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2 border-b border-[var(--fiori-border-subtle)] pb-2">
                    <div>
                      <h3 className="text-xs font-bold text-[var(--fiori-text-primary)]">
                        ۳. پیش‌نمایش خط زمان پیوسته چندروزه (Continuous Schedule Timeline)
                      </h3>
                      <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                        افق پیوسته {toPersianDigits(totalDays)} روزه از {toPersianDigits(formatToJalali(new Date(minStartMs).toISOString().slice(0, 10)))} تا {toPersianDigits(formatToJalali(new Date(maxEndMs).toISOString().slice(0, 10)))} — بدون وابستگی به روزهای هفته
                      </p>
                    </div>
                  </div>

                  {/* Continuous Date Axis */}
                  <div className="space-y-2">
                    <div className="grid grid-cols-12 gap-2 items-center text-[10px] font-mono text-[var(--fiori-text-muted)]">
                      <div className="col-span-4 sm:col-span-3 font-sans font-semibold text-[var(--fiori-text-secondary)]">
                        قطعه / تیراژ
                      </div>
                      <div className="col-span-8 sm:col-span-9 flex items-center justify-between px-1 border-b border-[var(--fiori-border-subtle)] pb-1">
                        {axisTicks.map((t, i) => (
                          <span key={i} className="tabular-nums">
                            {toPersianDigits(formatToJalali(t.dIso).slice(5))}
                          </span>
                        ))}
                      </div>
                    </div>

                    {filled.map(row => {
                      const part = partLookup.get(row.partId);
                      const sIso = row.plannedStartDate || planStartDate;
                      const eIso = row.plannedEndDate || planEndDate;
                      const startOffset = Math.max(0, Math.round((new Date(sIso).getTime() - minStartMs) / 86400000));
                      const durationDays = Math.max(1, Math.round((new Date(eIso).getTime() - new Date(sIso).getTime()) / 86400000) + 1);
                      const rightPct = (startOffset / totalDays) * 100;
                      const widthPct = Math.min(100 - rightPct, Math.max(8, (durationDays / totalDays) * 100));

                      return (
                        <div key={row.key} className="grid grid-cols-12 gap-2 items-center text-xs">
                          <div className="col-span-4 sm:col-span-3 truncate">
                            <span className="font-semibold text-[var(--fiori-text-primary)]">
                              {part?.name || 'قطعه'}
                            </span>
                            <span className="text-[10px] text-[var(--fiori-text-muted)] mr-1.5 font-mono tabular-nums">
                              ({formatNumber(row.plannedQty)})
                            </span>
                          </div>
                          <div className="col-span-8 sm:col-span-9 relative h-7 bg-[var(--fiori-bg-subtle)] rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)] overflow-hidden">
                            <div
                              className="absolute top-1 bottom-1 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)]/90 text-white px-2 flex items-center justify-between text-[10px] font-mono tabular-nums shadow-xs"
                              style={{ right: `${rightPct}%`, width: `${widthPct}%` }}
                              title={`${part?.name || ''}: ${formatToJalali(sIso)} تا ${formatToJalali(eIso)}`}
                            >
                              <span className="truncate">
                                {toPersianDigits(formatToJalali(sIso).slice(5))} ← {toPersianDigits(formatToJalali(eIso).slice(5))}
                              </span>
                              <span className="shrink-0 mr-1 opacity-90">
                                ({toPersianDigits(durationDays)} روز)
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* Sticky Action Footer Bar */}
            <div className="sticky bottom-3 z-20 bg-[var(--fiori-bg-surface)]/95 backdrop-blur border border-[var(--fiori-border-strong)] rounded-[var(--fiori-radius-md)] shadow-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-[var(--fiori-text-secondary)]">
                <strong className="text-[var(--fiori-text-primary)]">{horizonLabel(planHorizon)}</strong>
                {' · '}
                بازه {toPersianDigits(formatToJalali(planStartDate))} تا{' '}
                {toPersianDigits(formatToJalali(planEndDate))}
                {' · '}
                <strong className="text-[var(--fiori-brand)]">
                  {toPersianDigits(draftStats.validCount)} قلم ({formatNumber(draftStats.totalQty)} عدد)
                </strong>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={creatingPlan}
                  onClick={() => setActiveTab(returnTabAfterCreate)}
                  className="sap-btn-standard px-3.5 py-2 text-xs cursor-pointer"
                >
                  بازگشت بدون ثبت
                </button>
                <button
                  type="button"
                  disabled={creatingPlan || draftStats.validCount === 0}
                  onClick={handleCreateMpsPlan}
                  className="sap-btn-emphasized inline-flex items-center gap-1.5 px-5 py-2 text-xs cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {creatingPlan
                      ? 'در حال ثبت در پایگاه داده و همگام‌سازی...'
                      : autoIssueMo
                      ? 'ثبت نهایی برنامه MPS و صدور خودکار MO'
                      : 'ثبت نهایی برنامه MPS در پایگاه داده'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </FioriDynamicPage>
  );
};
