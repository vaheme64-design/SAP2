import { RouteNavigateParams } from '../context/RouterContext';

export interface CustomSidebarShortcut {
  id: string;
  label: string;
  sourceItemId?: string;
  sourceSubItemId?: string;
  routeParams: RouteNavigateParams;
}

export interface SidebarPreferences {
  customShortcuts: CustomSidebarShortcut[];
  groupOrder: string[];
  itemOrderByGroup: Record<string, string[]>;
  hiddenItemIds: string[];
  hiddenSubItemIds: string[];
}

export interface LaunchpadSectionConfig {
  id: string;
  title: string;
  tileIds: string[];
}

export interface LaunchpadPreferences {
  showMoWipWidget: boolean;
  sections: LaunchpadSectionConfig[];
}

export interface WorkspacePreferences {
  version: number;
  sidebar: SidebarPreferences;
  launchpad: LaunchpadPreferences;
}

export const WORKSPACE_PREFS_EVENT = 'kpims-workspace-prefs-updated';
const STORAGE_KEY_PREFIX = 'kpims_workspace_prefs_v1:';

export const DEFAULT_LAUNCHPAD_SECTIONS: LaunchpadSectionConfig[] = [
  {
    id: 'sec-daily-ops',
    title: 'عملیات روزانه خط تولید، جریان کارگاه و انبار',
    tileIds: [
      'tile-shop-floor',
      'tile-mo-list',
      'tile-coil-cutting',
      'tile-wip-flow',
      'tile-stock-inquiry',
      'tile-coils',
      'tile-mrp',
      'tile-rop-alerts',
    ],
  },
  {
    id: 'sec-docs-master',
    title: 'اسناد انبار، اطلاعات پایه، فروش و گزارش‌های مدیریتی',
    tileIds: [
      'tile-migo-docs',
      'tile-machines',
      'tile-bom-master',
      'tile-contracts',
      'tile-doc-flow',
      'tile-oee-reports',
    ],
  },
];

export function getDefaultWorkspacePreferences(): WorkspacePreferences {
  return {
    version: 1,
    sidebar: {
      customShortcuts: [],
      groupOrder: [],
      itemOrderByGroup: {},
      hiddenItemIds: [],
      hiddenSubItemIds: [],
    },
    launchpad: {
      showMoWipWidget: true,
      sections: DEFAULT_LAUNCHPAD_SECTIONS.map(s => ({
        ...s,
        tileIds: [...s.tileIds],
      })),
    },
  };
}

function normalizeScope(scope?: string): string {
  const cleaned = String(scope || 'GLOBAL').trim().replace(/[^a-zA-Z0-9._:@-]/g, '').slice(0, 80);
  return cleaned || 'GLOBAL';
}

