import { useCallback, useEffect, useRef, useState } from 'react';
import { useDebouncedValue } from './useDebouncedValue';

export interface ServerTableQueryState {
  page: number;
  pageSize: number;
  sortKey?: string;
  sortDir?: 'asc' | 'desc';
  search?: string;
  filters?: Record<string, string | undefined>;
}

export interface UseServerDataTableOptions<T> {
  endpoint: string;
  initialPageSize?: number;
  initialSortKey?: string;
  initialSortDir?: 'asc' | 'desc';
  search?: string;
  filters?: Record<string, string | undefined>;
  enabled?: boolean;
  debounceMs?: number;
  mapResponse?: (json: any) => { data: T[]; total: number; nextCursor?: any };
}

/**
 * UX-1: Generic server-driven pagination/sort/filter hook backed by ENG-1 pushdown endpoints.
 * Fetches only the requested page slice from the server and cancels stale in-flight requests.
 */
export function useServerDataTable<T>({
  endpoint,
  initialPageSize = 50,
  initialSortKey = 'createdAt',
  initialSortDir = 'desc',
  search = '',
  filters = {},
  enabled = true,
  debounceMs = 300,
  mapResponse,
}: UseServerDataTableOptions<T>) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);
  const [sortKey, setSortKey] = useState<string>(initialSortKey);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(initialSortDir);
  const [data, setData] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const debouncedSearch = useDebouncedValue(search, debounceMs);
  const filtersKey = JSON.stringify(filters);
  const abortRef = useRef<AbortController | null>(null);

  // Reset to page 1 when search or filters change
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, filtersKey]);

  const fetchPage = useCallback(async () => {
    if (!enabled) return;
    if (abortRef.current) {
      abortRef.current.abort();
    }
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const params = new URLSearchParams();
      params.set('limit', String(pageSize));
      params.set('offset', String((page - 1) * pageSize));
      if (sortKey) params.set('sortBy', sortKey);
      if (sortDir) params.set('sortDir', sortDir);
      if (debouncedSearch.trim()) params.set('search', debouncedSearch.trim());

      const parsedFilters: Record<string, string | undefined> = JSON.parse(filtersKey);
      for (const [k, v] of Object.entries(parsedFilters)) {
        if (v !== undefined && v !== '' && v !== 'ALL') {
          params.set(k, v);
        }
      }

      const sep = endpoint.includes('?') ? '&' : '?';
      const res = await fetch(`${endpoint}${sep}${params.toString()}`, {
        signal: controller.signal,
      });
      const json = await res.json();
      if (!res.ok || json.success === false) {
        throw new Error(json.error || `خطا در دریافت صفحه (${res.status})`);
      }

      if (mapResponse) {
        const mapped = mapResponse(json);
        setData(mapped.data);
        setTotal(mapped.total);
      } else {
        setData(Array.isArray(json.data) ? json.data : []);
        setTotal(typeof json.total === 'number' ? json.total : (json.data?.length ?? 0));
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      setError(err?.message || 'خطا در ارتباط با سرور');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [enabled, endpoint, page, pageSize, sortKey, sortDir, debouncedSearch, filtersKey, mapResponse]);

  useEffect(() => {
    void fetchPage();
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchPage, reloadTick]);

  const handleSortChange = useCallback((nextKey: string, nextDir: 'asc' | 'desc') => {
    setSortKey(nextKey);
    setSortDir(nextDir);
    setPage(1);
  }, []);

  const handlePageSizeChange = useCallback((nextSize: number) => {
    setPageSize(nextSize);
    setPage(1);
  }, []);

  const refresh = useCallback(() => {
    setReloadTick(t => t + 1);
  }, []);

  return {
    data,
    total,
    loading,
    error,
    sortKey,
    sortDir,
    refresh,
    onSortChange: handleSortChange,
    pagination: {
      currentPage: page,
      pageSize,
      totalItems: total,
      onPageChange: setPage,
      pageSizeOptions: [25, 50, 100, 250],
      onPageSizeChange: handlePageSizeChange,
    },
  };
}
