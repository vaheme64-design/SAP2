import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowUpLeft,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  History,
  MessageSquare,
  PanelLeftOpen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useActivityTrack } from '../../../context/ActivityTrackContext';
import { RouteNavigateParams, RouteState, useErpRouter } from '../../../context/RouterContext';
import {
  ActivityEntityType,
  extractCopyableCode,
  formatActivityHeadline,
  openGlobalQuickSwitcher,
} from '../../../utils/activityTrackBridge';
import {
  AI_ARCHIVE_UPDATED_EVENT,
  loadSavedAiAnalyses,
  saveAiAnalysisItem,
} from '../../../utils/aiAnalysisArchiveStore';
import { AiActionPayload } from '../../../types/ai';
import { toPersianDigits } from '../../../utils/formatters';

interface FioriLeftActivityTrackProps {
  pinned: boolean;
  closed?: boolean;
  onTogglePin: () => void;
  onClosePanel?: () => void;
  onReopenPanel?: () => void;
}

type WorkbenchTab = 'actions' | 'basket';
type ActionOwnerFilter = 'mine' | 'waiting';

interface PlannerActionItem {
  id: string;
  owner: 'mine' | 'waiting';
  severity: 'critical' | 'warning' | 'waiting';
  category: string;
  title: string;
  statusLabel: string;
  description: string;
  impactLabel: string;
  impactText: string;
  meta: string[];
  primaryCtaLabel: string;
  recordKey: string;
  recordSubject: string;
  entityType: ActivityEntityType;
  navTarget: RouteNavigateParams;
}

interface BasketPageItem {
  id: string;
  code: string;
  title: string;
  subtitle: string;
  entityType: ActivityEntityType;
  routeSnapshot: RouteNavigateParams;
  filtersSnapshot?: Record<string, any>;
  note: string;
  addedAt: number;
}

interface PersonalShortcutItem {
  id: string;
  label: string;
  routeSnapshot: RouteNavigateParams;
  filtersSnapshot?: Record<string, any>;
}

const PANEL_TAB_STORAGE_KEY = 'kpims_planner_panel_tab_v2';
const BASKET_STORAGE_KEY = 'kpims_planner_workbench_basket_v2';
const DISMISSED_ACTIONS_KEY = 'kpims_dismissed_planner_actions_v1';
const PERSONAL_SHORTCUTS_KEY = 'kpims_personal_shortcuts_v1';

const DEFAULT_PERSONAL_SHORTCUTS: PersonalShortcutItem[] = [
  {
    id: 'sc-shopfloor',
    label: 'اجرای کارگاه',
    routeSnapshot: {
      tab: 'production',
      productionViewMode: 'ERP_WORKBENCH',
      productionModuleTab: 'SHOP_FLOOR_EXECUTION',
    },
  },
  {
    id: 'sc-orders',
    label: 'دستورات ساخت (MO)',
    routeSnapshot: {
      tab: 'production',
      productionViewMode: 'ERP_WORKBENCH',
      productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
    },
  },
  {
    id: 'sc-mrp',
    label: 'نیازسنجی MRP',
    routeSnapshot: {
      tab: 'planning',
      planningSubTab: 'mrp',
    },
  },
];

function extractRouteSnapshot(route: RouteState): RouteNavigateParams {
  return {
    tab: route.tab,
    productionViewMode: route.productionViewMode,
    productionModuleTab: route.productionModuleTab,
    inventorySubTab: route.inventorySubTab,
    planningSubTab: route.planningSubTab,
    machineSubTab: route.machineSubTab,
    wipSubTab: route.wipSubTab,
    contractsSubTab: route.contractsSubTab,
    masterSubSection: route.masterSubSection,
    settingsSubTab: route.settingsSubTab,
    reportSubTab: route.reportSubTab,
    moId: route.moId,
    drawerTab: route.drawerTab,
    timelineMoId: route.timelineMoId,
    docQuery: route.docQuery,
  };
}

function loadSavedPanelTab(): WorkbenchTab {
  try {
    const val = window.localStorage.getItem(PANEL_TAB_STORAGE_KEY);
    return val === 'basket' ? 'basket' : 'actions';
  } catch {
    return 'actions';
  }
}

function loadBasketItems(): BasketPageItem[] {
  try {
    const raw = window.localStorage.getItem(BASKET_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x: any) => x && typeof x.id === 'string' && x.routeSnapshot)
      .map((x: any) => ({
        id: String(x.id),
        code: String(x.code || 'PAGE'),
        title: String(x.title || 'صفحه ذخیره‌شده'),
        subtitle: String(x.subtitle || ''),
        entityType: (x.entityType || 'module') as ActivityEntityType,
        routeSnapshot: x.routeSnapshot as RouteNavigateParams,
        filtersSnapshot:
          x.filtersSnapshot && typeof x.filtersSnapshot === 'object' ? x.filtersSnapshot : undefined,
        note: typeof x.note === 'string' ? x.note : '',
        addedAt: typeof x.addedAt === 'number' ? x.addedAt : Date.now(),
      }));
  } catch {
    return [];
  }
}

function saveBasketItems(items: BasketPageItem[]): void {
  try {
    window.localStorage.setItem(BASKET_STORAGE_KEY, JSON.stringify(items.slice(0, 30)));
  } catch {
    // non-fatal
  }
}