function sanitizePreferences(raw: unknown): WorkspacePreferences {
  const defaults = getDefaultWorkspacePreferences();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Partial<WorkspacePreferences>;
  const rawSidebar = (obj.sidebar || {}) as Partial<SidebarPreferences>;
  const rawLaunchpad = (obj.launchpad || {}) as Partial<LaunchpadPreferences>;

  const customShortcuts: CustomSidebarShortcut[] = Array.isArray(rawSidebar.customShortcuts)
    ? rawSidebar.customShortcuts
        .filter(s => s && typeof s === 'object' && typeof s.id === 'string' && typeof s.label === 'string' && s.routeParams)
        .map(s => ({
          id: String(s.id),
          label: String(s.label).trim() || 'میانبر',
          sourceItemId: s.sourceItemId ? String(s.sourceItemId) : undefined,
          sourceSubItemId: s.sourceSubItemId ? String(s.sourceSubItemId) : undefined,
          routeParams: s.routeParams as RouteNavigateParams,
        }))
    : [];

  const sections: LaunchpadSectionConfig[] =
    Array.isArray(rawLaunchpad.sections) && rawLaunchpad.sections.length > 0
      ? rawLaunchpad.sections
          .filter(s => s && typeof s === 'object' && typeof s.id === 'string')
          .map(s => ({
            id: String(s.id),
            title: String(s.title || 'گروه سفارشی').trim() || 'گروه سفارشی',
            tileIds: Array.isArray(s.tileIds)
              ? Array.from(new Set(s.tileIds.filter(t => typeof t === 'string')))
              : [],
          }))
      : defaults.launchpad.sections;

  return {
    version: 1,
    sidebar: {
      customShortcuts,
      groupOrder: Array.isArray(rawSidebar.groupOrder)
        ? rawSidebar.groupOrder.filter(x => typeof x === 'string')
        : [],
      itemOrderByGroup:
        rawSidebar.itemOrderByGroup && typeof rawSidebar.itemOrderByGroup === 'object'
          ? rawSidebar.itemOrderByGroup
          : {},
      hiddenItemIds: Array.isArray(rawSidebar.hiddenItemIds)
        ? Array.from(new Set(rawSidebar.hiddenItemIds.filter(x => typeof x === 'string')))
        : [],
      hiddenSubItemIds: Array.isArray(rawSidebar.hiddenSubItemIds)
        ? Array.from(new Set(rawSidebar.hiddenSubItemIds.filter(x => typeof x === 'string')))
        : [],
    },
    launchpad: {
      showMoWipWidget:
        typeof rawLaunchpad.showMoWipWidget === 'boolean' ? rawLaunchpad.showMoWipWidget : true,
      sections,
    },
  };
}

export function loadWorkspacePreferences(scope?: string): WorkspacePreferences {
  const norm = normalizeScope(scope);
  try {
    const raw = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${norm}`);
    if (raw) {
      return sanitizePreferences(JSON.parse(raw));
    }
  } catch {
    // ignore storage errors
  }
  return getDefaultWorkspacePreferences();
}

export function saveWorkspacePreferences(
  prefs: WorkspacePreferences,
  scope?: string,
  syncServer = true
): WorkspacePreferences {
  const norm = normalizeScope(scope);
  const clean = sanitizePreferences(prefs);
  try {
    window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${norm}`, JSON.stringify(clean));
  } catch {
    // ignore quota errors
  }

  window.dispatchEvent(
    new CustomEvent(WORKSPACE_PREFS_EVENT, { detail: { scope: norm, preferences: clean } })
  );

  if (syncServer) {
    fetch(`/api/workspace/preferences?scope=${encodeURIComponent(norm)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: norm, preferences: clean }),
    }).catch(() => {
      // keep local copy if offline
    });
  }

  return clean;
}

export async function hydrateWorkspacePreferencesFromServer(
  scope?: string
): Promise<WorkspacePreferences> {
  const norm = normalizeScope(scope);
  const localPrefs = loadWorkspacePreferences(norm);
  try {
    const res = await fetch(`/api/workspace/preferences?scope=${encodeURIComponent(norm)}`);
    if (!res.ok) return localPrefs;
    const json = await res.json();
    if (json?.success && json?.data) {
      const merged = sanitizePreferences(json.data);
      try {
        window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${norm}`, JSON.stringify(merged));
      } catch {
        // ignore
      }
      window.dispatchEvent(
        new CustomEvent(WORKSPACE_PREFS_EVENT, { detail: { scope: norm, preferences: merged } })
      );
      return merged;
    }
  } catch {
    // ignore network error
  }
  return localPrefs;
}

export function resetWorkspacePreferences(
  part: 'all' | 'sidebar' | 'launchpad',
  scope?: string
): WorkspacePreferences {
  const current = loadWorkspacePreferences(scope);
  const defaults = getDefaultWorkspacePreferences();
  const next: WorkspacePreferences =
    part === 'sidebar'
      ? { ...current, sidebar: defaults.sidebar }
      : part === 'launchpad'
      ? { ...current, launchpad: defaults.launchpad }
      : defaults;
  return saveWorkspacePreferences(next, scope, true);
}
