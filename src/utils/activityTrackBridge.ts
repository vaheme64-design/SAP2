import { RouteState } from '../context/RouterContext';

export type ActivitySeverity = 'normal' | 'shortage' | 'delay';

export type ActivityEntityType =
  | 'mo'
  | 'quota'
  | 'station'
  | 'part'
  | 'coil'
  | 'order'
  | 'contract'
  | 'module';

export interface ActivityCopilotHint {
  entityCode?: string;
  entityName?: string;
  metricSummary?: string;
  suggestedPrompt?: string;
}

export interface ActivityTrackEntry {
  id: string;
  dedupeKey: string;
  keyIdentifier: string;
  subject?: string;
  actionContext: string;
  moduleLabel: string;
  entityType: ActivityEntityType;
  severity: ActivitySeverity;
  severityLabel?: string;
  route: RouteState;
  filterScope?: string;
  filtersSnapshot?: Record<string, any>;
  timestamp: number;
  copilotHint?: ActivityCopilotHint;
}

export interface RecordActivityInput {
  dedupeKey?: string;
  keyIdentifier: string;
  subject?: string;
  actionContext: string;
  moduleLabel?: string;
  entityType?: ActivityEntityType;
  severity?: ActivitySeverity;
  severityLabel?: string;
  routeOverride?: Partial<RouteState>;
  filterScope?: string;
  filtersSnapshot?: Record<string, any>;
  copilotHint?: ActivityCopilotHint;
  /** If true, updates the currently active entry in-place when on the same route */
  replaceCurrent?: boolean;
}

export const ACTIVITY_RECORD_EVENT = 'kpims:record-activity';
export const ACTIVITY_UPDATE_FILTERS_EVENT = 'kpims:update-activity-filters';
export const ACTIVITY_RESTORE_FILTERS_EVENT = 'kpims:restore-activity-filters';
export const OPEN_QUICK_SWITCHER_EVENT = 'kpims:open-quick-switcher';
export const OPEN_COPILOT_WITH_ACTIVITY_EVENT = 'kpims:open-copilot';

/**
 * Push a semantic activity entry ("Subject + Key Identifier — Action") into the Left Auto-Hide Activity Track.
 */
export function recordActivity(input: RecordActivityInput): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<RecordActivityInput>(ACTIVITY_RECORD_EVENT, { detail: input }));
}

/**
 * Keep the active activity entry's filter snapshot synchronized so stepping back/forward restores exact filters.
 */
export function updateActivityFilters(
  filterScope: string,
  filtersSnapshot: Record<string, any>,
): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<{ filterScope: string; filtersSnapshot: Record<string, any> }>(
      ACTIVITY_UPDATE_FILTERS_EVENT,
      { detail: { filterScope, filtersSnapshot } },
    ),
  );
}

/**
 * Open the global Ctrl+K Quick Switcher modal from anywhere in the shell.
 */
export function openGlobalQuickSwitcher(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPEN_QUICK_SWITCHER_EVENT));
}

/**
 * Open the context-aware Copilot modal anchored to a specific Activity Track entry.
 */
export function openCopilotForActivity(entry?: ActivityTrackEntry | null, autoAnalyze = false): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<{ entry?: ActivityTrackEntry | null; autoAnalyze?: boolean }>(
      OPEN_COPILOT_WITH_ACTIVITY_EVENT,
      { detail: { entry: entry ?? null, autoAnalyze } },
    ),
  );
}

/**
 * Format an activity entry's primary human-readable title:
 * e.g. "MO-2026-761478-CC5 (کمربند مخزن گاز) — تغییر اولویت"
 */
export function formatActivityHeadline(entry: ActivityTrackEntry): string {
  const subj = entry.subject?.trim();
  const base = subj ? `${entry.keyIdentifier} (${subj})` : entry.keyIdentifier;
  return entry.actionContext ? `${base} — ${entry.actionContext}` : base;
}
