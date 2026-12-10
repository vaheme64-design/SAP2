import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RouteState, formatRouteLabel, useErpRouter } from './RouterContext';
import {
  ACTIVITY_DELTA_EVENT,
  ACTIVITY_RECORD_EVENT,
  ACTIVITY_RESTORE_FILTERS_EVENT,
  ACTIVITY_UPDATE_FILTERS_EVENT,
  ActivityBaselineMetrics,
  ActivityDeltaNotification,
  ActivityEntityType,
  ActivitySeverity,
  ActivityTrackEntry,
  RecordActivityInput,
  extractCopyableCode,
} from '../utils/activityTrackBridge';
import { Machine, Part, ProductionPlan, SapcoCoilReceipt } from '../types/inventory';
import { toPersianDigits } from '../utils/formatters';

const STORAGE_KEY = 'kpims_activity_track_v2';
const LEGACY_STORAGE_KEY = 'kpims_activity_track_v1';
const MAX_STORED_ENTRIES = 24;
export const MAX_VISIBLE_ACTIVITY_ITEMS = 7;

interface ActivityTrackContextValue {
  entries: ActivityTrackEntry[];
  visibleEntries: Array<{ entry: ActivityTrackEntry; absoluteIndex: number }>;
  followUpEntries: Array<{ entry: ActivityTrackEntry; absoluteIndex: number }>;
  activeIndex: number;
  activeEntry: ActivityTrackEntry | null;
  canGoBack: boolean;
  canGoForward: boolean;
  goBackActivity: () => void;
  goForwardActivity: () => void;
  jumpToActivity: (absoluteIndex: number) => void;
  toggleFollowUp: (entryId: string) => void;
  dismissDelta: (entryId: string) => void;
  recordActivity: (input: RecordActivityInput) => void;
  clearHistory: () => void;
}

const ActivityTrackContext = createContext<ActivityTrackContextValue | null>(null);

interface ActivityTrackProviderProps {
  parts?: Part[];
  machines?: Machine[];
  coils?: SapcoCoilReceipt[];
  plans?: ProductionPlan[];
  reorderAlertsCount?: number;
  children: React.ReactNode;
}

function getModuleShortLabel(route: RouteState): string {
  switch (route.tab) {
    case 'dashboard':
      return 'لانچ‌پد کارخانه';
    case 'production':
      if (route.productionModuleTab === 'SHOP_FLOOR_EXECUTION') return 'کنسول کارگاه';
      if (route.productionModuleTab === 'MANUFACTURING_ORDERS_LIST') return 'دستورات ساخت (MO)';
      if (route.productionModuleTab === 'MULTI_PART_SCHEDULER') return 'برنامه و مراحل (OP)';
      if (route.productionModuleTab === 'PRODUCTION_LOG_REPORT') return 'گزارش تولید کارگاه';
      if (route.productionModuleTab === 'KPI_OEE_REPORTS') return 'کارایی و OEE';
      return 'میز کار تولید (PP)';
    case 'wip':
      if (route.wipSubTab === 'ORDERS') return 'کارت دستورات MO';
      if (route.wipSubTab === 'BOTTLENECK') return 'گلوگاه‌های تولید';
      if (route.wipSubTab === 'TRACEABILITY') return 'رهگیری سری ساخت';
      return 'جریان ساخت (WIP)';
    case 'planning':
      if (route.planningSubTab === 'mrp') return 'نیازسنجی MRP';
      if (route.planningSubTab === 'orders') return 'سفارشات مشتری';
      if (route.planningSubTab === 'capacity_planning') return 'ظرفیت ماشین‌آلات';
      return 'برنامه‌ریزی تولید';
    case 'inventory':
      if (route.inventorySubTab === 'ALERTS') return 'هشدار کسری (ROP)';
      if (route.inventorySubTab === 'COILS') return 'رول‌ها و کلاف‌ها';
      if (route.inventorySubTab === 'CONTRACTS') return 'انبار امانی قرارداد';
      if (route.inventorySubTab === 'MOVEMENT') return 'اسناد انبار (MIGO)';
      return 'انبار و موجودی';
    case 'contracts':
      return route.contractsSubTab === 'CUSTOMER_ORDERS' ? 'سفارشات تحویل' : 'قراردادها و سهمیه';
    case 'machines':
      return route.machineSubTab === 'maintenance' ? 'نت و توقفات' : 'ماشین‌آلات و ایستگاه';
    case 'master_data':
      if (route.masterSubSection === 'ROUTINGS') return 'مسیر تولید';
      if (route.masterSubSection === 'BOM') return 'درخت محصول (BOM)';
      return 'اطلاعات پایه';
    case 'sapco':
      return 'مواد امانی ساپکو';
    case 'reports':
      return 'گزارش‌های مدیریتی';
    case 'settings':
      return 'تنظیمات سیستم';
    default:
      return 'سامانه کوثر';
  }
}

