import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { FioriErrorBoundary } from './components/fiori/ui';
import { enqueueOfflineTransaction } from './utils/offlineTransactionQueue';
import {
  getSyncPrefetchedApiEntry,
  hydratePrefetchCacheMirror,
  markIdbPrefetchCacheStale,
  setIdbPrefetchedApiEntry,
} from './utils/erpIndexedDbCache';
import './index.css';

interface ClientCachedApiEntry {
  status: number;
  statusText: string;
  contentType: string;
  bodyText: string;
  expiresAt: number;
}

const CLIENT_API_CACHE_TTL_MS = 20_000;
const CLIENT_IDB_CACHE_TTL_MS = 60_000;
const CLIENT_API_CACHE_MAX_ENTRIES = 180;
const CLIENT_NEVER_CACHE_PREFIXES = [
  '/api/db/',
  '/api/health',
  '/api/test-erp-flow',
  '/api/auth/',
  '/api/export',
  '/api/backup',
];
const CLIENT_READ_ONLY_POST_PATHS = new Set<string>([
  '/api/planning/validate-mo-compatibility',
]);

// Propagate active operator RBAC context & provide mutation-aware instant read caching (Memory + IndexedDB) for /api/*
if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
  try {
    void hydratePrefetchCacheMirror();

    const nativeFetch = window.fetch.bind(window);
    const apiCache = new Map<string, ClientCachedApiEntry>();
    const inFlightGets = new Map<string, { epoch: number; promise: Promise<ClientCachedApiEntry | null> }>();
    let clientCacheEpoch = 1;

    const clearClientApiCache = () => {
      clientCacheEpoch += 1;
      apiCache.clear();
      inFlightGets.clear();
      void markIdbPrefetchCacheStale();
      if (typeof caches !== 'undefined') {
        void caches.delete('kpims-factory-api-cache').catch(() => {});
      }
    };

    (window as unknown as { __kpimsClearApiCache?: () => void }).__kpimsClearApiCache = clearClientApiCache;

    // Immediately drop client cache when any module announces a data update
    window.addEventListener('kpims-wip-updated', clearClientApiCache);
    window.addEventListener('kpims-master-data-updated', clearClientApiCache);
    window.addEventListener('kpims-parts-imported', clearClientApiCache);

    const buildResponse = (entry: ClientCachedApiEntry, cacheStatus: string) =>
      new Response(entry.bodyText, {
        status: entry.status,
        statusText: entry.statusText,
        headers: {
          'Content-Type': entry.contentType || 'application/json; charset=utf-8',
          'X-KPIMS-Client-Cache': cacheStatus,
        },
      });

    const shouldBypassClientCache = (urlStr: string, headers: Headers): boolean => {
      const pathOnly = urlStr.split('?')[0] || urlStr;
      if (CLIENT_NEVER_CACHE_PREFIXES.some((prefix) => pathOnly.startsWith(prefix))) {
        return true;
      }
      if (/[?&](fresh|nocache)=(1|true)/i.test(urlStr) || /[?&]force=true/i.test(urlStr)) {
        return true;
      }
      const noCacheHdr = (headers.get('x-kpims-nocache') || '').trim().toLowerCase();
      if (noCacheHdr === '1' || noCacheHdr === 'true') {
        return true;
      }
      const cc = (headers.get('cache-control') || '').toLowerCase();
      if (cc.includes('no-cache') || cc.includes('no-store')) {
        return true;
      }
      return false;
    };

    const wrappedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (!urlStr.startsWith('/api/')) {
        return nativeFetch(input, init);
      }

      const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
      if (!headers.has('x-kpims-role')) {
        const activeRole = localStorage.getItem('kpims_active_role') || 'ADMIN';
        headers.set('x-kpims-role', activeRole);
      }
      if (!headers.has('x-kpims-uid')) {
        const activeUid = localStorage.getItem('kpims_active_uid') || 'USR-PROD-01';
        headers.set('x-kpims-uid', activeUid);
      }

      const method = (init?.method || (input instanceof Request ? input.method : 'GET') || 'GET').toUpperCase();
      const pathOnly = urlStr.split('?')[0] || urlStr;

      // Any mutating API call invalidates client read cache both before and after completion
      if (method !== 'GET' && method !== 'HEAD') {
        const isReadOnlyPost = method === 'POST' && CLIENT_READ_ONLY_POST_PATHS.has(pathOnly);
        const bypassOfflineQueue = headers.get('x-offline-queue-bypass') === '1';
        if (!isReadOnlyPost) {
          clearClientApiCache();
        }

        const extractBodyText = (): string | null => {
          if (typeof init?.body === 'string') return init.body;
          return null;
        };

        const queueAndBuildOfflineResponse = (reason?: string) => {
          const queued = enqueueOfflineTransaction({
            url: urlStr,
            method,
            bodyText: extractBodyText(),
            contentType: headers.get('content-type') || 'application/json',
            idempotencyKey: headers.get('idempotency-key') || undefined,
            errorReason: reason,
          });
          return new Response(
            JSON.stringify({
              success: false,
              queuedOffline: Boolean(queued),
              offlineTxId: queued?.id,
              error:
                'اتصال به سرور برقرار نیست. این تراکنش در صف آفلاین ذخیره شد و پس از برقراری اتصال می‌توانید از پنل صف آفلاین مجدداً آن را ارسال کنید.',
            }),
            {
              status: 503,
              statusText: 'Service Unavailable (Queued Offline)',
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'X-KPIMS-Offline-Queued': queued ? '1' : '0',
              },
            },
          );
        };

        if (!isReadOnlyPost && !bypassOfflineQueue && typeof navigator !== 'undefined' && !navigator.onLine) {
          return Promise.resolve(queueAndBuildOfflineResponse());
        }

        return nativeFetch(input, { ...init, headers })
          .then((res) => {
            if (!isReadOnlyPost) {
              clearClientApiCache();
            }
            return res;
          })
          .catch((err) => {
            if (!isReadOnlyPost && !bypassOfflineQueue) {
              return queueAndBuildOfflineResponse(err instanceof Error ? err.message : 'قطع ارتباط شبکه');
            }
            throw err;
          });
      }

      if (method === 'HEAD' || shouldBypassClientCache(urlStr, headers)) {
        return nativeFetch(input, { ...init, headers });
      }

      const isPrefetchCall = headers.get('x-kpims-prefetch') === '1';

      // 1. Fast path: serve unexpired response directly from RAM memory (<1ms)
      const now = Date.now();
      const cached = apiCache.get(urlStr);
      if (!isPrefetchCall && cached && cached.expiresAt > now) {
        return Promise.resolve(buildResponse(cached, 'HIT'));
      }

      // 2. Second-tier fast path: serve prefetched/persisted IndexedDB snapshot instantly
      const idbCached = getSyncPrefetchedApiEntry(urlStr);
      if (!isPrefetchCall && idbCached) {
        if (idbCached.expiresAt > now) {
          return Promise.resolve(buildResponse(idbCached, 'IDB-PREFETCH-HIT'));
        }
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          return Promise.resolve(buildResponse(idbCached, 'IDB-OFFLINE-FALLBACK'));
        }
      }

      // 3. Coalesce concurrent identical GET requests (e.g. multiple components mounting at once)
      const startEpoch = clientCacheEpoch;
      const existing = inFlightGets.get(urlStr);
      if (existing && existing.epoch === startEpoch) {
        return existing.promise.then((entry) => {
          if (entry && clientCacheEpoch === startEpoch) {
            return buildResponse(entry, 'COALESCED');
          }
          return nativeFetch(input, { ...init, headers });
        });
      }

      let rawFallbackResponse: Response | null = null;
      const fetchPromise = nativeFetch(input, { ...init, headers })
        .then(async (res) => {
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            const bodyText = await res.text();
            const fetchedAt = Date.now();
            const entry: ClientCachedApiEntry = {
              status: res.status,
              statusText: res.statusText,
              contentType,
              bodyText,
              expiresAt: fetchedAt + CLIENT_API_CACHE_TTL_MS,
            };
            if (clientCacheEpoch === startEpoch) {
              if (apiCache.size >= CLIENT_API_CACHE_MAX_ENTRIES) {
                const oldestKey = apiCache.keys().next().value;
                if (oldestKey !== undefined) apiCache.delete(oldestKey);
              }
              apiCache.set(urlStr, entry);
              void setIdbPrefetchedApiEntry({
                url: urlStr,
                status: entry.status,
                statusText: entry.statusText,
                contentType: entry.contentType,
                bodyText: entry.bodyText,
                cachedAt: fetchedAt,
                expiresAt: fetchedAt + CLIENT_IDB_CACHE_TTL_MS,
              });
            }
            return entry;
          }
          rawFallbackResponse = res;
          return null;
        })
        .catch((err) => {
          // Graceful offline fallback from IndexedDB if network drops mid-request
          if (idbCached) {
            return idbCached;
          }
          throw err;
        })
        .finally(() => {
          const cur = inFlightGets.get(urlStr);
          if (cur && cur.promise === fetchPromise) {
            inFlightGets.delete(urlStr);
          }
        });

      inFlightGets.set(urlStr, { epoch: startEpoch, promise: fetchPromise });

      return fetchPromise.then((entry) => {
        if (entry) {
          return buildResponse(entry, 'MISS');
        }
        if (rawFallbackResponse) {
          return rawFallbackResponse;
        }
        return nativeFetch(input, { ...init, headers });
      });
    };

    const ownDesc = Object.getOwnPropertyDescriptor(window, 'fetch');
    if (!ownDesc || ownDesc.configurable) {
      Object.defineProperty(window, 'fetch', {
        value: wrappedFetch,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    } else if (ownDesc.writable) {
      window.fetch = wrappedFetch;
    }
  } catch {
    // Preserve native fetch if host sandbox disallows redefining window.fetch
  }
}

// Register Service Worker for offline factory floor operations
registerSW({ immediate: true });

createRoot(document.getElementById('root')!).render(
  <FioriErrorBoundary
    scope="app"
    moduleName="سامانه برنامه‌ریزی تولید و کنترل موجودی (KPIMS)"
  >
    <App />
  </FioriErrorBoundary>
);
