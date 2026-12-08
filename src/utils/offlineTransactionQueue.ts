import { useEffect, useState } from 'react';

export type OfflineTxStatus = 'PENDING' | 'RETRYING' | 'SYNCED' | 'FAILED';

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
  syncedAt?: string;
  serverDocumentNumber?: string;
  lastAttemptAt?: string;
  attemptCount: number;
  status: OfflineTxStatus;
  lastError?: string;
  optimisticTxId?: string;
}

const LEGACY_STORAGE_KEY = 'kpims_offline_tx_queue_v1';
const IDB_NAME = 'kpims_tx_outbox_v1';
const IDB_VERSION = 1;
const IDB_STORE = 'outbox_transactions';
const MAX_ACTIVE_ENTRIES = 100;
const MAX_SYNCED_HISTORY = 40;
const MAX_BODY_BYTES = 512 * 1024;

type QueueListener = (items: OfflineQueuedTransaction[]) => void;
const allListeners = new Set<QueueListener>();

let outboxDbPromise: Promise<IDBDatabase | null> | null = null;
let allRecordsState: OfflineQueuedTransaction[] = [];
let hydratedFromIdb = false;

function openOutboxDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.resolve(null);
  }
  if (outboxDbPromise) return outboxDbPromise;

  outboxDbPromise = new Promise(resolve => {
    try {
      const req = window.indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          outboxDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        outboxDbPromise = null;
        resolve(null);
      };
    } catch {
      outboxDbPromise = null;
      resolve(null);
    }
  });
  return outboxDbPromise;
}

function isValidRecord(item: unknown): item is OfflineQueuedTransaction {
  if (!item || typeof item !== 'object') return false;
  const rec = item as OfflineQueuedTransaction;
  return (
    typeof rec.id === 'string' &&
    typeof rec.url === 'string' &&
    rec.url.startsWith('/api/') &&
    typeof rec.method === 'string' &&
    typeof rec.idempotencyKey === 'string'
  );
}

function readLegacyLocalStorage(): OfflineQueuedTransaction[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidRecord);
  } catch {
    return [];
  }
}