function getRouteSignature(r: RouteState): string {
  return [
    r.tab,
    r.productionViewMode,
    r.productionModuleTab,
    r.inventorySubTab,
    r.planningSubTab,
    r.machineSubTab,
    r.wipSubTab || '',
    r.contractsSubTab || '',
    r.masterSubSection || '',
    r.settingsSubTab || '',
    r.reportSubTab || '',
    r.moId || '',
    r.drawerTab || '',
    r.timelineMoId || '',
    r.docQuery || '',
    r.modal || '',
    r.modalOrderId || '',
    r.modalPartId || '',
  ].join('|');
}

function loadPersistedState(): { entries: ActivityTrackEntry[]; activeIndex: number } {
  if (typeof window === 'undefined') return { entries: [], activeIndex: 0 };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY) || window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return { entries: [], activeIndex: 0 };
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.entries)) return { entries: [], activeIndex: 0 };
    const cleanEntries = (parsed.entries as ActivityTrackEntry[])
      .filter(e => e && typeof e.id === 'string' && e.route && typeof e.keyIdentifier === 'string')
      .slice(0, MAX_STORED_ENTRIES);
    const idx =
      typeof parsed.activeIndex === 'number' &&
      parsed.activeIndex >= 0 &&
      parsed.activeIndex < cleanEntries.length
        ? parsed.activeIndex
        : 0;
    return { entries: cleanEntries, activeIndex: idx };
  } catch {
    return { entries: [], activeIndex: 0 };
  }
}

function persistState(entries: ActivityTrackEntry[], activeIndex: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        entries: entries.slice(0, MAX_STORED_ENTRIES),
        activeIndex,
      }),
    );
  } catch {
    // ignore quota errors
  }
}

function prunePreservingFollowUps(list: ActivityTrackEntry[]): ActivityTrackEntry[] {
  if (list.length <= MAX_STORED_ENTRIES) return list;
  const kept: ActivityTrackEntry[] = [];
  const followUps: ActivityTrackEntry[] = [];
  for (const item of list) {
    if (kept.length < MAX_STORED_ENTRIES) {
      kept.push(item);
    } else if (item.isFollowUp) {
      followUps.push(item);
    }
  }
  if (followUps.length === 0) return kept;
  // Swap out oldest non-follow-up items at the tail so pinned follow-ups are never lost
  const result = [...kept];
  for (const pinned of followUps) {
    let replaceIdx = -1;
    for (let i = result.length - 1; i >= 1; i--) {
      if (!result[i].isFollowUp) {
        replaceIdx = i;
        break;
      }
    }
    if (replaceIdx >= 0) {
      result.splice(replaceIdx, 1);
      result.push(pinned);
    }
  }
  return result;
}

