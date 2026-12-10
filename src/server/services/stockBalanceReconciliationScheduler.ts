/**
 * ENG-2: StockBalance Reconciliation Scheduler & Discrepancy Monitor
 * Periodically reconciles StockBalance snapshots against the immutable
 * InventoryTransaction ledger and surfaces discrepancies to Exception Center.
 */

import {
  getFallbackInventoryReconciliation,
  getRelationalInventoryReconciliation,
  type InventoryReconciliationReport,
} from '../inventoryReconciliationService';
import { isDatabaseUrlConfigured, getPrismaClient } from '../db/prisma';
import type {
  CoilIssueReturnRecord,
  InventoryDocument,
  InventoryReservation,
  Part,
  PhysicalCoil,
  SapcoContract,
} from '../../types/inventory';

interface CachedReconciliationEntry {
  report: InventoryReconciliationReport;
  cachedAt: number;
}

// Ephemeral cache only (G11 compliant: TTL-bounded, no authoritative business state)
const RECONCILE_CACHE_TTL_MS = 10 * 60 * 1000;
let latestReconciliationCache: CachedReconciliationEntry | null = null;
let reconciliationTimer: ReturnType<typeof setInterval> | null = null;

export interface ReconciliationFallbackProvider {
  getDocuments: () => InventoryDocument[];
  getReservations: () => InventoryReservation[];
  getParts: () => Part[];
  getQcHolds: () => Record<string, any>;
  getCoils: () => PhysicalCoil[];
  getCoilIssueRecords: () => CoilIssueReturnRecord[];
  getContracts: () => SapcoContract[];
}

export function getLatestCachedReconciliation(): InventoryReconciliationReport | null {
  if (!latestReconciliationCache) return null;
  if (Date.now() - latestReconciliationCache.cachedAt > RECONCILE_CACHE_TTL_MS) {
    return null;
  }
  return latestReconciliationCache.report;
}

export function invalidateReconciliationCache(): void {
  latestReconciliationCache = null;
}

export async function runStockBalanceReconciliation(
  provider: ReconciliationFallbackProvider
): Promise<InventoryReconciliationReport> {
  let report: InventoryReconciliationReport;

  if (isDatabaseUrlConfigured()) {
    const prisma = getPrismaClient();
    report = await getRelationalInventoryReconciliation(prisma, provider.getParts());
  } else {
    report = getFallbackInventoryReconciliation({
      documents: provider.getDocuments(),
      reservations: provider.getReservations(),
      parts: provider.getParts(),
      qcHolds: provider.getQcHolds(),
      coils: provider.getCoils(),
      coilIssueRecords: provider.getCoilIssueRecords(),
      contracts: provider.getContracts(),
    });
  }

  latestReconciliationCache = {
    report,
    cachedAt: Date.now(),
  };

  return report;
}

export function startInventoryReconciliationScheduler(
  provider: ReconciliationFallbackProvider,
  intervalMs: number = Number(process.env.RECONCILE_INTERVAL_MS || 6 * 60 * 60 * 1000)
): void {
  if (reconciliationTimer) return;
  const safeInterval = Number.isFinite(intervalMs) && intervalMs >= 60_000 ? intervalMs : 6 * 60 * 60 * 1000;
  reconciliationTimer = setInterval(() => {
    runStockBalanceReconciliation(provider).catch(err => {
      console.warn('Scheduled StockBalance reconciliation warning:', err instanceof Error ? err.message : err);
    });
  }, safeInterval);
  if (typeof reconciliationTimer.unref === 'function') {
    reconciliationTimer.unref();
  }
}

export function stopInventoryReconciliationScheduler(): void {
  if (reconciliationTimer) {
    clearInterval(reconciliationTimer);
    reconciliationTimer = null;
  }
}
