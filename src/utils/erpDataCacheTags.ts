/**
 * Cache-Tagging Registry for Incremental ERP Data Fetching
 * Allows `loadAllData` to re-fetch only modified sub-modules instead of
 * hammering all 10 backend endpoints on every single save or refresh.
 */

export type ErpDataSliceTag =
  | 'summary'
  | 'transactions'
  | 'parts'
  | 'machines'
  | 'routings'
  | 'dies'
  | 'operators'
  | 'halls'
  | 'plans'
  | 'coils';

export type ErpCacheTagGroup =
  | 'all'
  | 'inventory'
  | 'master_data'
  | 'planning'
  | 'production'
  | 'machines_group';

export type ErpCacheTagInput =
  | ErpDataSliceTag
  | ErpCacheTagGroup
  | Array<ErpDataSliceTag | ErpCacheTagGroup>;

export const ALL_ERP_SLICE_TAGS: ErpDataSliceTag[] = [
  'summary',
  'transactions',
  'parts',
  'machines',
  'routings',
  'dies',
  'operators',
  'halls',
  'plans',
  'coils',
];

const TAG_GROUP_EXPANSION: Record<ErpCacheTagGroup, ErpDataSliceTag[]> = {
  all: ALL_ERP_SLICE_TAGS,
  inventory: ['summary', 'transactions', 'coils'],
  master_data: ['parts', 'machines', 'routings', 'dies', 'operators', 'halls'],
  planning: ['plans', 'summary'],
  production: ['summary', 'transactions', 'plans'],
  machines_group: ['machines', 'dies', 'operators', 'halls'],
};

/** Default fresh window per slice (ms) when not explicitly forced or invalidated */
export const SLICE_STALE_TTL_MS: Record<ErpDataSliceTag, number> = {
  summary: 15_000,
  transactions: 15_000,
  plans: 15_000,
  coils: 25_000,
  parts: 60_000,
  machines: 60_000,
  routings: 60_000,
  dies: 60_000,
  operators: 90_000,
  halls: 90_000,
};

export function resolveErpCacheTags(input?: ErpCacheTagInput): ErpDataSliceTag[] {
  if (!input) return [...ALL_ERP_SLICE_TAGS];
  const rawList = Array.isArray(input) ? input : [input];
  const resolved = new Set<ErpDataSliceTag>();

  for (const tag of rawList) {
    if (tag in TAG_GROUP_EXPANSION) {
      for (const expanded of TAG_GROUP_EXPANSION[tag as ErpCacheTagGroup]) {
        resolved.add(expanded);
      }
    } else if (ALL_ERP_SLICE_TAGS.includes(tag as ErpDataSliceTag)) {
      resolved.add(tag as ErpDataSliceTag);
    }
  }

  return resolved.size > 0 ? Array.from(resolved) : [...ALL_ERP_SLICE_TAGS];
}

export const ERP_CACHE_INVALIDATE_EVENT = 'kpims-cache-invalidate';

/**
 * Emits a targeted cache-invalidation event so App's incremental `loadAllData`
 * re-fetches ONLY the affected sub-module slices.
 */
export function invalidateErpCacheTags(tags: ErpCacheTagInput): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(ERP_CACHE_INVALIDATE_EVENT, {
      detail: { tags: resolveErpCacheTags(tags) },
    }),
  );
}
