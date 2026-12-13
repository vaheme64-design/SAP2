import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Part, UserRoleProfile } from '../../../types/inventory';
import { CloudSyncCheckResult } from '../../../types/dbSync';
import { RouteNavigateParams, useErpRouter } from '../../../context/RouterContext';
import { usePersistedOpen } from '../../../hooks/usePersistedCollapse';
import {
  getViewScrollPosition,
  saveViewScrollPosition,
} from '../../../utils/workbenchSessionStorage';
import { globalProgressService, useGlobalProgress } from '../../../utils/globalProgressService';
import { toPersianDigits } from '../../../utils/formatters';
import { TabKey } from '../../Sidebar';
import { FioriShellBar } from './FioriShellBar';
import { FioriSideNavigation } from './FioriSideNavigation';
import { FioriLeftActivityTrack } from './FioriLeftActivityTrack';
import { ShellNavMetrics } from './navigationConfig';
import { usePersistedZoom } from '../../common/ZoomControlBar';
import { AutoTableZoomController } from '../../common/AutoTableZoomController';

export interface FioriAppShellProps {
  currentUser: UserRoleProfile;
  parts?: Part[];
  partsCount?: number;
  coilsCount?: number;
  plansCount?: number;
  reorderAlertsCount?: number;
  loading: boolean;
  onRoleChange: (role: UserRoleProfile['role']) => void;
  onSelectUser?: (uid: string) => void;
  onLegacyNavigate?: (
    tab: TabKey,
    subTab?: string,
    actionModal?: 'RECEIPT' | 'ISSUE' | 'RETURN' | 'TRANSFER'
  ) => void;
  onOpenTemplateModal?: () => void;
  onOpenAiAssistant?: () => void;
  onSeedDemo: () => Promise<void>;
  onCleanDemo: () => Promise<void>;
  onOpenErpModal: () => void;
  onOpenHelpModal?: () => void;
  cloudSyncCheck?: CloudSyncCheckResult | null;
  autoCheckCloudUpdates?: boolean;
  cloudSyncBusy?: 'CHECK' | 'PUSH' | 'PULL' | null;
  onToggleAutoCloudCheck?: (enabled: boolean) => Promise<void>;
  onCheckCloudUpdates?: (force?: boolean) => Promise<void>;
  onCloudPull?: () => Promise<void>;
  onCloudPush?: () => Promise<void>;
  children: React.ReactNode;
}

