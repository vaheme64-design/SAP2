import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronLeft,
  Eye,
  EyeOff,
  GripVertical,
  PanelRightClose,
  PanelRightOpen,
  Pin,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { UserRoleProfile } from '../../../types/inventory';
import { RouteNavigateParams, RouteState } from '../../../context/RouterContext';
import { usePersistedExpandMap } from '../../../hooks/usePersistedCollapse';
import { loadCustomRoleTitles } from '../../../utils/userDirectoryStorage';
import {
  CustomSidebarShortcut,
  WORKSPACE_PREFS_EVENT,
  WorkspacePreferences,
  hydrateWorkspacePreferencesFromServer,
  loadWorkspacePreferences,
  resetWorkspacePreferences,
  saveWorkspacePreferences,
} from '../../../utils/workspacePreferences';
import {
  ShellNavGroup,
  ShellNavItem,
  ShellNavMetrics,
  ShellNavSubItem,
  findActiveNavContext,
  formatShellNavBadge,
  getAccessibleNavGroups,
} from './navigationConfig';

export interface FioriSideNavigationProps {
  route: RouteState;
  currentUser: UserRoleProfile;
  metrics: ShellNavMetrics;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onNavigate: (params: RouteNavigateParams) => void;
  onOpenAiAssistant?: () => void;
}

