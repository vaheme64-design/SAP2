import { useCallback, useEffect, useRef, useState } from 'react';

interface CacheRecord<T> {
  data: T;
  fetchedAt: number;
}

const queryCache = new Map<string, CacheRecord<any>>();
const inFlightRequests = new Map<string, Promise<any>>();
const cacheListeners = new Map<string, Set<() => void>>();

function notifyKey(key: string) {
  const listeners = cacheListeners.get(key);
  if (!listeners) return;
  listeners.forEach(fn => {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  });
}

export function invalidateErpQuery(keyOrPrefix: string): void {
  for (const key of Array.from(queryCache.keys())) {
    if (key === keyOrPrefix || key.startsWith(keyOrPrefix)) {
      queryCache.delete(key);
      notifyKey(key);
    }
  }
}

export interface UseErpQueryOptions<T> {
  queryKey: string;
  fetcher: (signal: AbortSignal) => Promise<T>;
  staleTimeMs?: number;
  enabled?: boolean;
  initialData?: T;
}

/**
 * ENG-5: Lightweight cross-tab query cache hook with request deduplication,
 * stale-while-revalidate caching, and prefix invalidation.
 */
export function useErpQuery<T>({
  queryKey,
  fetcher,
  staleTimeMs = 30_000,
  enabled = true,
  initialData,
}: UseErpQueryOptions<T>) {
  const cached = queryCache.get(queryKey) as CacheRecord<T> | undefined;
  const [data, setData] = useState<T | undefined>(cached ? cached.data : initialData);
  const [loading, setLoading] = useState<boolean>(enabled && !cached);
  const [error, setError] = useState<string | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const executeFetch = useCallback(
    async (force = false) => {
      if (!enabled) return;
      const existing = queryCache.get(queryKey) as CacheRecord<T> | undefined;
      if (!force && existing && Date.now() - existing.fetchedAt < staleTimeMs) {
        setData(existing.data);
        setLoading(false);
        return;
      }

      setLoading(prev => prev || !existing);
      setError(null);

      try {
        let promise = inFlightRequests.get(queryKey) as Promise<T> | undefined;
        if (!promise || force) {
          const controller = new AbortController();
          promise = fetcherRef.current(controller.signal);
          inFlightRequests.set(queryKey, promise);
        }
        const result = await promise;
        queryCache.set(queryKey, { data: result, fetchedAt: Date.now() });
        setData(result);
        notifyKey(queryKey);
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          setError(err?.message || 'خطا در دریافت داده‌ها');
        }
      } finally {
        inFlightRequests.delete(queryKey);
        setLoading(false);
      }
    },
    [enabled, queryKey, staleTimeMs]
  );

  useEffect(() => {
    const sync = () => {
      const entry = queryCache.get(queryKey) as CacheRecord<T> | undefined;
      if (entry) {
        setData(entry.data);
      } else {
        void executeFetch(true);
      }
    };
    if (!cacheListeners.has(queryKey)) {
      cacheListeners.set(queryKey, new Set());
    }
    cacheListeners.get(queryKey)!.add(sync);

    if (enabled) {
      void executeFetch(false);
    }
    return () => {
      cacheListeners.get(queryKey)?.delete(sync);
    };
  }, [queryKey, enabled, executeFetch]);

  return {
    data,
    loading,
    error,
    refetch: () => executeFetch(true),
  };
}
