/**
 * IndexedDB Snapshot, API Prefetch & Navigation Analytics Store
 * Replaces synchronous, quota-limited localStorage for bulky ERP snapshots
 * (parts, machines, transactions, coils, routings, plans, etc.) so offline startup
 * and tab switching are fast, non-blocking, and resilient.
 */

import type {
  Part,
  Machine,
  Routing,
  InventoryTransaction,
  DieMold,
  Operator,
  FactoryHall,
  ProductionPlan,
  SapcoCoilReceipt,
} from '../types/inventory';

const DB_NAME = 'kpims_erp_cache_v1';
const DB_VERSION = 1;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_PREFETCH = 'api_prefetch_cache';
const STORE_NAV_ANALYTICS = 'nav_analytics';
const LEGACY_LS_SNAPSHOT_KEY = 'kpims_offline_erp_snapshot';

export interface ErpSnapshotBundle {
  summary?: any;
  transactions?: InventoryTransaction[];
  parts?: Part[];
  machines?: Machine[];
  routings?: Routing[];
  dies?: DieMold[];
  operators?: Operator[];
  halls?: FactoryHall[];
  plans?: ProductionPlan[];
  coils?: SapcoCoilReceipt[];
}

export type SnapshotSliceKey = keyof ErpSnapshotBundle;

export interface SnapshotRecordMeta {
  key: SnapshotSliceKey;
  data: unknown;
  updatedAt: number;
  count: number;
}

export interface IdBPrefetchedApiEntry {
  url: string;
  status: number;
  statusText: string;
  contentType: string;
  bodyText: string;
  cachedAt: number;
  expiresAt: number;
  moduleTag?: string;
}

export interface NavigationAnalyticsRecord {
  key: 'profile';
  visitCounts: Record<string, number>;
  lastVisitedAt: Record<string, number>;
  transitions: Record<string, Record<string, number>>;
  recentTabs: string[];
  updatedAt: number;
}

