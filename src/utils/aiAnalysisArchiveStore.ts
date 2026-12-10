import { RouteNavigateParams } from '../context/RouterContext';

export type AiAnalysisPriority = 'HIGH' | 'MEDIUM' | 'NORMAL';

export interface SavedAiAnalysis {
  id: string;
  title: string;
  question: string;
  analysis: string;
  liveFacts: string[];
  category: string;
  priority: AiAnalysisPriority;
  recordCode?: string;
  routeSnapshot?: RouteNavigateParams;
  routeLabel?: string;
  modelUsed?: string;
  userNote: string;
  createdAt: number;
  updatedAt: number;
}

const ARCHIVE_STORAGE_KEY = 'kpims_saved_ai_analyses_v1';
export const AI_ARCHIVE_UPDATED_EVENT = 'kpims:ai-archive-updated';

function canUseStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function dispatchArchiveUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AI_ARCHIVE_UPDATED_EVENT));
  }
}

export function loadSavedAiAnalyses(): SavedAiAnalysis[] {
  if (!canUseStorage()) return [];
  try {
    const raw = window.localStorage.getItem(ARCHIVE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item: any) => item && typeof item.id === 'string' && typeof item.analysis === 'string')
      .map((item: any) => ({
        id: String(item.id),
        title: String(item.title || 'تحلیل هوشمند کارخانه'),
        question: String(item.question || ''),
        analysis: String(item.analysis || ''),
        liveFacts: Array.isArray(item.liveFacts) ? item.liveFacts.map(String) : [],
        category: String(item.category || 'عمومی'),
        priority:
          item.priority === 'HIGH' || item.priority === 'MEDIUM' || item.priority === 'NORMAL'
            ? item.priority
            : 'MEDIUM',
        recordCode: typeof item.recordCode === 'string' ? item.recordCode : undefined,
        routeSnapshot: item.routeSnapshot && typeof item.routeSnapshot === 'object' ? item.routeSnapshot : undefined,
        routeLabel: typeof item.routeLabel === 'string' ? item.routeLabel : undefined,
        modelUsed: typeof item.modelUsed === 'string' ? item.modelUsed : undefined,
        userNote: typeof item.userNote === 'string' ? item.userNote : '',
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

function persistArchive(items: SavedAiAnalysis[]): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(ARCHIVE_STORAGE_KEY, JSON.stringify(items.slice(0, 120)));
    dispatchArchiveUpdated();
  } catch {
    // ignore storage quota errors
  }
}

export interface SaveAiAnalysisInput {
  title?: string;
  question: string;
  analysis: string;
  liveFacts?: string[];
  category?: string;
  priority?: AiAnalysisPriority;
  recordCode?: string;
  routeSnapshot?: RouteNavigateParams;
  routeLabel?: string;
  modelUsed?: string;
  userNote?: string;
}

export function saveAiAnalysisItem(input: SaveAiAnalysisInput): SavedAiAnalysis {
  const existing = loadSavedAiAnalyses();
  const now = Date.now();
  const cleanTitle =
    (input.title || '').trim() ||
    (input.question || '').trim().slice(0, 72) ||
    'تحلیل هوشمند تولید و موجودی';

  const newItem: SavedAiAnalysis = {
    id: `AI-${now}-${Math.random().toString(36).slice(2, 6)}`,
    title: cleanTitle,
    question: (input.question || '').trim(),
    analysis: (input.analysis || '').trim(),
    liveFacts: Array.isArray(input.liveFacts) ? input.liveFacts.filter(Boolean) : [],
    category: (input.category || '').trim() || 'تولید و برنامه‌ریزی',
    priority: input.priority || 'HIGH',
    recordCode: input.recordCode?.trim() || undefined,
    routeSnapshot: input.routeSnapshot,
    routeLabel: input.routeLabel?.trim() || undefined,
    modelUsed: input.modelUsed?.trim() || undefined,
    userNote: (input.userNote || '').trim(),
    createdAt: now,
    updatedAt: now,
  };

  persistArchive([newItem, ...existing]);
  return newItem;
}

export function updateAiAnalysisItem(
  id: string,
  patch: Partial<Pick<SavedAiAnalysis, 'title' | 'category' | 'priority' | 'userNote'>>,
): SavedAiAnalysis[] {
  const existing = loadSavedAiAnalyses();
  const next = existing.map(item =>
    item.id === id
      ? {
          ...item,
          ...patch,
          updatedAt: Date.now(),
        }
      : item,
  );
  persistArchive(next);
  return next;
}

export function deleteAiAnalysisItem(id: string): SavedAiAnalysis[] {
  const existing = loadSavedAiAnalyses();
  const next = existing.filter(item => item.id !== id);
  persistArchive(next);
  return next;
}