function inferSemanticEntryFromRoute(
  route: RouteState,
  catalog: {
    parts: Part[];
    machines: Machine[];
    coils: SapcoCoilReceipt[];
    plans: ProductionPlan[];
    reorderAlertsCount: number;
  },
): Omit<ActivityTrackEntry, 'id' | 'timestamp'> {
  const moduleLabel = getModuleShortLabel(route);
  const query = (route.docQuery || '').trim();
  const qLower = query.toLowerCase();

  // 1. Explicit MO drawer or Timeline or MO search
  const moTarget =
    route.moId || route.timelineMoId || route.modalOrderId || (/^(MO|MP)-/i.test(query) ? query : null);
  if (moTarget) {
    const matchedPlan = catalog.plans.find(
      p => p.id === moTarget || (p as any).planNumber === moTarget || (p as any).moNumber === moTarget,
    );
    const matchedPart = matchedPlan
      ? catalog.parts.find(p => p.id === matchedPlan.partId)
      : route.modalPartId
      ? catalog.parts.find(p => p.id === route.modalPartId)
      : undefined;

    const actionContext = route.timelineMoId
      ? 'تایم‌لاین و توالی ساخت'
      : route.drawerTab === 'ACTIONS'
      ? 'اقدامات و کنترل دستور ساخت'
      : route.drawerTab === 'ROUTING'
      ? 'بررسی مسیر تولید و ایستگاه‌ها'
      : route.drawerTab === 'WIP_INSPECTION'
      ? 'بازرسی WIP مراحل ساخت'
      : route.tab === 'production' && route.productionModuleTab === 'SHOP_FLOOR_EXECUTION'
      ? 'کنسول کارگاه و ثبت تولید'
      : route.tab === 'wip'
      ? 'کارت عملیات و پیگیری تولید'
      : 'بررسی پرونده دستور ساخت';

    return {
      dedupeKey: `mo:${moTarget}:${route.tab}:${route.productionModuleTab || route.wipSubTab || ''}`,
      keyIdentifier: moTarget,
      subject: matchedPart?.name,
      actionContext,
      moduleLabel,
      entityType: 'mo',
      severity: 'normal',
      route,
      baselineMetrics: matchedPlan
        ? {
            status: (matchedPlan as any).status,
            completedQty: Number((matchedPlan as any).completedQuantity || (matchedPlan as any).producedQuantity || 0),
          }
        : undefined,
      copilotHint: {
        entityCode: moTarget,
        entityName: matchedPart?.name,
        suggestedPrompt: `وضعیت گلوگاه، پیشرفت و کسری مواد دستور ساخت ${moTarget}${matchedPart ? ` (${matchedPart.name})` : ''} را تحلیل کن`,
      },
    };
  }

  // 2. Query matching a specific Machine, Coil, or Part
  if (query) {
    const matchedMachine = catalog.machines.find(
      m => m.code.toLowerCase() === qLower || m.id.toLowerCase() === qLower || m.name.toLowerCase().includes(qLower),
    );
    if (matchedMachine) {
      const mStatus = String(matchedMachine.status || 'ACTIVE');
      const isDown = mStatus === 'DOWN' || mStatus === 'MAINTENANCE' || mStatus === 'BREAKDOWN';
      return {
        dedupeKey: `station:${matchedMachine.code}:${route.tab}`,
        keyIdentifier: `ایستگاه ${matchedMachine.code}`,
        subject: matchedMachine.name,
        actionContext: isDown ? 'بررسی توقف و نگهداری' : 'پایش ایستگاه و صف عملیات',
        moduleLabel,
        entityType: 'station',
        severity: isDown ? 'delay' : 'normal',
        severityLabel: isDown ? 'ایستگاه متوقف / نیاز به بررسی' : undefined,
        route,
        baselineMetrics: { machineStatus: mStatus },
        copilotHint: {
          entityCode: matchedMachine.code,
          entityName: matchedMachine.name,
          suggestedPrompt: `وضعیت توقفات، راندمان و گلوگاه ایستگاه ${matchedMachine.code} (${matchedMachine.name}) را تحلیل کن`,
        },
      };
    }

    const matchedCoil = catalog.coils.find(
      c => c.coilNumber?.toLowerCase() === qLower || c.heatNumber?.toLowerCase() === qLower,
    );
    if (matchedCoil) {
      const isHold = (matchedCoil.status as string) === 'QUARANTINE';
      return {
        dedupeKey: `coil:${matchedCoil.coilNumber || query}`,
        keyIdentifier: `کلاف ${matchedCoil.coilNumber || query}`,
        subject: matchedCoil.materialGrade || undefined,
        actionContext: isHold ? 'بررسی قرنطینه کیفی' : 'ردیابی و موجودی کلاف',
        moduleLabel,
        entityType: 'coil',
        severity: isHold ? 'delay' : 'normal',
        severityLabel: isHold ? 'در قرنطینه کیفی' : undefined,
        route,
        baselineMetrics: {
          status: String(matchedCoil.status || ''),
          stockQty: Number((matchedCoil as any).remainingWeightKg ?? (matchedCoil as any).weightKg ?? 0),
        },
        copilotHint: {
          entityCode: matchedCoil.coilNumber || query,
          entityName: matchedCoil.materialGrade,
          suggestedPrompt: `شجره‌نامه مصرف و وضعیت کلاف ${matchedCoil.coilNumber || query} را بررسی کن`,
        },
      };
    }

    const matchedPart = catalog.parts.find(
      p => p.code.toLowerCase() === qLower || p.id === route.modalPartId || p.name.toLowerCase() === qLower,
    );
    if (matchedPart) {
      return {
        dedupeKey: `part:${matchedPart.code}:${route.tab}:${route.inventorySubTab || route.masterSubSection || ''}`,
        keyIdentifier: matchedPart.code,
        subject: matchedPart.name,
        actionContext:
          route.tab === 'inventory'
            ? 'استعلام موجودی و کاردکس'
            : route.tab === 'master_data'
            ? 'اطلاعات مهندسی و مسیر'
            : 'رهگیری قطعه',
        moduleLabel,
        entityType: 'part',
        severity: 'normal',
        route,
        copilotHint: {
          entityCode: matchedPart.code,
          entityName: matchedPart.name,
          suggestedPrompt: `موجودی، کسری احتمالی و وضعیت تولید قطعه ${matchedPart.code} (${matchedPart.name}) را تحلیل کن`,
        },
      };
    }

    return {
      dedupeKey: `doc:${query}:${route.tab}`,
      keyIdentifier: query,
      actionContext:
        route.tab === 'contracts'
          ? 'بررسی پرونده قرارداد / سهمیه'
          : route.tab === 'inventory'
          ? 'رهگیری سند و موجودی انبار'
          : 'جستجو و رهگیری رکورد',
      moduleLabel,
      entityType: route.tab === 'contracts' ? 'contract' : 'module',
      severity: 'normal',
      route,
      copilotHint: {
        entityCode: query,
        suggestedPrompt: `جزئیات و گلوگاه مرتبط با شناسه ${query} را تحلیل کن`,
      },
    };
  }

  // 3. Semantic module states
  if (route.tab === 'inventory' && route.inventorySubTab === 'ALERTS') {
    const hasShortage = catalog.reorderAlertsCount > 0;
    return {
      dedupeKey: 'module:inventory:ALERTS',
      keyIdentifier: 'هشدارهای کسری انبار (ROP)',
      actionContext: hasShortage
        ? `بررسی ${toPersianDigits(catalog.reorderAlertsCount)} قلم زیر نقطه سفارش`
        : 'پایش اقلام بحرانی انبار',
      moduleLabel,
      entityType: 'quota',
      severity: hasShortage ? 'shortage' : 'normal',
      severityLabel: hasShortage ? 'کسری موجودی فعال' : undefined,
      route,
      baselineMetrics: { reorderAlertsCount: catalog.reorderAlertsCount },
      copilotHint: {
        entityCode: 'ROP-ALERTS',
        metricSummary: `${catalog.reorderAlertsCount} قلم زیر نقطه سفارش`,
        suggestedPrompt: 'اقلام دارای کسری زیر نقطه سفارش (ROP) را اولویت‌بندی کن و اقدام تأمین فوری پیشنهاد بده',
      },
    };
  }

  if (route.tab === 'planning' && route.planningSubTab === 'mrp') {
    return {
      dedupeKey: 'module:planning:mrp',
      keyIdentifier: 'نیازسنجی مواد (MRP)',
      actionContext: 'بررسی کسری ورق و تعهدات ساخت',
      moduleLabel,
      entityType: 'quota',
      severity: 'shortage',
      severityLabel: 'پایش کسری مواد',
      route,
      copilotHint: {
        entityCode: 'MRP',
        suggestedPrompt: 'گلوگاه‌ها و کسری‌های قطعی مواد اولیه در محاسبه MRP فعلی را تحلیل کن',
      },
    };
  }

  if (route.tab === 'wip' && route.wipSubTab === 'BOTTLENECK') {
    return {
      dedupeKey: 'module:wip:BOTTLENECK',
      keyIdentifier: 'تحلیل گلوگاه‌های خط تولید',
      actionContext: 'شناسایی صف‌های متراکم و تأخیر WIP',
      moduleLabel,
      entityType: 'station',
      severity: 'delay',
      severityLabel: 'پایش تأخیر و گلوگاه',
      route,
      copilotHint: {
        entityCode: 'WIP-BOTTLENECK',
        suggestedPrompt: 'گلوگاه اصلی خطوط تولید در WIP چیست و چه ایستگاهی بیشترین صف انباشته را دارد؟',
      },
    };
  }

  const routeLabel = formatRouteLabel(route);
  const sig = getRouteSignature(route);
  let entityType: ActivityEntityType = 'module';
  let severity: ActivitySeverity = 'normal';
  let actionContext = 'مشاهده و پیگیری';

  if (route.tab === 'production') {
    entityType = 'mo';
    if (route.productionModuleTab === 'SHOP_FLOOR_EXECUTION') {
      actionContext = 'کنترل ایستگاه‌ها و ثبت تولید';
    } else if (route.productionModuleTab === 'MULTI_PART_SCHEDULER') {
      actionContext = 'زمان‌بندی و مراحل تولید (OP)';
    } else if (route.productionModuleTab === 'PRODUCTION_LOG_REPORT') {
      actionContext = 'کارکرد و اثربخشی روزانه';
    }
  } else if (route.tab === 'contracts') {
    entityType = 'contract';
    actionContext = 'مدیریت سهمیه‌ها و قراردادها';
  } else if (route.tab === 'machines' && route.machineSubTab === 'maintenance') {
    entityType = 'station';
    severity = 'delay';
    actionContext = 'پایش خرابی‌ها و نگهداری (PM)';
  }

  return {
    dedupeKey: `route:${sig}`,
    keyIdentifier: routeLabel,
    actionContext,
    moduleLabel,
    entityType,
    severity,
    severityLabel: severity === 'delay' ? 'پایش توقف و نت' : undefined,
    route,
    copilotHint: {
      entityCode: route.tab,
      entityName: routeLabel,
      suggestedPrompt: `وضعیت فعلی بخش «${routeLabel}» و گلوگاه‌های مهم آن را خلاصه و تحلیل کن`,
    },
  };
}