export interface ErpIdbCacheStats {
  snapshotSlices: number;
  totalSnapshotRecords: number;
  prefetchedEndpoints: number;
  lastSnapshotUpdatedAt: number | null;
  lastPrefetchAt: number | null;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
const memoryPrefetchMirror = new Map<string, IdBPrefetchedApiEntry>();
let prefetchHydrated = false;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise(resolve => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
          db.createObjectStore(STORE_SNAPSHOTS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_PREFETCH)) {
          db.createObjectStore(STORE_PREFETCH, { keyPath: 'url' });
        }
        if (!db.objectStoreNames.contains(STORE_NAV_ANALYTICS)) {
          db.createObjectStore(STORE_NAV_ANALYTICS, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

function dedupById<T extends { id?: string }>(arr: unknown): T[] {
  if (!Array.isArray(arr)) return [];
  const map = new Map<string, T>();
  for (const item of arr as T[]) {
    const id = (item?.id || '').trim();
    if (id) map.set(id, item);
  }
  return Array.from(map.values());
}

/**
 * Saves one or more ERP data slices into IndexedDB without blocking the UI thread.
 */
export async function saveErpSnapshotPatchToIdb(patch: Partial<ErpSnapshotBundle>): Promise<void> {
  const entries = Object.entries(patch).filter(([, val]) => val !== undefined);
  if (entries.length === 0) return;

  const db = await openCacheDb();
  if (!db) return;

  const now = Date.now();
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
      const store = tx.objectStore(STORE_SNAPSHOTS);
      for (const [key, data] of entries) {
        const record: SnapshotRecordMeta = {
          key: key as SnapshotSliceKey,
          data,
          updatedAt: now,
          count: Array.isArray(data) ? data.length : data ? 1 : 0,
        };
        store.put(record);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Hydrates bulky ERP snapshots from IndexedDB.
 * Automatically migrates any legacy localStorage snapshot once and removes the bloated localStorage entry.
 */
export async function loadErpSnapshotFromIdb(): Promise<ErpSnapshotBundle | null> {
  const db = await openCacheDb();
  let bundle: ErpSnapshotBundle | null = null;

  if (db) {
    bundle = await new Promise<ErpSnapshotBundle | null>(resolve => {
      try {
        const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
        const store = tx.objectStore(STORE_SNAPSHOTS);
        const req = store.getAll();
        req.onsuccess = () => {
          const rows = (req.result || []) as SnapshotRecordMeta[];
          if (!rows.length) {
            resolve(null);
            return;
          }
          const out: ErpSnapshotBundle = {};
          for (const row of rows) {
            if (row.key === 'summary') {
              out.summary = row.data;
            } else if (Array.isArray(row.data)) {
              (out as Record<string, unknown>)[row.key] = dedupById(row.data);
            }
          }
          resolve(out);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  if (bundle && Object.keys(bundle).length > 0) {
    // Clean up legacy bloated localStorage snapshot if still present
    try {
      if (typeof window !== 'undefined' && window.localStorage.getItem(LEGACY_LS_SNAPSHOT_KEY)) {
        window.localStorage.removeItem(LEGACY_LS_SNAPSHOT_KEY);
      }
    } catch {
      // ignore
    }
    return bundle;
  }

  // One-time migration from legacy localStorage snapshot into IndexedDB
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const legacyRaw = window.localStorage.getItem(LEGACY_LS_SNAPSHOT_KEY);
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw);
        const migrated: ErpSnapshotBundle = {
          summary: parsed.summary || undefined,
          transactions: Array.isArray(parsed.transactions) ? dedupById<InventoryTransaction>(parsed.transactions) : undefined,
          parts: Array.isArray(parsed.parts) ? dedupById<Part>(parsed.parts) : undefined,
          machines: Array.isArray(parsed.machines) ? dedupById<Machine>(parsed.machines) : undefined,
          routings: Array.isArray(parsed.routings) ? dedupById<Routing>(parsed.routings) : undefined,
          dies: Array.isArray(parsed.dies) ? dedupById<DieMold>(parsed.dies) : undefined,
          operators: Array.isArray(parsed.operators) ? dedupById<Operator>(parsed.operators) : undefined,
          halls: Array.isArray(parsed.halls) ? dedupById<FactoryHall>(parsed.halls) : undefined,
          plans: Array.isArray(parsed.plans) ? dedupById<ProductionPlan>(parsed.plans) : undefined,
          coils: Array.isArray(parsed.coils) ? dedupById<SapcoCoilReceipt>(parsed.coils) : undefined,
        };
        await saveErpSnapshotPatchToIdb(migrated);
        window.localStorage.removeItem(LEGACY_LS_SNAPSHOT_KEY);
        return migrated;
      }
    } catch {
      // ignore malformed legacy snapshot
    }
  }

  return null;
}

export async function clearErpSnapshotsInIdb(): Promise<void> {
  memoryPrefetchMirror.clear();
  const db = await openCacheDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction([STORE_SNAPSHOTS, STORE_PREFETCH], 'readwrite');
      tx.objectStore(STORE_SNAPSHOTS).clear();
      tx.objectStore(STORE_PREFETCH).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ============================================================================
// Prefetched API Response Cache (IndexedDB + Instant In-Memory Mirror)
// ============================================================================

export async function hydratePrefetchCacheMirror(): Promise<void> {
  if (prefetchHydrated) return;
  prefetchHydrated = true;
  const db = await openCacheDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_PREFETCH, 'readonly');
      const req = tx.objectStore(STORE_PREFETCH).getAll();
      req.onsuccess = () => {
        const rows = (req.result || []) as IdBPrefetchedApiEntry[];
        for (const row of rows) {
          if (row?.url && typeof row.bodyText === 'string') {
            memoryPrefetchMirror.set(row.url, row);
          }
        }
        resolve();
      };
      req.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Synchronous fast-path lookup from the hydrated IndexedDB mirror (<0.1ms).
 */
export function getSyncPrefetchedApiEntry(url: string): IdBPrefetchedApiEntry | null {
  return memoryPrefetchMirror.get(url) || null;
}

export async function getIdbPrefetchedApiEntry(url: string): Promise<IdBPrefetchedApiEntry | null> {
  const fromMem = memoryPrefetchMirror.get(url);
  if (fromMem) return fromMem;

  const db = await openCacheDb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_PREFETCH, 'readonly');
      const req = tx.objectStore(STORE_PREFETCH).get(url);
      req.onsuccess = () => {
        const val = req.result as IdBPrefetchedApiEntry | undefined;
        if (val?.url) {
          memoryPrefetchMirror.set(val.url, val);
          resolve(val);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function setIdbPrefetchedApiEntry(entry: IdBPrefetchedApiEntry): Promise<void> {
  if (!entry.url.startsWith('/api/')) return;
  // Cap single cached payload at 4MB to keep IndexedDB nimble
  if (entry.bodyText.length > 4 * 1024 * 1024) return;
  memoryPrefetchMirror.set(entry.url, entry);

  const db = await openCacheDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_PREFETCH, 'readwrite');
      tx.objectStore(STORE_PREFETCH).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Marks cached API entries expired on data mutation while retaining offline fallback copies
 * so offline browsing remains intact but online tabs immediately refresh fresh data.
 */
export async function markIdbPrefetchCacheStale(): Promise<void> {
  for (const [key, entry] of memoryPrefetchMirror.entries()) {
    memoryPrefetchMirror.set(key, { ...entry, expiresAt: 0 });
  }
  const db = await openCacheDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_PREFETCH, 'readwrite');
      const store = tx.objectStore(STORE_PREFETCH);
      const req = store.getAll();
      req.onsuccess = () => {
        const rows = (req.result || []) as IdBPrefetchedApiEntry[];
        for (const row of rows) {
          store.put({ ...row, expiresAt: 0 });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getErpIdbCacheStats(): Promise<ErpIdbCacheStats> {
  const db = await openCacheDb();
  if (!db) {
    return {
      snapshotSlices: 0,
      totalSnapshotRecords: 0,
      prefetchedEndpoints: memoryPrefetchMirror.size,
      lastSnapshotUpdatedAt: null,
      lastPrefetchAt: null,
    };
  }
  return new Promise(resolve => {
    try {
      const tx = db.transaction([STORE_SNAPSHOTS, STORE_PREFETCH], 'readonly');
      const snapReq = tx.objectStore(STORE_SNAPSHOTS).getAll();
      const prefReq = tx.objectStore(STORE_PREFETCH).getAll();
      let snaps: SnapshotRecordMeta[] = [];
      let prefs: IdBPrefetchedApiEntry[] = [];

      snapReq.onsuccess = () => {
        snaps = (snapReq.result || []) as SnapshotRecordMeta[];
      };
      prefReq.onsuccess = () => {
        prefs = (prefReq.result || []) as IdBPrefetchedApiEntry[];
      };
      tx.oncomplete = () => {
        const totalSnapshotRecords = snaps.reduce((sum, s) => sum + (s.count || 0), 0);
        const lastSnapshotUpdatedAt = snaps.reduce<number | null>(
          (max, s) => (max === null || s.updatedAt > max ? s.updatedAt : max),
          null,
        );
        const lastPrefetchAt = prefs.reduce<number | null>(
          (max, p) => (max === null || p.cachedAt > max ? p.cachedAt : max),
          null,
        );
        resolve({
          snapshotSlices: snaps.length,
          totalSnapshotRecords,
          prefetchedEndpoints: prefs.length,
          lastSnapshotUpdatedAt,
          lastPrefetchAt,
        });
      };
      tx.onerror = () =>
        resolve({
          snapshotSlices: 0,
          totalSnapshotRecords: 0,
          prefetchedEndpoints: memoryPrefetchMirror.size,
          lastSnapshotUpdatedAt: null,
          lastPrefetchAt: null,
        });
    } catch {
      resolve({
        snapshotSlices: 0,
        totalSnapshotRecords: 0,
        prefetchedEndpoints: memoryPrefetchMirror.size,
        lastSnapshotUpdatedAt: null,
        lastPrefetchAt: null,
      });
    }
  });
}

// ============================================================================
// Navigation Analytics Persistence (for Smart Background Prefetcher)
// ============================================================================

export async function loadNavAnalyticsFromIdb(): Promise<NavigationAnalyticsRecord | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAV_ANALYTICS, 'readonly');
      const req = tx.objectStore(STORE_NAV_ANALYTICS).get('profile');
      req.onsuccess = () => resolve((req.result as NavigationAnalyticsRecord) || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveNavAnalyticsToIdb(record: NavigationAnalyticsRecord): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAV_ANALYTICS, 'readwrite');
      tx.objectStore(STORE_NAV_ANALYTICS).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
