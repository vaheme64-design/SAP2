/**
 * Smart Background Prefetcher Service
 * Tracks user navigation history (frequency, recency, and tab-to-tab transitions)
 * in IndexedDB and gently prefetches the most likely next modules' data during
 * browser idle time, keeping IndexedDB warm for near-instant tab switching.
 */

import {
  getSyncPrefetchedApiEntry,
  loadNavAnalyticsFromIdb,
  saveNavAnalyticsToIdb,
  setIdbPrefetchedApiEntry,
  type NavigationAnalyticsRecord,
} from './erpIndexedDbCache';

export interface PrefetcherSummary {
  topPredictedModules: Array<{ tab: string; labelFa: string; score: number; visits: number }>;
  lastRunAt: string | null;
  totalPrefetchedCount: number;
  isRunning: boolean;
}

const MODULE_ENDPOINTS: Record<string, string[]> = {
  dashboard: [
    '/api/inventory/summary',
    '/api/wip/dashboard',
    '/api/planning/dashboard-metrics',
  ],
  inventory: [
    '/api/inventory/documents',
    '/api/inventory/stock-inquiry',
    '/api/inventory/transactions',
    '/api/sapco/coils',
  ],
  production: [
    '/api/wip/manufacturing-orders',
    '/api/wip/dashboard',
    '/api/planning',
  ],
  wip: [
    '/api/wip/manufacturing-orders',
    '/api/wip/dashboard',
    '/api/wip/transfers',
  ],
  planning: [
    '/api/planning',
    '/api/planning/dashboard-metrics',
    '/api/planning/net-requirements',
  ],
  contracts: [
    '/api/inventory/contracts',
    '/api/planning',
  ],
  machines: [
    '/api/machines',
    '/api/dies',
    '/api/operators',
    '/api/halls',
  ],
  master_data: [
    '/api/parts',
    '/api/routings',
    '/api/machines',
  ],
  sapco: [
    '/api/sapco/coils',
    '/api/inventory/contracts',
  ],
  reports: [
    '/api/reports/management-summary',
  ],
};

const MODULE_LABELS_FA: Record<string, string> = {
  dashboard: 'لانچ‌پد و داشبورد',
  inventory: 'انبار و کنترل کیفیت',
  production: 'تولید و دستورات ساخت',
  wip: 'جریان قطعات در ساخت (WIP)',
  planning: 'برنامه‌ریزی و MRP',
  contracts: 'قراردادها و فروش',
  machines: 'ماشین‌آلات و قالب‌ها',
  master_data: 'اطلاعات پایه و BOM',
  sapco: 'مواد امانی ساپکو',
  reports: 'گزارش‌های تحلیلی و OEE',
};

const DEFAULT_PRIOR_MODULES = ['inventory', 'production', 'wip', 'planning', 'master_data'];
const PREFETCH_TTL_MS = 60_000;
const REFRESH_INTERVAL_MS = 90_000;
const MAX_CONCURRENT_PREFETCHES = 2;

let analytics: NavigationAnalyticsRecord = {
  key: 'profile',
  visitCounts: {},
  lastVisitedAt: {},
  transitions: {},
  recentTabs: [],
  updatedAt: Date.now(),
};

let currentActiveTab = 'dashboard';
let analyticsLoaded = false;
let isPrefetchRunning = false;
let lastRunAt: string | null = null;
let totalPrefetchedCount = 0;
let idleTimer: number | null = null;
let periodicTimer: number | null = null;

async function ensureAnalyticsLoaded(): Promise<void> {
  if (analyticsLoaded) return;
  analyticsLoaded = true;
  const saved = await loadNavAnalyticsFromIdb();
  if (saved && saved.key === 'profile') {
    analytics = {
      key: 'profile',
      visitCounts: { ...saved.visitCounts, ...analytics.visitCounts },
      lastVisitedAt: { ...saved.lastVisitedAt, ...analytics.lastVisitedAt },
      transitions: { ...saved.transitions, ...analytics.transitions },
      recentTabs: saved.recentTabs?.length ? saved.recentTabs : analytics.recentTabs,
      updatedAt: saved.updatedAt || Date.now(),
    };
  }
}

export function predictTopModules(
  activeTab: string,
  limit = 3,
): Array<{ tab: string; labelFa: string; score: number; visits: number }> {
  const now = Date.now();
  const candidates = Object.keys(MODULE_ENDPOINTS).filter(tab => tab !== activeTab);
  const transitionMap = analytics.transitions[activeTab] || {};
  const maxTransition = Math.max(1, ...Object.values(transitionMap));
  const maxVisits = Math.max(1, ...Object.values(analytics.visitCounts));

  const scored = candidates.map(tab => {
    const visits = analytics.visitCounts[tab] || 0;
    const transCount = transitionMap[tab] || 0;
    const lastVisit = analytics.lastVisitedAt[tab] || 0;
    const recencyMin = lastVisit > 0 ? (now - lastVisit) / 60_000 : 9999;

    let score = 0;
    // Strong weight for direct transition habit from the current tab
    score += (transCount / maxTransition) * 4.0;
    // Frequency weight across sessions
    score += (visits / maxVisits) * 2.2;
    // Recency weight (visited within the last 30 minutes)
    if (recencyMin < 30) {
      score += 1.8 * (1 - recencyMin / 30);
    }
    // Warm factory floor prior when user has little navigation history yet
    const priorIdx = DEFAULT_PRIOR_MODULES.indexOf(tab);
    if (priorIdx >= 0) {
      score += (DEFAULT_PRIOR_MODULES.length - priorIdx) * 0.15;
    }

    return {
      tab,
      labelFa: MODULE_LABELS_FA[tab] || tab,
      score: Number(score.toFixed(2)),
      visits,
    };
  });

  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

async function prefetchSingleEndpoint(url: string, moduleTag: string): Promise<boolean> {
  if (typeof window === 'undefined' || !url.startsWith('/api/')) return false;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  if (typeof document !== 'undefined' && document.hidden) return false;

  const existing = getSyncPrefetchedApiEntry(url);
  if (existing && existing.expiresAt > Date.now()) {
    return false;
  }

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'X-KPIMS-Prefetch': '1',
      },
    });
    if (!res.ok) return false;
    const contentType = res.headers.get('content-type') || 'application/json; charset=utf-8';
    if (!contentType.includes('application/json')) return false;
    const bodyText = await res.text();
    const now = Date.now();
    await setIdbPrefetchedApiEntry({
      url,
      status: res.status,
      statusText: res.statusText,
      contentType,
      bodyText,
      cachedAt: now,
      expiresAt: now + PREFETCH_TTL_MS,
      moduleTag,
    });
    totalPrefetchedCount += 1;
    return true;
  } catch {
    return false;
  }
}

