import { useEffect, useState } from 'react';

export type OfflineTxStatus = 'PENDING' | 'RETRYING' | 'FAILED';

export interface OfflineQueuedTransaction {
  id: string;
  url: string;
  method: string;
  labelFa: string;
  referenceHint?: string;
  bodyText: string | null;
  contentType: string;
  idempotencyKey: string;
  createdAt: string;
  lastAttemptAt?: string;
  attemptCount: number;
  status: OfflineTxStatus;
  lastError?: string;
}

const STORAGE_KEY = 'kpims_offline_tx_queue_v1';
const MAX_QUEUE_ENTRIES = 50;
const MAX_BODY_BYTES = 256 * 1024;

type QueueListener = (items: OfflineQueuedTransaction[]) => void;
const listeners = new Set<QueueListener>();

function readQueueFromStorage(): OfflineQueuedTransaction[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is OfflineQueuedTransaction =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        typeof item.url === 'string' &&
        item.url.startsWith('/api/') &&
        typeof item.method === 'string',
    );
  } catch {
    return [];
  }
}

let queueState: OfflineQueuedTransaction[] = readQueueFromStorage();

function persistAndNotify(next: OfflineQueuedTransaction[]): void {
  queueState = next.slice(0, MAX_QUEUE_ENTRIES);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(queueState));
    } catch {
      // Ignore quota errors gracefully
    }
  }
  for (const listener of listeners) {
    try {
      listener(queueState);
    } catch {
      // Isolate listener errors
    }
  }
}

export function getOfflineTransactionQueue(): OfflineQueuedTransaction[] {
  return queueState;
}

export function subscribeOfflineQueue(listener: QueueListener): () => void {
  listeners.add(listener);
  listener(queueState);
  return () => {
    listeners.delete(listener);
  };
}

export function useOfflineTransactionQueue(): OfflineQueuedTransaction[] {
  const [items, setItems] = useState<OfflineQueuedTransaction[]>(() => getOfflineTransactionQueue());
  useEffect(() => subscribeOfflineQueue(setItems), []);
  return items;
}

function inferLabelAndHint(url: string, method: string, bodyText: string | null): { labelFa: string; referenceHint?: string } {
  const path = url.split('?')[0] || url;
  let labelFa = `عملیات ${method} (${path.replace('/api/', '')})`;

  if (path.startsWith('/api/inventory/documents')) {
    labelFa = path.endsWith('/post') ? 'ثبت قطعی سند انبار' : 'ثبت سند انبار / حواله';
  } else if (path.includes('/load-material')) {
    labelFa = 'بارگذاری مواد اولیه (حواله ۲۶۱)';
  } else if (path.includes('/production') || path.includes('/report-output')) {
    labelFa = 'ثبت گزارش تولید کارگاه';
  } else if (path.includes('/transfers')) {
    labelFa = 'انتقال WIP بین ایستگاه‌ها';
  } else if (path.startsWith('/api/wip/diagnostics/stage-balance/reconcile')) {
    labelFa = 'همگام‌سازی موجودی مرحله اول (OP-1)';
  } else if (path.startsWith('/api/wip/manufacturing-orders')) {
    labelFa = method === 'DELETE' ? 'حذف دستور ساخت' : 'ثبت / ویرایش دستور ساخت (MO)';
  } else if (path.startsWith('/api/planning')) {
    labelFa = 'ثبت / به‌روزرسانی برنامه تولید';
  } else if (path.startsWith('/api/orders') || path.startsWith('/api/customer-orders')) {
    labelFa = 'ثبت / ویرایش سفارش مشتری';
  } else if (path.startsWith('/api/parts')) {
    labelFa = 'به‌روزرسانی اطلاعات قطعه';
  }

  let referenceHint: string | undefined;
  if (bodyText && bodyText.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(bodyText);
      const candidates = [
        parsed.documentNumber,
        parsed.moNumber,
        parsed.referenceNumber,
        parsed.partCode,
        parsed.code,
        parsed.orderNumber,
      ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
      if (candidates.length > 0) {
        referenceHint = candidates[0].trim().slice(0, 48);
      } else if (parsed.goodQty !== undefined || parsed.goodQuantity !== undefined) {
        const qty = Number(parsed.goodQty ?? parsed.goodQuantity ?? 0);
        if (qty > 0) referenceHint = `تعداد سالم: ${qty}`;
      }
    } catch {
      // non-JSON payload
    }
  }

  return { labelFa, referenceHint };
}

