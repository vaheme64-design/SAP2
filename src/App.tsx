import React, { Suspense, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { FioriAppShell } from './components/fiori/shell';
import { FioriErrorBoundary } from './components/fiori/ui';
import { FioriModuleSkeleton } from './components/fiori/ui/FioriModuleSkeleton';
import { TabKey, SubModuleNavParams, MachineSubTabKey } from './components/Sidebar';
import { FioriLaunchpadView } from './components/fiori/FioriLaunchpadView';
import type { InventorySubTab } from './components/inventory/InventoryModuleView';
import type { MasterSubSection } from './components/MasterDataHubView';
import type { PlanningSubTabKey } from './components/planning/ProductionPlanningModuleView';
import type { ProductionWorkbenchSubTab } from './components/production/ErpProductionWorkbenchView';

// ENG-5: Route-level code splitting for heavy ERP modules
const TransactionsVouchersView = React.lazy(() =>
  import('./components/TransactionsVouchersView').then(m => ({ default: m.TransactionsVouchersView }))
);
const InventoryModuleView = React.lazy(() =>
  import('./components/inventory/InventoryModuleView').then(m => ({ default: m.InventoryModuleView }))
);
const MasterDataHubView = React.lazy(() =>
  import('./components/MasterDataHubView').then(m => ({ default: m.MasterDataHubView }))
);
const MachinesView = React.lazy(() =>
  import('./components/MachinesView').then(m => ({ default: m.MachinesView }))
);
const UserManagementView = React.lazy(() =>
  import('./components/UserManagementView').then(m => ({ default: m.UserManagementView }))
);
const SapcoMaterialsView = React.lazy(() =>
  import('./components/SapcoMaterialsView').then(m => ({ default: m.SapcoMaterialsView }))
);
const ProductionWipModuleView = React.lazy(() =>
  import('./components/wip/ProductionWipModuleView').then(m => ({ default: m.ProductionWipModuleView }))
);
const ProductionPlanningModuleView = React.lazy(() =>
  import('./components/planning/ProductionPlanningModuleView').then(m => ({ default: m.ProductionPlanningModuleView }))
);
const ErpProductionWorkbenchView = React.lazy(() =>
  import('./components/production/ErpProductionWorkbenchView').then(m => ({ default: m.ErpProductionWorkbenchView }))
);
const ManagementReportsModuleView = React.lazy(() =>
  import('./components/reports/ManagementReportsModuleView').then(m => ({ default: m.ManagementReportsModuleView }))
);
const SalesContractsModuleView = React.lazy(() =>
  import('./components/contracts/SalesContractsModuleView').then(m => ({ default: m.SalesContractsModuleView }))
);
import { ErpSyncModal } from './components/ErpSyncModal';
import { TemplateSwitcherModal } from './components/TemplateSwitcherModal';
import { AiAssistantModal } from './components/AiAssistantModal';
import { SystemHelpWalkthroughModal, HelpWizardLaunchParams } from './components/common/SystemHelpWalkthroughModal';
import { AdvancedIndustrialScenarioWizardModal } from './components/common/AdvancedIndustrialScenarioWizardModal';
import { ContextualActionMenu } from './components/common/ContextualActionMenu';
import { WorkspaceNavigationBar } from './components/common/WorkspaceNavigationBar';
import { OfflineIndicator } from './components/pwa/PWAInstallButton';
import { AiActionPayload } from './types/ai';
import { ErpLayoutTemplate, ErpColorTheme } from './types/theme';
import { EnterpriseUxProvider } from './context/EnterpriseUxContext';
import { ErpRouterProvider, useErpRouter } from './context/RouterContext';
import { ActivityTrackProvider, useActivityTrack } from './context/ActivityTrackContext';
import { ActivityTrackEntry, OPEN_COPILOT_WITH_ACTIVITY_EVENT } from './utils/activityTrackBridge';
import { registerPartAliases } from './utils/partNameDisplay';

import {
  Part,
  Machine,
  Routing,
  InventoryTransaction,
  UserRoleProfile,
  VoucherType,
  DieMold,
  Operator,
  FactoryHall,
  ProductionPlan,
  SapcoCoilReceipt,
} from './types/inventory';
import { CloudSyncCheckResult, DbSyncJobProgress } from './types/dbSync';
import {
  fetchLatestDbSyncJob,
  pollDbSyncJobUntilDone,
  runAsyncDbSyncJob,
} from './utils/dbSyncJobClient';
import { toPersianDigits } from './utils/formatters';
import {
  saveDbConnectionSettings,
  syncSavedDbSettingsWithBackend,
} from './utils/dbConnectionStorage';
import {
  getActiveFactoryUser,
  setActiveFactoryUser,
  updateActiveUserRole,
} from './utils/userDirectoryStorage';
import {
  ALL_ERP_SLICE_TAGS,
  ERP_CACHE_INVALIDATE_EVENT,
  ErpCacheTagInput,
  ErpDataSliceTag,
  SLICE_STALE_TTL_MS,
  resolveErpCacheTags,
} from './utils/erpDataCacheTags';
import { clearAllClientDemoAndOperationalCaches } from './utils/systemResetStorage';
import {
  loadErpSnapshotFromIdb,
  saveErpSnapshotPatchToIdb,
  type ErpSnapshotBundle,
} from './utils/erpIndexedDbCache';
import {
  recordModuleNavigation,
  startBackgroundPrefetcher,
} from './utils/backgroundPrefetcher';
import {
  recordLocalTransactionPending,
  markLocalTransactionSynced,
  markLocalTransactionFailed,
} from './utils/offlineTransactionQueue';
import {
  CloudDownload,
  CloudUpload,
  RefreshCw,
  GitBranch,
  CheckCircle2,
  AlertTriangle,
  X,
} from 'lucide-react';
import { auth } from './lib/firebase';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';

function AppContent() {
  const router = useErpRouter();
  const [activeTab, setActiveTab] = useState<TabKey>(router.route.tab);
  const [activeInventorySubTab, setActiveInventorySubTab] = useState<InventorySubTab>(router.route.inventorySubTab);
  const [pendingInventoryModal, setPendingInventoryModal] = useState<
    'RECEIPT' | 'ISSUE' | 'RETURN' | 'TRANSFER' | null
  >(null);
  const [isAiModalOpen, setIsAiModalOpen] = useState(false);
  const [copilotFocusActivity, setCopilotFocusActivity] = useState<ActivityTrackEntry | null>(null);
  const [aiReceiptDraft, setAiReceiptDraft] = useState<any>(null);

  useEffect(() => {
    const handleOpenCopilot = (ev: Event) => {
      const detail = (ev as CustomEvent<{ entry?: ActivityTrackEntry | null }>)?.detail;
      setCopilotFocusActivity(detail?.entry ?? null);
      setIsAiModalOpen(true);
    };
    window.addEventListener(OPEN_COPILOT_WITH_ACTIVITY_EVENT, handleOpenCopilot);
    return () => window.removeEventListener(OPEN_COPILOT_WITH_ACTIVITY_EVENT, handleOpenCopilot);
  }, []);
  const [aiIssueDraft, setAiIssueDraft] = useState<any>(null);
  const [productionViewMode, setProductionViewMode] = useState<'ERP_WORKBENCH' | 'VOUCHERS'>(
    router.route.productionViewMode
  );
  const [activeProductionModuleTab, setActiveProductionModuleTab] = useState<ProductionWorkbenchSubTab>(
    router.route.productionModuleTab
  );
  const [activePlanningSubTab, setActivePlanningSubTab] = useState<PlanningSubTabKey>(
    router.route.planningSubTab
  );
  const [activeMachineSubTab, setActiveMachineSubTab] = useState<MachineSubTabKey>(
    router.route.machineSubTab
  );
  const [activeMasterSubSection, setActiveMasterSubSection] = useState<MasterSubSection>(
    router.route.masterSubSection || 'PARTS'
  );
  const [activeSettingsSubTab, setActiveSettingsSubTab] = useState<'rbac' | 'db_architecture' | 'data_integrity' | 'offline_outbox'>(
    router.route.settingsSubTab || 'rbac'
  );
  const [activeReportSubTab, setActiveReportSubTab] = useState<string>(
    router.route.reportSubTab || 'plan_vs_actual'
  );

  // Synchronize state when URL changes (Browser Back / Forward buttons or deep links)
  useEffect(() => {
    setActiveTab(router.route.tab);
    setActiveInventorySubTab(router.route.inventorySubTab);
    setProductionViewMode(router.route.productionViewMode);
    setActiveProductionModuleTab(router.route.productionModuleTab);
    setActivePlanningSubTab(router.route.planningSubTab);
    setActiveMachineSubTab(router.route.machineSubTab);
    if (router.route.masterSubSection) {
      setActiveMasterSubSection(router.route.masterSubSection);
    }
    if (router.route.settingsSubTab) {
      setActiveSettingsSubTab(router.route.settingsSubTab);
    }
    if (router.route.reportSubTab) {
      setActiveReportSubTab(router.route.reportSubTab);
    }
  }, [router.route]);

  // Multi-Template & Color Theme Engine (Persisted in localStorage)
  const [layoutTemplate, setLayoutTemplate] = useState<ErpLayoutTemplate>(() => {
    const saved = localStorage.getItem('kpims_layout_template') as ErpLayoutTemplate | null;
    return saved || 'HUB_WORKSPACE';
  });
  const [colorTheme, setColorTheme] = useState<ErpColorTheme>(() => {
    const saved = localStorage.getItem('kpims_color_theme') as ErpColorTheme | null;
    return saved || 'EMERALD_KOSAR';
  });
  const [isTemplateModalOpen, setIsTemplateModalOpen] = useState(false);

  const handleSelectTemplate = (tpl: ErpLayoutTemplate) => {
    setLayoutTemplate(tpl);
    localStorage.setItem('kpims_layout_template', tpl);
    if (tpl === 'ODOO_ENTERPRISE') {
      setColorTheme('ODOO_PLUM');
      localStorage.setItem('kpims_color_theme', 'ODOO_PLUM');
    } else if (tpl === 'HUB_WORKSPACE' || tpl === 'TABBED_WORKBENCH') {
      setColorTheme('EMERALD_KOSAR');
      localStorage.setItem('kpims_color_theme', 'EMERALD_KOSAR');
    }
  };

  const handleSelectColor = (clr: ErpColorTheme) => {
    setColorTheme(clr);
    localStorage.setItem('kpims_color_theme', clr);
  };

  const [initialVoucherType, setInitialVoucherType] = useState<VoucherType>('RECEIPT');
  const [initialPartId, setInitialPartId] = useState<string | undefined>(undefined);
  const [initialStageId, setInitialStageId] = useState<string | undefined>(undefined);
  const [isErpModalOpen, setIsErpModalOpen] = useState(false);
  const [isHelpModalOpen, setIsHelpModalOpen] = useState(false);
  const [isAdvancedWizardOpen, setIsAdvancedWizardOpen] = useState(false);
  const [wizardLaunchParams, setWizardLaunchParams] = useState<HelpWizardLaunchParams | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  // Git-Like Opt-In Cloud DB Update Checker & Cross-Machine Push/Pull Sync State
  const [autoCheckCloudUpdates, setAutoCheckCloudUpdates] = useState(false);
  const [cloudCheckIntervalSec, setCloudCheckIntervalSec] = useState(120);
  const [cloudSyncCheck, setCloudSyncCheck] = useState<CloudSyncCheckResult | null>(null);
  const [cloudSyncBusy, setCloudSyncBusy] = useState<'CHECK' | 'PUSH' | 'PULL' | null>(null);
  const [cloudSyncJob, setCloudSyncJob] = useState<DbSyncJobProgress | null>(null);
  const [dismissedRemoteHash, setDismissedRemoteHash] = useState<string | null>(null);
  const [cloudSyncToast, setCloudSyncToast] = useState<{ ok: boolean; text: string } | null>(null);

  const hasHydratedDataRef = useRef<boolean>(false);

  // Core Data (hydrated asynchronously from IndexedDB snapshot store on boot for fast, non-blocking offline startup)
  const [parts, setParts] = useState<Part[]>([]);
  useEffect(() => {
    if (parts.length > 0) {
      registerPartAliases(parts);
    }
  }, [parts]);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [routings, setRoutings] = useState<Routing[]>([]);
  const [transactions, setTransactions] = useState<InventoryTransaction[]>([]);
  const [dies, setDies] = useState<DieMold[]>([]);
  const [operators, setOperators] = useState<Operator[]>([]);
  const [halls, setHalls] = useState<FactoryHall[]>([]);
  const [plans, setPlans] = useState<ProductionPlan[]>([]);
  const [coils, setCoils] = useState<SapcoCoilReceipt[]>([]);
  const [coilsFetchError, setCoilsFetchError] = useState<string | null>(null);
  const [summary, setSummary] = useState<any>(null);

  // Instant non-blocking IndexedDB snapshot hydration (auto-migrates legacy localStorage snapshot once)
  useEffect(() => {
    let active = true;
    void loadErpSnapshotFromIdb().then(snap => {
      if (!active || !snap) return;
      if (snap.summary) setSummary((prev: any) => prev ?? snap.summary);
      if (snap.parts?.length) setParts(prev => (prev.length > 0 ? prev : snap.parts!));
      if (snap.machines?.length) setMachines(prev => (prev.length > 0 ? prev : snap.machines!));
      if (snap.routings?.length) setRoutings(prev => (prev.length > 0 ? prev : snap.routings!));
      if (snap.transactions?.length) setTransactions(prev => (prev.length > 0 ? prev : snap.transactions!));
      if (snap.dies?.length) setDies(prev => (prev.length > 0 ? prev : snap.dies!));
      if (snap.operators?.length) setOperators(prev => (prev.length > 0 ? prev : snap.operators!));
      if (snap.halls?.length) setHalls(prev => (prev.length > 0 ? prev : snap.halls!));
      if (snap.plans?.length) setPlans(prev => (prev.length > 0 ? prev : snap.plans!));
      if (snap.coils?.length) setCoils(prev => (prev.length > 0 ? prev : snap.coils!));
      if ((snap.parts?.length || 0) > 0 || (snap.machines?.length || 0) > 0) {
        hasHydratedDataRef.current = true;
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Active real factory user & customizable access level (persisted in localStorage, no password required)
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [currentUser, setCurrentUser] = useState<UserRoleProfile>(() => getActiveFactoryUser());

  useEffect(() => {
    const syncActiveUser = () => {
      setCurrentUser(getActiveFactoryUser());
    };
    window.addEventListener('kpims-users-updated', syncActiveUser);
    return () => window.removeEventListener('kpims-users-updated', syncActiveUser);
  }, []);

  const handleRoleChange = (role: UserRoleProfile['role']) => {
    const updated = updateActiveUserRole(role);
    setCurrentUser(updated);
  };

  const handleSelectUser = (uid: string) => {
    const nextUser = setActiveFactoryUser(uid);
    setCurrentUser(nextUser);
  };

  // Listen to Firebase Auth state (optional; does not override customized real factory user names)
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(
      auth,
      user => {
        setFirebaseUser(user);
      },
      () => {
        setFirebaseUser(null);
      }
    );
    return () => unsubscribe();
  }, []);

  // Cache-Tagging Metadata for Incremental Sub-Module Data Fetching
  const sliceFetchedAtRef = useRef<Partial<Record<ErpDataSliceTag, number>>>({});
  const dirtySlicesRef = useRef<Set<ErpDataSliceTag>>(new Set(ALL_ERP_SLICE_TAGS));
  const inFlightSlicesRef = useRef<Partial<Record<ErpDataSliceTag, Promise<void>>>>({});

  const markSlicesDirty = useCallback((tags: ErpCacheTagInput) => {
    for (const tag of resolveErpCacheTags(tags)) {
      dirtySlicesRef.current.add(tag);
    }
  }, []);

  /**
   * Incremental cache-tagged data loader.
   * Only fetches endpoints for tags that were explicitly requested & forced, marked dirty,
   * or exceeded their per-slice stale TTL — avoiding redundant full reloads of all 10 endpoints.
   */
  const loadAllData = useCallback(
    async (tags?: ErpCacheTagInput, options?: { force?: boolean }) => {
      const requestedTags = resolveErpCacheTags(tags);
      const force = Boolean(options?.force);
      const now = Date.now();

      const tagsToFetch = requestedTags.filter(tag => {
        if (force) return true;
        if (dirtySlicesRef.current.has(tag)) return true;
        const lastFetched = sliceFetchedAtRef.current[tag];
        if (!lastFetched) return true;
        return now - lastFetched > SLICE_STALE_TTL_MS[tag];
      });

      if (tagsToFetch.length === 0) {
        return;
      }

      if (!hasHydratedDataRef.current) {
        setLoading(true);
      }

      const uniqueById = <T extends { id?: string }>(items: T[]): T[] => {
        if (!Array.isArray(items)) return [];
        const map = new Map<string, T>();
        for (const item of items) {
          const key = (item?.id || '').trim();
          if (key) map.set(key, item);
        }
        return Array.from(map.values());
      };

      const snapshotPatch: Record<string, unknown> = {};

      const fetchSlice = async (tag: ErpDataSliceTag): Promise<void> => {
        const existingPromise = inFlightSlicesRef.current[tag];
        if (existingPromise && !force) {
          return existingPromise;
        }
        const fetchInit: RequestInit | undefined = force
          ? { cache: 'no-store', headers: { 'x-kpims-nocache': '1' } }
          : undefined;

        const task = (async () => {
          switch (tag) {
            case 'summary': {
              const res = await fetch('/api/inventory/summary', fetchInit).then(r => r.json());
              if (res?.success) {
                setSummary(res.data);
                snapshotPatch.summary = res.data;
              }
              break;
            }
            case 'transactions': {
              const res = await fetch('/api/inventory/transactions', fetchInit).then(r => r.json());
              if (res?.success) {
                const clean = uniqueById<InventoryTransaction>(res.data);
                setTransactions(clean);
                snapshotPatch.transactions = clean;
              }
              break;
            }
            case 'parts': {
              const res = await fetch('/api/parts', fetchInit).then(r => r.json());
              if (res?.success) {
                const clean = uniqueById<Part>(res.data);
                setParts(clean);
                snapshotPatch.parts = clean;
              }
              break;
            }
            case 'machines': {
              const res = await fetch('/api/machines', fetchInit).then(r => r.json());
              if (res?.success) {
                const clean = uniqueById<Machine>(res.data);
                setMachines(clean);
                snapshotPatch.machines = clean;
              }
              break;
            }
            case 'routings': {
              const res = await fetch('/api/routings', fetchInit).then(r => r.json());
              if (res?.success) {
                const clean = uniqueById<Routing>(res.data);
                setRoutings(clean);
                snapshotPatch.routings = clean;
              }
              break;
            }
            case 'dies': {
              const res = await fetch('/api/dies', fetchInit)
                .then(r => r.json())
                .catch(() => ({ success: false }));
              if (res?.success) {
                const clean = uniqueById<DieMold>(res.data);
                setDies(clean);
                snapshotPatch.dies = clean;
              }
              break;
            }
            case 'operators': {
              const res = await fetch('/api/operators', fetchInit)
                .then(r => r.json())
                .catch(() => ({ success: false }));
              if (res?.success) {
                const clean = uniqueById<Operator>(res.data);
                setOperators(clean);
                snapshotPatch.operators = clean;
              }
              break;
            }
            case 'halls': {
              const res = await fetch('/api/halls', fetchInit)
                .then(r => r.json())
                .catch(() => ({ success: false }));
              if (res?.success) {
                const clean = uniqueById<FactoryHall>(res.data);
                setHalls(clean);
                snapshotPatch.halls = clean;
              }
              break;
            }
            case 'plans': {
              const res = await fetch('/api/planning', fetchInit)
                .then(r => r.json())
                .catch(() => ({ success: false }));
              if (res?.success) {
                const clean = uniqueById<ProductionPlan>(res.data);
                setPlans(clean);
                snapshotPatch.plans = clean;
              }
              break;
            }
            case 'coils': {
              const res = await fetch('/api/sapco/coils', fetchInit)
                .then(async r => {
                  if (!r.ok) {
                    return {
                      success: false,
                      error: `خطای سرور در دریافت کلاف‌های ساپکو (HTTP ${r.status})`,
                    };
                  }
                  return r.json();
                })
                .catch(() => ({
                  success: false,
                  error: 'ارتباط با سرور برای دریافت فهرست کلاف‌های ساپکو برقرار نشد.',
                }));
              if (res?.success && Array.isArray(res.data)) {
                const clean = uniqueById<SapcoCoilReceipt>(res.data);
                setCoils(clean);
                setCoilsFetchError(null);
                snapshotPatch.coils = clean;
              } else {
                setCoilsFetchError(
                  res?.error || 'دریافت فهرست کلاف‌های ساپکو از سرور ناموفق بود.',
                );
              }
              break;
            }
          }

          sliceFetchedAtRef.current[tag] = Date.now();
          dirtySlicesRef.current.delete(tag);
        })().finally(() => {
          delete inFlightSlicesRef.current[tag];
        });

        inFlightSlicesRef.current[tag] = task;
        return task;
      };

      try {
        await Promise.all(tagsToFetch.map(tag => fetchSlice(tag)));

        if (Object.keys(snapshotPatch).length > 0) {
          void saveErpSnapshotPatchToIdb(snapshotPatch as Partial<ErpSnapshotBundle>);
        }
        hasHydratedDataRef.current = true;
      } catch (err) {
        console.warn('Network unavailable — loading factory data from IndexedDB offline snapshot:', err);
        try {
          const snap = await loadErpSnapshotFromIdb();
          if (snap) {
            if (snap.summary && tagsToFetch.includes('summary')) setSummary(snap.summary);
            if (snap.transactions && tagsToFetch.includes('transactions'))
              setTransactions(uniqueById(snap.transactions));
            if (snap.parts && tagsToFetch.includes('parts')) setParts(uniqueById(snap.parts));
            if (snap.machines && tagsToFetch.includes('machines'))
              setMachines(uniqueById(snap.machines));
            if (snap.routings && tagsToFetch.includes('routings'))
              setRoutings(uniqueById(snap.routings));
            if (snap.dies && tagsToFetch.includes('dies')) setDies(uniqueById(snap.dies));
            if (snap.operators && tagsToFetch.includes('operators'))
              setOperators(uniqueById(snap.operators));
            if (snap.halls && tagsToFetch.includes('halls')) setHalls(uniqueById(snap.halls));
            if (snap.plans && tagsToFetch.includes('plans')) setPlans(uniqueById(snap.plans));
            if (snap.coils && tagsToFetch.includes('coils')) setCoils(uniqueById(snap.coils));
          }
        } catch {
          // ignore
        }
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Scoped refresh helpers so child modules only trigger fetches for their relevant cache tags
  const refreshAllForce = useCallback(() => loadAllData('all', { force: true }), [loadAllData]);
  const refreshPlanningSlices = useCallback(
    () => loadAllData(['plans', 'summary'], { force: true }),
    [loadAllData],
  );
  const refreshProductionSlices = useCallback(
    () => loadAllData(['summary', 'transactions', 'plans'], { force: true }),
    [loadAllData],
  );
  const refreshInventorySlices = useCallback(
    () => loadAllData(['summary', 'transactions', 'coils'], { force: true }),
    [loadAllData],
  );
  const refreshMasterDataSlices = useCallback(
    () => loadAllData('master_data', { force: true }),
    [loadAllData],
  );
  const refreshSapcoSlices = useCallback(
    () => loadAllData(['coils', 'summary'], { force: true }),
    [loadAllData],
  );

  useEffect(() => {
    let cancelled = false;
    let idleHandle: number | null = null;
    const stopPrefetcher = startBackgroundPrefetcher(activeTab);

    // ENG-5: Critical-path startup loads ONLY /api/inventory/summary and /api/parts first
    loadAllData(['summary', 'parts'], { force: true })
      .then(() => {
        if (cancelled) return;
        const loadDeferredSlices = () => {
          if (cancelled) return;
          void loadAllData(
            ['transactions', 'machines', 'routings', 'dies', 'operators', 'halls', 'plans', 'coils'],
            { force: false }
          );
        };
        const win = window as unknown as {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        };
        if (typeof win.requestIdleCallback === 'function') {
          idleHandle = win.requestIdleCallback(loadDeferredSlices, { timeout: 2200 });
        } else {
          idleHandle = window.setTimeout(loadDeferredSlices, 400);
        }
      })
      .catch(() => {
        if (cancelled) return;
      });

    const handlePartsImported = () => {
      markSlicesDirty(['parts', 'summary']);
      void loadAllData(['parts', 'summary'], { force: true });
    };

    const handleWipUpdated = () => {
      markSlicesDirty(['summary', 'transactions', 'plans']);
      void loadAllData(['summary', 'transactions', 'plans'], { force: true });
    };

    const handleCacheInvalidate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tags?: ErpCacheTagInput }>).detail;
      const targetTags = detail?.tags || 'all';
      markSlicesDirty(targetTags);
      void loadAllData(targetTags, { force: true });
    };

    window.addEventListener('kpims-parts-imported', handlePartsImported);
    window.addEventListener('kpims-wip-updated', handleWipUpdated);
    window.addEventListener(ERP_CACHE_INVALIDATE_EVENT, handleCacheInvalidate);
    return () => {
      cancelled = true;
      stopPrefetcher();
      if (idleHandle !== null) {
        const win = window as unknown as { cancelIdleCallback?: (id: number) => void };
        if (typeof win.cancelIdleCallback === 'function') {
          win.cancelIdleCallback(idleHandle);
        } else {
          window.clearTimeout(idleHandle);
        }
      }
      window.removeEventListener('kpims-parts-imported', handlePartsImported);
      window.removeEventListener('kpims-wip-updated', handleWipUpdated);
      window.removeEventListener(ERP_CACHE_INVALIDATE_EVENT, handleCacheInvalidate);
    };
  }, [loadAllData, markSlicesDirty]);

  // Track navigation history & ensure active module slices are hydrated on tab switch
  useEffect(() => {
    recordModuleNavigation(activeTab);
    if (activeTab === 'machines' || activeTab === 'master_data') {
      void loadAllData(['machines', 'routings', 'dies', 'operators', 'halls'], { force: false });
    } else if (activeTab === 'sapco' || activeTab === 'inventory') {
      void loadAllData(['transactions', 'coils'], { force: false });
    } else if (activeTab === 'planning' || activeTab === 'production' || activeTab === 'wip') {
      void loadAllData(['plans', 'machines', 'routings'], { force: false });
    }
  }, [activeTab, loadAllData]);

  // Hydrate browser-persisted DB credentials to backend if needed & read sync preference
  useEffect(() => {
    let active = true;
    syncSavedDbSettingsWithBackend()
      .then(result => {
        if (!active) return;
        if (typeof result.autoCheckCloudUpdates === 'boolean') {
          setAutoCheckCloudUpdates(result.autoCheckCloudUpdates);
        }
        if (typeof result.cloudCheckIntervalSec === 'number') {
          setCloudCheckIntervalSec(result.cloudCheckIntervalSec);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleCheckCloudUpdates = useCallback(async (force = false) => {
    setCloudSyncBusy('CHECK');
    try {
      const res = await fetch(`/api/db/sync/check${force ? '?force=true' : ''}`);
      const json = await res.json();
      if (json?.success && json.data) {
        setCloudSyncCheck(json.data);
        if (force && json.data.state === 'IN_SYNC') {
          setCloudSyncToast({ ok: true, text: json.data.messageFa });
        }
      }
    } catch {
      // Keep UI responsive silently on transient offline failures
    } finally {
      setCloudSyncBusy(null);
    }
  }, []);

  // Periodic background manifest check ONLY when user opted-in with checkbox
  useEffect(() => {
    if (!autoCheckCloudUpdates) return;

    const initialTimer = window.setTimeout(() => {
      if (!document.hidden) {
        handleCheckCloudUpdates(false);
      }
    }, 1500);

    const intervalMs = Math.max(30, cloudCheckIntervalSec) * 1000;
    const intervalId = window.setInterval(() => {
      if (!document.hidden) {
        handleCheckCloudUpdates(false);
      }
    }, intervalMs);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
  }, [autoCheckCloudUpdates, cloudCheckIntervalSec, handleCheckCloudUpdates]);

  // Auto-dismiss transient toast banner after 7s
  useEffect(() => {
    if (!cloudSyncToast) return;
    const timer = window.setTimeout(() => setCloudSyncToast(null), 7000);
    return () => window.clearTimeout(timer);
  }, [cloudSyncToast]);

  const handleToggleAutoCloudCheck = useCallback(
    async (enabled: boolean, intervalSec?: number) => {
      const nextInterval = intervalSec ?? cloudCheckIntervalSec;
      setAutoCheckCloudUpdates(enabled);
      if (typeof intervalSec === 'number') {
        setCloudCheckIntervalSec(intervalSec);
      }
      saveDbConnectionSettings({
        autoCheckCloudUpdates: enabled,
        cloudCheckIntervalSec: nextInterval,
      });
      try {
        const res = await fetch('/api/db/config', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            autoCheckCloudUpdates: enabled,
            cloudCheckIntervalSec: nextInterval,
          }),
        });
        const json = await res.json();
        if (json?.success && enabled) {
          await handleCheckCloudUpdates(true);
        }
      } catch {
        // ignore transient save error
      }
    },
    [cloudCheckIntervalSec, handleCheckCloudUpdates]
  );

  const handleCloudPush = useCallback(async (customDeviceLabel?: string) => {
    setCloudSyncBusy('PUSH');
    try {
      const finalJob = await runAsyncDbSyncJob({
        endpoint: '/api/db/sync/push',
        body: customDeviceLabel ? { deviceLabel: customDeviceLabel } : {},
        onProgress: job => setCloudSyncJob(job),
      });
      setCloudSyncJob(finalJob);
      const resData = (finalJob.result || {}) as Record<string, any>;
      if (resData.checkResult) setCloudSyncCheck(resData.checkResult as CloudSyncCheckResult);
      setDismissedRemoteHash(null);
      const msg =
        (typeof resData.message === 'string' && resData.message) ||
        finalJob.message ||
        'آپلود داده‌ها به دیتابیس آنلاین انجام شد.';
      const hasWarn = Boolean(resData.relationalSyncWarning) || (finalJob.warnings?.length || 0) > 0;
      setCloudSyncToast({
        ok: !hasWarn,
        text: msg,
      });
      return { ok: !hasWarn, message: msg };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در آپلود به دیتابیس آنلاین (Push)';
      setCloudSyncToast({
        ok: false,
        text: msg,
      });
      return { ok: false, message: msg };
    } finally {
      setCloudSyncBusy(null);
    }
  }, []);

  const handleCloudPull = useCallback(async () => {
    setCloudSyncBusy('PULL');
    try {
      const finalJob = await runAsyncDbSyncJob({
        endpoint: '/api/db/sync/pull',
        onProgress: job => setCloudSyncJob(job),
      });
      setCloudSyncJob(finalJob);
      const resData = (finalJob.result || {}) as Record<string, any>;
      if (resData.checkResult) setCloudSyncCheck(resData.checkResult as CloudSyncCheckResult);
      setDismissedRemoteHash(null);
      (window as unknown as { __kpimsClearApiCache?: () => void }).__kpimsClearApiCache?.();
      await loadAllData('all', { force: true });
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated', { detail: { type: 'CLOUD_PULL' } }));
      const warnText = resData.localPgWarning ? ` (هشدار دیتابیس محلی: ${resData.localPgWarning})` : '';
      const baseMsg =
        (typeof resData.message === 'string' && resData.message) ||
        finalJob.message ||
        'دریافت نسخه آنلاین با موفقیت انجام شد.';
      const msg = `${baseMsg}${warnText}`;
      const hasWarn = Boolean(resData.localPgWarning) || (finalJob.warnings?.length || 0) > 0;
      setCloudSyncToast({ ok: !hasWarn, text: msg });
      return { ok: !hasWarn, message: msg };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در به‌روزرسانی دیتابیس محلی از آنلاین (Pull)';
      setCloudSyncToast({
        ok: false,
        text: msg,
      });
      return { ok: false, message: msg };
    } finally {
      setCloudSyncBusy(null);
    }
  }, [loadAllData]);

  // Resume any in-flight DB sync job if the page was refreshed mid-upload
  useEffect(() => {
    let active = true;
    fetchLatestDbSyncJob()
      .then(async job => {
        if (!active || !job || job.status !== 'RUNNING') return;
        setCloudSyncJob(job);
        if (job.kind === 'PUSH') setCloudSyncBusy('PUSH');
        else if (job.kind === 'PULL') setCloudSyncBusy('PULL');
        try {
          const finalJob = await pollDbSyncJobUntilDone(job.id, updated => {
            if (active) setCloudSyncJob(updated);
          });
          if (!active) return;
          const resData = (finalJob.result || {}) as Record<string, any>;
          if (resData.checkResult) setCloudSyncCheck(resData.checkResult as CloudSyncCheckResult);
          if (finalJob.kind === 'PULL') {
            (window as unknown as { __kpimsClearApiCache?: () => void }).__kpimsClearApiCache?.();
            await loadAllData('all', { force: true });
            window.dispatchEvent(new CustomEvent('kpims-master-data-updated', { detail: { type: 'CLOUD_PULL' } }));
          }
          setCloudSyncToast({
            ok: (finalJob.warnings?.length || 0) === 0,
            text: finalJob.message || 'عملیات همگام‌سازی کامل شد.',
          });
        } catch (err) {
          if (!active) return;
          setCloudSyncToast({
            ok: false,
            text: err instanceof Error ? err.message : 'خطا در پیگیری عملیات همگام‌سازی',
          });
        } finally {
          if (active) setCloudSyncBusy(null);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [loadAllData]);

  // Global Ctrl+Space Shortcut for Context-Aware AI Assistant (Upgrade 5)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.code === 'Space') {
        e.preventDefault();
        setIsAiModalOpen(prev => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);



  // Handle Voucher Submission with Local-First IndexedDB Persistence + Optimistic UI & Automatic Rollback
  const handleSubmitVoucher = async (payload: any) => {
    const previousTransactions = transactions;
    const previousSummary = summary;
    let idempotencyKey = '';
    let optimisticTxId = '';

    try {
      const part = parts.find(p => p.id === payload?.partId || p.code === payload?.partCode);
      const qty = Math.abs(Number(payload?.quantity || 0));
      const unitWeight = Number(part?.weightPerUnitKg || 1);
      const weightKg = Number(payload?.quantityKg || (part?.unit === 'KG' ? qty : Number((qty * unitWeight).toFixed(3))));
      const txType = String(payload?.type || payload?.documentType || 'RECEIPT_RAW_MATERIAL');

      const docTypeMap: Record<string, string> = {
        RAW_RECEIPT: 'RECEIPT_RAW_MATERIAL',
        PRODUCTION_OUTPUT: 'RECEIPT_FINISHED_GOODS',
        CUSTOMER_SHIPMENT: 'DELIVERY_CUSTOMER',
        SCRAP: 'ISSUE_RAW_MATERIAL',
        STAGE_TRANSFER: 'TRANSFER',
        RETURN_FROM_CUSTOMER: 'RECEIPT_FINISHED_GOODS',
        RETURN_TO_SUPPLIER: 'ISSUE_RAW_MATERIAL',
        ADJUSTMENT_PLUS: 'ADJUSTMENT',
        ADJUSTMENT_MINUS: 'ADJUSTMENT',
      };
      const resolvedDocType = docTypeMap[txType] || payload?.documentType || 'ADJUSTMENT';
      const signedLineQty = txType === 'ADJUSTMENT_MINUS' ? -qty : qty;
      const signedLineKg = txType === 'ADJUSTMENT_MINUS' ? -weightKg : weightKg;
      idempotencyKey =
        payload?.idempotencyKey ||
        `VOUCHER-${resolvedDocType}-${payload?.partId || 'PART'}-${qty}-${Date.now()}`;

      const docPayload = Array.isArray(payload?.lines)
        ? {
            ...payload,
            documentType: resolvedDocType,
            warehouseId: payload.warehouseId || 'WH-RAW',
            autoPost: true,
            idempotencyKey,
            user: { uid: currentUser.uid, displayName: currentUser.displayName },
          }
        : {
            documentType: resolvedDocType,
            warehouseId: payload?.warehouseId || (resolvedDocType.includes('FINISHED') || resolvedDocType.includes('CUSTOMER') ? 'WH-FG' : 'WH-RAW'),
            targetWarehouseId: resolvedDocType === 'TRANSFER' ? payload?.targetWarehouseId || 'WH-WIP' : undefined,
            ownership: payload?.ownership || 'COMPANY_OWNED',
            referenceNumber: payload?.referenceDoc || payload?.referenceNumber,
            adjustmentReason: payload?.notes || payload?.scrapReason,
            auditNote: payload?.notes,
            autoPost: true,
            idempotencyKey,
            user: { uid: currentUser.uid, displayName: currentUser.displayName },
            lines: [
              {
                lineNumber: 1,
                partId: payload?.partId || part?.id,
                partCode: part?.code || payload?.partCode,
                partName: part?.name || payload?.partName,
                quantity: signedLineQty,
                unit: part?.unit || 'PCS',
                quantityKg: signedLineKg,
                ownership: payload?.ownership || 'COMPANY_OWNED',
                qualityStatus: 'AVAILABLE',
                notes: payload?.notes,
              },
            ],
          };

      const bodyText = JSON.stringify(docPayload);
      const firstLine = Array.isArray(docPayload.lines) ? docPayload.lines[0] : null;
      optimisticTxId = `OPT-${idempotencyKey}`;
      const nowIso = new Date().toISOString();

      // 1. Persist transaction into local IndexedDB Outbox FIRST (status: 'PENDING')
      recordLocalTransactionPending({
        url: '/api/inventory/documents',
        method: 'POST',
        bodyText,
        contentType: 'application/json',
        idempotencyKey,
        labelFa: 'ثبت سند انبار / حواله',
        referenceHint: `${firstLine?.partCode || part?.code || docPayload.referenceNumber || resolvedDocType} (${Math.abs(Number(firstLine?.quantity ?? qty))})`,
        optimisticTxId,
      });

      // 2. Optimistic UI Update BEFORE API call so the user feels instant document posting
      const optimisticTx: InventoryTransaction = {
        id: optimisticTxId,
        voucherNumber: 'در حال همگام‌سازی...',
        voucherType: (payload?.type as VoucherType) || 'RECEIPT',
        partId: String(firstLine?.partId || part?.id || ''),
        partCode: String(firstLine?.partCode || part?.code || '—'),
        partName: String(firstLine?.partName || part?.name || 'سند انبار'),
        stageId: String(docPayload.warehouseId || 'WH-RAW'),
        stageName: docPayload.warehouseId === 'WH-FG' ? 'انبار محصول نهایی' : 'انبار مواد اولیه',
        targetStageId: docPayload.targetWarehouseId,
        quantity: Number(firstLine?.quantity ?? signedLineQty),
        unit: (firstLine?.unit || part?.unit || 'PCS') as InventoryTransaction['unit'],
        quantityKg: Number(firstLine?.quantityKg ?? signedLineKg),
        referenceDoc: docPayload.referenceNumber,
        operatorName: currentUser.displayName,
        status: 'CONFIRMED',
        notes: docPayload.auditNote || payload?.notes,
        createdByUid: currentUser.uid,
        createdByName: currentUser.displayName,
        syncStatus: 'PENDING',
        createdAt: nowIso,
      };

      setTransactions(prev => [optimisticTx, ...prev]);
      setSummary((prev: any) =>
        prev
          ? {
              ...prev,
              totalTransactions: (Number(prev.totalTransactions) || 0) + 1,
            }
          : prev,
      );

      // 3. Dispatch to Local-First backend API (bypassing main.tsx auto-queue to avoid duplicate outbox entry)
      const res = await fetch('/api/inventory/documents', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
          'X-Offline-Queue-Bypass': '1',
        },
        body: bodyText,
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.success) {
        const errMsg = data?.error || 'خطا در ثبت قطعی سند در سرور';
        // Rollback Optimistic UI changes immediately on server rejection
        setTransactions(previousTransactions);
        setSummary(previousSummary);
        markLocalTransactionFailed(idempotencyKey, errMsg, {
          keepPending: res.status === 503 || (typeof navigator !== 'undefined' && !navigator.onLine),
        });
        return { success: false, message: errMsg };
      }

      // 4. Mark IndexedDB record as 'SYNCED' and promote optimistic row to synced state
      const serverDocNumber =
        data?.data?.documentNumber || data?.data?.voucherNumber || data?.documentNumber || 'ثبت شد';
      markLocalTransactionSynced(idempotencyKey, { serverDocumentNumber: serverDocNumber });

      setTransactions(prev =>
        prev.map(tx =>
          tx.id === optimisticTxId
            ? {
                ...tx,
                id: data?.data?.id || tx.id,
                voucherNumber: serverDocNumber,
                syncStatus: 'SYNCED',
              }
            : tx,
        ),
      );

      // Refresh authoritative slices silently without blocking the instant confirmation
      void loadAllData(['summary', 'transactions', 'coils'], { force: true });
      return { success: true, message: data.message };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'خطای ارتباط با سرور';
      // Rollback Optimistic UI changes cleanly on network/unexpected failure
      setTransactions(previousTransactions);
      setSummary(previousSummary);
      if (idempotencyKey) {
        const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
        markLocalTransactionFailed(
          idempotencyKey,
          isOffline
            ? 'اتصال شبکه قطع است — سند در صف آفلاین IndexedDB ذخیره شد و پس از اتصال خودکار ارسال می‌شود.'
            : errMsg,
          { keepPending: isOffline },
        );
      }
      return {
        success: false,
        message:
          typeof navigator !== 'undefined' && !navigator.onLine
            ? 'اتصال شبکه قطع است؛ سند در صف آفلاین IndexedDB ذخیره شد و با برقراری اتصال همگام‌سازی می‌شود.'
            : errMsg,
      };
    }
  };
  const handleSavePart = async (partData: Partial<Part>) => {
    if (partData.id) {
      setParts(prev =>
        prev.map(p =>
          p.id === partData.id
            ? {
                ...p,
                ...partData,
                isVIP: partData.isVIP !== undefined ? partData.isVIP : partData.isPinned ?? p.isVIP,
                isPinned:
                  partData.isPinned !== undefined ? partData.isPinned : partData.isVIP ?? p.isPinned,
              }
            : p
        )
      );
    }
    try {
      const res = await fetch('/api/parts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(partData),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ثبت قطعه');
      await loadAllData(['parts', 'summary'], { force: true });
      window.dispatchEvent(
        new CustomEvent('kpims-master-data-updated', {
          detail: {
            type: 'PART',
            part: data.data || partData,
            oldCode: partData.id ? parts.find(p => p.id === partData.id)?.code : undefined,
            cascadeSummary: data.cascadeSummary,
          },
        }),
      );
      return { success: true, message: data.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در ثبت قطعه';
      return { success: false, error: msg };
    }
  };

  const handleSaveMachine = async (mchData: Partial<Machine>) => {
    try {
      const res = await fetch('/api/machines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mchData),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ثبت ماشین');
      await loadAllData(['machines'], { force: true });
      return { success: true, message: data.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در ثبت ماشین';
      return { success: false, error: msg };
    }
  };

  const handleSaveDie = async (dieData: Partial<DieMold>) => {
    try {
      const res = await fetch('/api/dies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(dieData),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ثبت قالب');
      await loadAllData(['dies'], { force: true });
      return { success: true, message: data.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در ثبت قالب';
      return { success: false, error: msg };
    }
  };

  const handleDeleteDie = async (id: string) => {
    try {
      const res = await fetch(`/api/dies/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در حذف قالب');
      await loadAllData(['dies'], { force: true });
      return { success: true, message: data.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در حذف قالب';
      return { success: false, error: msg };
    }
  };

  const handleSaveOperator = async (opData: Partial<Operator>) => {
    try {
      const res = await fetch('/api/operators', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(opData),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ثبت اپراتور');
      await loadAllData(['operators'], { force: true });
      return { success: true, message: data.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در ثبت اپراتور';
      return { success: false, error: msg };
    }
  };

  const handleDeleteOperator = async (opId: string) => {
    try {
      const res = await fetch(`/api/operators/${opId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در حذف اپراتور');
      await loadAllData(['operators'], { force: true });
      return { success: true, message: data.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در حذف اپراتور';
      return { success: false, error: msg };
    }
  };

  const handleSaveHall = async (hallData: Partial<FactoryHall>) => {
    try {
      const res = await fetch('/api/halls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(hallData),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ثبت سالن');
      await loadAllData(['halls'], { force: true });
      return { success: true, message: data.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در ثبت سالن';
      return { success: false, error: msg };
    }
  };

  const handleSaveRouting = async (routingData: Partial<Routing>) => {
    try {
      const res = await fetch('/api/routings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(routingData),
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در ثبت مسیر تولید');
      await loadAllData(['routings'], { force: true });
      return { success: true, message: data.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در ثبت مسیر تولید';
      return { success: false, error: msg };
    }
  };

  const handleDeleteRouting = async (routingId: string) => {
    try {
      const res = await fetch(`/api/routings/${routingId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || 'خطا در حذف مسیر');
      await loadAllData(['routings'], { force: true });
      return { success: true, message: data.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'خطا در حذف مسیر';
      return { success: false, error: msg };
    }
  };

  // Demo Data Reset & Clean Handlers
  const handleSeedDemo = async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/demo-data/seed', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        await loadAllData('all', { force: true });
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleCleanDemo = async () => {
    try {
      setLoading(true);
      const res = await fetch('/api/demo-data/clean', {
        method: 'POST',
        headers: { 'x-erp-role': currentUser.role },
      });
      const data = await res.json();
      if (data.success) {
        clearAllClientDemoAndOperationalCaches();
        await loadAllData('all', { force: true });
        window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
        window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleOpenVoucherWithType = (type: string, partId?: string, stageId?: string) => {
    setInitialVoucherType(type as VoucherType);
    setInitialPartId(partId);
    setInitialStageId(stageId);
    setActiveTab('production');
    setProductionViewMode('VOUCHERS');
    router.navigate({ tab: 'production', productionViewMode: 'VOUCHERS', moId: null });
  };

  const handleDeepNavigate = (
    tab: any,
    subTab?: any,
    actionModal?: 'RECEIPT' | 'ISSUE' | 'RETURN' | 'TRANSFER',
    docQuery?: string | null,
    moId?: string | null,
  ) => {
    const rawSub = typeof subTab === 'string' ? subTab : undefined;
    let resolvedTab: TabKey = 'dashboard';

    if (tab === 'vouchers') {
      resolvedTab = 'production';
      setActiveTab('production');
      setProductionViewMode('VOUCHERS');
      router.navigate({ tab: 'production', productionViewMode: 'VOUCHERS', docQuery: docQuery ?? null, moId: null });
    } else if (tab === 'parts') {
      resolvedTab = 'master_data';
      setActiveTab('master_data');
      setActiveMasterSubSection('PARTS');
      router.navigate({ tab: 'master_data', masterSubSection: 'PARTS', docQuery: docQuery ?? null, moId: null });
    } else if (tab === 'bom') {
      resolvedTab = 'master_data';
      setActiveTab('master_data');
      setActiveMasterSubSection('BOM');
      router.navigate({ tab: 'master_data', masterSubSection: 'BOM', docQuery: docQuery ?? null, moId: null });
    } else if (tab === 'audit') {
      resolvedTab = 'reports';
      setActiveTab('reports');
      router.navigate({ tab: 'reports', docQuery: docQuery ?? null, moId: null });
    } else if (tab === 'mrp') {
      resolvedTab = 'planning';
      setActiveTab('planning');
      setActivePlanningSubTab('mrp');
      router.navigate({ tab: 'planning', planningSubTab: 'mrp', docQuery: docQuery ?? null, moId: null });
    } else if (tab === 'users' || tab === 'settings') {
      resolvedTab = 'settings';
      const settingsTarget: 'rbac' | 'db_architecture' | 'data_integrity' | 'offline_outbox' =
        rawSub === 'db_architecture' || rawSub === 'db'
          ? 'db_architecture'
          : rawSub === 'offline_outbox' || rawSub === 'outbox'
            ? 'offline_outbox'
            : rawSub === 'data_integrity' || rawSub === 'integrity' || rawSub === 'cleanup'
              ? 'data_integrity'
              : 'rbac';
      setActiveTab('settings');
      setActiveSettingsSubTab(settingsTarget);
      router.navigate({ tab: 'settings', settingsSubTab: settingsTarget, moId: null });
    } else if (tab === 'master_data') {
      resolvedTab = 'master_data';
      const masterTarget = (rawSub || 'PARTS') as MasterSubSection;
      setActiveTab('master_data');
      setActiveMasterSubSection(masterTarget);
      router.navigate({ tab: 'master_data', masterSubSection: masterTarget, docQuery: docQuery ?? null, moId: null });
    } else if (tab === 'planning') {
      resolvedTab = 'planning';
      const planMap: Record<string, PlanningSubTabKey> = {
        mrp: 'mrp',
        MRP: 'mrp',
        capacity_planning: 'capacity_planning',
        CAPACITY: 'capacity_planning',
        approved_plans: 'approved_plans',
        PROPOSALS: 'recommendations',
        recommendations: 'recommendations',
        RECOMMENDATIONS: 'recommendations',
        daily_schedule: 'daily_schedule',
        orders: 'orders',
        consumables: 'consumables',
        dashboard: 'dashboard',
        workflow_doc: 'workflow_doc',
        WORKFLOW_DOC: 'workflow_doc',
        erp_workbench: 'erp_workbench',
      };
      const planTarget = (rawSub && planMap[rawSub]) || 'erp_workbench';
      setActiveTab('planning');
      setActivePlanningSubTab(planTarget);
      router.navigate({ tab: 'planning', planningSubTab: planTarget, docQuery: docQuery ?? null, moId: null });
    } else if (tab === 'contracts') {
      resolvedTab = 'contracts';
      const contractsTarget: 'CONTRACTS_QUOTAS' | 'CUSTOMER_ORDERS' =
        rawSub === 'CUSTOMER_ORDERS' ? 'CUSTOMER_ORDERS' : 'CONTRACTS_QUOTAS';
      setActiveTab('contracts');
      router.navigate({ tab: 'contracts', contractsSubTab: contractsTarget, docQuery: docQuery ?? null, moId: null });
    } else if (tab === 'machines') {
      resolvedTab = 'machines';
      const mchTarget = (rawSub || 'machines') as MachineSubTabKey;
      setActiveTab('machines');
      setActiveMachineSubTab(mchTarget);
      router.navigate({ tab: 'machines', machineSubTab: mchTarget, docQuery: docQuery ?? null, moId: null });
    } else if (tab === 'production') {
      resolvedTab = 'production';
      setActiveTab('production');
      if (rawSub === 'VOUCHERS') {
        setProductionViewMode('VOUCHERS');
        router.navigate({ tab: 'production', productionViewMode: 'VOUCHERS', docQuery: docQuery ?? null, moId: null });
      } else {
        const prodTarget = (rawSub || 'MULTI_PART_SCHEDULER') as ProductionWorkbenchSubTab;
        setProductionViewMode('ERP_WORKBENCH');
        setActiveProductionModuleTab(prodTarget);
        router.navigate({
          tab: 'production',
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: prodTarget,
          docQuery: docQuery ?? null,
          moId: moId ?? null,
        });
      }
    } else if (tab === 'wip') {
      resolvedTab = 'wip';
      const wipMap: Record<string, any> = {
        ORDERS: 'ORDERS',
        BOTTLENECK: 'BOTTLENECK',
        TRACEABILITY: 'TRACEABILITY',
        DASHBOARD: 'DASHBOARD',
        TRANSFERS: 'TRANSFERS',
        STAGES: 'STAGES',
        UNIFIED_DIRECTORY: 'UNIFIED_DIRECTORY',
      };
      const wipTarget = (rawSub && wipMap[rawSub]) || 'ORDERS';
      setActiveTab('wip');
      router.navigate({ tab: 'wip', wipSubTab: wipTarget, docQuery: docQuery ?? null, moId: moId ?? null });
    } else if (tab === 'reports') {
      resolvedTab = 'reports';
      const reportTarget = rawSub ? rawSub.toLowerCase() : 'plan_vs_actual';
      setActiveTab('reports');
      setActiveReportSubTab(reportTarget);
      router.navigate({ tab: 'reports', reportSubTab: reportTarget, docQuery: docQuery ?? null, moId: null });
    } else if (tab === 'inventory') {
      resolvedTab = 'inventory';
      const invMap: Record<string, InventorySubTab> = {
        DASHBOARD: 'DASHBOARD',
        INQUIRY: 'INQUIRY',
        STOCK: 'INQUIRY',
        MOVEMENT: 'MOVEMENT',
        COILS: 'COILS',
        ALERTS: 'ALERTS',
        CONTRACTS: 'CONTRACTS',
        CUSTOM_REPORTS: 'CUSTOM_REPORTS',
        IMPORT_EXPORT: 'IMPORT_EXPORT',
        SAPCO: 'SAPCO',
        STAGES: 'STAGES',
        QUALITY: 'QUALITY_QM',
        QUALITY_QM: 'QUALITY_QM',
      };
      const invTarget = (rawSub && invMap[rawSub]) || 'DASHBOARD';
      setActiveTab('inventory');
      setActiveInventorySubTab(invTarget);
      router.navigate({ tab: 'inventory', inventorySubTab: invTarget, docQuery: docQuery ?? null, moId: null });
    } else {
      resolvedTab = tab;
      setActiveTab(resolvedTab);
      router.navigate({ tab: resolvedTab, docQuery: docQuery ?? null, moId: moId ?? null });
    }

    if (actionModal) {
      setPendingInventoryModal(actionModal);
    }
  };

  const handleSubModuleNavigate = (tab: TabKey, navParams?: SubModuleNavParams) => {
    setActiveTab(tab);
    if (!navParams) {
      router.navigate({ tab, moId: null });
      return;
    }
    if (navParams.inventorySubTab) setActiveInventorySubTab(navParams.inventorySubTab);
    if (navParams.productionViewMode) setProductionViewMode(navParams.productionViewMode);
    if (navParams.productionModuleTab) setActiveProductionModuleTab(navParams.productionModuleTab);
    if (navParams.planningSubTab) setActivePlanningSubTab(navParams.planningSubTab);
    if (navParams.machineSubTab) setActiveMachineSubTab(navParams.machineSubTab);
    if (navParams.masterSubSection) setActiveMasterSubSection(navParams.masterSubSection);
    router.navigate({
      tab,
      inventorySubTab: navParams.inventorySubTab,
      productionViewMode: navParams.productionViewMode,
      productionModuleTab: navParams.productionModuleTab,
      planningSubTab: navParams.planningSubTab,
      machineSubTab: navParams.machineSubTab,
      masterSubSection: navParams.masterSubSection,
      moId: null,
    });
  };

  const handleExecuteAiAction = (action: AiActionPayload) => {
    // Explicitly reset any pending inventory modal popups
    setPendingInventoryModal(null);

    if (action.actionType === 'OPEN_RECEIPT') {
      if (action.prefillReceipt) {
        setAiReceiptDraft(action.prefillReceipt);
      }
      handleDeepNavigate('inventory', 'DASHBOARD', 'RECEIPT');
    } else if (action.actionType === 'OPEN_ISSUE') {
      if (action.prefillIssue) {
        setAiIssueDraft(action.prefillIssue);
      }
      handleDeepNavigate('inventory', 'DASHBOARD', 'ISSUE');
    } else if (action.actionType === 'OPEN_CREATE_MO') {
      handleDeepNavigate('production', 'MANUFACTURING_ORDERS_LIST');
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('kpims:contextual-action', { detail: { actionType: 'OPEN_CREATE_MO' } }));
      }, 120);
    } else if (action.actionType === 'OPEN_TRACK_ORDER') {
      router.navigate({
        tab: 'production',
        productionViewMode: 'ERP_WORKBENCH',
        productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
        moId: action.moId || null,
        docQuery: action.docQuery || action.matchedPartName || null,
      });
    } else if (action.actionType === 'OPEN_HEAT_TRACEABILITY') {
      router.navigate({
        tab: 'sapco',
        docQuery: action.docQuery || null,
      });
    } else if (action.actionType === 'CHECK_REORDER') {
      handleDeepNavigate('inventory', 'ALERTS');
    } else if (action.actionType === 'NAVIGATE' && action.targetTab) {
      if (action.targetTab === 'reports' && action.targetSubTab) {
        router.navigate({
          tab: 'reports',
          reportSubTab: action.targetSubTab,
          moId: null,
          docQuery: action.docQuery || null,
        });
      } else {
        handleDeepNavigate(action.targetTab as TabKey, action.targetSubTab);
      }
    } else if (action.actionType === 'QUERY_STOCK') {
      router.navigate({
        tab: 'inventory',
        inventorySubTab: 'INQUIRY',
        docQuery: action.docQuery || action.matchedPartName || null,
      });
    } else if (action.actionType === 'ANALYSIS_ANSWER' && action.targetTab) {
      router.navigate({
        tab: action.targetTab as TabKey,
        moId: action.moId || null,
        docQuery: action.docQuery || null,
      });
    }
  };

  // Compute top-level reorder alert summary counts for Navbar & Sidebar badges
  const stageBalancesList: any[] = summary?.stageBalances || [];
  let reorderAlertsCount = 0;
  let criticalAlertsCount = 0;
  parts.forEach(part => {
    if (typeof part.minStock === 'number' && part.minStock > 0) {
      const matchingStages = stageBalancesList.filter(
        sb => (sb.partId === part.id || sb.partCode === part.code) && sb.stageId !== 'STAGE_SCRAP_YARD'
      );
      const currentStock = matchingStages.reduce(
        (sum, sb) => sum + (part.unit === 'KG' ? sb.totalKg || sb.usableQty : sb.usableQty),
        0
      );
      if (currentStock < part.minStock) {
        reorderAlertsCount++;
        const coverage = Math.round((currentStock / part.minStock) * 100);
        if (currentStock <= 0 || coverage <= 25) {
          criticalAlertsCount++;
        }
      }
    }
  });

  const remoteAlertKey = cloudSyncCheck?.cloudManifest?.contentHash || 'legacy';
  const showCloudUpdateBanner =
    cloudSyncCheck &&
    (cloudSyncCheck.state === 'REMOTE_AHEAD' || cloudSyncCheck.state === 'DIVERGED') &&
    dismissedRemoteHash !== remoteAlertKey;

  const mainContentElement = (
    <>
      {/* Git-Style Online Database Update Alert Bar */}
      {showCloudUpdateBanner && cloudSyncCheck && (
        <div
          className={`rounded-md border px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-xs ${
            cloudSyncCheck.state === 'DIVERGED'
              ? 'bg-[#ffecec] border-[#f5b7b1] text-[#8b0000]'
              : 'bg-[#fff8ec] border-[#f5cba7] text-[#6d4506]'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <GitBranch className="w-5 h-5 shrink-0 mt-0.5 text-[#b45309]" />
            <div className="text-xs space-y-0.5">
              <div className="font-bold flex flex-wrap items-center gap-2">
                <span>
                  {cloudSyncCheck.state === 'DIVERGED'
                    ? 'تضاد بین نسخه محلی و نسخه آنلاین (هر دو تغییر کرده‌اند)'
                    : 'نسخه جدیدتر پایگاه داده در سیستم آنلاین موجود است (Git Update)'}
                </span>
                {cloudSyncCheck.cloudManifest && (
                  <span className="px-2 py-0.5 rounded bg-white/80 border border-[#e6c280] font-mono text-[10px]">
                    Rev #{toPersianDigits(cloudSyncCheck.cloudManifest.revision)} · آپلود از «{cloudSyncCheck.cloudManifest.deviceLabel}»
                  </span>
                )}
              </div>
              <div className="text-[11px] opacity-90">
                {cloudSyncCheck.messageFa}
                {cloudSyncCheck.cloudManifest && (
                  <span className="mr-2 font-medium">
                    ({toPersianDigits(cloudSyncCheck.cloudManifest.counts.parts)} قطعه،{' '}
                    {toPersianDigits(cloudSyncCheck.cloudManifest.counts.manufacturingOrders)} دستور تولید ·{' '}
                    {new Date(cloudSyncCheck.cloudManifest.updatedAt).toLocaleString('fa-IR')})
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCloudPull}
              disabled={Boolean(cloudSyncBusy)}
              className="sap-btn-emphasized text-xs px-3.5 py-1.5 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <CloudDownload className="w-3.5 h-3.5" />
              <span className="tabular-nums">
                {cloudSyncBusy === 'PULL'
                  ? `در حال به‌روزرسانی${cloudSyncJob?.status === 'RUNNING' ? ` (${toPersianDigits(Math.round(cloudSyncJob.progressPercent || 0))}٪)` : '...'}`
                  : 'به‌روزرسانی دیتابیس محلی (Pull)'}
              </span>
            </button>

            {cloudSyncCheck.state === 'DIVERGED' && (
              <button
                type="button"
                onClick={() => handleCloudPush()}
                disabled={Boolean(cloudSyncBusy)}
                className="sap-btn-standard text-xs px-3 py-1.5 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <CloudUpload className="w-3.5 h-3.5" />
                <span className="tabular-nums">
                  {cloudSyncBusy === 'PUSH'
                    ? `در حال آپلود${cloudSyncJob?.status === 'RUNNING' ? ` (${toPersianDigits(Math.round(cloudSyncJob.progressPercent || 0))}٪)` : '...'}`
                    : 'ارسال نسخه محلی (Push)'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => handleCheckCloudUpdates(true)}
              disabled={Boolean(cloudSyncBusy)}
              className="sap-btn-standard text-xs px-2.5 py-1.5 flex items-center gap-1 cursor-pointer disabled:opacity-50"
              title="بررسی مجدد نسخه آنلاین"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${cloudSyncBusy === 'CHECK' ? 'animate-spin' : ''}`} />
              <span>چک مجدد</span>
            </button>

            <button
              type="button"
              onClick={() => handleDeepNavigate('settings', 'db_architecture')}
              className="text-[11px] underline font-bold px-1.5 cursor-pointer"
            >
              تنظیمات همگام‌سازی
            </button>

            <button
              type="button"
              onClick={() => setDismissedRemoteHash(remoteAlertKey)}
              className="p-1 rounded hover:bg-black/10 cursor-pointer"
              title="بستن موقت این اعلان"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Live Background Cloud Push/Pull Feedback */}
      {cloudSyncBusy && cloudSyncBusy !== 'CHECK' && (
        <div className="rounded-md border border-[#cde1f0] bg-[#f7f9fb] px-4 py-2.5 text-xs flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <RefreshCw className="w-4 h-4 text-[#007cc0] animate-spin shrink-0" />
              <span className="font-semibold text-[#333333] truncate">
                {cloudSyncBusy === 'PUSH' ? 'آپلود به دیتابیس آنلاین (Push)' : 'به‌روزرسانی محلی از آنلاین (Pull)'}
                {cloudSyncJob?.currentStageLabel ? ` — ${cloudSyncJob.currentStageLabel}` : ''}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="font-mono font-bold text-[#007cc0] tabular-nums">
                {toPersianDigits(Math.round(cloudSyncJob?.progressPercent ?? 8))}٪
              </span>
              <button
                type="button"
                onClick={() => setIsErpModalOpen(true)}
                className="text-[11px] font-semibold text-[#007cc0] hover:underline cursor-pointer"
              >
                مشاهده جزئیات
              </button>
            </div>
          </div>
          <div className="h-1.5 w-full rounded bg-[#e2edf6] overflow-hidden">
            <div
              className="h-full bg-[#007cc0] transition-all duration-300"
              style={{ width: `${Math.max(4, Math.min(100, cloudSyncJob?.progressPercent ?? 8))}%` }}
            />
          </div>
        </div>
      )}

      {/* Sync Result Toast Notification */}
      {cloudSyncToast && (
        <div
          className={`rounded-md border px-4 py-2.5 text-xs flex items-center justify-between gap-3 ${
            cloudSyncToast.ok
              ? 'bg-[#ebf7ef] border-[#a9dfbf] text-[#107e3e]'
              : 'bg-[#ffecec] border-[#f5b7b1] text-[#bb0000]'
          }`}
        >
          <div className="flex items-center gap-2">
            {cloudSyncToast.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
            <span className="font-semibold">{cloudSyncToast.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setCloudSyncToast(null)}
            className="p-1 hover:bg-black/5 rounded cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Unified SAP Fiori Context Bar: Back, Breadcrumbs, Copy Direct Page Link, Lifecycle Map & Contextual Guide */}
      <WorkspaceNavigationBar
        guideContext={{
          tab: activeTab,
          masterSubSection: activeMasterSubSection,
          inventorySubTab: activeInventorySubTab,
          planningSubTab: activePlanningSubTab,
          productionViewMode,
          productionModuleTab: activeProductionModuleTab,
          wipSubTab: router.route.wipSubTab,
          machineSubTab: activeMachineSubTab,
          contractsSubTab: router.route.contractsSubTab,
          settingsSubTab: activeSettingsSubTab,
          reportSubTab: activeReportSubTab,
        }}
        onNavigate={(tab, subTab) => handleDeepNavigate(tab, subTab)}
      />

      {/* 1. SAP Fiori Launchpad Home */}
      {activeTab === 'dashboard' && (
        <FioriErrorBoundary
          scope="module"
          moduleName="داشبورد و لانچ‌پد عملیات"
          resetKey="dashboard"
          onRetry={loadAllData}
          onGoHome={() => handleDeepNavigate('dashboard')}
        >
          <FioriLaunchpadView
            currentUser={currentUser}
            summary={summary}
            recentTransactions={transactions}
            machines={machines}
            parts={parts}
            routings={routings}
            dies={dies}
            halls={halls}
            coils={coils}
            reorderAlertsCount={reorderAlertsCount}
            criticalAlertsCount={criticalAlertsCount}
            onNavigateToTab={handleDeepNavigate}
            onNavigateSubModule={handleSubModuleNavigate}
            onOpenNewVoucher={handleOpenVoucherWithType}
            onSubmitVoucher={handleSubmitVoucher}
            initialOrderId={router.route.moId}
            initialDrawerTab={router.route.drawerTab}
            onOrderDrawerChange={(orderId, tab) => {
              if (orderId) {
                router.openMoDrawer(orderId, tab);
              } else {
                router.closeMoDrawer();
              }
            }}
          />
        </FioriErrorBoundary>
      )}

      {/* 2. Master Data Hub (Supports both Image 1 Card Hub & Image 2 Tabbed Workbench) */}
      <Suspense fallback={<FioriModuleSkeleton />}>
      {activeTab === 'master_data' && (
        <FioriErrorBoundary
          scope="module"
          moduleName="اطلاعات پایه و درخت محصول (Master Data)"
          resetKey={`master_data:${activeMasterSubSection}`}
          onRetry={loadAllData}
          onGoHome={() => handleDeepNavigate('dashboard')}
        >
          <MasterDataHubView
            layoutTemplate={layoutTemplate}
            colorTheme={colorTheme}
            initialSection={activeMasterSubSection}
            onSectionChange={sec => {
              setActiveMasterSubSection(sec);
              router.navigate({ tab: 'master_data', masterSubSection: sec });
            }}
            parts={parts}
            routings={routings}
            machines={machines}
            dies={dies}
            operators={operators}
            halls={halls}
            coils={coils}
            onSavePart={handleSavePart}
            onSaveRouting={handleSaveRouting}
            onDeleteRouting={handleDeleteRouting}
            onSaveMachine={handleSaveMachine}
            onSaveDie={handleSaveDie}
            onDeleteDie={handleDeleteDie}
            onSaveOperator={handleSaveOperator}
            onSaveHall={handleSaveHall}
            onDirectProduce={partId => {
              handleOpenVoucherWithType('PRODUCTION_OUTPUT', partId);
            }}
            onRefresh={refreshMasterDataSlices}
            onNavigateToInventoryCoils={() => handleDeepNavigate('inventory', 'COILS')}
            onNavigateToPlanning={() => handleDeepNavigate('planning', 'mrp')}
          />
        </FioriErrorBoundary>
      )}

      {/* 2.5 Sales & Contracts Module (Contract -> MRP -> MO Chain) */}
      {activeTab === 'contracts' && (
        <FioriErrorBoundary
          scope="module"
          moduleName="قراردادها و فروش (SD)"
          resetKey={`contracts:${router.route.contractsSubTab ?? 'quotas'}`}
          onRetry={refreshPlanningSlices}
          onGoHome={() => handleDeepNavigate('dashboard')}
        >
          <SalesContractsModuleView
            parts={parts}
            currentUser={currentUser}
            initialSubTab={router.route.contractsSubTab || 'CONTRACTS_QUOTAS'}
            onNavigateToPlanning={() => handleSubModuleNavigate('planning', { planningSubTab: 'mrp' })}
            onNavigateToInventoryLedger={contractCode => router.traceDocument(contractCode, 'INVENTORY_LEDGER')}
            onNavigateToTab={handleDeepNavigate}
            onNavigateSubModule={handleSubModuleNavigate}
            onGlobalRefresh={refreshPlanningSlices}
          />
        </FioriErrorBoundary>
      )}

      {/* 3. Inventory Management Module */}
      {activeTab === 'inventory' && (
        <FioriErrorBoundary
          scope="module"
          moduleName="مدیریت انبار و کنترل کیفیت (MM/QM)"
          resetKey={`inventory:${activeInventorySubTab}`}
          onRetry={refreshInventorySlices}
          onGoHome={() => handleDeepNavigate('dashboard')}
        >
          <InventoryModuleView
            parts={parts}
            stageBalances={summary?.stageBalances || []}
            currentUser={{
              uid: currentUser.uid,
              displayName: currentUser.displayName,
              role: currentUser.role,
            }}
            initialSubTab={activeInventorySubTab}
            initialSearchQuery={router.route.docQuery || undefined}
            initialActionModal={pendingInventoryModal}
            initialReceiptDraft={aiReceiptDraft}
            initialIssueDraft={aiIssueDraft}
            onClearInitialAction={() => {
              setPendingInventoryModal(null);
              setAiReceiptDraft(null);
              setAiIssueDraft(null);
            }}
            onGlobalRefresh={refreshInventorySlices}
            onNavigateToPlanning={() => handleDeepNavigate('planning', 'mrp')}
            onSubTabChange={subTab => {
              setActiveInventorySubTab(subTab);
              router.navigate({ inventorySubTab: subTab, docQuery: null });
            }}
          />
        </FioriErrorBoundary>
      )}

          {/* 4. Production */}
          {activeTab === 'production' && (
            <FioriErrorBoundary
              scope="module"
              moduleName="تولید و دستورات ساخت (PP)"
              resetKey={`production:${productionViewMode}:${activeProductionModuleTab}`}
              onRetry={loadAllData}
              onGoHome={() => handleDeepNavigate('dashboard')}
            >
              <div className="space-y-3">
                {productionViewMode === 'VOUCHERS' && (
                  <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] overflow-hidden">
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 px-3">
                      <div className="sap-icon-tab-bar border-b-0 flex-1">
                        {(
                          [
                            { id: 'SHOP_FLOOR_EXECUTION', title: '۰. اجرای کارگاه و کنترل تولید (Shop Floor)' },
                            { id: 'PRODUCTION_FLOOR_GANTT', title: 'گانت‌چارت کارگاه و گلوگاه‌ها (WIP Gantt)' },
                            { id: 'MANUFACTURING_ORDERS_LIST', title: 'مدیریت دستورات ساخت (MO) و سرکلاف' },
                            { id: 'MULTI_PART_SCHEDULER', title: '۱. برنامه مراحل تولید (OP)' },
                            { id: 'DAILY_DISPATCH_SHEET', title: '۲. برگه کار روزانه شیفت' },
                            { id: 'LIVE_WIP_OP_TRACKER', title: '۳. موجودی پای خط (WIP)' },
                            { id: 'KPI_OEE_REPORTS', title: '۴. شاخص‌های OEE و راندمان' },
                            { id: 'MATERIAL_REQUIREMENT_PROJECTION', title: '۵. کسری ورق و مواد (MRP)' },
                            { id: 'TREE_TIMELINE_REPORT', title: '۶. نمودار درختی و توقفات' },
                            { id: 'SAP_PP_WORKFLOW', title: '۷. راهنمای گردش کار' },
                          ] as const
                        ).map(tab => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              setActiveProductionModuleTab(tab.id);
                              setProductionViewMode('ERP_WORKBENCH');
                              router.navigate({
                                tab: 'production',
                                productionViewMode: 'ERP_WORKBENCH',
                                productionModuleTab: tab.id,
                              });
                            }}
                            className="sap-icon-tab"
                          >
                            <span>{tab.title}</span>
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => {
                            setProductionViewMode('VOUCHERS');
                            router.navigate({ tab: 'production', productionViewMode: 'VOUCHERS' });
                          }}
                          className="sap-icon-tab sap-icon-tab-active"
                        >
                          <span>قبض تکی (MIGO)</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {productionViewMode === 'ERP_WORKBENCH' ? (
                  <ErpProductionWorkbenchView
                    parts={parts}
                    routings={routings}
                    machines={machines}
                    initialModuleTab={activeProductionModuleTab}
                    onModuleTabChange={tab => {
                      setActiveProductionModuleTab(tab);
                      router.navigate({ productionModuleTab: tab });
                    }}
                    onOpenVouchers={() => {
                      setProductionViewMode('VOUCHERS');
                      router.navigate({ tab: 'production', productionViewMode: 'VOUCHERS' });
                    }}
                    initialMoId={router.route.moId}
                    onMoSelect={moId => {
                      if (moId) {
                        router.openMoDrawer(moId);
                      } else {
                        router.closeMoDrawer();
                      }
                    }}
                    onRefreshData={refreshProductionSlices}
                  />
                ) : (
                  <TransactionsVouchersView
                    parts={parts}
                    machines={machines}
                    dies={dies}
                    operators={operators}
                    stageBalances={summary?.stageBalances || []}
                    initialVoucherType={initialVoucherType}
                    initialPartId={initialPartId}
                    initialStageId={initialStageId}
                    onSubmitVoucher={handleSubmitVoucher}
                    onTrackVoucher={docQuery => router.traceDocument(docQuery || '', 'INVENTORY_LEDGER')}
                  />
                )}
              </div>
            </FioriErrorBoundary>
          )}

          {/* 5. Production Execution & WIP Module */}
          {activeTab === 'wip' && (
            <FioriErrorBoundary
              scope="module"
              moduleName="جریان ساخت و کار در جریان (WIP)"
              resetKey={`wip:${router.route.wipSubTab ?? 'unified'}`}
              onRetry={refreshProductionSlices}
              onGoHome={() => handleDeepNavigate('dashboard')}
            >
              <ProductionWipModuleView
                parts={parts}
                machines={machines}
                operators={operators}
                halls={halls}
                stageBalances={summary?.stageBalances || []}
                initialView={router.route.wipSubTab}
                initialTraceQuery={router.route.docQuery || undefined}
                onViewChange={subView => router.navigate({ tab: 'wip', wipSubTab: subView })}
                onGlobalRefresh={refreshProductionSlices}
              />
            </FioriErrorBoundary>
          )}

          {/* 6. Production Planning Engine */}
          {activeTab === 'planning' && (
            <FioriErrorBoundary
              scope="module"
              moduleName="برنامه‌ریزی تولید و نیازسنجی (MPS / MRP)"
              resetKey={`planning:${activePlanningSubTab}`}
              onRetry={refreshPlanningSlices}
              onGoHome={() => handleDeepNavigate('dashboard')}
            >
              <ProductionPlanningModuleView
                parts={parts}
                routings={routings}
                machines={machines}
                dies={dies}
                initialSubTab={activePlanningSubTab}
                onSubTabChange={subTab => {
                  setActivePlanningSubTab(subTab);
                  router.navigate({ planningSubTab: subTab });
                }}
                onGlobalRefresh={refreshPlanningSlices}
              />
            </FioriErrorBoundary>
          )}

          {/* 7. Machines and Capacity */}
          {activeTab === 'machines' && (
            <FioriErrorBoundary
              scope="module"
              moduleName="ماشین‌آلات، قالب‌ها و نت (PM)"
              resetKey={`machines:${activeMachineSubTab}`}
              onRetry={refreshMasterDataSlices}
              onGoHome={() => handleDeepNavigate('dashboard')}
            >
              <MachinesView
                machines={machines}
                dies={dies}
                operators={operators}
                halls={halls}
                parts={parts}
                initialSubTab={activeMachineSubTab}
                onSubTabChange={subTab => {
                  setActiveMachineSubTab(subTab);
                  router.navigate({ machineSubTab: subTab });
                }}
                onSaveMachine={handleSaveMachine}
                onSaveDie={handleSaveDie}
                onDeleteDie={handleDeleteDie}
                onSaveOperator={handleSaveOperator}
                onDeleteOperator={handleDeleteOperator}
                onSaveHall={handleSaveHall}
              />
            </FioriErrorBoundary>
          )}

          {/* 8. SAPCO Materials */}
          {activeTab === 'sapco' && (
            <FioriErrorBoundary
              scope="module"
              moduleName="کلاف‌ها و مواد امانی ساپکو"
              resetKey="sapco"
              onRetry={refreshSapcoSlices}
              onGoHome={() => handleDeepNavigate('dashboard')}
            >
              <SapcoMaterialsView
                coils={coils}
                parts={parts}
                onRefresh={refreshSapcoSlices}
                loading={loading}
                coilsError={coilsFetchError}
                initialSearchQuery={router.route.docQuery || undefined}
              />
            </FioriErrorBoundary>
          )}

          {/* 9. Management Reporting & Control Module */}
          {activeTab === 'reports' && (
            <FioriErrorBoundary
              scope="module"
              moduleName="گزارش‌های مدیریتی و OEE"
              resetKey={`reports:${activeReportSubTab}`}
              onRetry={refreshAllForce}
              onGoHome={() => handleDeepNavigate('dashboard')}
            >
              <ManagementReportsModuleView
                parts={parts}
                machines={machines}
                initialReportType={activeReportSubTab as any}
                onReportTypeChange={rep => {
                  setActiveReportSubTab(rep);
                  router.navigate({ reportSubTab: rep });
                }}
              />
            </FioriErrorBoundary>
          )}

          {/* 10. Users and Settings */}
          {activeTab === 'settings' && (
            <FioriErrorBoundary
              scope="module"
              moduleName="کاربران، دسترسی‌ها و تنظیمات سیستم"
              resetKey={`settings:${activeSettingsSubTab}`}
              onRetry={refreshAllForce}
              onGoHome={() => handleDeepNavigate('dashboard')}
            >
              <UserManagementView
                currentUser={currentUser}
                onRoleChange={handleRoleChange}
                onSelectUser={handleSelectUser}
                firebaseUser={firebaseUser}
                initialSubTab={activeSettingsSubTab}
                onSubTabChange={sub => {
                  setActiveSettingsSubTab(sub);
                  router.navigate({ settingsSubTab: sub });
                }}
                cloudSyncCheck={cloudSyncCheck}
                autoCheckCloudUpdates={autoCheckCloudUpdates}
                cloudCheckIntervalSec={cloudCheckIntervalSec}
                cloudSyncBusy={cloudSyncBusy}
                cloudSyncJob={cloudSyncJob}
                onDismissCloudSyncJob={() => setCloudSyncJob(null)}
                onToggleAutoCloudCheck={handleToggleAutoCloudCheck}
                onCheckCloudUpdates={handleCheckCloudUpdates}
                onCloudPush={handleCloudPush}
                onCloudPull={handleCloudPull}
                onRefreshData={refreshAllForce}
              />
            </FioriErrorBoundary>
          )}
      </Suspense>
    </>
  );

  return (
    <ActivityTrackProvider
      parts={parts}
      machines={machines}
      coils={coils}
      plans={plans}
      reorderAlertsCount={reorderAlertsCount}
    >
      <AppShellWithCopilotBridge
        currentUser={currentUser}
        parts={parts}
        coils={coils}
        plans={plans}
        reorderAlertsCount={reorderAlertsCount}
        loading={loading}
        onRoleChange={handleRoleChange}
        onSelectUser={handleSelectUser}
        onLegacyNavigate={handleDeepNavigate}
        onOpenTemplateModal={() => setIsTemplateModalOpen(true)}
        onOpenAiAssistant={() => {
          setCopilotFocusActivity(null);
          setIsAiModalOpen(true);
        }}
        onSeedDemo={handleSeedDemo}
        onCleanDemo={handleCleanDemo}
        onOpenErpModal={() => setIsErpModalOpen(true)}
        onOpenHelpModal={() => setIsHelpModalOpen(true)}
        cloudSyncCheck={cloudSyncCheck}
        autoCheckCloudUpdates={autoCheckCloudUpdates}
        cloudSyncBusy={cloudSyncBusy}
        onToggleAutoCloudCheck={handleToggleAutoCloudCheck}
        onCheckCloudUpdates={handleCheckCloudUpdates}
        onCloudPull={async () => {
          await handleCloudPull();
        }}
        onCloudPush={async () => {
          await handleCloudPush();
        }}
        isAiModalOpen={isAiModalOpen}
        onCloseAiModal={() => setIsAiModalOpen(false)}
        activeTab={activeTab}
        summary={summary}
        copilotFocusActivity={copilotFocusActivity}
        onExecuteAiAction={handleExecuteAiAction}
      >
        {mainContentElement}
      </AppShellWithCopilotBridge>

      {/* Offline Mode Indicator for Factory Floor Operations */}
      <OfflineIndicator />

      {/* Template & Color Theme Switcher + UX/UI Analysis Modal */}
      <TemplateSwitcherModal
        isOpen={isTemplateModalOpen}
        onClose={() => setIsTemplateModalOpen(false)}
        activeTemplate={layoutTemplate}
        activeColor={colorTheme}
        onSelectTemplate={handleSelectTemplate}
        onSelectColor={handleSelectColor}
        onPreviewMasterData={() => handleDeepNavigate('master_data', 'PARTS')}
      />

      {/* ERP Sync Modal */}
      <ErpSyncModal
        isOpen={isErpModalOpen}
        onClose={() => setIsErpModalOpen(false)}
        partsCount={parts.length}
        txCount={transactions.length}
        onOpenDbSettings={() => {
          setIsErpModalOpen(false);
          handleDeepNavigate('settings', 'db_architecture');
        }}
        cloudSyncCheck={cloudSyncCheck}
        autoCheckCloudUpdates={autoCheckCloudUpdates}
        cloudSyncBusy={cloudSyncBusy}
        cloudSyncJob={cloudSyncJob}
        onDismissCloudSyncJob={() => setCloudSyncJob(null)}
        onToggleAutoCloudCheck={enabled => handleToggleAutoCloudCheck(enabled)}
        onCheckCloudUpdates={handleCheckCloudUpdates}
        onCloudPush={handleCloudPush}
        onCloudPull={handleCloudPull}
      />

      {/* Interactive Scenario Walkthrough & Module Directory Modal */}
      <SystemHelpWalkthroughModal
        isOpen={isHelpModalOpen}
        onClose={() => setIsHelpModalOpen(false)}
        onNavigate={handleDeepNavigate}
        onOpenAdvancedWizard={params => {
          setWizardLaunchParams(params);
          setIsAdvancedWizardOpen(true);
        }}
      />

      {/* Advanced Industrial Scenario Wizard (12 scenarios + Part Lifecycle feasibility & MRP) */}
      <AdvancedIndustrialScenarioWizardModal
        isOpen={isAdvancedWizardOpen}
        onClose={() => {
          setIsAdvancedWizardOpen(false);
          setWizardLaunchParams(undefined);
        }}
        parts={parts}
        onNavigate={handleDeepNavigate}
        onGlobalRefresh={loadAllData}
        initialScenarioId={wizardLaunchParams?.scenarioId}
        initialPartQuery={wizardLaunchParams?.partQuery}
        initialQty={wizardLaunchParams?.quantity}
        autoEvaluate={wizardLaunchParams?.autoEvaluate}
      />
    </ActivityTrackProvider>
  );
}

interface AppShellWithCopilotBridgeProps {
  currentUser: UserRoleProfile;
  parts: Part[];
  coils: SapcoCoilReceipt[];
  plans: ProductionPlan[];
  reorderAlertsCount: number;
  loading: boolean;
  onRoleChange: (role: UserRoleProfile['role']) => void;
  onSelectUser: (uid: string) => void;
  onLegacyNavigate: (
    tab: TabKey,
    subTab?: string,
    actionModal?: 'RECEIPT' | 'ISSUE' | 'RETURN' | 'TRANSFER'
  ) => void;
  onOpenTemplateModal: () => void;
  onOpenAiAssistant: () => void;
  onSeedDemo: () => Promise<void>;
  onCleanDemo: () => Promise<void>;
  onOpenErpModal: () => void;
  onOpenHelpModal: () => void;
  cloudSyncCheck: CloudSyncCheckResult | null;
  autoCheckCloudUpdates: boolean;
  cloudSyncBusy: 'CHECK' | 'PUSH' | 'PULL' | null;
  onToggleAutoCloudCheck: (enabled: boolean) => Promise<void>;
  onCheckCloudUpdates: (force?: boolean) => Promise<void>;
  onCloudPull: () => Promise<void>;
  onCloudPush: () => Promise<void>;
  isAiModalOpen: boolean;
  onCloseAiModal: () => void;
  activeTab: TabKey;
  summary: any;
  copilotFocusActivity: ActivityTrackEntry | null;
  onExecuteAiAction: (action: AiActionPayload) => void;
  children: React.ReactNode;
}

const AppShellWithCopilotBridge: React.FC<AppShellWithCopilotBridgeProps> = ({
  currentUser,
  parts,
  coils,
  plans,
  reorderAlertsCount,
  loading,
  onRoleChange,
  onSelectUser,
  onLegacyNavigate,
  onOpenTemplateModal,
  onOpenAiAssistant,
  onSeedDemo,
  onCleanDemo,
  onOpenErpModal,
  onOpenHelpModal,
  cloudSyncCheck,
  autoCheckCloudUpdates,
  cloudSyncBusy,
  onToggleAutoCloudCheck,
  onCheckCloudUpdates,
  onCloudPull,
  onCloudPush,
  isAiModalOpen,
  onCloseAiModal,
  activeTab,
  summary,
  copilotFocusActivity,
  onExecuteAiAction,
  children,
}) => {
  const { activeEntry } = useActivityTrack();
  const effectiveCopilotActivity = copilotFocusActivity || activeEntry;

  return (
    <>
      <FioriAppShell
        currentUser={currentUser}
        parts={parts}
        partsCount={parts.length}
        coilsCount={coils.length}
        plansCount={plans.length}
        reorderAlertsCount={reorderAlertsCount}
        loading={loading}
        onRoleChange={onRoleChange}
        onSelectUser={onSelectUser}
        onLegacyNavigate={onLegacyNavigate}
        onOpenTemplateModal={onOpenTemplateModal}
        onOpenAiAssistant={onOpenAiAssistant}
        onSeedDemo={onSeedDemo}
        onCleanDemo={onCleanDemo}
        onOpenErpModal={onOpenErpModal}
        onOpenHelpModal={onOpenHelpModal}
        cloudSyncCheck={cloudSyncCheck}
        autoCheckCloudUpdates={autoCheckCloudUpdates}
        cloudSyncBusy={cloudSyncBusy}
        onToggleAutoCloudCheck={onToggleAutoCloudCheck}
        onCheckCloudUpdates={onCheckCloudUpdates}
        onCloudPull={onCloudPull}
        onCloudPush={onCloudPush}
      >
        {children}
      </FioriAppShell>

      <AiAssistantModal
        isOpen={isAiModalOpen}
        onClose={onCloseAiModal}
        parts={parts}
        currentPageTab={activeTab}
        coils={coils}
        summary={summary}
        activeActivity={effectiveCopilotActivity}
        onExecuteAction={onExecuteAiAction}
      />
    </>
  );
};

export default function App() {
  return (
    <ErpRouterProvider>
      <EnterpriseUxProvider>
        <AppContent />
      </EnterpriseUxProvider>
    </ErpRouterProvider>
  );
}

