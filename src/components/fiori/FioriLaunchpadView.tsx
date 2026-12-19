import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  ArrowUpLeft,
  ArrowUpRight,
  BellRing,
  Boxes,
  CalendarDays,
  Check,
  ClipboardCheck,
  ClipboardList,
  Cpu,
  Database,
  Disc,
  FileSignature,
  FileSpreadsheet,
  Gauge,
  GitBranch,
  GitCommit,
  GripVertical,
  Hammer,
  Layers,
  ListTree,
  Plus,
  RotateCcw,
  Scale,
  Scissors,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  Part,
  Machine,
  Routing,
  DieMold,
  SapcoCoilReceipt,
  InventoryTransaction,
  UserRoleProfile,
  InventoryDashboardMetrics,
} from '../../types/inventory';
import { TabKey, SubModuleNavParams } from '../Sidebar';
import { InventorySubTab } from '../inventory/InventoryModuleView';
import { DashboardView } from '../DashboardView';
import { FioriDocumentFlowPanel } from './FioriDocumentFlowPanel';
import { DashboardMoWipWidget } from './DashboardMoWipWidget';
import { MachineOeeRechartsWidget } from './MachineOeeRechartsWidget';
import { FioriErrorBoundary } from './ui';
import { toPersianDigits } from '../../utils/formatters';
import {
  LaunchpadSectionConfig,
  WORKSPACE_PREFS_EVENT,
  WorkspacePreferences,
  hydrateWorkspacePreferencesFromServer,
  loadWorkspacePreferences,
  resetWorkspacePreferences,
  saveWorkspacePreferences,
} from '../../utils/workspacePreferences';

interface FioriLaunchpadViewProps {
  currentUser: UserRoleProfile;
  summary: any;
  recentTransactions: InventoryTransaction[];
  machines: Machine[];
  parts: Part[];
  routings: Routing[];
  dies: DieMold[];
  halls: any[];
  coils: SapcoCoilReceipt[];
  reorderAlertsCount: number;
  criticalAlertsCount: number;
  onNavigateToTab: (
    tab: TabKey,
    subTab?: InventorySubTab,
    actionModal?: 'RECEIPT' | 'ISSUE' | 'RETURN' | 'TRANSFER'
  ) => void;
  onNavigateSubModule: (tab: TabKey, navParams?: SubModuleNavParams) => void;
  onOpenNewVoucher: (type: string, partId?: string, stageId?: string) => void;
  onSubmitVoucher: (payload: any) => Promise<{ success: boolean; message: string }>;
  initialOrderId?: string | null;
  initialDrawerTab?: any;
  onOrderDrawerChange?: (orderId: string | null, tab?: any) => void;
}

interface SmartTileConfig {
  id: string;
  category: string;
  title: string;
  subtitle: string;
  kpiValue: string;
  kpiUnit?: string;
  kpiTone?: 'default' | 'brand' | 'positive' | 'critical' | 'negative';
  isLoading?: boolean;
  footerMeta: string;
  icon: React.ComponentType<{ className?: string }>;
  onClick: () => void;
}

