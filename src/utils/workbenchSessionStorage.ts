/**
 * Persistent Workbench Session Layer (localStorage)
 * Preserves active route/tab, MPS/MRP sub-tabs, filters, unsaved MPS draft,
 * and exact per-view scroll positions across full page reloads.
 */

const SESSION_STORAGE_KEY = 'kpims_workbench_session_v1';

export type PersistedMpsTabKey =
  | 'DAILY_DISPATCH'
  | 'WEEKLY_MPS'
  | 'MONTHLY_MPS'
  | 'STANDALONE_MO'
  | 'CREATE_MPS';

export interface PersistedMpsDraftLine {
  key: string;
  partId: string;
  plannedQty: number;
  plannedStartDate?: string;
  plannedEndDate?: string;
}

export interface PersistedMpsDraft {
  horizon: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  title: string;
  startDate: string;
  endDate: string;
  notes: string;
  autoIssueMo: boolean;
  lines: PersistedMpsDraftLine[];
  updatedAt: number;
}

export interface PersistedMpsState {
  activeTab: PersistedMpsTabKey;
  selectedIsoDate: string;
  selectedHall: string;
  sourceFilter: 'ALL' | 'MPS_PLAN' | 'STANDALONE_MO';
  showCarryoverOnly: boolean;
  draft?: PersistedMpsDraft | null;
}

export interface PersistedWorkbenchSession {
  lastHash?: string;
  lastUpdatedAt?: number;
  scrollPositions: Record<string, number>;
  tabSubRoutes?: Record<string, Record<string, any>>;
  mpsState?: PersistedMpsState;
  productionWorkbench?: {
    selectedCalendarDate?: string;
    selectedShiftFilter?: string;
    includeCarryoverInDaily?: boolean;
  };
}

const DEFAULT_SESSION: PersistedWorkbenchSession = {
  scrollPositions: {},
  tabSubRoutes: {},
};

function canUseStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function readWorkbenchSession(): PersistedWorkbenchSession {
  if (!canUseStorage()) return { ...DEFAULT_SESSION };
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SESSION };
    const parsed = JSON.parse(raw);
    return {
      lastHash: typeof parsed?.lastHash === 'string' ? parsed.lastHash : undefined,
      lastUpdatedAt: typeof parsed?.lastUpdatedAt === 'number' ? parsed.lastUpdatedAt : undefined,
      scrollPositions:
        parsed?.scrollPositions && typeof parsed.scrollPositions === 'object'
          ? parsed.scrollPositions
          : {},
      tabSubRoutes:
        parsed?.tabSubRoutes && typeof parsed.tabSubRoutes === 'object'
          ? parsed.tabSubRoutes
          : {},
      mpsState: parsed?.mpsState && typeof parsed.mpsState === 'object' ? parsed.mpsState : undefined,
      productionWorkbench:
        parsed?.productionWorkbench && typeof parsed.productionWorkbench === 'object'
          ? parsed.productionWorkbench
          : undefined,
    };
  } catch {
    return { ...DEFAULT_SESSION };
  }
}

function writeWorkbenchSession(next: PersistedWorkbenchSession): void {
  if (!canUseStorage()) return;
  try {
    // Cap stored scroll keys to last 40 views to keep localStorage lightweight
    const entries = Object.entries(next.scrollPositions || {});
    const trimmedScrolls =
      entries.length > 40 ? Object.fromEntries(entries.slice(-40)) : next.scrollPositions || {};
    window.localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        ...next,
        scrollPositions: trimmedScrolls,
        lastUpdatedAt: Date.now(),
      }),
    );
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function saveTabSubRoute(tab: string, subRoute: Record<string, any>): void {
  if (!tab) return;
  const session = readWorkbenchSession();
  const prev = session.tabSubRoutes?.[tab];
  const nextSerialized = JSON.stringify(subRoute);
  if (prev && JSON.stringify(prev) === nextSerialized) return;
  writeWorkbenchSession({
    ...session,
    tabSubRoutes: {
      ...(session.tabSubRoutes || {}),
      [tab]: subRoute,
    },
  });
}

export function getTabSubRoute(tab: string): Record<string, any> | null {
  if (!tab) return null;
  const session = readWorkbenchSession();
  const saved = session.tabSubRoutes?.[tab];
  return saved && typeof saved === 'object' ? saved : null;
}

export function saveLastRouteHash(hash: string): void {
  if (!hash || !hash.startsWith('#/')) return;
  const session = readWorkbenchSession();
  if (session.lastHash === hash) return;
  writeWorkbenchSession({
    ...session,
    lastHash: hash,
  });
}

export function getLastRouteHash(): string | null {
  const session = readWorkbenchSession();
  return session.lastHash && session.lastHash.startsWith('#/') ? session.lastHash : null;
}

export function saveViewScrollPosition(viewKey: string, scrollY: number): void {
  if (!viewKey) return;
  const cleanY = Math.max(0, Math.round(scrollY));
  const session = readWorkbenchSession();
  if (session.scrollPositions[viewKey] === cleanY) return;
  writeWorkbenchSession({
    ...session,
    scrollPositions: {
      ...session.scrollPositions,
      [viewKey]: cleanY,
    },
  });
}

export function getViewScrollPosition(viewKey: string): number {
  if (!viewKey) return 0;
  const session = readWorkbenchSession();
  const val = session.scrollPositions[viewKey];
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : 0;
}

export function readPersistedMpsState(): PersistedMpsState | null {
  const session = readWorkbenchSession();
  return session.mpsState || null;
}

export function savePersistedMpsState(partial: Partial<PersistedMpsState>): void {
  const session = readWorkbenchSession();
  const prev = session.mpsState || {
    activeTab: 'DAILY_DISPATCH' as PersistedMpsTabKey,
    selectedIsoDate: new Date().toISOString().slice(0, 10),
    selectedHall: 'ALL',
    sourceFilter: 'ALL' as const,
    showCarryoverOnly: false,
    draft: null,
  };
  writeWorkbenchSession({
    ...session,
    mpsState: {
      ...prev,
      ...partial,
    },
  });
}

export function readPersistedProductionWorkbenchState() {
  const session = readWorkbenchSession();
  return session.productionWorkbench || null;
}

export function savePersistedProductionWorkbenchState(
  partial: NonNullable<PersistedWorkbenchSession['productionWorkbench']>,
): void {
  const session = readWorkbenchSession();
  writeWorkbenchSession({
    ...session,
    productionWorkbench: {
      ...(session.productionWorkbench || {}),
      ...partial,
    },
  });
}