function reorderArray<T>(list: T[], fromIdx: number, toIdx: number): T[] {
  if (fromIdx < 0 || toIdx < 0 || fromIdx >= list.length || toIdx >= list.length || fromIdx === toIdx) {
    return list;
  }
  const next = [...list];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

function isShortcutActive(shortcut: CustomSidebarShortcut, route: RouteState): boolean {
  const rp = shortcut.routeParams;
  if (!rp?.tab || route.tab !== rp.tab) return false;
  if (rp.planningSubTab && route.planningSubTab !== rp.planningSubTab) return false;
  if (rp.inventorySubTab && route.inventorySubTab !== rp.inventorySubTab) return false;
  if (rp.productionViewMode && route.productionViewMode !== rp.productionViewMode) return false;
  if (rp.productionModuleTab && route.productionModuleTab !== rp.productionModuleTab) return false;
  if (rp.wipSubTab && route.wipSubTab !== rp.wipSubTab) return false;
  if (rp.masterSubSection && route.masterSubSection !== rp.masterSubSection) return false;
  if (rp.machineSubTab && route.machineSubTab !== rp.machineSubTab) return false;
  if (rp.reportSubTab && route.reportSubTab !== rp.reportSubTab) return false;
  return true;
}

export const FioriSideNavigation: React.FC<FioriSideNavigationProps> = ({
  route,
  currentUser,
  metrics,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  onNavigate,
  onOpenAiAssistant,
}) => {
  const prefScope = currentUser?.uid || 'GLOBAL';
  const [moduleSearch, setModuleSearch] = useState('');
  const [customizing, setCustomizing] = useState(false);
  const [showAddPicker, setShowAddPicker] = useState(false);
  const [pickerSearch, setPickerSearch] = useState('');
  const [draggingId, setDraggingId] = useState<{ kind: 'shortcut' | 'item'; groupId?: string; id: string } | null>(null);
  const [roleLabels, setRoleLabels] = useState<Record<UserRoleProfile['role'], string>>(() =>
    loadCustomRoleTitles()
  );
  const [workspacePrefs, setWorkspacePrefs] = useState<WorkspacePreferences>(() =>
    loadWorkspacePreferences(prefScope)
  );

  // Hydrate preferences from PostgreSQL on user/scope change
  useEffect(() => {
    setWorkspacePrefs(loadWorkspacePreferences(prefScope));
    hydrateWorkspacePreferencesFromServer(prefScope).then(setWorkspacePrefs);
  }, [prefScope]);

  // Keep synced with Launchpad or other tabs modifying workspace prefs
  useEffect(() => {
    const onPrefsUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.preferences) {
        setWorkspacePrefs(detail.preferences);
      } else {
        setWorkspacePrefs(loadWorkspacePreferences(prefScope));
      }
    };
    window.addEventListener(WORKSPACE_PREFS_EVENT, onPrefsUpdated);
    return () => window.removeEventListener(WORKSPACE_PREFS_EVENT, onPrefsUpdated);
  }, [prefScope]);

  const updateSidebarPrefs = useCallback(
    (updater: (prev: WorkspacePreferences['sidebar']) => WorkspacePreferences['sidebar']) => {
      setWorkspacePrefs(prev => {
        const next: WorkspacePreferences = {
          ...prev,
          sidebar: updater(prev.sidebar),
        };
        return saveWorkspacePreferences(next, prefScope, true);
      });
    },
    [prefScope]
  );

  const { map: expandedGroups, toggle: toggleGroup } = usePersistedExpandMap(
    'fiori_shell_nav_groups',
    {
      overview: true,
      daily_ops: true,
      planning_supply: true,
      master_admin: false,
    }
  );

  const activeContext = useMemo(() => findActiveNavContext(route), [route]);

  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    if (activeContext.item?.id) {
      initial[activeContext.item.id] = true;
    }
    return initial;
  });

  useEffect(() => {
    const activeItemId = activeContext.item?.id;
    if (activeItemId) {
      setExpandedModules(prev => (prev[activeItemId] ? prev : { ...prev, [activeItemId]: true }));
    }
  }, [activeContext.item?.id]);

  useEffect(() => {
    const syncRoles = () => setRoleLabels(loadCustomRoleTitles());
    window.addEventListener('kpims-users-updated', syncRoles);
    return () => window.removeEventListener('kpims-users-updated', syncRoles);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCloseMobile();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const accessibleGroups = useMemo(
    () => getAccessibleNavGroups(currentUser.role, false),
    [currentUser.role]
  );

  // Build ordered groups & items according to user preferences
  const orderedGroups = useMemo<ShellNavGroup[]>(() => {
    const groupOrder = workspacePrefs.sidebar.groupOrder || [];
    const itemOrderByGroup = workspacePrefs.sidebar.itemOrderByGroup || {};

    const sortedGroups = [...accessibleGroups].sort((a, b) => {
      const ia = groupOrder.indexOf(a.id);
      const ib = groupOrder.indexOf(b.id);
      if (ia === -1 && ib === -1) return 0;
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });

    return sortedGroups.map(group => {
      const order = itemOrderByGroup[group.id] || [];
      const sortedItems = [...group.items].sort((a, b) => {
        const ia = order.indexOf(a.id);
        const ib = order.indexOf(b.id);
        if (ia === -1 && ib === -1) return 0;
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      });
      return { ...group, items: sortedItems };
    });
  }, [accessibleGroups, workspacePrefs.sidebar.groupOrder, workspacePrefs.sidebar.itemOrderByGroup]);

  // Flat catalog of all accessible items & sub-items for quick-pin picker and hidden items restore
  const allCatalogEntries = useMemo(() => {
    const entries: Array<{
      key: string;
      label: string;
      parentLabel?: string;
      sourceItemId: string;
      sourceSubItemId?: string;
      icon: ShellNavItem['icon'];
      routeParams: RouteNavigateParams;
      keywords: string;
    }> = [];
    for (const g of accessibleGroups) {
      for (const item of g.items) {
        entries.push({
          key: `item:${item.id}`,
          label: item.shortLabel || item.label,
          sourceItemId: item.id,
          icon: item.icon,
          routeParams: item.routeParams,
          keywords: `${item.label} ${item.shortLabel} ${item.keywords}`,
        });
        for (const sub of item.subItems || []) {
          entries.push({
            key: `sub:${sub.id}`,
            label: sub.label,
            parentLabel: item.shortLabel,
            sourceItemId: item.id,
            sourceSubItemId: sub.id,
            icon: sub.icon,
            routeParams: sub.routeParams,
            keywords: `${sub.label} ${sub.keywords} ${item.shortLabel}`,
          });
        }
      }
    }
    return entries;
  }, [accessibleGroups]);

  const iconBySourceKey = useMemo(() => {
    const map = new Map<string, ShellNavItem['icon']>();
    for (const e of allCatalogEntries) {
      if (e.sourceSubItemId) map.set(`sub:${e.sourceSubItemId}`, e.icon);
      else map.set(`item:${e.sourceItemId}`, e.icon);
    }
    return map;
  }, [allCatalogEntries]);

  const hiddenItemSet = useMemo(
    () => new Set(workspacePrefs.sidebar.hiddenItemIds || []),
    [workspacePrefs.sidebar.hiddenItemIds]
  );
  const hiddenSubItemSet = useMemo(
    () => new Set(workspacePrefs.sidebar.hiddenSubItemIds || []),
    [workspacePrefs.sidebar.hiddenSubItemIds]
  );

  const searchNormalized = moduleSearch.trim().toLowerCase();

  const toggleModuleSubList = (moduleId: string) => {
    setExpandedModules(prev => ({
      ...prev,
      [moduleId]: !prev[moduleId],
    }));
  };

  const handleSelectNav = (params: RouteNavigateParams, isMobileDrawer: boolean) => {
    onNavigate(params);
    if (isMobileDrawer) {
      onCloseMobile();
    }
  };

  // --- Customization actions ---
  const moveGroup = (groupId: string, delta: -1 | 1) => {
    const ids: string[] = orderedGroups.map(g => g.id);
    const idx = ids.indexOf(groupId);
    const nextIds = reorderArray(ids, idx, idx + delta);
    updateSidebarPrefs(prev => ({ ...prev, groupOrder: nextIds }));
  };

  const moveItemInGroup = (groupId: string, itemId: string, delta: -1 | 1) => {
    const group = orderedGroups.find(g => g.id === groupId);
    if (!group) return;
    const ids = group.items.map(it => it.id);
    const idx = ids.indexOf(itemId);
    const nextIds = reorderArray(ids, idx, idx + delta);
    updateSidebarPrefs(prev => ({
      ...prev,
      itemOrderByGroup: { ...prev.itemOrderByGroup, [groupId]: nextIds },
    }));
  };

  const dropItemInGroup = (groupId: string, sourceId: string, targetId: string) => {
    const group = orderedGroups.find(g => g.id === groupId);
    if (!group || sourceId === targetId) return;
    const ids = group.items.map(it => it.id);
    const fromIdx = ids.indexOf(sourceId);
    const toIdx = ids.indexOf(targetId);
    const nextIds = reorderArray(ids, fromIdx, toIdx);
    updateSidebarPrefs(prev => ({
      ...prev,
      itemOrderByGroup: { ...prev.itemOrderByGroup, [groupId]: nextIds },
    }));
  };

  const toggleHideItem = (itemId: string) => {
    if (itemId === 'nav-dashboard') return; // always keep Home accessible
    updateSidebarPrefs(prev => {
      const exists = prev.hiddenItemIds.includes(itemId);
      return {
        ...prev,
        hiddenItemIds: exists
          ? prev.hiddenItemIds.filter(x => x !== itemId)
          : [...prev.hiddenItemIds, itemId],
      };
    });
  };

  const toggleHideSubItem = (subId: string) => {
    updateSidebarPrefs(prev => {
      const exists = prev.hiddenSubItemIds.includes(subId);
      return {
        ...prev,
        hiddenSubItemIds: exists
          ? prev.hiddenSubItemIds.filter(x => x !== subId)
          : [...prev.hiddenSubItemIds, subId],
      };
    });
  };

  const pinToWorkflow = (entry: {
    label: string;
    sourceItemId?: string;
    sourceSubItemId?: string;
    routeParams: RouteNavigateParams;
  }) => {
    updateSidebarPrefs(prev => {
      const dup = prev.customShortcuts.some(
        s =>
          (entry.sourceSubItemId && s.sourceSubItemId === entry.sourceSubItemId) ||
          (!entry.sourceSubItemId && entry.sourceItemId && s.sourceItemId === entry.sourceItemId && !s.sourceSubItemId)
      );
      if (dup) return prev;
      const shortcut: CustomSidebarShortcut = {
        id: `sc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label: entry.label,
        sourceItemId: entry.sourceItemId,
        sourceSubItemId: entry.sourceSubItemId,
        routeParams: entry.routeParams,
      };
      return {
        ...prev,
        customShortcuts: [...prev.customShortcuts, shortcut],
      };
    });
  };

  const removeWorkflowShortcut = (shortcutId: string) => {
    updateSidebarPrefs(prev => ({
      ...prev,
      customShortcuts: prev.customShortcuts.filter(s => s.id !== shortcutId),
    }));
  };

  const moveWorkflowShortcut = (shortcutId: string, delta: -1 | 1) => {
    updateSidebarPrefs(prev => {
      const idx = prev.customShortcuts.findIndex(s => s.id === shortcutId);
      return {
        ...prev,
        customShortcuts: reorderArray(prev.customShortcuts, idx, idx + delta),
      };
    });
  };

  const dropWorkflowShortcut = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    updateSidebarPrefs(prev => {
      const fromIdx = prev.customShortcuts.findIndex(s => s.id === sourceId);
      const toIdx = prev.customShortcuts.findIndex(s => s.id === targetId);
      return {
        ...prev,
        customShortcuts: reorderArray(prev.customShortcuts, fromIdx, toIdx),
      };
    });
  };

  const handleResetSidebar = () => {
    const next = resetWorkspacePreferences('sidebar', prefScope);
    setWorkspacePrefs(next);
    setShowAddPicker(false);
  };

  const pickerFilteredEntries = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return allCatalogEntries;
    return allCatalogEntries.filter(
      e => e.label.toLowerCase().includes(q) || e.keywords.toLowerCase().includes(q)
    );
  }, [allCatalogEntries, pickerSearch]);

  const hiddenEntriesForRestore = useMemo(() => {
    return allCatalogEntries.filter(e =>
      e.sourceSubItemId
        ? hiddenSubItemSet.has(e.sourceSubItemId)
        : hiddenItemSet.has(e.sourceItemId)
    );
  }, [allCatalogEntries, hiddenItemSet, hiddenSubItemSet]);

  const customShortcuts = workspacePrefs.sidebar.customShortcuts || [];

  const renderNavigationTree = (isRailCollapsed: boolean, isMobileDrawer: boolean) => {
    return (
      <div className="flex flex-col h-full justify-between select-none" dir="rtl">
        <div className="flex flex-col min-h-0 flex-1">
          {/* Rail / Drawer Header */}
          <div
            className={`flex items-center border-b border-[var(--fiori-border-subtle)] px-2.5 py-2 shrink-0 ${
              isRailCollapsed ? 'justify-center' : 'justify-between gap-1.5'
            }`}
          >
            {!isRailCollapsed && (
              <span className="text-[11px] font-semibold text-[var(--fiori-text-secondary)] truncate">
                ناوبری ماژول‌های KPIMS
              </span>
            )}
            <div className="flex items-center gap-0.5 shrink-0">
              {!isRailCollapsed && (
                <button
                  type="button"
                  onClick={() => {
                    setCustomizing(prev => !prev);
                    setShowAddPicker(false);
                  }}
                  title={customizing ? 'اتمام شخصی‌سازی منو' : 'شخصی‌سازی ترتیب، حذف یا افزودن به منو'}
                  className={`px-1.5 py-1 rounded-[var(--fiori-radius-sm)] text-[10px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer fiori-focus-ring ${
                    customizing
                      ? 'bg-[var(--fiori-brand)] text-white'
                      : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)]'
                  }`}
                >
                  {customizing ? <Check className="w-3 h-3" /> : <SlidersHorizontal className="w-3 h-3" />}
                  <span>{customizing ? 'ذخیره' : 'شخصی‌سازی'}</span>
                </button>
              )}
              {isMobileDrawer ? (
                <button
                  type="button"
                  onClick={onCloseMobile}
                  aria-label="بستن منوی ناوبری"
                  className="p-1.5 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer fiori-focus-ring"
                >
                  <X className="w-4 h-4" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onToggleCollapse}
                  aria-expanded={!isRailCollapsed}
                  aria-controls="kpims-desktop-side-nav"
                  title={isRailCollapsed ? 'باز کردن منوی کناری' : 'جمع کردن منوی کناری'}
                  className="p-1.5 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)] transition-colors cursor-pointer fiori-focus-ring"
                >
                  {isRailCollapsed ? (
                    <PanelRightOpen className="w-4 h-4" />
                  ) : (
                    <PanelRightClose className="w-4 h-4" />
                  )}
                </button>
              )}
            </div>
          </div>

          {/* Customization Action Bar */}
          {!isRailCollapsed && customizing && (
            <div className="px-2.5 py-2 bg-[var(--fiori-brand-bg)]/70 border-b border-[var(--fiori-brand-border)] space-y-2 shrink-0">
              <div className="text-[10px] text-[var(--fiori-text-primary)] leading-relaxed">
                ماژول‌ها را بکشید یا با فلش جابه‌جا کنید، با <Pin className="w-2.5 h-2.5 inline" /> به مسیر کارکرد بچسبانید یا با <EyeOff className="w-2.5 h-2.5 inline" /> مخفی کنید.
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowAddPicker(prev => !prev)}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand)] text-white text-[10px] font-semibold cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>افزودن میانبر</span>
                </button>
                <button
                  type="button"
                  onClick={handleResetSidebar}
                  title="بازگشت منوی کناری به چیدمان پیش‌فرض"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] text-[10px] font-semibold text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-negative)] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>پیش‌فرض</span>
                </button>
              </div>

              {showAddPicker && (
                <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-1.5 space-y-1.5">
                  <input
                    type="text"
                    value={pickerSearch}
                    onChange={e => setPickerSearch(e.target.value)}
                    placeholder="جستجوی صفحه برای افزودن..."
                    className="fiori-input w-full px-2 py-1 text-[11px]"
                  />
                  <div className="max-h-40 overflow-y-auto divide-y divide-[var(--fiori-border-subtle)]">
                    {pickerFilteredEntries.slice(0, 30).map(entry => {
                      const alreadyPinned = customShortcuts.some(
                        s =>
                          (entry.sourceSubItemId && s.sourceSubItemId === entry.sourceSubItemId) ||
                          (!entry.sourceSubItemId && s.sourceItemId === entry.sourceItemId && !s.sourceSubItemId)
                      );
                      return (
                        <button
                          key={entry.key}
                          type="button"
                          disabled={alreadyPinned}
                          onClick={() => pinToWorkflow(entry)}
                          className={`w-full flex items-center justify-between gap-1.5 px-1.5 py-1 text-right text-[11px] transition-colors ${
                            alreadyPinned
                              ? 'text-[var(--fiori-text-muted)] cursor-default'
                              : 'hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)] cursor-pointer'
                          }`}
                        >
                          <span className="truncate">
                            {entry.label}
                            {entry.parentLabel && (
                              <span className="text-[9px] text-[var(--fiori-text-muted)] mr-1">
                                ({entry.parentLabel})
                              </span>
                            )}
                          </span>
                          {alreadyPinned ? (
                            <Check className="w-3 h-3 text-[var(--fiori-positive)] shrink-0" />
                          ) : (
                            <Plus className="w-3 h-3 text-[var(--fiori-brand)] shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Instant Filter Search (Expanded Mode) */}
          {!isRailCollapsed && !customizing && (
            <div className="px-2.5 pt-2.5 pb-1.5 shrink-0 space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute right-2.5 top-2 pointer-events-none text-[var(--fiori-text-muted)]" />
                <input
                  type="text"
                  value={moduleSearch}
                  onChange={e => setModuleSearch(e.target.value)}
                  placeholder="فیلتر ماژول یا زیرصفحه..."
                  aria-label="فیلتر ماژول‌های ناوبری"
                  className="fiori-input w-full pr-8 pl-6 py-1.5 text-xs bg-[var(--fiori-bg-subtle)] focus:bg-[var(--fiori-bg-surface)]"
                />
                {moduleSearch && (
                  <button
                    type="button"
                    onClick={() => setModuleSearch('')}
                    aria-label="پاک کردن جستجو"
                    className="absolute left-2 top-2 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {onOpenAiAssistant && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenAiAssistant();
                    if (isMobileDrawer) onCloseMobile();
                  }}
                  title="دستیار هوشمند کارخانه (Ctrl + Space)"
                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] text-xs font-medium bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border border-[var(--fiori-border-default)] transition-colors cursor-pointer fiori-focus-ring"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">دستیار هوشمند (Copilot)</span>
                  </span>
                  <kbd className="px-1.5 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] text-[10px] font-mono text-[var(--fiori-text-secondary)] border border-[var(--fiori-border-default)] shrink-0">
                    Ctrl+Space
                  </kbd>
                </button>
              )}
            </div>
          )}

          {/* Collapsed AI Assistant shortcut */}
          {isRailCollapsed && onOpenAiAssistant && (
            <div className="px-2 pt-2 shrink-0 flex justify-center">
              <div className="relative group/ai w-full flex justify-center">
                <button
                  type="button"
                  onClick={onOpenAiAssistant}
                  aria-label="دستیار هوشمند (Ctrl+Space)"
                  className="w-10 h-9 flex items-center justify-center rounded-[var(--fiori-radius-sm)] text-[var(--fiori-brand)] bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-brand-bg)] border border-[var(--fiori-border-default)] transition-colors cursor-pointer fiori-focus-ring"
                >
                  <Sparkles className="w-4 h-4" />
                </button>
                <div
                  role="tooltip"
                  className="pointer-events-none opacity-0 group-hover/ai:opacity-100 group-focus-within/ai:opacity-100 transition-opacity duration-150 fixed-tooltip absolute right-full top-1/2 -translate-y-1/2 mr-2 z-50 whitespace-nowrap rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-text-primary)] text-white text-[11px] font-medium px-2.5 py-1 shadow-lg"
                >
                  دستیار هوشمند (Ctrl+Space)
                </div>
              </div>
            </div>
          )}

          {/* Grouped Navigation Items */}
          <nav
            aria-label="ناوبری اصلی سامانه"
            className={`flex-1 px-2 py-2 space-y-3 ${
              isRailCollapsed ? 'overflow-visible' : 'overflow-y-auto'
            }`}
          >
            {/* Custom Pinned Workflow Section («مسیر کارکرد من») */}
            {!searchNormalized && (customShortcuts.length > 0 || (customizing && !isRailCollapsed)) && (
              <div className="space-y-1 pb-2 border-b border-[var(--fiori-border-subtle)]">
                {!isRailCollapsed && (
                  <div className="flex items-center justify-between px-2 py-0.5 text-[11px] font-semibold text-[var(--fiori-brand)]">
                    <span className="inline-flex items-center gap-1.5">
                      <Star className="w-3 h-3 fill-current" />
                      <span>مسیر کارکرد من</span>
                    </span>
                    <span className="text-[10px] font-mono text-[var(--fiori-text-muted)]">
                      {customShortcuts.length}
                    </span>
                  </div>
                )}

                {customShortcuts.length === 0 && customizing && !isRailCollapsed ? (
                  <div className="px-2 py-1.5 text-[10px] text-[var(--fiori-text-muted)] border border-dashed border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
                    روی «افزودن میانبر» یا آیکون <Pin className="w-2.5 h-2.5 inline" /> کنار هر بخش بزنید تا مسیر کاری خودتان را بسازید.
                  </div>
                ) : (
                  <ul className="space-y-0.5">
                    {customShortcuts.map((sc, scIdx) => {
                      const ScIcon =
                        (sc.sourceSubItemId ? iconBySourceKey.get(`sub:${sc.sourceSubItemId}`) : undefined) ||
                        (sc.sourceItemId ? iconBySourceKey.get(`item:${sc.sourceItemId}`) : undefined) ||
                        Star;
                      const isActive = isShortcutActive(sc, route);

                      return (
                        <li
                          key={sc.id}
                          draggable={customizing && !isRailCollapsed}
                          onDragStart={() => setDraggingId({ kind: 'shortcut', id: sc.id })}
                          onDragOver={e => {
                            if (customizing && draggingId?.kind === 'shortcut') e.preventDefault();
                          }}
                          onDrop={e => {
                            e.preventDefault();
                            if (draggingId?.kind === 'shortcut') {
                              dropWorkflowShortcut(draggingId.id, sc.id);
                              setDraggingId(null);
                            }
                          }}
                          onDragEnd={() => setDraggingId(null)}
                          className="flex items-center gap-0.5"
                        >
                          {customizing && !isRailCollapsed && (
                            <GripVertical className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] cursor-grab shrink-0" />
                          )}
                          <button
                            type="button"
                            onClick={() => handleSelectNav(sc.routeParams, isMobileDrawer)}
                            title={isRailCollapsed ? sc.label : undefined}
                            className={`flex-1 flex items-center min-w-0 ${
                              isRailCollapsed ? 'justify-center px-2 py-2' : 'gap-2 px-2 py-1.5'
                            } rounded-[var(--fiori-radius-sm)] text-xs transition-colors cursor-pointer text-right border ${
                              isActive
                                ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border-[var(--fiori-brand-border)] font-semibold'
                                : 'bg-transparent text-[var(--fiori-text-primary)] border-transparent hover:bg-[var(--fiori-bg-hover)]'
                            }`}
                          >
                            <ScIcon
                              className={`w-3.5 h-3.5 shrink-0 ${
                                isActive ? 'text-[var(--fiori-brand)]' : 'text-[var(--fiori-text-secondary)]'
                              }`}
                            />
                            {!isRailCollapsed && <span className="truncate">{sc.label}</span>}
                          </button>
                          {customizing && !isRailCollapsed && (
                            <div className="flex items-center shrink-0">
                              <button
                                type="button"
                                disabled={scIdx === 0}
                                onClick={() => moveWorkflowShortcut(sc.id, -1)}
                                title="انتقال به بالا"
                                className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] disabled:opacity-30 cursor-pointer"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={scIdx === customShortcuts.length - 1}
                                onClick={() => moveWorkflowShortcut(sc.id, 1)}
                                title="انتقال به پایین"
                                className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] disabled:opacity-30 cursor-pointer"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => removeWorkflowShortcut(sc.id)}
                                title="حذف از مسیر کارکرد"
                                className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}

            {/* Standard Customizable Navigation Groups */}
            {orderedGroups.map((group, groupIdx) => {
              const visibleGroupItems = customizing
                ? group.items
                : group.items.filter(it => !hiddenItemSet.has(it.id));

              const filteredItems = visibleGroupItems
                .map(item => {
                  const baseSubs = customizing
                    ? item.subItems || []
                    : (item.subItems || []).filter(sub => !hiddenSubItemSet.has(sub.id));

                  if (!searchNormalized) {
                    return { item, matchedSubs: baseSubs };
                  }
                  const itemMatches =
                    item.label.toLowerCase().includes(searchNormalized) ||
                    item.shortLabel.toLowerCase().includes(searchNormalized) ||
                    item.keywords.toLowerCase().includes(searchNormalized);

                  const matchedSubs = baseSubs.filter(
                    sub =>
                      sub.label.toLowerCase().includes(searchNormalized) ||
                      sub.keywords.toLowerCase().includes(searchNormalized)
                  );

                  if (itemMatches || matchedSubs.length > 0) {
                    return {
                      item,
                      matchedSubs: matchedSubs.length > 0 ? matchedSubs : baseSubs,
                    };
                  }
                  return null;
                })
                .filter(Boolean) as Array<{
                item: (typeof group.items)[number];
                matchedSubs: ShellNavSubItem[];
              }>;

              if (filteredItems.length === 0) return null;

              const hasActiveItemInGroup = filteredItems.some(entry => entry.item.tab === route.tab);
              const isGroupExpanded = isRailCollapsed
                ? true
                : customizing ||
                  Boolean(searchNormalized) ||
                  hasActiveItemInGroup ||
                  Boolean(expandedGroups[group.id]);

              return (
                <div key={group.id} className="space-y-1">
                  {!isRailCollapsed && (
                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => toggleGroup(group.id)}
                        aria-expanded={isGroupExpanded}
                        className="flex-1 flex items-center justify-between px-2 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] font-semibold text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)] transition-colors cursor-pointer fiori-focus-ring"
                      >
                        <span className="truncate">{group.title}</span>
                        {!customizing &&
                          (isGroupExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                          ) : (
                            <ChevronLeft className="w-3.5 h-3.5 shrink-0" />
                          ))}
                      </button>
                      {customizing && (
                        <div className="flex items-center shrink-0">
                          <button
                            type="button"
                            disabled={groupIdx === 0}
                            onClick={() => moveGroup(group.id, -1)}
                            title="انتقال گروه به بالا"
                            className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={groupIdx === orderedGroups.length - 1}
                            onClick={() => moveGroup(group.id, 1)}
                            title="انتقال گروه به پایین"
                            className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {isGroupExpanded && (
                    <ul className="space-y-0.5">
                      {filteredItems.map(({ item, matchedSubs }, itemIdx) => {
                        const Icon = item.icon;
                        const isItemActive = route.tab === item.tab;
                        const isHidden = hiddenItemSet.has(item.id);
                        const hasSubItems = matchedSubs.length > 0;
                        const isModuleExpanded =
                          !isRailCollapsed &&
                          hasSubItems &&
                          (Boolean(searchNormalized) || Boolean(expandedModules[item.id]));
                        const itemBadge = formatShellNavBadge(
                          item.badgeKey,
                          metrics,
                          item.badgeSuffix || ''
                        );

                        return (
                          <li
                            key={item.id}
                            draggable={customizing && !isRailCollapsed}
                            onDragStart={() => setDraggingId({ kind: 'item', groupId: group.id, id: item.id })}
                            onDragOver={e => {
                              if (customizing && draggingId?.kind === 'item' && draggingId.groupId === group.id) {
                                e.preventDefault();
                              }
                            }}
                            onDrop={e => {
                              e.preventDefault();
                              if (draggingId?.kind === 'item' && draggingId.groupId === group.id) {
                                dropItemInGroup(group.id, draggingId.id, item.id);
                                setDraggingId(null);
                              }
                            }}
                            onDragEnd={() => setDraggingId(null)}
                            className={`space-y-0.5 ${isHidden ? 'opacity-50' : ''}`}
                          >
                            <div className="relative group/navitem flex items-center gap-0.5">
                              {customizing && !isRailCollapsed && (
                                <GripVertical className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] cursor-grab shrink-0" />
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  handleSelectNav(
                                    { ...item.routeParams, restoreTabState: true },
                                    isMobileDrawer
                                  )
                                }
                                aria-current={isItemActive && !hasSubItems ? 'page' : undefined}
                                aria-label={isRailCollapsed ? item.label : undefined}
                                className={`flex-1 flex items-center min-w-0 ${
                                  isRailCollapsed
                                    ? 'justify-center px-2 py-2'
                                    : 'justify-between px-2 py-1.5'
                                } rounded-[var(--fiori-radius-sm)] text-xs transition-colors cursor-pointer text-right fiori-focus-ring border ${
                                  isItemActive
                                    ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border-[var(--fiori-brand-border)] font-semibold'
                                    : 'bg-transparent text-[var(--fiori-text-primary)] border-transparent hover:bg-[var(--fiori-bg-hover)] font-normal'
                                }`}
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <Icon
                                    className={`w-4 h-4 shrink-0 ${
                                      isItemActive
                                        ? 'text-[var(--fiori-brand)]'
                                        : 'text-[var(--fiori-text-secondary)]'
                                    }`}
                                  />
                                  {!isRailCollapsed && (
                                    <span className={`truncate ${isHidden ? 'line-through' : ''}`}>
                                      {item.label}
                                    </span>
                                  )}
                                </span>

                                {!isRailCollapsed && !customizing && itemBadge && (
                                  <span
                                    className={`px-1.5 py-0.5 rounded-[var(--fiori-radius-sm)] text-[10px] font-medium tabular-nums shrink-0 border ${
                                      item.badgeTone === 'warning'
                                        ? 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border-[var(--fiori-critical-border)]'
                                        : 'bg-[var(--fiori-neutral-bg)] text-[var(--fiori-text-secondary)] border-[var(--fiori-border-subtle)]'
                                    }`}
                                  >
                                    {itemBadge}
                                  </span>
                                )}
                              </button>

                              {/* Customization inline controls per module */}
                              {customizing && !isRailCollapsed ? (
                                <div className="flex items-center shrink-0">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      pinToWorkflow({
                                        label: item.shortLabel || item.label,
                                        sourceItemId: item.id,
                                        routeParams: item.routeParams,
                                      })
                                    }
                                    title="افزودن به مسیر کارکرد من"
                                    className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-brand)] cursor-pointer"
                                  >
                                    <Pin className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={itemIdx === 0}
                                    onClick={() => moveItemInGroup(group.id, item.id, -1)}
                                    title="انتقال به بالا"
                                    className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] disabled:opacity-30 cursor-pointer"
                                  >
                                    <ArrowUp className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={itemIdx === filteredItems.length - 1}
                                    onClick={() => moveItemInGroup(group.id, item.id, 1)}
                                    title="انتقال به پایین"
                                    className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] disabled:opacity-30 cursor-pointer"
                                  >
                                    <ArrowDown className="w-3 h-3" />
                                  </button>
                                  {item.id !== 'nav-dashboard' && (
                                    <button
                                      type="button"
                                      onClick={() => toggleHideItem(item.id)}
                                      title={isHidden ? 'نمایش مجدد در منو' : 'مخفی کردن از منو'}
                                      className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer"
                                    >
                                      {isHidden ? <Eye className="w-3 h-3 text-[var(--fiori-positive)]" /> : <EyeOff className="w-3 h-3" />}
                                    </button>
                                  )}
                                  {hasSubItems && (
                                    <button
                                      type="button"
                                      onClick={() => toggleModuleSubList(item.id)}
                                      className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
                                    >
                                      {isModuleExpanded ? (
                                        <ChevronDown className="w-3 h-3" />
                                      ) : (
                                        <ChevronLeft className="w-3 h-3" />
                                      )}
                                    </button>
                                  )}
                                </div>
                              ) : (
                                !isRailCollapsed &&
                                hasSubItems &&
                                !searchNormalized && (
                                  <button
                                    type="button"
                                    onClick={() => toggleModuleSubList(item.id)}
                                    aria-expanded={isModuleExpanded}
                                    aria-label={`باز یا بسته کردن زیرمنوی ${item.shortLabel}`}
                                    className="p-1.5 rounded-[var(--fiori-radius-sm)] text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)] transition-colors cursor-pointer shrink-0 fiori-focus-ring"
                                  >
                                    {isModuleExpanded ? (
                                      <ChevronDown className="w-3.5 h-3.5" />
                                    ) : (
                                      <ChevronLeft className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                )
                              )}

                              {/* Collapsed Rail Hover / Focus Tooltip */}
                              {isRailCollapsed && (
                                <div
                                  role="tooltip"
                                  className="pointer-events-none opacity-0 group-hover/navitem:opacity-100 group-focus-within/navitem:opacity-100 transition-opacity duration-150 absolute right-full top-1/2 -translate-y-1/2 mr-2 z-50 whitespace-nowrap rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-text-primary)] text-white text-[11px] font-medium px-2.5 py-1 shadow-lg flex items-center gap-2"
                                >
                                  <span>{item.label}</span>
                                  {itemBadge && (
                                    <span className="px-1 py-0.5 rounded bg-white/15 text-[10px] tabular-nums">
                                      {itemBadge}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>

                            {/* Nested Sub-Items */}
                            {isModuleExpanded && (
                              <ul className="mr-3 pr-2 border-r border-[var(--fiori-border-default)] space-y-0.5 py-0.5">
                                {matchedSubs.map(sub => {
                                  const SubIcon = sub.icon;
                                  const isSubActive = sub.isActive(route);
                                  const isSubHidden = hiddenSubItemSet.has(sub.id);
                                  const subBadge = formatShellNavBadge(sub.badgeKey, metrics);

                                  return (
                                    <li key={sub.id} className={`flex items-center gap-0.5 ${isSubHidden ? 'opacity-50' : ''}`}>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleSelectNav(sub.routeParams, isMobileDrawer)
                                        }
                                        aria-current={isSubActive ? 'page' : undefined}
                                        className={`flex-1 min-w-0 flex items-center justify-between gap-2 px-2 py-1.5 rounded-[var(--fiori-radius-sm)] text-[11px] transition-colors cursor-pointer text-right fiori-focus-ring ${
                                          isSubActive
                                            ? 'bg-[var(--fiori-bg-selected)] text-[var(--fiori-brand)] font-semibold'
                                            : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)] font-normal'
                                        }`}
                                      >
                                        <span className="flex items-center gap-2 min-w-0">
                                          <SubIcon
                                            className={`w-3.5 h-3.5 shrink-0 ${
                                              isSubActive
                                                ? 'text-[var(--fiori-brand)]'
                                                : 'text-[var(--fiori-text-muted)]'
                                            }`}
                                          />
                                          <span className={`truncate ${isSubHidden ? 'line-through' : ''}`}>
                                            {sub.label}
                                          </span>
                                        </span>
                                        {!customizing && subBadge && (
                                          <span
                                            className={`px-1.5 py-0.5 rounded-[var(--fiori-radius-sm)] text-[10px] font-medium tabular-nums shrink-0 ${
                                              sub.badgeTone === 'warning'
                                                ? 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)]'
                                                : 'bg-[var(--fiori-neutral-bg)] text-[var(--fiori-text-secondary)]'
                                            }`}
                                          >
                                            {subBadge}
                                          </span>
                                        )}
                                      </button>
                                      {customizing && !isRailCollapsed && (
                                        <div className="flex items-center shrink-0">
                                          <button
                                            type="button"
                                            onClick={() =>
                                              pinToWorkflow({
                                                label: sub.label,
                                                sourceItemId: item.id,
                                                sourceSubItemId: sub.id,
                                                routeParams: sub.routeParams,
                                              })
                                            }
                                            title="افزودن این زیرصفحه به مسیر کارکرد من"
                                            className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-brand)] cursor-pointer"
                                          >
                                            <Pin className="w-3 h-3" />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => toggleHideSubItem(sub.id)}
                                            title={isSubHidden ? 'بازگردانی زیرصفحه' : 'مخفی کردن زیرصفحه'}
                                            className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer"
                                          >
                                            {isSubHidden ? (
                                              <Eye className="w-3 h-3 text-[var(--fiori-positive)]" />
                                            ) : (
                                              <EyeOff className="w-3 h-3" />
                                            )}
                                          </button>
                                        </div>
                                      )}
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}

            {/* Hidden items restore box in customizing mode */}
            {customizing && !isRailCollapsed && hiddenEntriesForRestore.length > 0 && (
              <div className="pt-2 border-t border-[var(--fiori-border-subtle)] space-y-1">
                <div className="px-2 text-[10px] font-semibold text-[var(--fiori-text-muted)]">
                  موارد مخفی‌شده ({hiddenEntriesForRestore.length})
                </div>
                <div className="space-y-0.5">
                  {hiddenEntriesForRestore.map(entry => (
                    <button
                      key={entry.key}
                      type="button"
                      onClick={() =>
                        entry.sourceSubItemId
                          ? toggleHideSubItem(entry.sourceSubItemId)
                          : toggleHideItem(entry.sourceItemId)
                      }
                      className="w-full flex items-center justify-between px-2 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer"
                    >
                      <span className="truncate">{entry.label}</span>
                      <span className="text-[10px] text-[var(--fiori-positive)] font-semibold shrink-0">
                        + بازگردانی
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {searchNormalized &&
              orderedGroups.every(
                g =>
                  !g.items.some(
                    it =>
                      !hiddenItemSet.has(it.id) &&
                      (it.label.toLowerCase().includes(searchNormalized) ||
                        it.keywords.toLowerCase().includes(searchNormalized) ||
                        (it.subItems || []).some(
                          s =>
                            !hiddenSubItemSet.has(s.id) &&
                            (s.label.toLowerCase().includes(searchNormalized) ||
                              s.keywords.toLowerCase().includes(searchNormalized))
                        ))
                  )
              ) && (
                <div className="px-2 py-4 text-center text-xs text-[var(--fiori-text-muted)]">
                  ماژول یا صفحه‌ای با این عبارت یافت نشد.
                </div>
              )}
          </nav>
        </div>

        {/* Footer Context: Role Visibility & System Identity */}
        {!isRailCollapsed && (
          <div className="px-3 py-2 border-t border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)] text-[11px] text-[var(--fiori-text-secondary)] flex items-center justify-between gap-2 shrink-0">
            <span className="truncate font-medium">
              نقش: {roleLabels[currentUser.role] || currentUser.role}
            </span>
            <span className="text-[10px] text-[var(--fiori-text-muted)] shrink-0 font-mono">
              KPIMS
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      {/* Desktop Persistent & Collapsible Side Navigation Rail */}
      <aside
        id="kpims-desktop-side-nav"
        aria-label="ناوبری جانبی"
        className={`hidden md:flex flex-col shrink-0 bg-[var(--fiori-bg-surface)] border-l border-[var(--fiori-border-default)] sticky top-12 h-[calc(100vh-3rem)] transition-[width] duration-200 z-30 ${
          collapsed ? 'w-16' : 'w-64'
        }`}
      >
        {renderNavigationTree(collapsed, false)}
      </aside>

      {/* Mobile / Tablet Slide-Over RTL Drawer */}
      {mobileOpen && (
        <div className="md:hidden fixed inset-0 z-50 flex" dir="rtl">
          <div
            className="fixed inset-0 bg-[#1d2d3e]/40 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            id="kpims-mobile-side-nav"
            role="dialog"
            aria-modal="true"
            aria-label="منوی ناوبری سامانه"
            className="relative z-10 w-72 max-w-[85vw] h-full bg-[var(--fiori-bg-surface)] border-l border-[var(--fiori-border-default)] shadow-2xl flex flex-col"
          >
            {renderNavigationTree(false, true)}
          </aside>
        </div>
      )}
    </>
  );
};
