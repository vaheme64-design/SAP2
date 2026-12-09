/**
 * Shared production status ranking & sorting utilities across all PP / Shop Floor / OP / WIP views.
 *
 * Guarantees that:
 *   0 — Active / In-progress & Paused items ALWAYS appear at the top
 *   1 — Planned / Released / Ready / Pending items appear right below in-progress
 *   2 — Completed / Closed items ALWAYS sink below active & planned items
 *   3 — Cancelled / Skipped items appear last
 */

export type ProductionStatusScope =
  | 'ALL'
  | 'ACTIVE'
  | 'IN_PROGRESS'
  | 'PLANNED'
  | 'COMPLETED';

export function isCompletedProductionStatus(status?: string | null): boolean {
  const s = String(status || '').toUpperCase();
  return s === 'COMPLETED' || s === 'CLOSED' || s === 'DONE' || s === 'FINISHED';
}

export function isCancelledProductionStatus(status?: string | null): boolean {
  const s = String(status || '').toUpperCase();
  return s === 'CANCELLED' || s === 'CANCELED' || s === 'SKIPPED';
}

export function isActiveInProgressStatus(status?: string | null): boolean {
  const s = String(status || '').toUpperCase();
  return s === 'IN_PROGRESS' || s === 'PAUSED' || s === 'ON_HOLD' || s === 'RUNNING';
}

export function getProductionStatusRank(status?: string | null): number {
  const s = String(status || '').toUpperCase();
  if (s === 'IN_PROGRESS' || s === 'RUNNING') return 0;
  if (s === 'PAUSED' || s === 'ON_HOLD') return 1;
  if (s === 'READY') return 2;
  if (s === 'RELEASED') return 3;
  if (s === 'PLANNED' || s === 'PENDING' || s === 'ROLLED_FORWARD') return 4;
  if (s === 'COMPLETED' || s === 'CLOSED' || s === 'DONE' || s === 'FINISHED') return 8;
  if (s === 'CANCELLED' || s === 'CANCELED' || s === 'SKIPPED') return 9;
  return 5;
}

/**
 * Derive an overall status bucket for a multi-operation schedule item (used in OP Scheduler / WIP Tracker).
 */
export function deriveScheduleItemStatus(ops: Array<{ status?: string; completedGoodQty?: number; effectiveTargetQty?: number; inProgressQty?: number }>): 'IN_PROGRESS' | 'PLANNED' | 'COMPLETED' {
  if (!ops || ops.length === 0) return 'PLANNED';
  const allCompleted = ops.every(
    op =>
      isCompletedProductionStatus(op.status) ||
      ((op.effectiveTargetQty || 0) > 0 && (op.completedGoodQty || 0) >= (op.effectiveTargetQty || 0)),
  );
  if (allCompleted) return 'COMPLETED';

  const anyInProgress = ops.some(
    op =>
      isActiveInProgressStatus(op.status) ||
      (op.inProgressQty || 0) > 0 ||
      (op.completedGoodQty || 0) > 0,
  );
  if (anyInProgress) return 'IN_PROGRESS';

  return 'PLANNED';
}

export function matchesStatusScope(
  status: string | null | undefined,
  scope: ProductionStatusScope,
): boolean {
  if (scope === 'ALL') return true;
  if (scope === 'ACTIVE') {
    return !isCompletedProductionStatus(status) && !isCancelledProductionStatus(status);
  }
  if (scope === 'IN_PROGRESS') {
    return isActiveInProgressStatus(status);
  }
  if (scope === 'PLANNED') {
    const s = String(status || '').toUpperCase();
    return s === 'PLANNED' || s === 'RELEASED' || s === 'READY' || s === 'PENDING' || s === 'ROLLED_FORWARD';
  }
  if (scope === 'COMPLETED') {
    return isCompletedProductionStatus(status);
  }
  return true;
}

/**
 * Checks whether a target YYYY-MM-DD date overlaps a [start, end] ISO date range.
 */
export function isoDateMatchesRange(
  selectedIsoDate: string,
  startIso?: string | null,
  endIso?: string | null,
): boolean {
  const target = (selectedIsoDate || '').slice(0, 10);
  if (!target) return true;
  const s = (startIso || '').slice(0, 10);
  const e = (endIso || s).slice(0, 10);
  if (!s) return false;
  return s === target || (s <= target && e >= target);
}