export function enqueueOfflineTransaction(params: {
  url: string;
  method: string;
  bodyText: string | null;
  contentType?: string;
  idempotencyKey?: string;
  errorReason?: string;
}): OfflineQueuedTransaction | null {
  // Security: strictly confine queued replays to same-origin /api/ endpoints
  if (!params.url.startsWith('/api/')) return null;
  const safeBody =
    params.bodyText && params.bodyText.length <= MAX_BODY_BYTES ? params.bodyText : null;
  const key =
    params.idempotencyKey?.trim() ||
    (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? `OFFLINE-${crypto.randomUUID()}`
      : `OFFLINE-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  // Deduplicate by idempotencyKey if already queued
  const existingIdx = queueState.findIndex(item => item.idempotencyKey === key);
  const { labelFa, referenceHint } = inferLabelAndHint(params.url, params.method, safeBody);
  const nowIso = new Date().toISOString();

  if (existingIdx >= 0) {
    const updated = [...queueState];
    updated[existingIdx] = {
      ...updated[existingIdx],
      lastAttemptAt: nowIso,
      attemptCount: updated[existingIdx].attemptCount + 1,
      status: params.errorReason ? 'FAILED' : 'PENDING',
      lastError: params.errorReason || updated[existingIdx].lastError,
    };
    persistAndNotify(updated);
    return updated[existingIdx];
  }

  const entry: OfflineQueuedTransaction = {
    id: `OTX-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    url: params.url,
    method: params.method.toUpperCase(),
    labelFa,
    referenceHint,
    bodyText: safeBody,
    contentType: params.contentType || 'application/json',
    idempotencyKey: key,
    createdAt: nowIso,
    attemptCount: 0,
    status: params.errorReason ? 'FAILED' : 'PENDING',
    lastError: params.errorReason,
  };

  persistAndNotify([entry, ...queueState]);
  return entry;
}

export async function retryOfflineTransaction(id: string): Promise<{ success: boolean; error?: string }> {
  const target = queueState.find(item => item.id === id);
  if (!target) return { success: false, error: 'تراکنش در صف یافت نشد.' };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { success: false, error: 'اتصال اینترنت هنوز برقرار نشده است.' };
  }

  const nowIso = new Date().toISOString();
  persistAndNotify(
    queueState.map(item =>
      item.id === id
        ? { ...item, status: 'RETRYING', lastAttemptAt: nowIso, lastError: undefined }
        : item,
    ),
  );

  try {
    const headers: Record<string, string> = {
      'Content-Type': target.contentType || 'application/json',
      'Idempotency-Key': target.idempotencyKey,
      'X-Offline-Queue-Bypass': '1',
    };

    const res = await fetch(target.url, {
      method: target.method,
      headers,
      body: target.bodyText ?? undefined,
    });

    if (res.ok) {
      persistAndNotify(queueState.filter(item => item.id !== id));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
        window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      }
      return { success: true };
    }

    let errMessage = `خطای سرور (${res.status})`;
    try {
      const json = await res.json();
      if (typeof json?.error === 'string' && json.error.trim()) {
        errMessage = json.error.trim();
      }
    } catch {
      // non-JSON response
    }

    persistAndNotify(
      queueState.map(item =>
        item.id === id
          ? {
              ...item,
              status: 'FAILED',
              attemptCount: item.attemptCount + 1,
              lastAttemptAt: new Date().toISOString(),
              lastError: errMessage,
            }
          : item,
      ),
    );
    return { success: false, error: errMessage };
  } catch (err: any) {
    const errMessage = err?.message || 'خطای شبکه هنگام ارسال مجدد تراکنش';
    persistAndNotify(
      queueState.map(item =>
        item.id === id
          ? {
              ...item,
              status: 'FAILED',
              attemptCount: item.attemptCount + 1,
              lastAttemptAt: new Date().toISOString(),
              lastError: errMessage,
            }
          : item,
      ),
    );
    return { success: false, error: errMessage };
  }
}

export async function retryAllOfflineTransactions(): Promise<{ succeeded: number; failed: number }> {
  // Retry oldest-first to preserve ledger / operation order
  const snapshot = [...queueState].reverse();
  let succeeded = 0;
  let failed = 0;
  for (const item of snapshot) {
    const res = await retryOfflineTransaction(item.id);
    if (res.success) succeeded += 1;
    else failed += 1;
  }
  return { succeeded, failed };
}

export function removeOfflineTransaction(id: string): void {
  persistAndNotify(queueState.filter(item => item.id !== id));
}

export function clearFailedOfflineTransactions(): void {
  persistAndNotify(queueState.filter(item => item.status !== 'FAILED'));
}

export function clearAllOfflineTransactions(): void {
  persistAndNotify([]);
}
