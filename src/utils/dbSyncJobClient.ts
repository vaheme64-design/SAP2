import { DbSyncJobProgress } from '../types/dbSync';
import { globalProgressService, GlobalProgressKind } from './globalProgressService';

export interface RunDbSyncJobOptions {
  endpoint: '/api/db/sync/push' | '/api/db/sync/pull' | '/api/db/sync';
  body?: Record<string, unknown>;
  onProgress?: (job: DbSyncJobProgress) => void;
  pollIntervalMs?: number;
}

export class DbSyncJobError extends Error {
  job?: DbSyncJobProgress;
  constructor(message: string, job?: DbSyncJobProgress) {
    super(message);
    this.name = 'DbSyncJobError';
    this.job = job;
  }
}

function getSyncMetaFromEndpoint(
  endpointOrKind: string,
): { kind: GlobalProgressKind; title: string } {
  const s = endpointOrKind.toUpperCase();
  if (s.includes('PUSH')) {
    return { kind: 'UPLOAD', title: 'آپلود به دیتابیس آنلاین (Push)' };
  }
  if (s.includes('PULL')) {
    return { kind: 'SYNC', title: 'دریافت نسخه از دیتابیس آنلاین (Pull)' };
  }
  return { kind: 'SYNC', title: 'همگام‌سازی و ذخیره در پایگاه داده فعال' };
}

function syncJobToGlobalProgress(taskId: string, job: DbSyncJobProgress) {
  const meta = getSyncMetaFromEndpoint(job.kind);
  if (job.status === 'SUCCEEDED') {
    const hasWarn = (job.warnings?.length || 0) > 0;
    globalProgressService.completeTask(taskId, {
      stageLabel: hasWarn ? 'تکمیل با هشدار جزئی' : 'همگام‌سازی کامل شد',
      detail: job.message || job.currentDetail,
      warning: hasWarn,
    });
    return;
  }
  if (job.status === 'FAILED') {
    const prefix = job.failedStage ? `خطا در «${job.failedStage}»: ` : '';
    globalProgressService.failTask(
      taskId,
      `${prefix}${job.error || 'عملیات همگام‌سازی ناموفق بود.'}`,
      job.failedStage || 'خطا در همگام‌سازی',
    );
    return;
  }

  globalProgressService.updateTask(taskId, {
    title: meta.title,
    stageLabel: job.currentStageLabel || 'در حال همگام‌سازی...',
    detail: job.currentDetail,
    progressPercent: Math.max(5, Math.min(99, Math.round(job.progressPercent || 5))),
  });
}

async function fetchJsonWithTimeout(url: string, init: RequestInit, timeoutMs = 15_000) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        ...(init.headers || {}),
        'X-Offline-Queue-Bypass': '1',
      },
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { res, json, rawText: text };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchLatestDbSyncJob(): Promise<DbSyncJobProgress | null> {
  try {
    const { res, json } = await fetchJsonWithTimeout('/api/db/sync/jobs/latest', { method: 'GET' }, 8000);
    if (res.ok && json?.success && json.job) {
      return json.job as DbSyncJobProgress;
    }
  } catch {
    // ignore transient poll error
  }
  return null;
}

