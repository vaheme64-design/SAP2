import { getActiveFactoryUser } from './userDirectoryStorage';
import { sanitizeCsvValue } from './csvExport';

export type TableDensity = 'compact' | 'comfortable';

export interface SavedTableView {
  id: string;
  name: string;
  hiddenColumns: string[];
  density: TableDensity;
  quickSearch?: string;
  zoom?: number;
}

export interface TableViewPreferences {
  hiddenColumns: string[];
  density: TableDensity;
  quickSearch: string;
  activeViewId: string | null;
  savedViews: SavedTableView[];
  zoom?: number;
}

const STORAGE_PREFIX = 'kpims_table_view_prefs_v1';

function buildStorageKey(viewId: string): string {
  let uid = 'GLOBAL';
  try {
    uid = getActiveFactoryUser()?.uid || 'GLOBAL';
  } catch {
    uid = 'GLOBAL';
  }
  return `${STORAGE_PREFIX}:${uid}:${viewId}`;
}

export function loadTableViewPrefs(
  viewId: string,
  defaultCompact = true
): TableViewPreferences {
  const fallback: TableViewPreferences = {
    hiddenColumns: [],
    density: defaultCompact ? 'compact' : 'comfortable',
    quickSearch: '',
    activeViewId: null,
    savedViews: [],
    zoom: 100,
  };
  if (typeof window === 'undefined' || !viewId) return fallback;
  try {
    const raw = localStorage.getItem(buildStorageKey(viewId));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const parsedZoom =
      typeof parsed.zoom === 'number' && Number.isFinite(parsed.zoom)
        ? Math.max(70, Math.min(140, Math.round(parsed.zoom)))
        : 100;
    return {
      hiddenColumns: Array.isArray(parsed.hiddenColumns)
        ? parsed.hiddenColumns.map(String)
        : [],
      density: parsed.density === 'comfortable' ? 'comfortable' : 'compact',
      quickSearch: typeof parsed.quickSearch === 'string' ? parsed.quickSearch : '',
      activeViewId: typeof parsed.activeViewId === 'string' ? parsed.activeViewId : null,
      savedViews: Array.isArray(parsed.savedViews) ? parsed.savedViews : [],
      zoom: parsedZoom,
    };
  } catch {
    return fallback;
  }
}

export function saveTableViewPrefs(viewId: string, prefs: TableViewPreferences): void {
  if (typeof window === 'undefined' || !viewId) return;
  try {
    localStorage.setItem(buildStorageKey(viewId), JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

export function escapeCsvCell(value: unknown): string {
  const str = sanitizeCsvValue(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * UX-04: Export ONLY currently visible columns to Excel-compatible UTF-8 BOM CSV.
 */
export function exportVisibleTableCsv(
  headers: string[],
  rows: Array<Array<string | number>>,
  fileName: string
): void {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map(row => row.map(escapeCsvCell).join(',')),
  ];
  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName.endsWith('.csv') ? fileName : `${fileName}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