export const FioriAppShell: React.FC<FioriAppShellProps> = ({
  currentUser,
  parts = [],
  partsCount,
  coilsCount = 0,
  plansCount = 0,
  reorderAlertsCount = 0,
  loading,
  onRoleChange,
  onSelectUser,
  onLegacyNavigate,
  onOpenTemplateModal,
  onOpenAiAssistant,
  onSeedDemo,
  onCleanDemo,
  onOpenErpModal,
  onOpenHelpModal,
  cloudSyncCheck,
  autoCheckCloudUpdates = false,
  cloudSyncBusy = null,
  onToggleAutoCloudCheck,
  onCheckCloudUpdates,
  onCloudPull,
  onCloudPush,
  children,
}) => {
  const router = useErpRouter();
  const globalProgress = useGlobalProgress();
  const [sidebarCollapsed, setSidebarCollapsed] = usePersistedOpen(
    'fiori_shell_sidebar_collapsed',
    false
  );
  const [activityTrackPinned, setActivityTrackPinned] = usePersistedOpen(
    'fiori_left_activity_track_pinned',
    false
  );
  const [activityTrackClosed, setActivityTrackClosed] = usePersistedOpen(
    'fiori_left_activity_track_closed',
    false
  );
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [pageZoom, setPageZoom] = usePersistedZoom('kpims_page_zoom_v1', 100, 75, 135);
  const mainContentRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const handleToggleSidebar = () => setSidebarCollapsed(prev => !prev);
    window.addEventListener('kpims-toggle-sidebar', handleToggleSidebar);
    return () => window.removeEventListener('kpims-toggle-sidebar', handleToggleSidebar);
  }, [setSidebarCollapsed]);

  // Build deterministic view key for per-tab / per-subtab scroll restoration
  const activeScrollViewKey = useMemo(() => {
    const r = router.route;
    if (r.tab === 'planning') return `planning:${r.planningSubTab}`;
    if (r.tab === 'production') return `production:${r.productionViewMode}:${r.productionModuleTab}`;
    if (r.tab === 'inventory') return `inventory:${r.inventorySubTab}`;
    if (r.tab === 'machines') return `machines:${r.machineSubTab}`;
    if (r.tab === 'wip') return `wip:${r.wipSubTab || 'UNIFIED_DIRECTORY'}`;
    if (r.tab === 'master_data') return `master_data:${r.masterSubSection || 'PARTS'}`;
    if (r.tab === 'reports') return `reports:${r.reportSubTab || 'plan_vs_actual'}`;
    return r.tab;
  }, [router.route]);

  const isRestoringScrollRef = useRef(false);

  // Persist scroll position continuously (throttled) per active view
  useEffect(() => {
    let saveTimer: number | null = null;
    const handleScroll = () => {
      if (isRestoringScrollRef.current) return;
      if (saveTimer !== null) return;
      saveTimer = window.setTimeout(() => {
        saveTimer = null;
        saveViewScrollPosition(activeScrollViewKey, window.scrollY);
      }, 150);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (saveTimer !== null) {
        window.clearTimeout(saveTimer);
        saveViewScrollPosition(activeScrollViewKey, window.scrollY);
      }
    };
  }, [activeScrollViewKey]);

  // Restore saved scroll position when entering a view or reloading the app
  useEffect(() => {
    const savedY = getViewScrollPosition(activeScrollViewKey);
    isRestoringScrollRef.current = true;
    let userInteracted = false;
    const markUserScroll = () => {
      userInteracted = true;
      isRestoringScrollRef.current = false;
    };
    window.addEventListener('wheel', markUserScroll, { passive: true, once: true });
    window.addEventListener('touchstart', markUserScroll, { passive: true, once: true });

    const applyScroll = () => {
      if (userInteracted) return;
      window.scrollTo({ top: savedY, behavior: 'auto' });
    };

    const rafId = window.requestAnimationFrame(() => {
      applyScroll();
    });
    // Second pass after async tables/data hydrate (only if user hasn't scrolled)
    const lateTimer = window.setTimeout(() => {
      if (!userInteracted && savedY > 0 && Math.abs(window.scrollY - savedY) > 40) {
        applyScroll();
      }
      isRestoringScrollRef.current = false;
    }, 380);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(lateTimer);
      window.removeEventListener('wheel', markUserScroll);
      window.removeEventListener('touchstart', markUserScroll);
      isRestoringScrollRef.current = false;
    };
  }, [activeScrollViewKey]);

  const handleNavigateRoute = (params: RouteNavigateParams) => {
    saveViewScrollPosition(activeScrollViewKey, window.scrollY);
    router.navigate({
      moId: null,
      timelineMoId: null,
      modal: null,
      docQuery: null,
      ...params,
    });
  };

  const navMetrics: ShellNavMetrics = {
    partsCount: partsCount ?? parts.length,
    coilsCount,
    plansCount,
    reorderAlertsCount,
  };

  return (
    <div
      dir="rtl"
      className="min-h-screen bg-[var(--fiori-bg-canvas)] text-[var(--fiori-text-primary)] flex flex-col font-sans selection:bg-[var(--fiori-brand)] selection:text-white"
    >
      <FioriShellBar
        route={router.route}
        currentUser={currentUser}
        parts={parts}
        coilsCount={coilsCount}
        reorderAlertsCount={reorderAlertsCount}
        loading={loading}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={() => setSidebarCollapsed(!sidebarCollapsed)}
        mobileNavOpen={mobileNavOpen}
        onToggleMobileNav={() => setMobileNavOpen(prev => !prev)}
        onRoleChange={onRoleChange}
        onSelectUser={onSelectUser}
        onNavigateRoute={handleNavigateRoute}
        onLegacyNavigate={onLegacyNavigate}
        onOpenTemplateModal={onOpenTemplateModal}
        onOpenAiAssistant={onOpenAiAssistant}
        onSeedDemo={onSeedDemo}
        onCleanDemo={onCleanDemo}
        onOpenErpModal={onOpenErpModal}
        onOpenHelpModal={onOpenHelpModal}
        cloudSyncCheck={cloudSyncCheck}
        autoCheckCloudUpdates={autoCheckCloudUpdates}
        cloudSyncBusy={cloudSyncBusy}
        onToggleAutoCloudCheck={onToggleAutoCloudCheck}
        onCheckCloudUpdates={onCheckCloudUpdates}
        onCloudPull={onCloudPull}
        onCloudPush={onCloudPush}
        pageZoom={pageZoom}
        onPageZoomChange={setPageZoom}
      />

      {globalProgress.activeTask && (
        <div
          role="progressbar"
          aria-valuenow={
            typeof globalProgress.activeTask.progressPercent === 'number'
              ? Math.round(globalProgress.activeTask.progressPercent)
              : undefined
          }
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={globalProgress.activeTask.title}
          className={`sticky top-12 z-30 border-b px-3 sm:px-5 py-1.5 text-[11px] transition-colors ${
            globalProgress.activeTask.status === 'FAILED'
              ? 'bg-[var(--fiori-negative-bg)] border-[var(--fiori-negative-border)] text-[var(--fiori-negative)]'
              : globalProgress.activeTask.status === 'WARNING'
              ? 'bg-[var(--fiori-critical-bg)] border-[var(--fiori-critical-border)] text-[#7d3c0a]'
              : globalProgress.activeTask.status === 'SUCCEEDED'
              ? 'bg-[var(--fiori-positive-bg)] border-[var(--fiori-positive-border)] text-[var(--fiori-positive)]'
              : 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-border-default)] text-[var(--fiori-text-primary)]'
          }`}
        >
          <div className="max-w-[1440px] mx-auto flex flex-col gap-1">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-semibold truncate">
                  {globalProgress.activeTask.title}
                </span>
                <span className="text-[var(--fiori-text-secondary)] hidden sm:inline">·</span>
                <span className="text-[var(--fiori-text-secondary)] truncate hidden sm:inline">
                  {globalProgress.activeTask.stageLabel}
                  {globalProgress.activeTask.detail ? ` — ${globalProgress.activeTask.detail}` : ''}
                </span>
              </div>
              <div className="flex items-center gap-2.5 shrink-0 tabular-nums font-mono">
                {typeof globalProgress.activeTask.progressPercent === 'number' && (
                  <span className="font-bold text-[var(--fiori-brand)]">
                    {toPersianDigits(Math.round(globalProgress.activeTask.progressPercent))}٪
                  </span>
                )}
                {(globalProgress.activeTask.kind === 'UPLOAD' || globalProgress.activeTask.kind === 'SYNC') && (
                  <button
                    type="button"
                    onClick={onOpenErpModal}
                    className="font-sans text-[11px] font-semibold text-[var(--fiori-brand)] hover:underline cursor-pointer"
                  >
                    جزئیات
                  </button>
                )}
                {globalProgress.activeTask.status !== 'RUNNING' && (
                  <button
                    type="button"
                    onClick={() => globalProgressService.dismissTask(globalProgress.activeTask!.id)}
                    aria-label="بستن نوار پیشرفت"
                    className="font-sans text-xs px-1 opacity-75 hover:opacity-100 cursor-pointer"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>
            <div className="h-1.5 w-full rounded-sm bg-black/10 overflow-hidden">
              <div
                className={`h-full transition-all duration-300 ${
                  globalProgress.activeTask.status === 'FAILED'
                    ? 'bg-[var(--fiori-negative)]'
                    : globalProgress.activeTask.status === 'WARNING'
                    ? 'bg-[var(--fiori-critical)]'
                    : globalProgress.activeTask.status === 'SUCCEEDED'
                    ? 'bg-[var(--fiori-positive)]'
                    : 'bg-[var(--fiori-brand)]'
                }`}
                style={{
                  width: `${
                    typeof globalProgress.activeTask.progressPercent === 'number'
                      ? Math.max(4, Math.min(100, globalProgress.activeTask.progressPercent))
                      : 65
                  }%`,
                }}
              />
            </div>
          </div>
        </div>
      )}

      <div className="flex-1 flex min-w-0">
        <FioriSideNavigation
          route={router.route}
          currentUser={currentUser}
          metrics={navMetrics}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed(!sidebarCollapsed)}
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
          onNavigate={handleNavigateRoute}
          onOpenAiAssistant={onOpenAiAssistant}
        />

        <main
          ref={mainContentRef}
          id="kpims-main-content"
          className={`relative flex-1 min-w-0 overflow-x-hidden transition-[padding] duration-200 ${
            activityTrackClosed
              ? 'md:pl-0'
              : activityTrackPinned
              ? 'md:pl-11 2xl:pl-[380px]'
              : 'md:pl-11'
          }`}
        >
          <div
            className={`${
              pageZoom < 100 ? 'max-w-none' : 'max-w-[1440px]'
            } mx-auto w-full px-3 py-3 sm:px-5 sm:py-4 space-y-2.5`}
            style={
              pageZoom !== 100 ? ({ zoom: pageZoom / 100 } as React.CSSProperties) : undefined
            }
          >
            {children}
          </div>
          <AutoTableZoomController
            containerRef={mainContentRef}
            routeKey={activeScrollViewKey}
            pageZoom={pageZoom}
          />
        </main>

        <FioriLeftActivityTrack
          pinned={activityTrackPinned}
          closed={activityTrackClosed}
          onTogglePin={() => setActivityTrackPinned(prev => !prev)}
          onClosePanel={() => setActivityTrackClosed(true)}
          onReopenPanel={() => setActivityTrackClosed(false)}
        />
      </div>
    </div>
  );
};