export async function pollDbSyncJobUntilDone(
  jobId: string,
  onProgress?: (job: DbSyncJobProgress) => void,
  pollIntervalMs = 450,
  existingTaskId?: string,
): Promise<DbSyncJobProgress> {
  let consecutiveErrors = 0;
  let lastJob: DbSyncJobProgress | undefined;
  const taskId =
    existingTaskId ||
    globalProgressService.startTask({
      id: `DBSYNC-${jobId}`,
      kind: 'SYNC',
      title: 'در حال پیگیری همگام‌سازی پایگاه داده',
      stageLabel: 'دریافت وضعیت از سرور...',
      progressPercent: 10,
    });

  while (true) {
    try {
      const { res, json } = await fetchJsonWithTimeout(
        `/api/db/sync/jobs/${encodeURIComponent(jobId)}`,
        { method: 'GET' },
        10_000,
      );

      if (!res.ok || !json?.success || !json.job) {
        if (res.status === 404) {
          const msg = json?.error || 'وضعیت عملیات همگام‌سازی در سرور یافت نشد.';
          globalProgressService.failTask(taskId, msg);
          throw new DbSyncJobError(msg, lastJob);
        }
        throw new Error(json?.error || `خطای سرور (HTTP ${res.status})`);
      }

      consecutiveErrors = 0;
      const job = json.job as DbSyncJobProgress;
      lastJob = job;
      syncJobToGlobalProgress(taskId, job);
      onProgress?.(job);

      if (job.status === 'SUCCEEDED') {
        return job;
      }
      if (job.status === 'FAILED') {
        const prefix = job.failedStage ? `خطا در «${job.failedStage}»: ` : '';
        throw new DbSyncJobError(`${prefix}${job.error || 'عملیات همگام‌سازی ناموفق بود.'}`, job);
      }
    } catch (err) {
      if (err instanceof DbSyncJobError) {
        throw err;
      }
      consecutiveErrors += 1;
      if (consecutiveErrors >= 8) {
        const msg =
          err instanceof Error && err.name === 'AbortError'
            ? 'پاسخی از سرور هنگام پیگیری وضعیت آپلود دریافت نشد (تایم‌اوت پیگیری وضعیت).'
            : err instanceof Error
              ? err.message
              : 'ارتباط با سرور برای دریافت وضعیت همگام‌سازی قطع شد.';
        globalProgressService.failTask(taskId, msg);
        throw new DbSyncJobError(msg, lastJob);
      }
    }

    await new Promise(resolve => window.setTimeout(resolve, pollIntervalMs));
  }
}

export async function runAsyncDbSyncJob(
  options: RunDbSyncJobOptions,
): Promise<DbSyncJobProgress> {
  const { endpoint, body = {}, onProgress, pollIntervalMs = 450 } = options;
  const meta = getSyncMetaFromEndpoint(endpoint);
  const taskId = globalProgressService.startTask({
    kind: meta.kind,
    title: meta.title,
    stageLabel: 'اتصال و ارسال درخواست به سرور...',
    progressPercent: 4,
  });

  try {
    const { res, json, rawText } = await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, async: true }),
      },
      20_000,
    );

    if (!res.ok || !json?.success) {
      const errMsg =
        json?.error ||
        (rawText && !rawText.trim().startsWith('<') ? rawText.slice(0, 200) : '') ||
        `خطا در شروع عملیات همگام‌سازی (HTTP ${res.status})`;
      globalProgressService.failTask(taskId, errMsg);
      throw new DbSyncJobError(errMsg);
    }

    if (json.job) {
      syncJobToGlobalProgress(taskId, json.job as DbSyncJobProgress);
      onProgress?.(json.job as DbSyncJobProgress);
    }

    if (json.jobId) {
      if (json.job?.status === 'SUCCEEDED') {
        return json.job as DbSyncJobProgress;
      }
      if (json.job?.status === 'FAILED') {
        const errMsg = json.job.error || 'خطا در عملیات همگام‌سازی';
        globalProgressService.failTask(taskId, errMsg, json.job.failedStage);
        throw new DbSyncJobError(errMsg, json.job);
      }
      return pollDbSyncJobUntilDone(String(json.jobId), onProgress, pollIntervalMs, taskId);
    }

    // Fallback if backend responded synchronously
    const nowIso = new Date().toISOString();
    const fallbackJob: DbSyncJobProgress = {
      id: `SYNC-FALLBACK-${Date.now()}`,
      kind: endpoint.includes('push') ? 'PUSH' : endpoint.includes('pull') ? 'PULL' : 'ACTIVE_SYNC',
      status: 'SUCCEEDED',
      progressPercent: 100,
      currentStepKey: 'finalize',
      currentStageLabel: 'تکمیل شد',
      currentDetail: json.message || 'عملیات انجام شد.',
      warnings: json.relationalSyncWarning ? [String(json.relationalSyncWarning)] : [],
      message: json.message,
      startedAt: nowIso,
      updatedAt: nowIso,
      finishedAt: nowIso,
      elapsedMs: 0,
      steps: [],
      logs: [],
      result: json,
    };
    syncJobToGlobalProgress(taskId, fallbackJob);
    onProgress?.(fallbackJob);
    return fallbackJob;
  } catch (err) {
    if (!(err instanceof DbSyncJobError)) {
      const msg = err instanceof Error ? err.message : 'خطا در ارتباط با سرور همگام‌سازی';
      globalProgressService.failTask(taskId, msg);
    }
    throw err;
  }
}