export async function runSmartPrefetchCycle(force = false): Promise<number> {
  if (typeof window === 'undefined') return 0;
  if (isPrefetchRunning) return 0;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
  if (!force && typeof document !== 'undefined' && document.hidden) return 0;

  await ensureAnalyticsLoaded();
  isPrefetchRunning = true;

  try {
    const topModules = predictTopModules(currentActiveTab, 3);
    const queue: Array<{ url: string; moduleTag: string }> = [];
    const seen = new Set<string>();

    for (const mod of topModules) {
      const endpoints = MODULE_ENDPOINTS[mod.tab] || [];
      for (const url of endpoints) {
        if (!seen.has(url)) {
          seen.add(url);
          queue.push({ url, moduleTag: mod.tab });
        }
      }
    }

    let fetchedNow = 0;
    // Execute with gentle concurrency cap (2 at a time) so active UI interactions stay 100% responsive
    for (let i = 0; i < queue.length; i += MAX_CONCURRENT_PREFETCHES) {
      if (!force && typeof document !== 'undefined' && document.hidden) break;
      if (typeof navigator !== 'undefined' && !navigator.onLine) break;
      const batch = queue.slice(i, i + MAX_CONCURRENT_PREFETCHES);
      const results = await Promise.all(
        batch.map(item => prefetchSingleEndpoint(item.url, item.moduleTag)),
      );
      fetchedNow += results.filter(Boolean).length;
    }

    lastRunAt = new Date().toISOString();
    return fetchedNow;
  } finally {
    isPrefetchRunning = false;
  }
}

function scheduleIdlePrefetch(delayMs = 1100): void {
  if (typeof window === 'undefined') return;
  if (idleTimer !== null) {
    window.clearTimeout(idleTimer);
    idleTimer = null;
  }

  idleTimer = window.setTimeout(() => {
    idleTimer = null;
    const win = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(
        () => {
          void runSmartPrefetchCycle(false);
        },
        { timeout: 3000 },
      );
    } else {
      void runSmartPrefetchCycle(false);
    }
  }, delayMs);
}

/**
 * Records a user tab visit and triggers intelligent idle prefetching of predicted next modules.
 */
export function recordModuleNavigation(nextTab: string): void {
  if (!nextTab) return;
  const prevTab = currentActiveTab;
  currentActiveTab = nextTab;

  void (async () => {
    await ensureAnalyticsLoaded();
    const now = Date.now();

    analytics.visitCounts[nextTab] = (analytics.visitCounts[nextTab] || 0) + 1;
    analytics.lastVisitedAt[nextTab] = now;
    if (prevTab && prevTab !== nextTab) {
      if (!analytics.transitions[prevTab]) {
        analytics.transitions[prevTab] = {};
      }
      analytics.transitions[prevTab][nextTab] =
        (analytics.transitions[prevTab][nextTab] || 0) + 1;
    }
    analytics.recentTabs = [nextTab, ...analytics.recentTabs.filter(t => t !== nextTab)].slice(0, 20);
    analytics.updatedAt = now;

    await saveNavAnalyticsToIdb(analytics);
    scheduleIdlePrefetch(1000);
  })();
}

/**
 * Starts the periodic background prefetcher lifecycle. Returns a cleanup function.
 */
export function startBackgroundPrefetcher(initialTab: string): () => void {
  currentActiveTab = initialTab || 'dashboard';
  void ensureAnalyticsLoaded().then(() => {
    scheduleIdlePrefetch(1400);
  });

  if (typeof window !== 'undefined') {
    if (periodicTimer !== null) {
      window.clearInterval(periodicTimer);
    }
    periodicTimer = window.setInterval(() => {
      if (!document.hidden && navigator.onLine) {
        void runSmartPrefetchCycle(false);
      }
    }, REFRESH_INTERVAL_MS);
  }

  return () => {
    if (idleTimer !== null) {
      window.clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (periodicTimer !== null) {
      window.clearInterval(periodicTimer);
      periodicTimer = null;
    }
  };
}

export function getPrefetcherSummary(): PrefetcherSummary {
  return {
    topPredictedModules: predictTopModules(currentActiveTab, 4),
    lastRunAt,
    totalPrefetchedCount,
    isRunning: isPrefetchRunning,
  };
}