function loadDismissedActionKeys(): string[] {
  try {
    const raw = window.localStorage.getItem(DISMISSED_ACTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function saveDismissedActionKeys(keys: string[]): void {
  try {
    window.localStorage.setItem(DISMISSED_ACTIONS_KEY, JSON.stringify(keys.slice(-100)));
  } catch {
    // non-fatal
  }
}

function loadPersonalShortcuts(): PersonalShortcutItem[] {
  try {
    const raw = window.localStorage.getItem(PERSONAL_SHORTCUTS_KEY);
    if (!raw) return DEFAULT_PERSONAL_SHORTCUTS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_PERSONAL_SHORTCUTS;
    return parsed
      .filter((x: any) => x && typeof x.id === 'string' && typeof x.label === 'string' && x.routeSnapshot)
      .slice(0, 12);
  } catch {
    return DEFAULT_PERSONAL_SHORTCUTS;
  }
}

function savePersonalShortcuts(items: PersonalShortcutItem[]): void {
  try {
    window.localStorage.setItem(PERSONAL_SHORTCUTS_KEY, JSON.stringify(items.slice(0, 12)));
  } catch {
    // non-fatal
  }
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return toPersianDigits(`${hh}:${mm}`);
}

function formatRelativeClock(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'هم‌اکنون';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${toPersianDigits(diffMin)} دقیقه پیش`;
  return formatClock(ts);
}

function getActionDedupKey(item: PlannerActionItem): string {
  return `${item.entityType}:${String(item.recordKey || item.id).trim().toUpperCase()}`;
}

export const FioriLeftActivityTrack: React.FC<FioriLeftActivityTrackProps> = ({
  pinned,
  closed = false,
  onTogglePin,
  onClosePanel,
  onReopenPanel,
}) => {
  const router = useErpRouter();
  const {
    visibleEntries,
    activeIndex,
    activeEntry,
    canGoBack,
    canGoForward,
    goBackActivity,
    goForwardActivity,
    jumpToActivity,
  } = useActivityTrack();

  const [hovered, setHovered] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkbenchTab>(() => loadSavedPanelTab());
  const [ownerFilter, setOwnerFilter] = useState<ActionOwnerFilter>('mine');

  // Tab 1: Live Planner Actions Queue + persistently dismissed keys
  const [actionsLoading, setActionsLoading] = useState(false);
  const [rawActionsList, setRawActionsList] = useState<PlannerActionItem[]>([]);
  const [dismissedKeys, setDismissedKeys] = useState<string[]>(() => loadDismissedActionKeys());

  // Tab 2: Basket Items (exact page snapshots + per-item notes)
  const [basketItems, setBasketItems] = useState<BasketPageItem[]>(() => loadBasketItems());
  const [editingNoteItemId, setEditingNoteItemId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  // Bottom Personal Section: Custom Shortcuts & AI Archive Count
  const [shortcuts, setShortcuts] = useState<PersonalShortcutItem[]>(() => loadPersonalShortcuts());
  const [savedAiCount, setSavedAiCount] = useState<number>(() => loadSavedAiAnalyses().length);

  // Inline Grounded AI Assistant Footer
  const [assistantQuestion, setAssistantQuestion] = useState('');
  const [assistantLoading, setAssistantLoading] = useState(false);
  const [assistantReply, setAssistantReply] = useState<{
    question: string;
    payload: AiActionPayload;
    savedArchiveId?: string;
  } | null>(null);

  // Toast feedback
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const leaveTimerRef = useRef<number | null>(null);
  const [, setTick] = useState(0);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(PANEL_TAB_STORAGE_KEY, activeTab);
    } catch {
      // non-fatal
    }
  }, [activeTab]);

  useEffect(() => {
    saveBasketItems(basketItems);
  }, [basketItems]);

  useEffect(() => {
    saveDismissedActionKeys(dismissedKeys);
  }, [dismissedKeys]);

  useEffect(() => {
    savePersonalShortcuts(shortcuts);
  }, [shortcuts]);

  useEffect(() => {
    const syncArchiveCount = () => setSavedAiCount(loadSavedAiAnalyses().length);
    window.addEventListener(AI_ARCHIVE_UPDATED_EVENT, syncArchiveCount);
    window.addEventListener('storage', syncArchiveCount);
    return () => {
      window.removeEventListener(AI_ARCHIVE_UPDATED_EVENT, syncArchiveCount);
      window.removeEventListener('storage', syncArchiveCount);
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setTick(t => t + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (assistantReply) setAssistantReply(null);
        else if (mobileOpen) setMobileOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileOpen, assistantReply]);

  const isExpanded =
    !closed && (pinned || hovered || Boolean(assistantReply) || Boolean(editingNoteItemId));

  // Fetch Live Planner Actions Queue (PostgreSQL)
  const fetchWorkbenchActions = useCallback(async () => {
    setActionsLoading(true);
    try {
      const res = await fetch('/api/activity/planner-workbench');
      const json = await res.json();
      if (res.ok && json.success && json.data) {
        setRawActionsList(Array.isArray(json.data.actions) ? json.data.actions : []);
      }
    } catch {
      // non-fatal
    } finally {
      setActionsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchWorkbenchActions();
  }, [fetchWorkbenchActions, router.route.tab, router.route.moId]);

  useEffect(() => {
    const onDataSynced = () => {
      void fetchWorkbenchActions();
    };
    window.addEventListener('kpims-master-data-updated', onDataSynced);
    window.addEventListener('kpims-wip-updated', onDataSynced);
    return () => {
      window.removeEventListener('kpims-master-data-updated', onDataSynced);
      window.removeEventListener('kpims-wip-updated', onDataSynced);
    };
  }, [fetchWorkbenchActions]);

  // Strictly deduplicate actions (each blocked/bottleneck record shows ONCE) and exclude resolved/dismissed ones
  const { activeActions, dismissedInQueueCount } = useMemo(() => {
    const dismissedSet = new Set(dismissedKeys);
    const seen = new Set<string>();
    const active: PlannerActionItem[] = [];
    let dismissedCount = 0;

    for (const item of rawActionsList) {
      const key = getActionDedupKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      if (dismissedSet.has(key)) {
        dismissedCount++;
        continue;
      }
      active.push(item);
    }

    return { activeActions: active, dismissedInQueueCount: dismissedCount };
  }, [rawActionsList, dismissedKeys]);

  const mineActions = useMemo(
    () => activeActions.filter(a => a.owner === 'mine'),
    [activeActions],
  );
  const waitingActions = useMemo(
    () => activeActions.filter(a => a.owner === 'waiting'),
    [activeActions],
  );
  const displayedActions = ownerFilter === 'mine' ? mineActions : waitingActions;
  const criticalBadgeCount = mineActions.length;

  const handleMouseEnter = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setHovered(true);
  };

  const handleMouseLeave = () => {
    if (pinned || assistantReply || editingNoteItemId) return;
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
    }
    leaveTimerRef.current = window.setTimeout(() => {
      setHovered(false);
      leaveTimerRef.current = null;
    }, 200);
  };

  const navigateWithFilters = useCallback(
    (
      target: RouteNavigateParams,
      filtersSnapshot?: Record<string, any>,
      isMobileDrawer = false,
    ) => {
      router.navigate({
        moId: null,
        timelineMoId: null,
        modal: null,
        docQuery: null,
        ...target,
      });
      if (filtersSnapshot && Object.keys(filtersSnapshot).length > 0) {
        window.setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent('kpims:restore-activity-filters', {
              detail: { filters: filtersSnapshot },
            }),
          );
        }, 80);
      }
      if (isMobileDrawer) setMobileOpen(false);
    },
    [router],
  );

  // Dismiss/Resolve an action item so it won't reappear until restored
  const handleDismissAction = useCallback(
    (item: PlannerActionItem, silent = false) => {
      const key = getActionDedupKey(item);
      setDismissedKeys(prev => (prev.includes(key) ? prev : [...prev, key]));
      if (!silent) {
        showToast(`مورد «${item.recordKey}» تعیین تکلیف و از صف حذف شد.`);
      }
    },
    [showToast],
  );

  // Move an action item into Tab 2 (سبد کار) and mark it resolved in Tab 1
  const handleSendActionToBasket = useCallback(
    (item: PlannerActionItem) => {
      const newId = `bsk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setBasketItems(prev => {
        const alreadyExists = prev.some(
          x => x.code.toLowerCase() === item.recordKey.toLowerCase(),
        );
        if (alreadyExists) return prev;
        return [
          {
            id: newId,
            code: item.recordKey,
            title: item.title,
            subtitle: [item.recordSubject, item.category].filter(Boolean).join(' · '),
            entityType: item.entityType,
            routeSnapshot: item.navTarget,
            note: item.impactText || '',
            addedAt: Date.now(),
          },
          ...prev,
        ].slice(0, 30);
      });
      handleDismissAction(item, true);
      showToast(`«${item.recordKey}» به سبد کار منتقل شد.`);
    },
    [handleDismissAction, showToast],
  );

  // Add the EXACT current open page/tab (as-is, with filters & route) into Tab 2 (سبد کار)
  const handleAddCurrentPageToBasket = useCallback(() => {
    const snapshot = extractRouteSnapshot(router.route);
    const label = router.currentRouteLabel || 'صفحه فعلی';
    const recordCode =
      router.route.moId ||
      router.route.docQuery ||
      (activeEntry && activeEntry.entityType !== 'module'
        ? extractCopyableCode(activeEntry)
        : snapshot.tab?.toUpperCase() || 'PAGE');

    const subtitleParts = [
      activeEntry?.subject && activeEntry.subject !== label ? activeEntry.subject : null,
      router.route.docQuery ? `فیلتر: ${router.route.docQuery}` : null,
    ].filter(Boolean);

    const newItem: BasketPageItem = {
      id: `bsk-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      code: String(recordCode),
      title: label,
      subtitle: subtitleParts.join(' · ') || 'صفحه ذخیره‌شده دقیق با وضعیت فعلی',
      entityType: activeEntry?.entityType || 'module',
      routeSnapshot: snapshot,
      filtersSnapshot: activeEntry?.filtersSnapshot,
      note: '',
      addedAt: Date.now(),
    };

    setBasketItems(prev => [newItem, ...prev].slice(0, 30));
    setEditingNoteItemId(newItem.id);
    setNoteDraft('');
    showToast('صفحه فعلی به سبد کار اضافه شد — می‌توانید یادداشت بنویسید.');
  }, [router.route, router.currentRouteLabel, activeEntry, showToast]);

  const handleSaveBasketItemNote = (id: string) => {
    setBasketItems(prev =>
      prev.map(item => (item.id === id ? { ...item, note: noteDraft.trim() } : item)),
    );
    setEditingNoteItemId(null);
    setNoteDraft('');
    showToast('یادداشت ذخیره شد.');
  };

  const handleRemoveBasketItem = (id: string) => {
    setBasketItems(prev => prev.filter(item => item.id !== id));
    if (editingNoteItemId === id) {
      setEditingNoteItemId(null);
      setNoteDraft('');
    }
    showToast('از سبد کار حذف شد.');
  };

  // Pin current page to bottom personal shortcuts
  const handlePinCurrentPageShortcut = useCallback(() => {
    const label = router.currentRouteLabel || 'صفحه فعلی';
    const snapshot = extractRouteSnapshot(router.route);
    const exists = shortcuts.some(s => s.label === label);
    if (exists) {
      showToast('این صفحه از قبل در شورتکات‌های شخصی شما وجود دارد.');
      return;
    }
    setShortcuts(prev =>
      [
        {
          id: `sc-${Date.now()}`,
          label,
          routeSnapshot: snapshot,
          filtersSnapshot: activeEntry?.filtersSnapshot,
        },
        ...prev,
      ].slice(0, 10),
    );
    showToast(`«${label}» به شورتکات‌های شما اضافه شد.`);
  }, [router.currentRouteLabel, router.route, shortcuts, activeEntry, showToast]);

  const handleRemoveShortcut = (id: string) => {
    setShortcuts(prev => prev.filter(s => s.id !== id));
  };

  // Grounded Inline AI Submit (calls real live PostgreSQL + Gemini endpoint /api/ai/command)
  const handleAssistantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = assistantQuestion.trim();
    if (!q) {
      showToast('ابتدا پرسش یا فرمان خود را بنویسید.');
      return;
    }
    setAssistantLoading(true);
    try {
      const res = await fetch('/api/ai/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: q,
          settings: {
            provider: 'GEMINI',
            geminiModel: 'gemini-4-hydrogen',
          },
        }),
      });
      const json = await res.json();
      if (res.ok && json.success && json.data) {
        setAssistantReply({
          question: q,
          payload: json.data as AiActionPayload,
        });
        setAssistantQuestion('');
      } else {
        showToast(json.error || 'پاسخ دستیار هوشمند در دسترس نبود.');
      }
    } catch {
      showToast('خطا در ارتباط با دستیار هوشمند.');
    } finally {
      setAssistantLoading(false);
    }
  };

  const handleSaveInlineReplyToArchive = () => {
    if (!assistantReply) return;
    const p = assistantReply.payload;
    const saved = saveAiAnalysisItem({
      title: p.matchedPartName
        ? `تحلیل ${p.matchedPartName} — ${assistantReply.question.slice(0, 42)}`
        : assistantReply.question.slice(0, 72),
      question: assistantReply.question,
      analysis: p.analysisText || p.message,
      liveFacts: p.liveFacts || [],
      category: p.suggestedCategory || 'تولید و برنامه‌ریزی',
      priority: p.isImportant ? 'HIGH' : 'MEDIUM',
      recordCode: p.moId || p.docQuery || p.matchedPartName || undefined,
      routeSnapshot: extractRouteSnapshot(router.route),
      routeLabel: router.currentRouteLabel,
      modelUsed: p.modelUsed,
    });
    setAssistantReply(prev => (prev ? { ...prev, savedArchiveId: saved.id } : null));
    showToast('تحلیل در صفحه «بایگانی تحلیل‌های هوشمند» ذخیره شد.');
  };

  const handleOpenInlineReplyTarget = (isMobileDrawer = false) => {
    if (!assistantReply) return;
    const p = assistantReply.payload;
    if (p.actionType === 'OPEN_TRACK_ORDER') {
      navigateWithFilters(
        {
          tab: 'production',
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
          moId: p.moId || null,
          docQuery: p.docQuery || p.matchedPartName || null,
        },
        undefined,
        isMobileDrawer,
      );
    } else if (p.actionType === 'QUERY_STOCK') {
      navigateWithFilters(
        {
          tab: 'inventory',
          inventorySubTab: 'INQUIRY',
          docQuery: p.docQuery || p.matchedPartName || null,
        },
        undefined,
        isMobileDrawer,
      );
    } else if (p.targetTab) {
      navigateWithFilters(
        {
          tab: p.targetTab as any,
          moId: p.moId || null,
          docQuery: p.docQuery || null,
        },
        undefined,
        isMobileDrawer,
      );
    }
    setAssistantReply(null);
  };

  const renderStatusText = (
    label: string,
    tone: 'bad' | 'warning' | 'good' | 'neutral',
  ) => {
    const colorClass =
      tone === 'bad'
        ? 'text-[#c34943] bg-[#fff1ef]'
        : tone === 'warning'
        ? 'text-[#a96c13] bg-[#fff7e9]'
        : tone === 'good'
        ? 'text-[#23845b] bg-[#edf8f2]'
        : 'text-[#68758a] bg-[#f0f2f6]';
    return (
      <span
        className={`inline-flex items-center px-2 py-0.5 rounded-[6px] text-[10px] font-semibold whitespace-nowrap shrink-0 ${colorClass}`}
      >
        {label}
      </span>
    );
  };

  const renderExpandedBody = (isMobileDrawer = false) => (
    <div
      dir="rtl"
      className="h-full flex flex-col bg-white text-[#243247] text-[12px] leading-relaxed"
    >
      {/* PANEL HEAD (Clean & Compact — NO redundant Active Context Card) */}
      <div className="px-4 pt-3 pb-0 border-b border-[#e7eaf0] shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-[10px] bg-[#eef4ff] text-[#315fbd] flex items-center justify-center shrink-0">
            <ClipboardCheck className="w-[17px] h-[17px]" />
          </div>

          <div className="min-w-0 flex-1">
            <h2 className="text-[12.5px] font-bold text-[#243247] truncate leading-tight">
              میز کار برنامه‌ریز
            </h2>
            <p className="text-[10px] text-[#778399] truncate mt-0.5">
              اقدام‌ها، سبد کار و شورتکات‌های شخصی
            </p>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={goBackActivity}
              disabled={!canGoBack}
              title="بازگشت به مسیر قبلی (Alt + [)"
              aria-label="مسیر قبلی"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#69768c] hover:bg-[#f5f7fa] hover:text-[#315fbd] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={goForwardActivity}
              disabled={!canGoForward}
              title="رفتن به مسیر بعدی (Alt + ])"
              aria-label="مسیر بعدی"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#69768c] hover:bg-[#f5f7fa] hover:text-[#315fbd] disabled:opacity-30 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            {!isMobileDrawer && (
              <button
                type="button"
                onClick={() => {
                  onTogglePin();
                  showToast(pinned ? 'حالت ثابت پنل خاموش شد.' : 'پنل میز کار ثابت شد.');
                }}
                aria-pressed={pinned}
                title={pinned ? 'بازگشت به حالت Auto-Hide' : 'ثابت کردن پنل'}
                aria-label={pinned ? 'لغو ثابت کردن پنل' : 'ثابت کردن پنل'}
                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  pinned
                    ? 'bg-[#eef4ff] text-[#315fbd]'
                    : 'text-[#69768c] hover:bg-[#f5f7fa] hover:text-[#315fbd]'
                }`}
              >
                {pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (isMobileDrawer) setMobileOpen(false);
                else if (onClosePanel) {
                  setHovered(false);
                  onClosePanel();
                } else {
                  setHovered(false);
                }
              }}
              title="بستن پنل"
              aria-label="بستن پنل"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[#69768c] hover:bg-[#f5f7fa] hover:text-[#243247] transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* EXACTLY 2 TABS: اقدام‌ها & سبد کار */}
        <div
          role="tablist"
          aria-label="بخش‌های میز کار برنامه‌ریز"
          className="grid grid-cols-2 gap-1 mt-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'actions'}
            onClick={() => setActiveTab('actions')}
            className={`h-[38px] flex items-center justify-center gap-1.5 px-2 border-b-2 text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'actions'
                ? 'border-[#315fbd] text-[#315fbd] font-bold'
                : 'border-transparent text-[#778399] hover:text-[#43536b] font-medium'
            }`}
          >
            <span>اقدام‌ها</span>
            {activeActions.length > 0 && (
              <span
                className={`min-w-[18px] h-[17px] px-1 rounded-[5px] text-[9.5px] tabular-nums font-mono inline-flex items-center justify-center ${
                  activeTab === 'actions'
                    ? 'bg-[#e9f0ff] text-[#315fbd]'
                    : 'bg-[#f0f2f6] text-[#66748a]'
                }`}
              >
                {toPersianDigits(activeActions.length)}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'basket'}
            onClick={() => setActiveTab('basket')}
            className={`h-[38px] flex items-center justify-center gap-1.5 px-2 border-b-2 text-[11px] transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'basket'
                ? 'border-[#315fbd] text-[#315fbd] font-bold'
                : 'border-transparent text-[#778399] hover:text-[#43536b] font-medium'
            }`}
          >
            <span>سبد کار</span>
            <span
              className={`min-w-[18px] h-[17px] px-1 rounded-[5px] text-[9.5px] tabular-nums font-mono inline-flex items-center justify-center ${
                activeTab === 'basket'
                  ? 'bg-[#e9f0ff] text-[#315fbd]'
                  : 'bg-[#f0f2f6] text-[#66748a]'
              }`}
            >
              {toPersianDigits(basketItems.length)}
            </span>
          </button>
        </div>
      </div>

      {/* PANEL SCROLLABLE BODY */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3.5">
        {/* ================= TAB 1: اقدام‌ها ================= */}
        {activeTab === 'actions' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5" role="group" aria-label="فیلتر اقدام‌ها">
                <button
                  type="button"
                  aria-pressed={ownerFilter === 'mine'}
                  onClick={() => setOwnerFilter('mine')}
                  className={`min-h-[28px] inline-flex items-center gap-1.5 px-2.5 rounded-[7px] border text-[10px] transition-colors cursor-pointer whitespace-nowrap ${
                    ownerFilter === 'mine'
                      ? 'border-[#d5e1fb] bg-[#f1f5ff] text-[#315fbd] font-bold'
                      : 'border-[#e7eaf0] bg-white text-[#6e7a8f] hover:bg-[#f8f9fc]'
                  }`}
                >
                  <span>نیازمند اقدام من</span>
                  <span className="text-[9.5px] tabular-nums font-mono opacity-80">
                    {toPersianDigits(mineActions.length)}
                  </span>
                </button>

                <button
                  type="button"
                  aria-pressed={ownerFilter === 'waiting'}
                  onClick={() => setOwnerFilter('waiting')}
                  className={`min-h-[28px] inline-flex items-center gap-1.5 px-2.5 rounded-[7px] border text-[10px] transition-colors cursor-pointer whitespace-nowrap ${
                    ownerFilter === 'waiting'
                      ? 'border-[#d5e1fb] bg-[#f1f5ff] text-[#315fbd] font-bold'
                      : 'border-[#e7eaf0] bg-white text-[#6e7a8f] hover:bg-[#f8f9fc]'
                  }`}
                >
                  <span>منتظر دیگران</span>
                  <span className="text-[9.5px] tabular-nums font-mono opacity-80">
                    {toPersianDigits(waitingActions.length)}
                  </span>
                </button>
              </div>

              <button
                type="button"
                onClick={fetchWorkbenchActions}
                title="بروزرسانی صف اقدام‌ها"
                className="w-7 h-7 rounded-lg text-[#69768c] hover:bg-[#f5f7fa] hover:text-[#315fbd] flex items-center justify-center cursor-pointer shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${actionsLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Deduplicated Action Cards */}
            {actionsLoading && rawActionsList.length === 0 ? (
              <div className="py-8 flex items-center justify-center gap-2 text-[11px] text-[#778399]">
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#315fbd]" />
                <span>در حال پایش زنده خط تولید و موجودی...</span>
              </div>
            ) : displayedActions.length === 0 ? (
              <div className="p-4 rounded-[11px] border border-[#e7eaf0] bg-[#fcfdff] text-center space-y-1">
                <div className="text-[11px] font-semibold text-[#23845b]">
                  {ownerFilter === 'mine'
                    ? 'مورد مسدود یا گلوگاه تعیین‌تکلیف‌نشده‌ای وجود ندارد'
                    : 'موردی در انتظار پاسخ سایر واحدها نیست'}
                </div>
                <p className="text-[10px] text-[#778399]">
                  موارد جدید به صورت یکتا اینجا نمایش داده می‌شوند و می‌توانید آن‌ها را تعیین تکلیف یا به سبد کار منتقل کنید.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {displayedActions.map(item => {
                  const isCrit = item.severity === 'critical';
                  const isWarn = item.severity === 'warning';
                  return (
                    <article
                      key={item.id}
                      className={`p-3 rounded-[11px] border bg-white transition-colors ${
                        isCrit
                          ? 'border-[#edd7d5] hover:border-[#dfb5b1]'
                          : isWarn
                          ? 'border-[#efe2ca] hover:border-[#dfc698]'
                          : 'border-[#e7eaf0] hover:border-[#d3dbe6]'
                      }`}
                    >
                      <div className="flex items-start gap-2">
                        <div
                          className={`w-[28px] h-[28px] rounded-lg flex items-center justify-center shrink-0 ${
                            isCrit
                              ? 'bg-[#fff1ef] text-[#c34943]'
                              : isWarn
                              ? 'bg-[#fff7e9] text-[#a96c13]'
                              : 'bg-[#f0f3f7] text-[#738098]'
                          }`}
                        >
                          {isCrit ? (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          ) : isWarn ? (
                            <Clock className="w-3.5 h-3.5" />
                          ) : (
                            <MessageSquare className="w-3.5 h-3.5" />
                          )}
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="text-[9.5px] text-[#8a95a6]">{item.category}</div>
                          <h3 className="text-[11px] font-bold text-[#29384e] leading-snug mt-0.5">
                            {item.title}
                          </h3>
                        </div>

                        {renderStatusText(
                          item.statusLabel,
                          isCrit ? 'bad' : isWarn ? 'warning' : 'neutral',
                        )}
                      </div>

                      <p className="mt-2 text-[10.5px] text-[#67758b] leading-[1.6]">
                        {item.description}
                      </p>

                      {item.impactText && (
                        <div className="mt-2 px-2.5 py-1.5 rounded-[7px] bg-[#fafbfc] text-[9.5px] text-[#66748a]">
                          <span>{item.impactLabel}: </span>
                          <strong className="text-[#3e4e65] font-semibold">
                            {item.impactText}
                          </strong>
                        </div>
                      )}

                      {/* Action Buttons: Open | Send to Basket | Resolve/Delete */}
                      <div className="mt-2.5 flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const enhancedTarget =
                              item.entityType === 'mo' && !item.navTarget.docQuery && item.recordKey
                                ? { ...item.navTarget, docQuery: item.recordKey }
                                : item.navTarget;
                            navigateWithFilters(enhancedTarget, undefined, isMobileDrawer);
                            if (!pinned) setHovered(false);
                          }}
                          className={`min-h-[28px] inline-flex items-center justify-center gap-1 px-2.5 rounded-lg text-[10px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                            isCrit
                              ? 'bg-[#315fbd] hover:bg-[#274f9f] text-white'
                              : 'border border-[#dce2eb] bg-white hover:bg-[#f8f9fc] text-[#43536b]'
                          }`}
                        >
                          <span>{item.primaryCtaLabel}</span>
                          {isCrit && <ArrowLeft className="w-3 h-3" />}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleSendActionToBasket(item)}
                          title="ارسال این مورد به سبد کار و برداشتن از صف"
                          className="min-h-[28px] inline-flex items-center justify-center gap-1 px-2 rounded-lg border border-[#d5e1fb] bg-[#f5f8ff] hover:bg-[#e8f0ff] text-[#315fbd] text-[10px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <BookmarkPlus className="w-3 h-3" />
                          <span>سبد کار</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDismissAction(item)}
                          title="تعیین تکلیف و حذف از صف"
                          aria-label="تعیین تکلیف و حذف"
                          className="min-h-[28px] mr-auto inline-flex items-center justify-center gap-1 px-2 rounded-lg border border-[#e7eaf0] bg-white hover:border-[#b7e2cd] hover:bg-[#edf8f2] hover:text-[#23845b] text-[#69768c] text-[10px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>تعیین تکلیف</span>
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {dismissedInQueueCount > 0 && (
              <div className="flex items-center justify-between pt-1 text-[10px] text-[#778399]">
                <span>
                  {toPersianDigits(dismissedInQueueCount)} مورد قبلاً تعیین تکلیف شده است.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setDismissedKeys([]);
                    showToast('موارد تعیین‌تکلیف‌شده بازیابی شدند.');
                  }}
                  className="inline-flex items-center gap-1 text-[#315fbd] hover:underline font-medium cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>بازیابی همه</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* ================= TAB 2: سبد کار ================= */}
        {activeTab === 'basket' && (
          <div className="space-y-3">
            {/* Capture EXACT current page into Basket */}
            <button
              type="button"
              onClick={handleAddCurrentPageToBasket}
              className="w-full py-2.5 px-3 rounded-[10px] bg-[#315fbd] hover:bg-[#274f9f] text-white text-[11px] font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>افزودن صفحه فعلی به سبد کار</span>
            </button>
            <div className="text-[10px] text-[#778399] -mt-1.5 text-center truncate">
              صفحه فعلی: <strong className="text-[#43536b] font-medium">{router.currentRouteLabel}</strong>
            </div>

            {basketItems.length === 0 ? (
              <div className="p-4 rounded-[11px] border border-dashed border-[#d7dfec] bg-[#fcfdff] text-center space-y-1.5">
                <div className="text-[11px] font-semibold text-[#43536b]">
                  سبد کار شما خالی است
                </div>
                <p className="text-[10px] text-[#778399] leading-relaxed">
                  هر صفحه‌ای از نرم‌افزار را می‌توانید با دکمه بالا همان‌طور که هست به سبد کار بیندازید، زیرش یادداشت بگذارید و بعداً با یک کلیک دقیقاً به همان صفحه برگردید.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {basketItems.map(item => {
                  const isEditing = editingNoteItemId === item.id;
                  return (
                    <div
                      key={item.id}
                      className="rounded-[11px] border border-[#e7eaf0] bg-white hover:border-[#cfd9ea] transition-colors overflow-hidden"
                    >
                      {/* Clickable Page Jump Area */}
                      <div className="p-2.5 flex items-start gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            navigateWithFilters(
                              item.routeSnapshot,
                              item.filtersSnapshot,
                              isMobileDrawer,
                            )
                          }
                          className="min-w-0 flex-1 text-right group cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] font-bold text-[#243247] group-hover:text-[#315fbd] truncate transition-colors">
                              {item.title}
                            </span>
                            <ArrowUpLeft className="w-3 h-3 text-[#315fbd] opacity-0 group-hover:opacity-100 shrink-0 transition-opacity" />
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[9.5px] text-[#778399]">
                            <span className="truncate">{item.subtitle}</span>
                            <span aria-hidden="true">·</span>
                            <span className="shrink-0 tabular-nums font-mono">
                              {formatRelativeClock(item.addedAt)}
                            </span>
                          </div>
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              if (isEditing) {
                                setEditingNoteItemId(null);
                                setNoteDraft('');
                              } else {
                                setEditingNoteItemId(item.id);
                                setNoteDraft(item.note || '');
                              }
                            }}
                            title={item.note ? 'ویرایش یادداشت' : 'افزودن یادداشت'}
                            className="w-6 h-6 rounded-md text-[#69768c] hover:bg-[#eef4ff] hover:text-[#315fbd] flex items-center justify-center cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoveBasketItem(item.id)}
                            title="حذف از سبد کار"
                            className="w-6 h-6 rounded-md text-[#8a95a6] hover:bg-[#fff1ef] hover:text-[#c34943] flex items-center justify-center cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {/* Personal Note directly underneath the saved page */}
                      <div className="px-2.5 pb-2.5 pt-0">
                        {isEditing ? (
                          <div className="space-y-1.5 pt-1.5 border-t border-[#eef1f6]">
                            <textarea
                              rows={2}
                              value={noteDraft}
                              onChange={e => setNoteDraft(e.target.value)}
                              placeholder="یادداشت شخصی برای این صفحه (مثلاً: چک شود با سرپرست پرس)..."
                              className="w-full p-2 rounded-lg border border-[#c8d8f5] bg-[#fcfdff] text-[10.5px] text-[#243247] focus:outline-none focus:border-[#315fbd] resize-none leading-relaxed"
                              autoFocus
                            />
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingNoteItemId(null);
                                  setNoteDraft('');
                                }}
                                className="px-2 py-1 rounded-md border border-[#e7eaf0] bg-white text-[10px] text-[#67758b] cursor-pointer"
                              >
                                انصراف
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSaveBasketItemNote(item.id)}
                                className="px-2.5 py-1 rounded-md bg-[#315fbd] hover:bg-[#274f9f] text-white text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                <span>ذخیره</span>
                              </button>
                            </div>
                          </div>
                        ) : item.note ? (
                          <div
                            onClick={() => {
                              setEditingNoteItemId(item.id);
                              setNoteDraft(item.note);
                            }}
                            title="کلیک برای ویرایش یادداشت"
                            className="px-2.5 py-1.5 rounded-lg bg-[#fffdf7] border border-[#efe2ca] text-[10.5px] text-[#5e4722] whitespace-pre-line leading-relaxed cursor-pointer hover:border-[#dfc698]"
                          >
                            {item.note}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNoteItemId(item.id);
                              setNoteDraft('');
                            }}
                            className="text-[10px] text-[#7d899c] hover:text-[#315fbd] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Pencil className="w-2.5 h-2.5" />
                            <span>+ افزودن یادداشت زیر این صفحه</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ================= BOTTOM PERSONAL SECTION (Shortcuts + AI Archive + Recent Trail) ================= */}
        <div className="pt-3 border-t border-[#e7eaf0] space-y-2.5">
          {/* Personal Important Shortcuts */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold text-[#43536b]">
                <Star className="w-3.5 h-3.5 text-[#315fbd]" />
                <span>شورتکات‌های مهم من</span>
              </span>
              <button
                type="button"
                onClick={handlePinCurrentPageShortcut}
                className="text-[10px] text-[#315fbd] hover:underline font-medium inline-flex items-center gap-0.5 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>ثبت صفحه فعلی</span>
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {shortcuts.map(sc => (
                <div
                  key={sc.id}
                  className="inline-flex items-center rounded-lg border border-[#e4e9f2] bg-[#f8faff] hover:border-[#c3d5f5] transition-colors max-w-full"
                >
                  <button
                    type="button"
                    onClick={() =>
                      navigateWithFilters(sc.routeSnapshot, sc.filtersSnapshot, isMobileDrawer)
                    }
                    className="px-2 py-1 text-[10px] font-medium text-[#29384e] hover:text-[#315fbd] truncate max-w-[165px] cursor-pointer"
                    title={sc.label}
                  >
                    {sc.label}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveShortcut(sc.id)}
                    title="حذف شورتکات"
                    className="pl-1.5 pr-0.5 py-1 text-[#99a4b7] hover:text-[#c34943] cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Direct Link to Saved AI Analyses Archive Page */}
          <button
            type="button"
            onClick={() =>
              navigateWithFilters(
                { tab: 'reports', reportSubTab: 'ai_analyses' },
                undefined,
                isMobileDrawer,
              )
            }
            className="w-full px-2.5 py-2 rounded-[9px] border border-[#dce6f7] bg-[#f6f9ff] hover:bg-[#edf3ff] flex items-center justify-between gap-2 text-[10.5px] text-[#243247] transition-colors cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#315fbd]">
              <Archive className="w-3.5 h-3.5" />
              <span>بایگانی تحلیل‌های هوشمند (AI)</span>
            </span>
            <span className="px-1.5 py-0.5 rounded bg-white border border-[#d4e1f7] text-[10px] font-mono tabular-nums text-[#315fbd]">
              {toPersianDigits(savedAiCount)}
            </span>
          </button>

          {/* Collapsible Recent Activity Trail (Last 5 visited items) */}
          <details className="group">
            <summary className="cursor-pointer list-none flex items-center justify-between gap-2 text-[10.5px] font-semibold text-[#526078] hover:text-[#315fbd] select-none py-0.5">
              <span className="inline-flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-[#778399]" />
                <span>مسیر فعالیت‌های اخیر</span>
              </span>
              <span className="text-[9.5px] text-[#8a95a6] group-open:hidden">نمایش</span>
              <span className="text-[9.5px] text-[#8a95a6] hidden group-open:inline">بستن</span>
            </summary>

            <div className="mt-1.5 space-y-1">
              {visibleEntries.length === 0 ? (
                <div className="text-[10px] text-[#8a95a6] py-1">هنوز فعالیتی ثبت نشده است.</div>
              ) : (
                visibleEntries.slice(0, 5).map(({ entry, absoluteIndex }) => {
                  const isCurrent = absoluteIndex === activeIndex;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => {
                        jumpToActivity(absoluteIndex);
                        if (isMobileDrawer) setMobileOpen(false);
                      }}
                      className={`w-full text-right px-2 py-1.5 rounded-lg border text-[10px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isCurrent
                          ? 'bg-[#eef4ff] border-[#c8dbfa] text-[#315fbd] font-semibold'
                          : 'bg-white border-[#eef1f6] text-[#43536b] hover:bg-[#f8f9fc]'
                      }`}
                    >
                      <span className="truncate">{formatActivityHeadline(entry)}</span>
                      <span className="text-[9px] text-[#8a95a6] font-mono tabular-nums shrink-0">
                        {formatRelativeClock(entry.timestamp)}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </details>
        </div>
      </div>

      {/* INLINE GROUNDED AI REPLY CARD (if active) */}
      {assistantReply && (
        <div className="mx-3 mb-2 p-2.5 rounded-[10px] border border-[#cfe0fb] bg-[#f8faff] space-y-2 shrink-0 max-h-[240px] overflow-y-auto">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] font-bold text-[#315fbd] flex items-center gap-1">
                <Sparkles className="w-3 h-3 shrink-0" />
                <span>تحلیل هوشمند (متصل به پایگاه داده زنده)</span>
              </div>
              <div className="text-[9.5px] text-[#778399] truncate mt-0.5">
                {assistantReply.question}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setAssistantReply(null)}
              className="w-5 h-5 rounded text-[#778399] hover:text-[#243247] flex items-center justify-center cursor-pointer shrink-0"
              aria-label="بستن پاسخ"
            >
              <X className="w-3 h-3" />
            </button>
          </div>

          <div className="text-[10.5px] text-[#243247] whitespace-pre-line leading-relaxed">
            {assistantReply.payload.analysisText || assistantReply.payload.message}
          </div>

          {Array.isArray(assistantReply.payload.liveFacts) &&
            assistantReply.payload.liveFacts.length > 0 && (
              <ul className="list-disc pr-3.5 space-y-0.5 text-[9.5px] text-[#526078] bg-white p-2 rounded border border-[#e7eaf0]">
                {assistantReply.payload.liveFacts.slice(0, 4).map((f, i) => (
                  <li key={i}>{f}</li>
                ))}
              </ul>
            )}

          <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-[#e3ecf9]">
            <button
              type="button"
              onClick={handleSaveInlineReplyToArchive}
              disabled={Boolean(assistantReply.savedArchiveId)}
              className={`px-2 py-1 rounded-md text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer border ${
                assistantReply.savedArchiveId
                  ? 'bg-[#edf8f2] text-[#23845b] border-[#b7e2cd]'
                  : 'bg-white hover:bg-[#eef4ff] text-[#315fbd] border-[#c8dbfa]'
              }`}
            >
              {assistantReply.savedArchiveId ? (
                <>
                  <BookmarkCheck className="w-3 h-3" />
                  <span>ذخیره شد</span>
                </>
              ) : (
                <>
                  <BookmarkPlus className="w-3 h-3" />
                  <span>ذخیره در بایگانی</span>
                </>
              )}
            </button>

            {(assistantReply.payload.actionType === 'OPEN_TRACK_ORDER' ||
              assistantReply.payload.actionType === 'QUERY_STOCK' ||
              Boolean(assistantReply.payload.targetTab)) && (
              <button
                type="button"
                onClick={() => handleOpenInlineReplyTarget(isMobileDrawer)}
                className="px-2 py-1 rounded-md bg-[#315fbd] hover:bg-[#274f9f] text-white text-[10px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <span>باز کردن صفحه</span>
                <ArrowLeft className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* TOAST FEEDBACK */}
      {toastMsg && (
        <div className="mx-3 mb-2 px-2.5 py-1.5 rounded-lg bg-[#243247] text-white text-[10px] text-center shrink-0">
          {toastMsg}
        </div>
      )}

      {/* SMART FOOTER: Inline Grounded AI + Quick Switcher (Ctrl+K) */}
      <div className="p-3 border-t border-[#e7eaf0] bg-[#fcfdff] space-y-2 shrink-0">
        <form onSubmit={handleAssistantSubmit} className="flex items-center gap-1.5">
          <input
            type="text"
            value={assistantQuestion}
            onChange={e => setAssistantQuestion(e.target.value)}
            placeholder="پرسش یا ردیابی دقیق از هوش مصنوعی..."
            className="flex-1 min-w-0 h-8 px-2.5 rounded-lg border border-[#dce2eb] bg-white text-[10.5px] text-[#243247] focus:outline-none focus:border-[#315fbd]"
          />
          <button
            type="submit"
            disabled={assistantLoading || !assistantQuestion.trim()}
            title="ارسال به دستیار هوشمند"
            className="w-8 h-8 rounded-lg bg-[#315fbd] hover:bg-[#274f9f] text-white flex items-center justify-center disabled:opacity-45 cursor-pointer shrink-0"
          >
            {assistantLoading ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
          </button>
        </form>

        <button
          type="button"
          onClick={() => {
            if (isMobileDrawer) setMobileOpen(false);
            openGlobalQuickSwitcher();
          }}
          className="w-full h-7 px-2.5 rounded-lg border border-[#e4e9f2] bg-white hover:bg-[#f5f7fa] text-[#526078] text-[10px] flex items-center justify-between cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5">
            <Search className="w-3 h-3 text-[#778399]" />
            <span>جستجوی سریع دستور، قطعه یا ماژول</span>
          </span>
          <kbd className="text-[9.5px] font-mono text-[#778399] bg-[#f5f7fa] px-1.5 py-0.5 rounded border border-[#e7eaf0]">
            Ctrl+K
          </kbd>
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* CLOSED STATE: Subtle floating reopen tab on the left edge (zero table impact) */}
      {closed && (
        <button
          type="button"
          onClick={() => onReopenPanel?.()}
          title="باز کردن میز کار برنامه‌ریز"
          className="hidden md:flex fixed left-0 top-1/2 -translate-y-1/2 z-30 w-8 py-3 rounded-r-xl bg-white border border-l-0 border-[#dce2eb] shadow-sm hover:bg-[#f5f8ff] hover:border-[#315fbd] text-[#315fbd] flex-col items-center justify-center gap-1.5 cursor-pointer transition-colors"
        >
          <PanelLeftOpen className="w-4 h-4" />
          {criticalBadgeCount > 0 && (
            <span className="min-w-[16px] h-[16px] px-1 rounded-full bg-[#c34943] text-white text-[9px] font-mono font-bold flex items-center justify-center">
              {toPersianDigits(criticalBadgeCount)}
            </span>
          )}
        </button>
      )}

      {/* DESKTOP LEFT AUTO-HIDE / PINNED PANEL */}
      {!closed && (
        <aside
          aria-label="میز کار برنامه‌ریز"
          onMouseEnter={handleMouseEnter}
          onMouseLeave={handleMouseLeave}
          className={`hidden md:block fixed left-0 top-12 bottom-0 z-30 bg-white border-r border-[#e7eaf0] transition-all duration-200 ${
            isExpanded
              ? 'w-[380px] shadow-[6px_0_24px_-10px_rgba(24,42,74,0.16)]'
              : 'w-[42px]'
          }`}
        >
          {isExpanded ? (
            renderExpandedBody(false)
          ) : (
            <div className="h-full flex flex-col items-center py-3 gap-2.5 bg-white">
              <button
                type="button"
                onClick={() => {
                  setHovered(true);
                  setActiveTab('actions');
                }}
                title="اقدام‌ها"
                className="relative w-8 h-8 rounded-lg bg-[#eef4ff] text-[#315fbd] flex items-center justify-center cursor-pointer"
              >
                <ClipboardCheck className="w-4 h-4" />
                {criticalBadgeCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-[#c34943] text-white text-[9px] font-mono font-bold flex items-center justify-center">
                    {toPersianDigits(criticalBadgeCount)}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setHovered(true);
                  setActiveTab('basket');
                }}
                title="سبد کار"
                className="relative w-8 h-8 rounded-lg text-[#526078] hover:bg-[#f5f7fa] hover:text-[#315fbd] flex items-center justify-center cursor-pointer"
              >
                <BookmarkPlus className="w-4 h-4" />
                {basketItems.length > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-[#315fbd] text-white text-[9px] font-mono font-bold flex items-center justify-center">
                    {toPersianDigits(basketItems.length)}
                  </span>
                )}
              </button>

              <div className="w-5 h-px bg-[#e7eaf0] my-0.5" />

              <button
                type="button"
                onClick={() =>
                  navigateWithFilters({ tab: 'reports', reportSubTab: 'ai_analyses' })
                }
                title="بایگانی تحلیل‌های هوشمند"
                className="relative w-8 h-8 rounded-lg text-[#526078] hover:bg-[#f5f7fa] hover:text-[#315fbd] flex items-center justify-center cursor-pointer"
              >
                <Archive className="w-4 h-4" />
                {savedAiCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[16px] h-[16px] px-1 rounded-full bg-[#23845b] text-white text-[9px] font-mono font-bold flex items-center justify-center">
                    {toPersianDigits(savedAiCount)}
                  </span>
                )}
              </button>

              <div className="mt-auto flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={openGlobalQuickSwitcher}
                  title="جستجوی سریع (Ctrl+K)"
                  className="w-8 h-8 rounded-lg text-[#69768c] hover:bg-[#f5f7fa] hover:text-[#315fbd] flex items-center justify-center cursor-pointer"
                >
                  <Search className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </aside>
      )}

      {/* MOBILE FLOATING BUTTON & DRAWER */}
      <button
        type="button"
        onClick={() => setMobileOpen(true)}
        aria-label="باز کردن میز کار برنامه‌ریز"
        className="md:hidden fixed left-3 bottom-4 z-30 h-10 px-3 rounded-full bg-[#315fbd] text-white shadow-md flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
      >
        <ClipboardCheck className="w-4 h-4" />
        <span>میز کار</span>
        {criticalBadgeCount > 0 && (
          <span className="px-1.5 py-0.5 rounded-full bg-white/20 text-[10px] font-mono">
            {toPersianDigits(criticalBadgeCount)}
          </span>
        )}
      </button>

      {mobileOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          <div className="w-[90vw] max-w-[380px] h-full bg-white shadow-xl">
            {renderExpandedBody(true)}
          </div>
          <div
            className="flex-1 bg-black/35"
            onClick={() => setMobileOpen(false)}
          />
        </div>
      )}
    </>
  );
};