export const ActivityTrackProvider: React.FC<ActivityTrackProviderProps> = ({
  parts = [],
  machines = [],
  coils = [],
  plans = [],
  reorderAlertsCount = 0,
  children,
}) => {
  const router = useErpRouter();
  const initialState = useMemo(() => loadPersistedState(), []);
  const [entries, setEntries] = useState<ActivityTrackEntry[]>(initialState.entries);
  const [activeIndex, setActiveIndex] = useState<number>(initialState.activeIndex);

  const entriesRef = useRef<ActivityTrackEntry[]>(entries);
  const activeIndexRef = useRef<number>(activeIndex);
  const routeRef = useRef<RouteState>(router.route);
  const isRestoringRef = useRef<boolean>(false);
  const lastAutoRouteSigRef = useRef<string>('');
  const lastExplicitRecordAtRef = useRef<number>(0);

  entriesRef.current = entries;
  activeIndexRef.current = activeIndex;
  routeRef.current = router.route;

  useEffect(() => {
    persistState(entries, activeIndex);
  }, [entries, activeIndex]);

  // Passive real-time delta detection against live ERP catalog changes (coils, machines, reorder alerts)
  useEffect(() => {
    if (entriesRef.current.length === 0) return;
    setEntries(prev => {
      let changed = false;
      const next = prev.map((entry, idx) => {
        // Don't flag deltas on the currently open item unless explicit
        if (idx === activeIndexRef.current) return entry;
        const base: ActivityBaselineMetrics | undefined = entry.baselineMetrics;
        if (!base) return entry;

        const code = extractCopyableCode(entry).toLowerCase();

        // 1. Machine status changed (e.g. went DOWN / MAINTENANCE or back ACTIVE)
        if (entry.entityType === 'station' && base.machineStatus) {
          const m = machines.find(x => x.code.toLowerCase() === code || x.id.toLowerCase() === code);
          if (m && String(m.status || 'ACTIVE') !== base.machineStatus) {
            const nextStatus = String(m.status || 'ACTIVE');
            const isDown = nextStatus === 'DOWN' || nextStatus === 'MAINTENANCE' || nextStatus === 'BREAKDOWN';
            const deltaText = isDown ? 'توقف / خرابی ایستگاه ثبت شد' : 'ایستگاه به حالت فعال برگشت';
            if (entry.deltaSummary !== deltaText) {
              changed = true;
              const nextTone: ActivityTrackEntry['deltaTone'] = isDown ? 'warning' : 'positive';
              return {
                ...entry,
                deltaSummary: deltaText,
                deltaTone: nextTone,
                deltaUpdatedAt: Date.now(),
                severity: isDown ? 'delay' : entry.severity,
              };
            }
          }
        }

        // 2. Coil weight/status changed
        if (entry.entityType === 'coil' && typeof base.stockQty === 'number') {
          const c = coils.find(x => x.coilNumber?.toLowerCase() === code);
          if (c) {
            const liveKg = Number((c as any).remainingWeightKg ?? (c as any).weightKg ?? base.stockQty);
            const diff = Math.round(liveKg - base.stockQty);
            if (Math.abs(diff) >= 1) {
              const deltaText =
                diff < 0
                  ? `موجودی ${toPersianDigits(Math.abs(diff))} کیلوگرم کم شد`
                  : `موجودی ${toPersianDigits(diff)} کیلوگرم افزایش یافت`;
              if (entry.deltaSummary !== deltaText) {
                changed = true;
                const nextTone: ActivityTrackEntry['deltaTone'] = diff < 0 ? 'negative' : 'positive';
                return {
                  ...entry,
                  deltaSummary: deltaText,
                  deltaTone: nextTone,
                  deltaUpdatedAt: Date.now(),
                };
              }
            }
          }
        }

        // 3. Reorder alerts count changed
        if (entry.dedupeKey === 'module:inventory:ALERTS' && typeof base.reorderAlertsCount === 'number') {
          const diff = reorderAlertsCount - base.reorderAlertsCount;
          if (diff !== 0) {
            const deltaText =
              diff > 0
                ? `${toPersianDigits(diff)} کسری جدید اضافه شد`
                : `${toPersianDigits(Math.abs(diff))} کسری برطرف شد`;
            if (entry.deltaSummary !== deltaText) {
              changed = true;
              const nextTone: ActivityTrackEntry['deltaTone'] = diff > 0 ? 'negative' : 'positive';
              return {
                ...entry,
                deltaSummary: deltaText,
                deltaTone: nextTone,
                deltaUpdatedAt: Date.now(),
              };
            }
          }
        }

        return entry;
      });
      return changed ? next : prev;
    });
  }, [machines, coils, reorderAlertsCount]);

  const pushOrUpdateEntry = useCallback(
    (raw: Omit<ActivityTrackEntry, 'id' | 'timestamp'>, replaceCurrent = false) => {
      setEntries(prev => {
        const curIdx = activeIndexRef.current;
        const now = Date.now();
        const existingMatch = prev.find(item => item.dedupeKey === raw.dedupeKey);

        const newEntry: ActivityTrackEntry = {
          ...raw,
          id: existingMatch?.id || `ACT-${now}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: now,
          isFollowUp: existingMatch?.isFollowUp ?? false,
          // Revisiting clears stale delta badge since user now sees the latest state
          deltaSummary: undefined,
          deltaTone: undefined,
          deltaUpdatedAt: undefined,
        };

        const currentActive = prev[curIdx];
        if (currentActive && (replaceCurrent || currentActive.dedupeKey === newEntry.dedupeKey)) {
          const merged: ActivityTrackEntry = {
            ...currentActive,
            ...newEntry,
            id: currentActive.id,
            isFollowUp: currentActive.isFollowUp ?? newEntry.isFollowUp,
            filtersSnapshot: newEntry.filtersSnapshot ?? currentActive.filtersSnapshot,
            filterScope: newEntry.filterScope ?? currentActive.filterScope,
            baselineMetrics: newEntry.baselineMetrics ?? currentActive.baselineMetrics,
            severity:
              newEntry.severity !== 'normal'
                ? newEntry.severity
                : currentActive.severity !== 'normal' && newEntry.dedupeKey === currentActive.dedupeKey
                ? currentActive.severity
                : newEntry.severity,
            severityLabel:
              newEntry.severityLabel ?? (newEntry.severity === 'normal' ? undefined : currentActive.severityLabel),
          };
          const updated = [...prev];
          updated[curIdx] = merged;
          return updated;
        }

        // Preserve pinned follow-ups even if they were in the forward branch
        const forwardFollowUps = curIdx > 0 ? prev.slice(0, curIdx).filter(e => e.isFollowUp) : [];
        const baseList = curIdx > 0 ? prev.slice(curIdx) : prev;
        const mergedBase = [...baseList, ...forwardFollowUps];

        const filtered = mergedBase.filter(item => item.dedupeKey !== newEntry.dedupeKey);
        const next = prunePreservingFollowUps([newEntry, ...filtered]);
        setActiveIndex(0);
        return next;
      });
    },
    [],
  );

  const recordActivity = useCallback(
    (input: RecordActivityInput) => {
      lastExplicitRecordAtRef.current = Date.now();
      const currentRoute: RouteState = input.routeOverride
        ? { ...routeRef.current, ...input.routeOverride }
        : routeRef.current;
      const dedupeKey =
        input.dedupeKey || `${input.entityType || 'module'}:${input.keyIdentifier}:${input.actionContext}`;

      pushOrUpdateEntry(
        {
          dedupeKey,
          keyIdentifier: input.keyIdentifier,
          subject: input.subject,
          actionContext: input.actionContext,
          moduleLabel: input.moduleLabel || getModuleShortLabel(currentRoute),
          entityType: input.entityType || 'module',
          severity: input.severity || 'normal',
          severityLabel: input.severityLabel,
          route: currentRoute,
          filterScope: input.filterScope,
          filtersSnapshot: input.filtersSnapshot,
          baselineMetrics: input.baselineMetrics,
          copilotHint: input.copilotHint || {
            entityCode: input.keyIdentifier,
            entityName: input.subject,
            metricSummary: input.severityLabel,
            suggestedPrompt: `موضوع «${input.keyIdentifier}${input.subject ? ` (${input.subject})` : ''} — ${input.actionContext}» را تحلیل کن و اقدام پیشنهادی برای رفع گلوگاه بده`,
          },
        },
        Boolean(input.replaceCurrent),
      );
    },
    [pushOrUpdateEntry],
  );

  // Automatic route tracking
  useEffect(() => {
    const sig = getRouteSignature(router.route);
    if (isRestoringRef.current) {
      lastAutoRouteSigRef.current = sig;
      return;
    }
    if (sig === lastAutoRouteSigRef.current) return;
    lastAutoRouteSigRef.current = sig;

    if (Date.now() - lastExplicitRecordAtRef.current < 250) {
      return;
    }

    const inferred = inferSemanticEntryFromRoute(router.route, {
      parts,
      machines,
      coils,
      plans,
      reorderAlertsCount,
    });

    const existingTop = entriesRef.current[activeIndexRef.current];
    if (existingTop && getRouteSignature(existingTop.route) === sig) {
      return;
    }

    pushOrUpdateEntry(inferred, false);
  }, [router.route, parts, machines, coils, plans, reorderAlertsCount, pushOrUpdateEntry]);

  // Listen to imperative bridge events (record, filter sync, live delta notifications)
  useEffect(() => {
    const onRecord = (ev: Event) => {
      const detail = (ev as CustomEvent<RecordActivityInput>).detail;
      if (!detail || !detail.keyIdentifier) return;
      recordActivity(detail);
    };

    const onUpdateFilters = (ev: Event) => {
      const detail = (ev as CustomEvent<{ filterScope: string; filtersSnapshot: Record<string, any> }>).detail;
      if (!detail || !detail.filterScope) return;
      if (isRestoringRef.current) return;
      setEntries(prev => {
        const curIdx = activeIndexRef.current;
        const cur = prev[curIdx];
        if (!cur) return prev;
        const updated = [...prev];
        updated[curIdx] = {
          ...cur,
          filterScope: detail.filterScope,
          filtersSnapshot: detail.filtersSnapshot,
        };
        return updated;
      });
    };

    const onDelta = (ev: Event) => {
      const detail = (ev as CustomEvent<ActivityDeltaNotification>).detail;
      if (!detail || !detail.entityNeedle || !detail.deltaSummary) return;
      const needle = detail.entityNeedle.trim().toLowerCase();
      if (!needle) return;
      setEntries(prev => {
        let matched = false;
        const next = prev.map(entry => {
          const hay = `${entry.keyIdentifier} ${entry.subject || ''} ${entry.dedupeKey} ${entry.copilotHint?.entityCode || ''}`.toLowerCase();
          if (!hay.includes(needle)) return entry;
          matched = true;
          return {
            ...entry,
            deltaSummary: detail.deltaSummary,
            deltaTone: detail.tone || 'info',
            deltaUpdatedAt: Date.now(),
            severity: detail.severity || entry.severity,
          };
        });
        return matched ? next : prev;
      });
    };

    window.addEventListener(ACTIVITY_RECORD_EVENT, onRecord);
    window.addEventListener(ACTIVITY_UPDATE_FILTERS_EVENT, onUpdateFilters);
    window.addEventListener(ACTIVITY_DELTA_EVENT, onDelta);
    return () => {
      window.removeEventListener(ACTIVITY_RECORD_EVENT, onRecord);
      window.removeEventListener(ACTIVITY_UPDATE_FILTERS_EVENT, onUpdateFilters);
      window.removeEventListener(ACTIVITY_DELTA_EVENT, onDelta);
    };
  }, [recordActivity]);

  const jumpToActivity = useCallback(
    (absoluteIndex: number) => {
      const list = entriesRef.current;
      if (absoluteIndex < 0 || absoluteIndex >= list.length) return;
      const target = list[absoluteIndex];
      if (!target) return;

      isRestoringRef.current = true;
      setActiveIndex(absoluteIndex);
      lastAutoRouteSigRef.current = getRouteSignature(target.route);

      // Clear delta indicator once user explicitly revisits that item
      if (target.deltaSummary) {
        setEntries(prev =>
          prev.map((item, idx) =>
            idx === absoluteIndex
              ? { ...item, deltaSummary: undefined, deltaTone: undefined, deltaUpdatedAt: undefined }
              : item,
          ),
        );
      }

      router.navigate(target.route, { replace: false });

      const dispatchRestore = () => {
        if (target.filterScope && target.filtersSnapshot) {
          window.dispatchEvent(
            new CustomEvent(ACTIVITY_RESTORE_FILTERS_EVENT, {
              detail: {
                filterScope: target.filterScope,
                filtersSnapshot: target.filtersSnapshot,
                entry: target,
              },
            }),
          );
        }
      };

      window.requestAnimationFrame(dispatchRestore);
      window.setTimeout(() => {
        dispatchRestore();
        isRestoringRef.current = false;
      }, 220);
    },
    [router],
  );

  const toggleFollowUp = useCallback((entryId: string) => {
    setEntries(prev =>
      prev.map(item => (item.id === entryId ? { ...item, isFollowUp: !item.isFollowUp } : item)),
    );
  }, []);

  const dismissDelta = useCallback((entryId: string) => {
    setEntries(prev =>
      prev.map(item =>
        item.id === entryId
          ? { ...item, deltaSummary: undefined, deltaTone: undefined, deltaUpdatedAt: undefined }
          : item,
      ),
    );
  }, []);

  const canGoBack = activeIndex < entries.length - 1;
  const canGoForward = activeIndex > 0;

  const goBackActivity = useCallback(() => {
    const nextIdx = activeIndexRef.current + 1;
    if (nextIdx < entriesRef.current.length) {
      jumpToActivity(nextIdx);
    }
  }, [jumpToActivity]);

  const goForwardActivity = useCallback(() => {
    const nextIdx = activeIndexRef.current - 1;
    if (nextIdx >= 0) {
      jumpToActivity(nextIdx);
    }
  }, [jumpToActivity]);

  // Global Keyboard Shortcuts: Alt + [ (Back) and Alt + ] (Forward)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const isBackKey = e.code === 'BracketLeft' || e.key === '[' || e.key === 'ج';
      const isForwardKey = e.code === 'BracketRight' || e.key === ']' || e.key === 'چ';

      if (isBackKey) {
        e.preventDefault();
        goBackActivity();
      } else if (isForwardKey) {
        e.preventDefault();
        goForwardActivity();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [goBackActivity, goForwardActivity]);

  const clearHistory = useCallback(() => {
    const current = entriesRef.current[activeIndexRef.current];
    const keptFollowUps = entriesRef.current.filter(
      e => e.isFollowUp && (!current || e.id !== current.id),
    );
    if (current) {
      setEntries([current, ...keptFollowUps]);
      setActiveIndex(0);
    } else {
      setEntries(keptFollowUps);
      setActiveIndex(0);
    }
  }, []);

  const visibleEntries = useMemo(() => {
    if (entries.length <= MAX_VISIBLE_ACTIVITY_ITEMS) {
      return entries.map((entry, idx) => ({ entry, absoluteIndex: idx }));
    }
    const maxStart = Math.max(0, entries.length - MAX_VISIBLE_ACTIVITY_ITEMS);
    const start = Math.min(maxStart, Math.max(0, activeIndex - 1));
    return entries.slice(start, start + MAX_VISIBLE_ACTIVITY_ITEMS).map((entry, offset) => ({
      entry,
      absoluteIndex: start + offset,
    }));
  }, [entries, activeIndex]);

  const followUpEntries = useMemo(
    () =>
      entries
        .map((entry, absoluteIndex) => ({ entry, absoluteIndex }))
        .filter(item => Boolean(item.entry.isFollowUp)),
    [entries],
  );

  const activeEntry = entries[activeIndex] || entries[0] || null;

  const value = useMemo<ActivityTrackContextValue>(
    () => ({
      entries,
      visibleEntries,
      followUpEntries,
      activeIndex,
      activeEntry,
      canGoBack,
      canGoForward,
      goBackActivity,
      goForwardActivity,
      jumpToActivity,
      toggleFollowUp,
      dismissDelta,
      recordActivity,
      clearHistory,
    }),
    [
      entries,
      visibleEntries,
      followUpEntries,
      activeIndex,
      activeEntry,
      canGoBack,
      canGoForward,
      goBackActivity,
      goForwardActivity,
      jumpToActivity,
      toggleFollowUp,
      dismissDelta,
      recordActivity,
      clearHistory,
    ],
  );

  return (
    <ActivityTrackContext.Provider value={value}>
      {children}
    </ActivityTrackContext.Provider>
  );
};

export function useActivityTrack(): ActivityTrackContextValue {
  const ctx = useContext(ActivityTrackContext);
  if (!ctx) {
    throw new Error('useActivityTrack must be used within an ActivityTrackProvider');
  }
  return ctx;
}
