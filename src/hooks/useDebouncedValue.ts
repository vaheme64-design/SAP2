import { useDeferredValue, useEffect, useState } from 'react';

/**
 * ENG-6 / UX-2: Shared debounce hook (default 300ms) for search & filter bars.
 */
export function useDebouncedValue<T>(value: T, delayMs: number = 300): T {
  const [debounced, setDebounced] = useState<T>(value);

  useEffect(() => {
    if (delayMs <= 0) {
      setDebounced(value);
      return;
    }
    const timer = window.setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}

/**
 * Combines 300ms debounce with React 19 useDeferredValue so heavy filtering/sorting
 * never blocks keystrokes and exposes `isPending` for subtle pending indicators.
 */
export function useDeferredFilterValue<T>(
  value: T,
  delayMs: number = 300
): { debounced: T; deferred: T; isPending: boolean } {
  const debounced = useDebouncedValue(value, delayMs);
  const deferred = useDeferredValue(debounced);
  const isPending = debounced !== value || deferred !== debounced;
  return { debounced, deferred, isPending };
}
