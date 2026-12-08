import { useEffect, useState } from 'react';

export type GlobalProgressKind = 'UPLOAD' | 'SYNC' | 'IMPORT';
export type GlobalProgressStatus = 'RUNNING' | 'SUCCEEDED' | 'WARNING' | 'FAILED';

export interface GlobalProgressTask {
  id: string;
  kind: GlobalProgressKind;
  title: string;
  stageLabel: string;
  detail?: string;
  progressPercent: number | null; // null = indeterminate
  status: GlobalProgressStatus;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  error?: string;
}

export interface GlobalProgressSnapshot {
  tasks: GlobalProgressTask[];
  activeTask: GlobalProgressTask | null;
  isBusy: boolean;
  overallPercent: number | null;
}

const tasksMap = new Map<string, GlobalProgressTask>();
const listeners = new Set<() => void>();
const autoClearTimers = new Map<string, number>();

function emitChange() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // ignore subscriber failure
    }
  }
}

function scheduleAutoDismiss(id: string, delayMs: number) {
  const existingTimer = autoClearTimers.get(id);
  if (existingTimer !== undefined && typeof window !== 'undefined') {
    window.clearTimeout(existingTimer);
  }
  if (typeof window === 'undefined') return;
  const timer = window.setTimeout(() => {
    autoClearTimers.delete(id);
    const task = tasksMap.get(id);
    if (task && task.status !== 'RUNNING') {
      tasksMap.delete(id);
      emitChange();
    }
  }, delayMs);
  autoClearTimers.set(id, timer);
}

export function getGlobalProgressSnapshot(): GlobalProgressSnapshot {
  const tasks = [...tasksMap.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  const runningTasks = tasks.filter(t => t.status === 'RUNNING');
  const activeTask = runningTasks[0] || tasks[0] || null;
  const isBusy = runningTasks.length > 0;

  let overallPercent: number | null = null;
  if (runningTasks.length > 0) {
    const determinate = runningTasks.filter(t => typeof t.progressPercent === 'number');
    if (determinate.length > 0) {
      const sum = determinate.reduce((acc, t) => acc + Math.max(0, Math.min(100, t.progressPercent || 0)), 0);
      overallPercent = Math.round(sum / determinate.length);
    }
  } else if (activeTask && typeof activeTask.progressPercent === 'number') {
    overallPercent = Math.round(activeTask.progressPercent);
  }

  return { tasks, activeTask, isBusy, overallPercent };
}

export const globalProgressService = {
  startTask(input: {
    id?: string;
    kind: GlobalProgressKind;
    title: string;
    stageLabel?: string;
    detail?: string;
    progressPercent?: number | null;
  }): string {
    const id = input.id || `GP-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const existingTimer = autoClearTimers.get(id);
    if (existingTimer !== undefined && typeof window !== 'undefined') {
      window.clearTimeout(existingTimer);
      autoClearTimers.delete(id);
    }
    const now = Date.now();
    tasksMap.set(id, {
      id,
      kind: input.kind,
      title: input.title,
      stageLabel: input.stageLabel || 'در حال آغاز عملیات...',
      detail: input.detail,
      progressPercent:
        input.progressPercent === undefined ? 5 : input.progressPercent,
      status: 'RUNNING',
      startedAt: tasksMap.get(id)?.startedAt || now,
      updatedAt: now,
    });
    emitChange();
    return id;
  },

  updateTask(
    id: string,
    patch: Partial<Pick<GlobalProgressTask, 'title' | 'stageLabel' | 'detail' | 'progressPercent'>>,
  ) {
    const cur = tasksMap.get(id);
    if (!cur) return;
    tasksMap.set(id, {
      ...cur,
      ...patch,
      updatedAt: Date.now(),
    });
    emitChange();
  },

  completeTask(
    id: string,
    opts?: { stageLabel?: string; detail?: string; warning?: boolean },
  ) {
    const cur = tasksMap.get(id);
    if (!cur) return;
    const now = Date.now();
    tasksMap.set(id, {
      ...cur,
      status: opts?.warning ? 'WARNING' : 'SUCCEEDED',
      progressPercent: 100,
      stageLabel: opts?.stageLabel || (opts?.warning ? 'تکمیل با هشدار جزئی' : 'تکمیل شد'),
      detail: opts?.detail ?? cur.detail,
      updatedAt: now,
      finishedAt: now,
    });
    emitChange();
    scheduleAutoDismiss(id, opts?.warning ? 12_000 : 6_000);
  },

  failTask(id: string, errorMessage: string, stageLabel?: string) {
    const cur = tasksMap.get(id);
    if (!cur) return;
    const now = Date.now();
    tasksMap.set(id, {
      ...cur,
      status: 'FAILED',
      stageLabel: stageLabel || 'خطا در عملیات',
      detail: errorMessage,
      error: errorMessage,
      updatedAt: now,
      finishedAt: now,
    });
    emitChange();
    scheduleAutoDismiss(id, 15_000);
  },

  dismissTask(id: string) {
    const existingTimer = autoClearTimers.get(id);
    if (existingTimer !== undefined && typeof window !== 'undefined') {
      window.clearTimeout(existingTimer);
      autoClearTimers.delete(id);
    }
    if (tasksMap.delete(id)) {
      emitChange();
    }
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  async trackFetch(
    input: RequestInfo | URL,
    init: RequestInit | undefined,
    meta: { kind: GlobalProgressKind; title: string; stageLabel?: string; detail?: string },
  ): Promise<Response> {
    const taskId = globalProgressService.startTask({
      kind: meta.kind,
      title: meta.title,
      stageLabel: meta.stageLabel || 'ارسال درخواست به سرور...',
      detail: meta.detail,
      progressPercent: 18,
    });

    // Smoothly advance determinate hint up to 85% while waiting for long upload/sync HTTP response
    let creepTimer: number | undefined;
    if (typeof window !== 'undefined') {
      creepTimer = window.setInterval(() => {
        const cur = tasksMap.get(taskId);
        if (!cur || cur.status !== 'RUNNING') return;
        const pct = cur.progressPercent ?? 20;
        if (pct < 85) {
          globalProgressService.updateTask(taskId, {
            progressPercent: Math.min(85, pct + (pct < 55 ? 9 : 4)),
          });
        }
      }, 650);
    }

    try {
      const res = await fetch(input, init);
      if (!res.ok) {
        globalProgressService.failTask(taskId, `خطای سرور (HTTP ${res.status})`);
      } else {
        globalProgressService.completeTask(taskId, { stageLabel: 'عملیات کامل شد' });
      }
      return res;
    } catch (err) {
      globalProgressService.failTask(
        taskId,
        err instanceof Error ? err.message : 'خطا در برقراری ارتباط با سرور',
      );
      throw err;
    } finally {
      if (creepTimer !== undefined && typeof window !== 'undefined') {
        window.clearInterval(creepTimer);
      }
    }
  },
};

export function useGlobalProgress(): GlobalProgressSnapshot {
  const [snapshot, setSnapshot] = useState<GlobalProgressSnapshot>(() => getGlobalProgressSnapshot());

  useEffect(() => {
    setSnapshot(getGlobalProgressSnapshot());
    return globalProgressService.subscribe(() => {
      setSnapshot(getGlobalProgressSnapshot());
    });
  }, []);

  return snapshot;
}