function reorderList<T>(items: T[], fromIdx: number, toIdx: number): T[] {
  if (fromIdx < 0 || toIdx < 0 || fromIdx >= items.length || toIdx >= items.length || fromIdx === toIdx) {
    return items;
  }
  const next = [...items];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

export const FioriLaunchpadView: React.FC<FioriLaunchpadViewProps> = ({
  currentUser,
  summary,
  recentTransactions,
  machines,
  parts,
  routings,
  dies,
  halls,
  coils,
  reorderAlertsCount,
  criticalAlertsCount,
  onNavigateToTab,
  onNavigateSubModule,
  onOpenNewVoucher,
  onSubmitVoucher,
  initialOrderId,
  initialDrawerTab,
  onOrderDrawerChange,
}) => {
  const prefScope = currentUser?.uid || 'GLOBAL';
  const [viewMode, setViewMode] = useState<'LAUNCHPAD' | 'DOCUMENT_FLOW' | 'OPERATIONS_ANALYTICS'>(
    initialOrderId ? 'OPERATIONS_ANALYTICS' : 'LAUNCHPAD'
  );
  const [liveInvMetrics, setLiveInvMetrics] = useState<InventoryDashboardMetrics | null>(null);
  const [invMetricsState, setInvMetricsState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [liveWipStats, setLiveWipStats] = useState<{
    activeMosCount: number;
    totalWipQty: number;
    openOrdersCount: number;
  } | null>(null);
  const [wipMetricsState, setWipMetricsState] = useState<'loading' | 'loaded' | 'error'>('loading');
  const [flowQuery, setFlowQuery] = useState<string>('');

  // Launchpad Personalization State
  const [workspacePrefs, setWorkspacePrefs] = useState<WorkspacePreferences>(() =>
    loadWorkspacePreferences(prefScope)
  );
  const [customizing, setCustomizing] = useState(false);
  const [addingToSectionId, setAddingToSectionId] = useState<string | null>(null);
  const [tileCatalogSearch, setTileCatalogSearch] = useState('');
  const [newSectionTitle, setNewSectionTitle] = useState('');
  const [dragTile, setDragTile] = useState<{ sectionId: string; tileId: string } | null>(null);

  useEffect(() => {
    setWorkspacePrefs(loadWorkspacePreferences(prefScope));
    hydrateWorkspacePreferencesFromServer(prefScope).then(setWorkspacePrefs);
  }, [prefScope]);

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

  const updateLaunchpadPrefs = useCallback(
    (updater: (prev: WorkspacePreferences['launchpad']) => WorkspacePreferences['launchpad']) => {
      setWorkspacePrefs(prev => {
        const next: WorkspacePreferences = {
          ...prev,
          launchpad: updater(prev.launchpad),
        };
        return saveWorkspacePreferences(next, prefScope, true);
      });
    },
    [prefScope]
  );

  useEffect(() => {
    let active = true;
    setInvMetricsState('loading');
    setWipMetricsState('loading');

    const fetchInventoryMetrics = async (): Promise<InventoryDashboardMetrics> => {
      const response = await fetch('/api/inventory/dashboard-metrics');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!payload?.success || !payload?.data || typeof payload.data !== 'object') {
        throw new Error(payload?.error || 'Invalid inventory dashboard metrics payload');
      }
      return payload.data as InventoryDashboardMetrics;
    };

    const fetchWipDashboard = async () => {
      const response = await fetch('/api/wip/dashboard');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!payload?.success || !payload?.data || typeof payload.data !== 'object') {
        throw new Error(payload?.error || 'Invalid WIP dashboard metrics payload');
      }
      const data = payload.data;
      return {
        activeMosCount: Number(
          data.activeMosCount ?? data.activeMoCount ?? data.activeOrdersCount ?? 0
        ),
        totalWipQty: Number(
          data.totalWipQty ?? data.inProgressQty ?? data.totalInProgressQty ?? 0
        ),
        openOrdersCount: Number(data.openCustomerOrdersCount || 0),
      };
    };

    fetchInventoryMetrics()
      .then(metrics => {
        if (!active) return;
        setLiveInvMetrics(metrics);
        setInvMetricsState('loaded');
      })
      .catch(() => {
        if (!active) return;
        setLiveInvMetrics(null);
        setInvMetricsState('error');
      });

    fetchWipDashboard()
      .then(wipStats => {
        if (!active) return;
        setLiveWipStats(wipStats);
        setWipMetricsState('loaded');
      })
      .catch(() => {
        if (!active) return;
        setLiveWipStats(null);
        setWipMetricsState('error');
      });

    return () => {
      active = false;
    };
  }, [recentTransactions.length]);

  const handleMoSummaryLoaded = useCallback(
    (moSummary: { inProgressCount: number; totalWipQty: number }) => {
      setLiveWipStats(prev => {
        const nextWip = moSummary.totalWipQty || prev?.totalWipQty || 0;
        if (prev && prev.activeMosCount === moSummary.inProgressCount && prev.totalWipQty === nextWip) {
          return prev;
        }
        return {
          activeMosCount: moSummary.inProgressCount,
          totalWipQty: nextWip,
          openOrdersCount: prev?.openOrdersCount || 0,
        };
      });
      setWipMetricsState('loaded');
    },
    []
  );

  const unrestrictedKg = Math.round(
    liveInvMetrics?.totalUnrestrictedKg ?? liveInvMetrics?.totalAvailableKg ?? 0
  );
  const qmBlockedKg = Math.round(
    (liveInvMetrics?.totalQualityInspectionKg ?? 0) +
      (liveInvMetrics?.totalBlockedKg ?? 0) ||
      liveInvMetrics?.totalQualityBlockedKg ||
      0
  );
  const activeMachinesCount = machines.filter(m => m.status === 'ACTIVE').length;
  const verifiedContractsCount =
    typeof liveInvMetrics?.activeContractsCount === 'number'
      ? liveInvMetrics.activeContractsCount
      : null;
  const verifiedPostedDocsCount =
    typeof liveInvMetrics?.postedDocumentsCount === 'number'
      ? liveInvMetrics.postedDocumentsCount
      : null;

  // Complete Tile Catalog (every operational module & high-frequency SAP transaction)
  const tileCatalog = useMemo<SmartTileConfig[]>(() => {
    const invLoading = invMetricsState === 'loading';
    const wipLoading = wipMetricsState === 'loading';

    return [
      {
        id: 'tile-shop-floor',
        category: 'تولید و کارگاه (PP)',
        title: 'کنسول اجرای کارگاه',
        subtitle: 'پایش خط، توقفات و حواله ۲۶۱',
        kpiValue: wipLoading ? '' : toPersianDigits(liveWipStats?.activeMosCount ?? 0),
        kpiUnit: 'دستور فعال',
        kpiTone: 'brand',
        isLoading: wipLoading,
        footerMeta: 'کنترل عملیات و تخصیص BOM',
        icon: Activity,
        onClick: () =>
          onNavigateSubModule('production', {
            productionViewMode: 'ERP_WORKBENCH',
            productionModuleTab: 'SHOP_FLOOR_EXECUTION',
          }),
      },
      {
        id: 'tile-floor-gantt',
        category: 'تولید و کارگاه (PP)',
        title: 'گانت‌چارت کارگاه و گلوگاه‌ها',
        subtitle: 'پایش بصری WIP روی ماشین‌آلات',
        kpiValue: wipLoading ? '' : toPersianDigits(liveWipStats?.totalWipQty ?? 0),
        kpiUnit: 'WIP فعال',
        kpiTone: 'brand',
        isLoading: wipLoading,
        footerMeta: 'برش، پرس، خم، جوش و تشخیص گلوگاه',
        icon: Gauge,
        onClick: () =>
          onNavigateSubModule('production', {
            productionViewMode: 'ERP_WORKBENCH',
            productionModuleTab: 'PRODUCTION_FLOOR_GANTT',
          }),
      },
      {
        id: 'tile-operator-kiosk',
        category: 'تولید و کارگاه (PP)',
        title: 'کیوسک اپراتور، عمر قالب و شیفت',
        subtitle: 'ثبت سریع، توقف، FAI و نت قالب (PM)',
        kpiValue: 'Kiosk',
        kpiUnit: 'FAI & PM',
        kpiTone: 'positive',
        footerMeta: 'شمارشگر خودکار ضرب قالب و کارنامه شیفت',
        icon: ClipboardCheck,
        onClick: () =>
          onNavigateSubModule('production', {
            productionViewMode: 'ERP_WORKBENCH',
            productionModuleTab: 'OPERATOR_KIOSK',
          }),
      },
      {
        id: 'tile-factory-ops-control',
        category: 'تولید و کارگاه (PP)',
        title: 'برون‌سپاری، NCR و جلسه صبحگاهی',
        subtitle: 'پیمانکار، قرنطینه، نوار مازاد و تحویل شیفت',
        kpiValue: 'Ops',
        kpiUnit: 'پیمانکار و QC',
        kpiTone: 'brand',
        footerMeta: 'حواله چاپی، کارت QR قرنطینه و تابلو صبحگاهی',
        icon: ShieldAlert,
        onClick: () =>
          onNavigateSubModule('production', {
            productionViewMode: 'ERP_WORKBENCH',
            productionModuleTab: 'FACTORY_OPS_CONTROL',
          }),
      },
      {
        id: 'tile-coil-traceability-scrap',
        category: 'تولید و کارگاه (PP)',
        title: 'ردیابی کلاف و زیان ضایعات',
        subtitle: 'بهره وزنی ورق از رول تا محصول',
        kpiValue: 'Yield',
        kpiUnit: 'ردیابی وزنی',
        kpiTone: 'critical',
        footerMeta: 'شجره‌نامه کلاف، MO و زیان مالی ضایعات',
        icon: Scale,
        onClick: () =>
          onNavigateSubModule('production', {
            productionViewMode: 'ERP_WORKBENCH',
            productionModuleTab: 'COIL_TRACEABILITY_SCRAP',
          }),
      },
      {
        id: 'tile-coil-cutting',
        category: 'تولید و کارگاه (PP)',
        title: 'برنامه برشکاری ورق رول',
        subtitle: 'فرم FR-023، وزن برش و صدور MO',
        kpiValue: 'FR-023',
        kpiUnit: 'برش رول',
        kpiTone: 'positive',
        footerMeta: 'ابعاد برش قطعه و اتصال به تولید',
        icon: Scissors,
        onClick: () =>
          onNavigateSubModule('production', {
            productionViewMode: 'ERP_WORKBENCH',
            productionModuleTab: 'COIL_CUTTING_PROGRAM',
          }),
      },
      {
        id: 'tile-engineering-readiness',
        category: 'تولید و کارگاه (PP)',
        title: 'آمادگی تولید (مسیر و BOM)',
        subtitle: 'پایش تکمیل مسیر/BOM و شروع MO',
        kpiValue: toPersianDigits(routings.length),
        kpiUnit: 'مسیر فعال',
        kpiTone: 'positive',
        footerMeta: 'شروع مستقیم تولید و برشکاری',
        icon: ClipboardCheck,
        onClick: () =>
          onNavigateSubModule('production', {
            productionViewMode: 'ERP_WORKBENCH',
            productionModuleTab: 'ENGINEERING_READINESS',
          }),
      },
      {
        id: 'tile-mo-list',
        category: 'تولید و کارگاه (PP)',
        title: 'دستورات ساخت (MO)',
        subtitle: 'صدور، رهگیری و OP10',
        kpiValue: wipLoading ? '' : toPersianDigits(liveWipStats?.activeMosCount ?? 0),
        kpiUnit: 'فعال',
        kpiTone: (liveWipStats?.activeMosCount ?? 0) > 0 ? 'brand' : 'default',
        isLoading: wipLoading,
        footerMeta: 'میز کار تولید (PP)',
        icon: ClipboardList,
        onClick: () =>
          onNavigateSubModule('production', {
            productionViewMode: 'ERP_WORKBENCH',
            productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
          }),
      },
      {
        id: 'tile-wip-flow',
        category: 'تولید و کارگاه (PP)',
        title: 'جریان ساخت (WIP)',
        subtitle: 'ایستگاه‌ها و انتقال مرحله‌ای',
        kpiValue: wipLoading ? '' : toPersianDigits(liveWipStats?.totalWipQty ?? 0),
        kpiUnit: 'عدد',
        kpiTone: (liveWipStats?.totalWipQty ?? 0) > 0 ? 'brand' : 'default',
        isLoading: wipLoading,
        footerMeta: 'ردیابی WIP بین ایستگاه‌ها',
        icon: GitCommit,
        onClick: () => onNavigateToTab('wip'),
      },
      {
        id: 'tile-stock-inquiry',
        category: 'انبار و کیفیت (MM/QM)',
        title: 'موجودی انبار (MM/QM)',
        subtitle: 'آزاد، قرنطینه و کاردکس',
        kpiValue: invLoading ? '' : toPersianDigits(unrestrictedKg.toLocaleString('en-US')),
        kpiUnit: 'kg آزاد',
        kpiTone: qmBlockedKg > 0 ? 'critical' : 'positive',
        isLoading: invLoading,
        footerMeta:
          qmBlockedKg > 0
            ? `${toPersianDigits(qmBlockedKg.toLocaleString('en-US'))} kg قرنطینه`
            : 'بدون قرنطینه کیفی',
        icon: Boxes,
        onClick: () => onNavigateToTab('inventory', 'INQUIRY'),
      },
      {
        id: 'tile-goods-receipt',
        category: 'انبار و کیفیت (MM/QM)',
        title: 'ثبت رسید انبار (۱۰۱)',
        subtitle: 'ورود ورق، کالا و امانی ساپکو',
        kpiValue: 'MIGO 101',
        kpiTone: 'positive',
        footerMeta: 'باز کردن مستقیم فرم رسید',
        icon: ArrowDownLeft,
        onClick: () => onNavigateToTab('inventory', 'DASHBOARD', 'RECEIPT'),
      },
      {
        id: 'tile-goods-issue',
        category: 'انبار و کیفیت (MM/QM)',
        title: 'حواله مصرف به خط (۲۶۱)',
        subtitle: 'خروج مواد اولیه به ایستگاه تولید',
        kpiValue: 'MIGO 261',
        kpiTone: 'brand',
        footerMeta: 'باز کردن مستقیم فرم حواله',
        icon: ArrowUpRight,
        onClick: () => onNavigateToTab('inventory', 'DASHBOARD', 'ISSUE'),
      },
      {
        id: 'tile-coils',
        category: 'انبار و کیفیت (MM/QM)',
        title: 'رول ورق و سرکلاف',
        subtitle: 'ذوب، کویل‌پک و شجره‌نامه برش',
        kpiValue: toPersianDigits(coils.length),
        kpiUnit: 'کلاف',
        kpiTone: 'brand',
        footerMeta: invLoading
          ? 'رول‌های ورق و مواد امانی'
          : `${toPersianDigits(liveInvMetrics?.activeLotsCount ?? 0)} لات/بچ فعال`,
        icon: Disc,
        onClick: () => onNavigateToTab('inventory', 'COILS'),
      },
      {
        id: 'tile-qm-quarantine',
        category: 'انبار و کیفیت (MM/QM)',
        title: 'کنترل کیفیت و قرنطینه',
        subtitle: 'آزادسازی کیفی و مسدودی (۳۲۱)',
        kpiValue: invLoading ? '' : toPersianDigits(qmBlockedKg.toLocaleString('en-US')),
        kpiUnit: 'kg',
        kpiTone: qmBlockedKg > 0 ? 'negative' : 'positive',
        isLoading: invLoading,
        footerMeta: 'تعیین تکلیف قرنطینه QM',
        icon: ShieldCheck,
        onClick: () => onNavigateToTab('inventory', 'QUALITY_QM'),
      },
      {
        id: 'tile-rop-alerts',
        category: 'انبار و کیفیت (MM/QM)',
        title: 'هشدار نقطه سفارش',
        subtitle: 'پایش حداقل موجودی آزاد',
        kpiValue: toPersianDigits(reorderAlertsCount),
        kpiUnit: 'هشدار',
        kpiTone: criticalAlertsCount > 0 ? 'negative' : reorderAlertsCount > 0 ? 'critical' : 'positive',
        footerMeta:
          criticalAlertsCount > 0
            ? `${toPersianDigits(criticalAlertsCount)} مورد بحرانی`
            : 'وضعیت موجودی ایمن',
        icon: criticalAlertsCount > 0 ? ShieldAlert : BellRing,
        onClick: () => onNavigateToTab('inventory', 'ALERTS'),
      },
      {
        id: 'tile-mrp',
        category: 'برنامه‌ریزی و تأمین',
        title: 'نیازسنجی مواد (MRP)',
        subtitle: 'انفجار BOM و کسری ورق',
        kpiValue: 'اجرای MRP',
        kpiTone: 'brand',
        footerMeta: 'محاسبه نیاز خالص و سفارش',
        icon: CalendarDays,
        onClick: () => onNavigateSubModule('planning', { planningSubTab: 'mrp' }),
      },
      {
        id: 'tile-mps-schedule',
        category: 'برنامه‌ریزی و تأمین',
        title: 'برنامه تولید (MPS)',
        subtitle: 'زمان‌بندی روزانه و شیفتی',
        kpiValue: 'MPS',
        kpiTone: 'brand',
        footerMeta: 'تخصیص برنامه روزانه خط',
        icon: CalendarDays,
        onClick: () => onNavigateSubModule('planning', { planningSubTab: 'daily_schedule' }),
      },
      {
        id: 'tile-capacity',
        category: 'برنامه‌ریزی و تأمین',
        title: 'تقویم ظرفیت ماشین‌آلات',
        subtitle: 'بارگذاری پرس‌ها و گلوگاه‌ها',
        kpiValue: `${toPersianDigits(activeMachinesCount)}`,
        kpiUnit: 'ماشین',
        kpiTone: 'default',
        footerMeta: 'بررسی تداخل و ظرفیت',
        icon: Layers,
        onClick: () => onNavigateSubModule('planning', { planningSubTab: 'capacity_planning' }),
      },
      {
        id: 'tile-migo-docs',
        category: 'اسناد و گزارش‌ها',
        title: 'کاردکس و اسناد (MIGO)',
        subtitle: 'رسید ۱۰۱، حواله ۲۶۱ و ابطال',
        kpiValue: invLoading ? '' : toPersianDigits(verifiedPostedDocsCount ?? 0),
        kpiUnit: 'سند',
        kpiTone: (verifiedPostedDocsCount ?? 0) > 0 ? 'brand' : 'default',
        isLoading: invLoading,
        footerMeta: 'دفتر روزنامه اسناد انبار',
        icon: ScrollText,
        onClick: () => onNavigateToTab('inventory', 'MOVEMENT'),
      },
      {
        id: 'tile-machines',
        category: 'اطلاعات پایه و مهندسی',
        title: 'ماشین‌آلات و قالب‌ها',
        subtitle: 'پرس‌ها، قالب‌ها و نت (PM)',
        kpiValue: `${toPersianDigits(activeMachinesCount)}/${toPersianDigits(machines.length)}`,
        kpiUnit: 'آماده',
        kpiTone: 'positive',
        footerMeta: `${toPersianDigits(dies.length)} قالب ثبت‌شده`,
        icon: Cpu,
        onClick: () => onNavigateToTab('machines'),
      },
      {
        id: 'tile-bom-master',
        category: 'اطلاعات پایه و مهندسی',
        title: 'درخت محصول (BOM)',
        subtitle: 'کاتالوگ اقلام و تبدیل واحد',
        kpiValue: toPersianDigits(parts.length),
        kpiUnit: 'قلم',
        kpiTone: 'brand',
        footerMeta: `${toPersianDigits(routings.length)} مسیر تولید فعال`,
        icon: ListTree,
        onClick: () => onNavigateSubModule('master_data', { masterSubSection: 'BOM' }),
      },
      {
        id: 'tile-routings',
        category: 'اطلاعات پایه و مهندسی',
        title: 'مسیرهای ساخت (Routing)',
        subtitle: 'مراحل عملیات و ایستگاه‌ها',
        kpiValue: toPersianDigits(routings.length),
        kpiUnit: 'مسیر',
        kpiTone: 'default',
        footerMeta: 'تعریف ترتیب عملیات خط',
        icon: GitBranch,
        onClick: () => onNavigateSubModule('master_data', { masterSubSection: 'ROUTINGS' }),
      },
      {
        id: 'tile-contracts',
        category: 'برنامه‌ریزی و تأمین',
        title: 'قراردادها و فروش (SD)',
        subtitle: 'سفارش مشتری و سهمیه ساپکو',
        kpiValue: invLoading ? '' : toPersianDigits(verifiedContractsCount ?? 0),
        kpiUnit: 'قرارداد',
        kpiTone: (verifiedContractsCount ?? 0) > 0 ? 'brand' : 'default',
        isLoading: invLoading,
        footerMeta: 'تحویل ۶۰۱ و تعهدات',
        icon: FileSignature,
        onClick: () => onNavigateToTab('contracts'),
      },
      {
        id: 'tile-doc-flow',
        category: 'اسناد و گزارش‌ها',
        title: 'زنجیره اسناد (Doc Flow)',
        subtitle: 'ردیابی سرتاسری سفارش تا تحویل',
        kpiValue: invLoading ? '' : toPersianDigits(verifiedPostedDocsCount ?? 0),
        kpiUnit: 'سند',
        kpiTone: (verifiedPostedDocsCount ?? 0) > 0 ? 'positive' : 'default',
        isLoading: invLoading,
        footerMeta: 'گراف ارتباطی اسناد SAP',
        icon: Layers,
        onClick: () => setViewMode('DOCUMENT_FLOW'),
      },
      {
        id: 'tile-oee-reports',
        category: 'اسناد و گزارش‌ها',
        title: 'گزارش‌های تحلیلی و OEE',
        subtitle: 'برنامه در برابر واقعی و ضایعات',
        kpiValue: 'OEE',
        kpiTone: 'default',
        footerMeta: 'تحلیل بهره‌وری و انحراف',
        icon: FileSpreadsheet,
        onClick: () => onNavigateToTab('reports'),
      },
      {
        id: 'tile-data-integrity',
        category: 'سیستم و ممیزی',
        title: 'سلامت و یکپارچگی داده',
        subtitle: 'پایش همگام‌سازی و کنترل DB',
        kpiValue: 'Audit',
        kpiTone: 'default',
        footerMeta: 'ممیزی داده‌های کارخانه',
        icon: Database,
        onClick: () => onNavigateToTab('settings'),
      },
    ];
  }, [
    invMetricsState,
    wipMetricsState,
    liveWipStats,
    liveInvMetrics,
    unrestrictedKg,
    qmBlockedKg,
    coils.length,
    reorderAlertsCount,
    criticalAlertsCount,
    activeMachinesCount,
    machines.length,
    dies.length,
    parts.length,
    routings.length,
    verifiedContractsCount,
    verifiedPostedDocsCount,
    onNavigateToTab,
    onNavigateSubModule,
  ]);

  const tileById = useMemo(
    () => new Map<string, SmartTileConfig>(tileCatalog.map(t => [t.id, t])),
    [tileCatalog]
  );

  // --- Launchpad Customization Handlers ---
  const addSection = () => {
    const title = newSectionTitle.trim() || 'مسیر کارکرد سفارشی من';
    const newSec: LaunchpadSectionConfig = {
      id: `sec-${Date.now()}`,
      title,
      tileIds: [],
    };
    updateLaunchpadPrefs(prev => ({
      ...prev,
      sections: [newSec, ...prev.sections],
    }));
    setNewSectionTitle('');
    setAddingToSectionId(newSec.id);
  };

  const renameSection = (sectionId: string, nextTitle: string) => {
    updateLaunchpadPrefs(prev => ({
      ...prev,
      sections: prev.sections.map(s => (s.id === sectionId ? { ...s, title: nextTitle } : s)),
    }));
  };

  const deleteSection = (sectionId: string) => {
    updateLaunchpadPrefs(prev => {
      const remaining = prev.sections.filter(s => s.id !== sectionId);
      return {
        ...prev,
        sections: remaining.length > 0 ? remaining : prev.sections,
      };
    });
  };

  const moveSection = (sectionId: string, delta: -1 | 1) => {
    updateLaunchpadPrefs(prev => {
      const idx = prev.sections.findIndex(s => s.id === sectionId);
      return {
        ...prev,
        sections: reorderList(prev.sections, idx, idx + delta),
      };
    });
  };

  const addTileToSection = (sectionId: string, tileId: string) => {
    updateLaunchpadPrefs(prev => ({
      ...prev,
      sections: prev.sections.map(s =>
        s.id === sectionId && !s.tileIds.includes(tileId)
          ? { ...s, tileIds: [...s.tileIds, tileId] }
          : s
      ),
    }));
  };

  const removeTileFromSection = (sectionId: string, tileId: string) => {
    updateLaunchpadPrefs(prev => ({
      ...prev,
      sections: prev.sections.map(s =>
        s.id === sectionId ? { ...s, tileIds: s.tileIds.filter(id => id !== tileId) } : s
      ),
    }));
  };

  const moveTileInSection = (sectionId: string, tileId: string, delta: -1 | 1) => {
    updateLaunchpadPrefs(prev => ({
      ...prev,
      sections: prev.sections.map(s => {
        if (s.id !== sectionId) return s;
        const idx = s.tileIds.indexOf(tileId);
        return { ...s, tileIds: reorderList(s.tileIds, idx, idx + delta) };
      }),
    }));
  };

  const dropTileOnTarget = (targetSectionId: string, targetTileId?: string) => {
    if (!dragTile) return;
    const { sectionId: sourceSectionId, tileId: sourceTileId } = dragTile;
    if (sourceSectionId === targetSectionId && sourceTileId === targetTileId) {
      setDragTile(null);
      return;
    }

    updateLaunchpadPrefs(prev => {
      if (sourceSectionId === targetSectionId) {
        return {
          ...prev,
          sections: prev.sections.map(s => {
            if (s.id !== targetSectionId) return s;
            const fromIdx = s.tileIds.indexOf(sourceTileId);
            const toIdx = targetTileId ? s.tileIds.indexOf(targetTileId) : s.tileIds.length - 1;
            return { ...s, tileIds: reorderList(s.tileIds, fromIdx, toIdx) };
          }),
        };
      }

      // Cross-section move
      return {
        ...prev,
        sections: prev.sections.map(s => {
          if (s.id === sourceSectionId) {
            return { ...s, tileIds: s.tileIds.filter(id => id !== sourceTileId) };
          }
          if (s.id === targetSectionId) {
            const without = s.tileIds.filter(id => id !== sourceTileId);
            const insertAt = targetTileId ? without.indexOf(targetTileId) : without.length;
            const nextIds = [...without];
            nextIds.splice(insertAt >= 0 ? insertAt : nextIds.length, 0, sourceTileId);
            return { ...s, tileIds: nextIds };
          }
          return s;
        }),
      };
    });
    setDragTile(null);
  };

  const handleResetLaunchpad = () => {
    const next = resetWorkspacePreferences('launchpad', prefScope);
    setWorkspacePrefs(next);
    setAddingToSectionId(null);
  };

  const renderTileCard = (section: LaunchpadSectionConfig, tile: SmartTileConfig, idx: number) => {
    const Icon = tile.icon;
    const kpiColor =
      tile.kpiTone === 'positive'
        ? 'text-[var(--fiori-positive)]'
        : tile.kpiTone === 'critical'
        ? 'text-[var(--fiori-critical)]'
        : tile.kpiTone === 'negative'
        ? 'text-[var(--fiori-negative)]'
        : tile.kpiTone === 'brand'
        ? 'text-[var(--fiori-brand)]'
        : 'text-[var(--fiori-text-primary)]';

    const isNumericKpi = /^[\d۰-۹,./٫٬+\-\s]+$/.test(tile.kpiValue.trim());

    return (
      <div
        key={`${section.id}:${tile.id}`}
        draggable={customizing}
        onDragStart={() => setDragTile({ sectionId: section.id, tileId: tile.id })}
        onDragOver={e => {
          if (customizing && dragTile) e.preventDefault();
        }}
        onDrop={e => {
          e.preventDefault();
          if (customizing && dragTile) {
            dropTileOnTarget(section.id, tile.id);
          }
        }}
        onDragEnd={() => setDragTile(null)}
        className={`relative rounded-[var(--fiori-radius-lg)] flex flex-col justify-between min-h-[88px] ${
          customizing
            ? 'border border-dashed border-[var(--fiori-brand)]/60 bg-[var(--fiori-bg-surface)] transition-colors'
            : 'fiori-tile'
        }`}
      >
        {customizing && (
          <div className="flex items-center justify-between px-2 py-1 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/70">
            <span className="inline-flex items-center gap-0.5 text-[10px] text-[var(--fiori-text-muted)] cursor-grab">
              <GripVertical className="w-3 h-3" />
              <span>بکشید</span>
            </span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                disabled={idx === 0}
                onClick={() => moveTileInSection(section.id, tile.id, -1)}
                title="جابه‌جایی به راست"
                className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] disabled:opacity-30 cursor-pointer"
              >
                <ArrowRight className="w-3 h-3" />
              </button>
              <button
                type="button"
                disabled={idx === section.tileIds.length - 1}
                onClick={() => moveTileInSection(section.id, tile.id, 1)}
                title="جابه‌جایی به چپ"
                className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] disabled:opacity-30 cursor-pointer"
              >
                <ArrowLeft className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => removeTileFromSection(section.id, tile.id)}
                title="حذف این کاشی از گروه"
                className="p-0.5 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-negative)] cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => {
            if (!customizing) tile.onClick();
          }}
          className={`flex-1 w-full p-2.5 text-right flex flex-col justify-between group focus-visible:outline-2 focus-visible:outline-[var(--fiori-brand)] ${
            customizing ? 'cursor-grab' : 'cursor-pointer'
          }`}
        >
          <div className="flex items-start justify-between gap-1.5">
            <div className="min-w-0">
              <div className="text-xs font-bold text-[var(--fiori-text-primary)] group-hover:text-[var(--fiori-brand)] transition-colors truncate">
                {tile.title}
              </div>
              <div className="text-[10px] text-[var(--fiori-text-secondary)] mt-0.5 truncate">
                {tile.subtitle}
              </div>
            </div>
            <Icon className="w-3.5 h-3.5 text-[var(--fiori-brand)] shrink-0 mt-0.5 opacity-85 transition-transform duration-150 group-hover:opacity-100 group-hover:scale-110" />
          </div>

          <div className="my-1.5 flex items-baseline gap-1 tabular-nums min-h-[20px]">
            {tile.isLoading ? (
              <span className="inline-block h-4 w-14 rounded bg-[var(--fiori-bg-subtle)] animate-pulse" />
            ) : (
              <>
                <span
                  className={
                    isNumericKpi
                      ? `text-base font-bold font-mono leading-none ${kpiColor}`
                      : `text-xs font-bold leading-snug ${kpiColor}`
                  }
                >
                  {tile.kpiValue}
                </span>
                {tile.kpiUnit && (
                  <span className="text-[10px] text-[var(--fiori-text-secondary)] truncate">
                    {tile.kpiUnit}
                  </span>
                )}
              </>
            )}
          </div>

          <div className="pt-1 border-t border-[var(--fiori-border-subtle)] flex items-center justify-between gap-1 text-[10px] text-[var(--fiori-text-secondary)]">
            <span className="truncate" title={tile.footerMeta}>
              {tile.footerMeta}
            </span>
            {!customizing && (
              <ArrowUpLeft className="w-3 h-3 text-[var(--fiori-brand)] opacity-55 transition-all duration-150 group-hover:opacity-100 group-hover:-translate-x-0.5 group-hover:-translate-y-0.5 shrink-0" />
            )}
          </div>
        </button>
      </div>
    );
  };

  const sections = workspacePrefs.launchpad.sections || [];

  return (
    <div className="space-y-3">
      {/* SAP Fiori Launchpad Compact Top Strip */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] shadow-[var(--fiori-shadow-card)] px-3 py-1.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-1 overflow-x-auto">
          <button
            type="button"
            onClick={() => setViewMode('LAUNCHPAD')}
            className={`sap-icon-tab whitespace-nowrap shrink-0 ${
              viewMode === 'LAUNCHPAD' ? 'sap-icon-tab-active' : ''
            }`}
          >
            لانچ‌پد برنامه‌های SAP Fiori
          </button>
          <button
            type="button"
            onClick={() => setViewMode('DOCUMENT_FLOW')}
            className={`sap-icon-tab whitespace-nowrap shrink-0 ${
              viewMode === 'DOCUMENT_FLOW' ? 'sap-icon-tab-active' : ''
            }`}
          >
            ردیابی جریان اسناد (Document Flow)
          </button>
          <button
            type="button"
            onClick={() => setViewMode('OPERATIONS_ANALYTICS')}
            className={`sap-icon-tab whitespace-nowrap shrink-0 ${
              viewMode === 'OPERATIONS_ANALYTICS' ? 'sap-icon-tab-active' : ''
            }`}
          >
            نمای تحلیلی خط تولید و شاهراه عملیات
          </button>
        </div>

        {/* Fast Operational Shortcuts + Launchpad Personalize Toggle */}
        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
          {viewMode === 'LAUNCHPAD' && (
            <button
              type="button"
              onClick={() => {
                setCustomizing(prev => !prev);
                setAddingToSectionId(null);
              }}
              className={`px-2.5 py-1 text-xs inline-flex items-center gap-1 rounded-[var(--fiori-radius-sm)] border font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                customizing
                  ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                  : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:border-[var(--fiori-brand)] hover:text-[var(--fiori-brand)]'
              }`}
            >
              {customizing ? <Check className="w-3.5 h-3.5" /> : <SlidersHorizontal className="w-3.5 h-3.5" />}
              <span>{customizing ? 'ذخیره چیدمان' : 'شخصی‌سازی لانچ‌پد'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() =>
              onNavigateSubModule('production', {
                productionViewMode: 'ERP_WORKBENCH',
                productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
              })
            }
            className="sap-btn-emphasized px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Hammer className="w-3.5 h-3.5" />
            <span>دستورات ساخت (MO)</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigateToTab('inventory', 'DASHBOARD', 'RECEIPT')}
            className="sap-btn-standard px-2.5 py-1 text-xs cursor-pointer whitespace-nowrap shrink-0"
          >
            ثبت رسید ۱۰۱
          </button>
          <button
            type="button"
            onClick={() => onNavigateToTab('inventory', 'DASHBOARD', 'ISSUE')}
            className="sap-btn-standard px-2.5 py-1 text-xs cursor-pointer whitespace-nowrap shrink-0"
          >
            صدور حواله ۲۶۱
          </button>
        </div>
      </div>

      {viewMode === 'LAUNCHPAD' && (
        <div className="space-y-3.5">
          {/* Launchpad Personalization Control Strip */}
          {customizing && (
            <div className="bg-[var(--fiori-brand-bg)]/60 border border-[var(--fiori-brand-border)] rounded-[var(--fiori-radius-md)] p-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={newSectionTitle}
                  onChange={e => setNewSectionTitle(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') addSection();
                  }}
                  placeholder="نام گروه کاری جدید (مثلاً: مسیر کارکرد روزانه من)..."
                  className="fiori-input w-64 px-2.5 py-1 text-xs bg-[var(--fiori-bg-surface)]"
                />
                <button
                  type="button"
                  onClick={addSection}
                  className="sap-btn-emphasized px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>ایجاد گروه جدید</span>
                </button>
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--fiori-text-primary)] mr-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={workspacePrefs.launchpad.showMoWipWidget}
                    onChange={e =>
                      updateLaunchpadPrefs(prev => ({
                        ...prev,
                        showMoWipWidget: e.target.checked,
                      }))
                    }
                    className="rounded border-[var(--fiori-border-input)]"
                  />
                  <span>نمایش نوار خلاصه دستورات ساخت (MO/WIP)</span>
                </label>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] text-[var(--fiori-text-secondary)] hidden xl:inline">
                  کاشی‌ها را با Drag & Drop یا فلش جابه‌جا، حذف یا از کاتالوگ اضافه کنید.
                </span>
                <button
                  type="button"
                  onClick={handleResetLaunchpad}
                  className="sap-btn-standard px-2.5 py-1 text-xs inline-flex items-center gap-1 text-[var(--fiori-negative)] cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>بازگشت به پیش‌فرض</span>
                </button>
              </div>
            </div>
          )}

          {/* 1. Primary Focal Anchor: Consolidated MO & WIP Shop-Floor Status Widget */}
          {workspacePrefs.launchpad.showMoWipWidget && (
            <FioriErrorBoundary
              scope="widget"
              moduleName="ویجت وضعیت دستورات ساخت و جریان تولید"
              resetKey={`launchpad-mo-wip-${viewMode}`}
            >
              <DashboardMoWipWidget
                machines={machines}
                halls={halls}
                onOrdersLoaded={handleMoSummaryLoaded}
              />
            </FioriErrorBoundary>
          )}

          {/* 2. Live Recharts Press & Welding Machine OEE & Efficiency Analytics */}
          <FioriErrorBoundary
            scope="widget"
            moduleName="نمودار تحلیلی راندمان و OEE ماشین‌آلات پرس و جوشکاری"
            resetKey={`launchpad-oee-recharts-${viewMode}`}
          >
            <MachineOeeRechartsWidget machines={machines} compact />
          </FioriErrorBoundary>

          {/* 2. Customizable Launchpad Sections */}
          {sections.map((section, secIdx) => {
            const resolvedTiles = section.tileIds
              .map(id => tileById.get(id))
              .filter(Boolean) as SmartTileConfig[];
            const isAddingHere = customizing && addingToSectionId === section.id;
            const availableToAdd = tileCatalog.filter(t => {
              if (section.tileIds.includes(t.id)) return false;
              const q = tileCatalogSearch.trim().toLowerCase();
              if (!q) return true;
              return (
                t.title.toLowerCase().includes(q) ||
                t.subtitle.toLowerCase().includes(q) ||
                t.category.toLowerCase().includes(q)
              );
            });

            return (
              <section
                key={section.id}
                onDragOver={e => {
                  if (customizing && dragTile) e.preventDefault();
                }}
                onDrop={e => {
                  e.preventDefault();
                  if (customizing && dragTile && resolvedTiles.length === 0) {
                    dropTileOnTarget(section.id);
                  }
                }}
                className="space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
                  {customizing ? (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <input
                        type="text"
                        value={section.title}
                        onChange={e => renameSection(section.id, e.target.value)}
                        aria-label="نام گروه لانچ‌پد"
                        className="fiori-input px-2 py-0.5 text-xs font-bold w-64 bg-[var(--fiori-bg-surface)]"
                      />
                      <button
                        type="button"
                        disabled={secIdx === 0}
                        onClick={() => moveSection(section.id, -1)}
                        title="انتقال گروه به بالا"
                        className="sap-btn-standard px-1.5 py-1 text-[10px] disabled:opacity-30 cursor-pointer"
                      >
                        بالا
                      </button>
                      <button
                        type="button"
                        disabled={secIdx === sections.length - 1}
                        onClick={() => moveSection(section.id, 1)}
                        title="انتقال گروه به پایین"
                        className="sap-btn-standard px-1.5 py-1 text-[10px] disabled:opacity-30 cursor-pointer"
                      >
                        پایین
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAddingToSectionId(isAddingHere ? null : section.id);
                          setTileCatalogSearch('');
                        }}
                        className="sap-btn-emphasized px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        <span>افزودن کاشی</span>
                      </button>
                      {sections.length > 1 && (
                        <button
                          type="button"
                          onClick={() => deleteSection(section.id)}
                          title="حذف این گروه"
                          className="sap-btn-standard px-1.5 py-1 text-[10px] text-[var(--fiori-negative)] cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ) : (
                    <h2 className="text-xs font-bold text-[var(--fiori-text-primary)] tracking-tight">
                      {section.title}
                    </h2>
                  )}
                  <span className="text-[10px] text-[var(--fiori-text-muted)] tabular-nums">
                    {toPersianDigits(resolvedTiles.length)} برنامه
                  </span>
                </div>

                {/* Inline Tile Picker for this Section */}
                {isAddingHere && (
                  <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-brand-border)] rounded-[var(--fiori-radius-md)] p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={tileCatalogSearch}
                        onChange={e => setTileCatalogSearch(e.target.value)}
                        placeholder="جستجوی ماژول یا تراکنش برای افزودن به این گروه..."
                        className="fiori-input flex-1 max-w-sm px-2.5 py-1 text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => setAddingToSectionId(null)}
                        className="text-xs text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
                      >
                        بستن
                      </button>
                    </div>
                    {availableToAdd.length === 0 ? (
                      <div className="text-xs text-[var(--fiori-text-muted)] py-2">
                        همه کاشی‌های مطابق در این گروه وجود دارند.
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-1.5 max-h-44 overflow-y-auto">
                        {availableToAdd.map(t => {
                          const TIcon = t.icon;
                          return (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() => addTileToSection(section.id, t.id)}
                              className="fiori-kpi-hover group flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] hover:border-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)]/40 text-right text-[11px] cursor-pointer"
                            >
                              <span className="flex items-center gap-1.5 min-w-0">
                                <TIcon className="w-3.5 h-3.5 text-[var(--fiori-brand)] shrink-0 transition-transform duration-150 group-hover:scale-110" />
                                <span className="truncate font-medium text-[var(--fiori-text-primary)]">
                                  {t.title}
                                </span>
                              </span>
                              <Plus className="w-3 h-3 text-[var(--fiori-brand)] shrink-0 transition-transform duration-150 group-hover:scale-110" />
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {resolvedTiles.length === 0 ? (
                  <div className="border border-dashed border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-4 text-center text-xs text-[var(--fiori-text-muted)]">
                    این گروه هنوز کاشی ندارد. روی «افزودن کاشی» بزنید یا کاشی‌ای را از گروه دیگر به اینجا بکشید.
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2">
                    {resolvedTiles.map((tile, idx) => renderTileCard(section, tile, idx))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {viewMode === 'DOCUMENT_FLOW' && (
        <div className="sap-card p-4 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 pb-3 border-b border-[var(--fiori-border-subtle)]">
            <div className="flex-1">
              <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)]">
                کاوشگر جریان اسناد یکپارچه (SAP End-to-End Document Flow)
              </h3>
              <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                شماره سفارش مشتری، دستور ساخت (MO)، شماره سند انبار یا خالی بگذارید تا کل زنجیره اسناد نمایش داده شود.
              </p>
            </div>
            <input
              type="text"
              value={flowQuery}
              onChange={e => setFlowQuery(e.target.value)}
              placeholder="فیلتر بر اساس شماره سند، دستور ساخت یا سفارش..."
              className="fiori-input w-full sm:w-72 px-3 py-1.5 text-xs"
            />
          </div>
          <FioriErrorBoundary
            scope="widget"
            moduleName="کاوشگر جریان اسناد (Document Flow)"
            resetKey={`docflow-${flowQuery}`}
          >
            <FioriDocumentFlowPanel
              docNumber={flowQuery}
              onSelectDoc={() => onNavigateToTab('inventory', 'MOVEMENT')}
            />
          </FioriErrorBoundary>
        </div>
      )}

      {viewMode === 'OPERATIONS_ANALYTICS' && (
        <FioriErrorBoundary
          scope="widget"
          moduleName="نمای تحلیلی خط تولید و شاهراه عملیات"
          resetKey={`ops-analytics-${initialOrderId || ''}`}
        >
          <DashboardView
            currentUser={currentUser}
            summary={summary}
            recentTransactions={recentTransactions}
            machines={machines}
            parts={parts}
            routings={routings}
            dies={dies}
            halls={halls}
            coils={coils}
            onNavigateToTab={onNavigateToTab}
            onNavigateSubModule={onNavigateSubModule}
            onOpenNewVoucher={onOpenNewVoucher}
            onSubmitVoucher={onSubmitVoucher}
            initialOrderId={initialOrderId}
            initialDrawerTab={initialDrawerTab}
            onOrderDrawerChange={onOrderDrawerChange}
          />
        </FioriErrorBoundary>
      )}
    </div>
  );
};