function trimRecords(records: OfflineQueuedTransaction[]): OfflineQueuedTransaction[] {
  const sorted = [...records].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const active = sorted.filter(r => r.status !== 'SYNCED').slice(0, MAX_ACTIVE_ENTRIES);
  const synced = sorted.filter(r => r.status === 'SYNCED').slice(0, MAX_SYNCED_HISTORY);
  return [...active, ...synced].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

async function writeRecordsToIdb(records: OfflineQueuedTransaction[]): Promise<void> {
  const db = await openOutboxDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.clear();
      for (const rec of records) {
        store.put(rec);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

function notifyListeners(): void {
  for (const listener of allListeners) {
    try {
      listener(allRecordsState);
    } catch {
      // Isolate listener errors
    }
  }
}

function persistAndNotify(next: OfflineQueuedTransaction[]): void {
  allRecordsState = trimRecords(next);
  notifyListeners();
  void writeRecordsToIdb(allRecordsState);
}

async function hydrateOutboxFromIdb(): Promise<void> {
  if (hydratedFromIdb) return;
  hydratedFromIdb = true;

  const legacyItems = readLegacyLocalStorage();
  const db = await openOutboxDb();
  let idbItems: OfflineQueuedTransaction[] = [];

  if (db) {
    idbItems = await new Promise<OfflineQueuedTransaction[]>(resolve => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).getAll();
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result.filter(isValidRecord) : [];
          resolve(rows);
        };
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  // Merge in-memory (in case a write occurred before hydration finished), IDB, and legacy LS
  const mergedMap = new Map<string, OfflineQueuedTransaction>();
  for (const item of [...legacyItems, ...idbItems, ...allRecordsState]) {
    // Reset stuck RETRYING records from previous browser tab crash back to PENDING
    const normalized: OfflineQueuedTransaction =
      item.status === 'RETRYING' ? { ...item, status: 'PENDING' } : item;
    mergedMap.set(normalized.id, normalized);
  }

  const merged = trimRecords(Array.from(mergedMap.values()));
  if (legacyItems.length > 0 && typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  allRecordsState = merged;
  notifyListeners();
  if (legacyItems.length > 0) {
    void writeRecordsToIdb(allRecordsState);
  }
}

// Hydrate from IndexedDB on load and auto-sync PENDING records when browser reconnects
if (typeof window !== 'undefined') {
  void hydrateOutboxFromIdb();
  window.addEventListener('online', () => {
    const pendingOnly = allRecordsState.filter(r => r.status === 'PENDING');
    if (pendingOnly.length > 0) {
      void retryPendingOfflineTransactions();
    }
  });
}

/** Returns only unresolved (PENDING / RETRYING / FAILED) outbox items. */
export function getOfflineTransactionQueue(): OfflineQueuedTransaction[] {
  return allRecordsState.filter(item => item.status !== 'SYNCED');
}

/** Returns all local IndexedDB transactions including recently SYNCED items. */
export function getAllLocalTransactions(): OfflineQueuedTransaction[] {
  return allRecordsState;
}

export function subscribeAllLocalTransactions(listener: QueueListener): () => void {
  allListeners.add(listener);
  listener(allRecordsState);
  void hydrateOutboxFromIdb();
  return () => {
    allListeners.delete(listener);
  };
}

export function subscribeOfflineQueue(listener: QueueListener): () => void {
  const wrapped: QueueListener = items => {
    listener(items.filter(i => i.status !== 'SYNCED'));
  };
  return subscribeAllLocalTransactions(wrapped);
}

/** Hook returning active unresolved outbox items (PENDING / RETRYING / FAILED). */
export function useOfflineTransactionQueue(): OfflineQueuedTransaction[] {
  const [items, setItems] = useState<OfflineQueuedTransaction[]>(() => getOfflineTransactionQueue());
  useEffect(() => subscribeOfflineQueue(setItems), []);
  return items;
}

/** Hook returning all local IndexedDB transaction records including recent SYNCED history. */
export function useAllLocalTransactions(): OfflineQueuedTransaction[] {
  const [items, setItems] = useState<OfflineQueuedTransaction[]>(() => getAllLocalTransactions());
  useEffect(() => subscribeAllLocalTransactions(setItems), []);
  return items;
}

export function inferLabelAndHint(
  url: string,
  method: string,
  bodyText: string | null,
): { labelFa: string; referenceHint?: string } {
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
      const firstLine = Array.isArray(parsed.lines) && parsed.lines[0] ? parsed.lines[0] : null;
      const candidates = [
        parsed.documentNumber,
        parsed.moNumber,
        parsed.referenceNumber,
        firstLine?.partCode,
        firstLine?.partName,
        parsed.partCode,
        parsed.code,
        parsed.orderNumber,
      ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
      if (candidates.length > 0) {
        const qtyVal = firstLine?.quantity ?? parsed.quantity;
        const suffix =
          typeof qtyVal === 'number' && Number.isFinite(qtyVal) && qtyVal !== 0
            ? ` (${Math.abs(qtyVal)})`
            : '';
        referenceHint = `${candidates[0].trim().slice(0, 40)}${suffix}`;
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

/**
 * Local-First IndexedDB Persistence:
 * Saves a submitted transaction to IndexedDB BEFORE calling the backend API (status: 'PENDING'),
 * enabling instant Optimistic UI feedback and zero data loss on disconnects.
 */
export function recordLocalTransactionPending(params: {
  url: string;
  method: string;
  bodyText: string | null;
  contentType?: string;
  idempotencyKey?: string;
  labelFa?: string;
  referenceHint?: string;
  optimisticTxId?: string;
}): OfflineQueuedTransaction | null {
  if (!params.url.startsWith('/api/')) return null;
  const safeBody =
    params.bodyText && params.bodyText.length <= MAX_BODY_BYTES ? params.bodyText : null;
  const key =
    params.idempotencyKey?.trim() ||
    (typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? `LTX-${crypto.randomUUID()}`
      : `LTX-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const inferred = inferLabelAndHint(params.url, params.method, safeBody);
  const nowIso = new Date().toISOString();

  const existingIdx = allRecordsState.findIndex(item => item.idempotencyKey === key);
  if (existingIdx >= 0) {
    const updated = [...allRecordsState];
    updated[existingIdx] = {
      ...updated[existingIdx],
      bodyText: safeBody ?? updated[existingIdx].bodyText,
      labelFa: params.labelFa || updated[existingIdx].labelFa,
      referenceHint: params.referenceHint || inferred.referenceHint || updated[existingIdx].referenceHint,
      status: 'PENDING',
      lastError: undefined,
      optimisticTxId: params.optimisticTxId || updated[existingIdx].optimisticTxId,
    };
    persistAndNotify(updated);
    return updated[existingIdx];
  }

  const entry: OfflineQueuedTransaction = {
    id: `OTX-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    url: params.url,
    method: params.method.toUpperCase(),
    labelFa: params.labelFa || inferred.labelFa,
    referenceHint: params.referenceHint || inferred.referenceHint,
    bodyText: safeBody,
    contentType: params.contentType || 'application/json',
    idempotencyKey: key,
    createdAt: nowIso,
    attemptCount: 0,
    status: 'PENDING',
    optimisticTxId: params.optimisticTxId,
  };

  persistAndNotify([entry, ...allRecordsState]);
  return entry;
}

/**
 * Transitions a locally persisted IndexedDB transaction to 'SYNCED' after server confirmation.
 */
export function markLocalTransactionSynced(
  idOrKey: string,
  meta?: { serverDocumentNumber?: string },
): void {
  const idx = allRecordsState.findIndex(
    item => item.id === idOrKey || item.idempotencyKey === idOrKey,
  );
  if (idx < 0) return;
  const nowIso = new Date().toISOString();
  const updated = [...allRecordsState];
  updated[idx] = {
    ...updated[idx],
    status: 'SYNCED',
    syncedAt: nowIso,
    lastAttemptAt: nowIso,
    lastError: undefined,
    serverDocumentNumber: meta?.serverDocumentNumber || updated[idx].serverDocumentNumber,
  };
  persistAndNotify(updated);
}

/**
 * Marks a locally persisted IndexedDB transaction as 'FAILED' (or keeps it 'PENDING' when offline)
 * so the user can review, edit, retry, or cancel it.
 */
export function markLocalTransactionFailed(
  idOrKey: string,
  errorReason: string,
  options?: { keepPending?: boolean },
): void {
  const idx = allRecordsState.findIndex(
    item => item.id === idOrKey || item.idempotencyKey === idOrKey,
  );
  if (idx < 0) return;
  const nowIso = new Date().toISOString();
  const updated = [...allRecordsState];
  updated[idx] = {
    ...updated[idx],
    status: options?.keepPending ? 'PENDING' : 'FAILED',
    attemptCount: updated[idx].attemptCount + 1,
    lastAttemptAt: nowIso,
    lastError: errorReason,
  };
  persistAndNotify(updated);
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

  const existingIdx = allRecordsState.findIndex(item => item.idempotencyKey === key);
  const { labelFa, referenceHint } = inferLabelAndHint(params.url, params.method, safeBody);
  const nowIso = new Date().toISOString();

  if (existingIdx >= 0) {
    const updated = [...allRecordsState];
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

  persistAndNotify([entry, ...allRecordsState]);
  return entry;
}

/**
 * Allows the user to review & fix a failed/pending transaction payload directly in the UI.
 */
export function updateOfflineTransactionPayload(
  id: string,
  nextBodyText: string,
  nextReferenceHint?: string,
): { success: boolean; error?: string } {
  const target = allRecordsState.find(item => item.id === id);
  if (!target) return { success: false, error: 'تراکنش مورد نظر در صف یافت نشد.' };
  if (nextBodyText.length > MAX_BODY_BYTES) {
    return { success: false, error: 'حجم بدنه تراکنش بیش از حد مجاز است.' };
  }
  if (nextBodyText.trim()) {
    try {
      JSON.parse(nextBodyText);
    } catch {
      return { success: false, error: 'ساختار JSON اصلاح‌شده نامعتبر است.' };
    }
  }
  const inferred = inferLabelAndHint(target.url, target.method, nextBodyText);
  persistAndNotify(
    allRecordsState.map(item =>
      item.id === id
        ? {
            ...item,
            bodyText: nextBodyText,
            referenceHint: nextReferenceHint?.trim() || inferred.referenceHint || item.referenceHint,
            status: 'PENDING',
            lastError: undefined,
          }
        : item,
    ),
  );
  return { success: true };
}

export async function retryOfflineTransaction(
  id: string,
): Promise<{ success: boolean; error?: string; documentNumber?: string }> {
  const target = allRecordsState.find(item => item.id === id);
  if (!target) return { success: false, error: 'تراکنش در صف یافت نشد.' };
  if (!target.url.startsWith('/api/')) {
    return { success: false, error: 'مسیر تراکنش نامعتبر است.' };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { success: false, error: 'اتصال اینترنت هنوز برقرار نشده است.' };
  }

  const nowIso = new Date().toISOString();
  persistAndNotify(
    allRecordsState.map(item =>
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
      let docNum: string | undefined;
      try {
        const json = await res.json();
        docNum = json?.data?.documentNumber || json?.data?.voucherNumber || json?.documentNumber;
      } catch {
        // non-JSON ok response
      }
      markLocalTransactionSynced(id, { serverDocumentNumber: docNum });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
        window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      }
      return { success: true, documentNumber: docNum };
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

    markLocalTransactionFailed(id, errMessage);
    return { success: false, error: errMessage };
  } catch (err: any) {
    const errMessage = err?.message || 'خطای شبکه هنگام ارسال مجدد تراکنش';
    markLocalTransactionFailed(id, errMessage);
    return { success: false, error: errMessage };
  }
}

export async function retryPendingOfflineTransactions(): Promise<{ succeeded: number; failed: number }> {
  const snapshot = allRecordsState.filter(item => item.status === 'PENDING').reverse();
  let succeeded = 0;
  let failed = 0;
  for (const item of snapshot) {
    const res = await retryOfflineTransaction(item.id);
    if (res.success) succeeded += 1;
    else failed += 1;
  }
  return { succeeded, failed };
}

export async function retryAllOfflineTransactions(): Promise<{ succeeded: number; failed: number }> {
  // Retry oldest-first to preserve ledger / operation order
  const snapshot = allRecordsState.filter(item => item.status !== 'SYNCED').reverse();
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
  persistAndNotify(allRecordsState.filter(item => item.id !== id));
}

export function clearFailedOfflineTransactions(): void {
  persistAndNotify(allRecordsState.filter(item => item.status !== 'FAILED'));
}

export function clearSyncedLocalTransactions(): void {
  persistAndNotify(allRecordsState.filter(item => item.status !== 'SYNCED'));
}

export function clearAllOfflineTransactions(): void {
  persistAndNotify(allRecordsState.filter(item => item.status === 'SYNCED'));
}
