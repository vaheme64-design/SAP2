import React, { useState, useMemo, useEffect } from 'react';
import {
  LayoutDashboard,
  Layers,
  Boxes,
  Hammer,
  GitCommit,
  CalendarDays,
  Cpu,
  ScrollText,
  FileSpreadsheet,
  Settings,
  Search,
  FileSignature,
  Upload,
  PanelRightClose,
  PanelRightOpen,
  Filter,
  BellRing,
  FileText,
  ChevronDown,
  ChevronLeft,
  X,
  Truck,
  Palette,
  Sparkles,
  Wrench,
  Printer,
  Gauge,
  TrendingUp,
  UserCheck,
  Activity,
  CheckCircle2,
  Clock,
  Building,
  BookOpen,
  Disc,
  AlertTriangle,
  ListTree,
  FolderTree,
  GitBranch,
  Settings2,
  Warehouse,
  Car,
  Scissors,
} from 'lucide-react';
import { UserRoleProfile } from '../types/inventory';
import {
  ErpLayoutTemplate,
  ErpColorTheme,
  COLOR_THEMES,
} from '../types/theme';
import { InventorySubTab } from './inventory/InventoryModuleView';
import { MasterSubSection } from './MasterDataHubView';

const DYNAMIC_ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  LayoutDashboard,
  ScrollText,
  Boxes,
  FileSignature,
  CalendarDays,
  Hammer,
  Wrench,
  FileSpreadsheet,
  Cpu,
  Layers,
  GitCommit,
  Printer,
  Sparkles,
  Truck,
  Disc,
  BellRing,
  Search,
  Database: ScrollText,
  Sliders: Settings,
  CheckCircle2,
  AlertTriangle,
  FileText,
};
import { ProductionWorkbenchSubTab } from './production/ErpProductionWorkbenchView';
import { PlanningSubTabKey } from './planning/ProductionPlanningModuleView';
import { toPersianDigits } from '../utils/formatters';
import { usePersistedOpen, usePersistedExpandMap } from '../hooks/usePersistedCollapse';

export type TabKey =
  | 'dashboard'
  | 'master_data'
  | 'contracts'
  | 'inventory'
  | 'production'
  | 'wip'
  | 'planning'
  | 'machines'
  | 'sapco'
  | 'reports'
  | 'settings';

export type MachineSubTabKey =
  | 'machines'
  | 'diagnostics'
  | 'maintenance'
  | 'oee'
  | 'utilization'
  | 'dies'
  | 'halls'
  | 'operators';

export interface SubModuleNavParams {
  inventorySubTab?: InventorySubTab;
  productionViewMode?: 'ERP_WORKBENCH' | 'VOUCHERS';
  productionModuleTab?: ProductionWorkbenchSubTab;
  planningSubTab?: PlanningSubTabKey;
  machineSubTab?: MachineSubTabKey;
  masterSubSection?: MasterSubSection;
}

export interface SubModuleLink {
  id: string;
  tab: TabKey;
  inventorySubTab?: InventorySubTab;
  navParams?: SubModuleNavParams;
  label: string;
  keywords: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  badgeHighlight?: boolean;
}

interface SidebarProps {
  activeTab: TabKey;
  activeInventorySubTab?: InventorySubTab;
  activeProductionViewMode?: 'ERP_WORKBENCH' | 'VOUCHERS';
  activeProductionModuleTab?: ProductionWorkbenchSubTab;
  activePlanningSubTab?: PlanningSubTabKey;
  activeMachineSubTab?: MachineSubTabKey;
  activeMasterSubSection?: MasterSubSection;
  layoutTemplate: ErpLayoutTemplate;
  colorTheme: ErpColorTheme;
  onTabChange: (tab: TabKey, navParams?: SubModuleNavParams | InventorySubTab) => void;
  onOpenTemplateModal?: () => void;
  onOpenAiAssistant?: () => void;
  currentRole: UserRoleProfile['role'];
  partsCount: number;
  txCount: number;
  plansCount: number;
  coilsCount: number;
  reorderAlertsCount?: number;
}

interface NavGroup {
  id: string;
  groupTitle: string;
  collapsible?: boolean;
  defaultOpen?: boolean;
  items: {
    id: string;
    tab: TabKey;
    inventorySubTab?: InventorySubTab;
    defaultNavParams?: SubModuleNavParams;
    label: string;
    flatLabel: string;
    keywords: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: string;
    badgeHighlight?: boolean;
    roles: Array<UserRoleProfile['role']>;
    subModules?: SubModuleLink[];
  }[];
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  activeInventorySubTab,
  activeProductionViewMode,
  activeProductionModuleTab,
  activePlanningSubTab,
  activeMachineSubTab,
  activeMasterSubSection,
  layoutTemplate,
  colorTheme,
  onTabChange,
  onOpenTemplateModal,
  onOpenAiAssistant,
  currentRole,
  partsCount,
  txCount,
  plansCount,
  coilsCount,
  reorderAlertsCount = 0,
}) => {
  const [collapsed, setCollapsed] = usePersistedOpen('sidebar_collapsed', false);
  const [showAllForRole, setShowAllForRole] = useState(false);
  const [moduleSearch, setModuleSearch] = useState('');
  const [dbMenus, setDbMenus] = useState<any[]>([]);

  useEffect(() => {
    let isMounted = true;
    fetch('/api/menus/tree')
      .then(res => res.json())
      .then(json => {
        if (isMounted && json.success && Array.isArray(json.data) && json.data.length > 0) {
          setDbMenus(json.data);
        }
      })
      .catch(err => {
        console.warn('[Sidebar] Dynamic menu fetch failed, using fallback:', err?.message);
      });
    return () => {
      isMounted = false;
    };
  }, []);
  const { map: expandedGroups, toggle: toggleGroup } = usePersistedExpandMap('sidebar_nav_groups', {
    daily_ops: true,
  });

  const themeMeta = COLOR_THEMES[colorTheme];
  const isDarkSidebar = false;
  const isFlatListMode = true;

  // 1. Inventory Sub-Modules (انبار و موجودی - بدون تکرار)
  const inventorySubModules: SubModuleLink[] = useMemo(
    () => [
      {
        id: 'sub-inv-inquiry',
        tab: 'inventory',
        inventorySubTab: 'INQUIRY',
        navParams: { inventorySubTab: 'INQUIRY' },
        label: 'موجودی و کاردکس کالا',
        keywords: 'استعلام موجودی فیلتر ضخامت جنس ورق کویل پک کاردکس کالا',
        icon: Search,
      },
      {
        id: 'sub-inv-coils',
        tab: 'inventory',
        inventorySubTab: 'COILS',
        navParams: { inventorySubTab: 'COILS' },
        label: 'رول‌های ورق و کویل‌پک',
        keywords: 'رول ورق کویل پک کلاف برش برگشت از خط تسهیم',
        icon: Layers,
        badge: coilsCount > 0 ? toPersianDigits(coilsCount) : undefined,
      },
      {
        id: 'sub-inv-cutting-report',
        tab: 'inventory',
        inventorySubTab: 'CUTTING_REPORT',
        navParams: { inventorySubTab: 'CUTTING_REPORT' },
        label: 'گزارش برشکاری و مصرف رول (FR-023)',
        keywords: 'گزارش برش برشکاری ورق رول حواله ۲۶۱ مانده رول fr-023',
        icon: Scissors,
      },
      {
        id: 'sub-inv-dashboard',
        tab: 'inventory',
        inventorySubTab: 'DASHBOARD',
        navParams: { inventorySubTab: 'DASHBOARD' },
        label: 'ثبت رسید و حواله انبار',
        keywords: 'پیشخوان انبار رسید حواله برگشت انتقال',
        icon: Boxes,
      },
      {
        id: 'sub-inv-contracts',
        tab: 'inventory',
        inventorySubTab: 'CONTRACTS',
        navParams: { inventorySubTab: 'CONTRACTS' },
        label: 'قراردادها و سهمیه ساپکو',
        keywords: 'قرارداد ساپکو مشتری امانی سهمیه تخصیص شناسه',
        icon: FileSignature,
      },
      {
        id: 'sub-inv-sapco-heat',
        tab: 'sapco',
        label: 'رسید کلاف و شماره ذوب (Heat)',
        keywords: 'رسید کلاف ساپکو شماره ذوب heat number بچ تولید ردیابی',
        icon: Disc,
      },
      {
        id: 'sub-inv-alerts',
        tab: 'inventory',
        inventorySubTab: 'ALERTS',
        navParams: { inventorySubTab: 'ALERTS' },
        label: 'هشدار کسری موجودی',
        keywords: 'هشدار کسری نقطه سفارش حداقل موجودی اطمینان شارژ',
        icon: BellRing,
        badge: reorderAlertsCount > 0 ? toPersianDigits(reorderAlertsCount) : undefined,
        badgeHighlight: reorderAlertsCount > 0,
      },
    ],
    [coilsCount, reorderAlertsCount]
  );

  // 2. Production Sub-Modules (اجرای خط تولید و ایستگاه‌ها - بدون تکرار)
  const productionSubModules: SubModuleLink[] = useMemo(
    () => [
      {
        id: 'sub-prod-shop-floor',
        tab: 'production',
        navParams: {
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: 'SHOP_FLOOR_EXECUTION',
        },
        label: 'کنسول اجرای کارگاه و توقفات',
        keywords: 'اجرای کارگاه shop floor اپراتور شروع توقف resume تکمیل توقفات ماشین مصرف کلاف سرپرست kpi',
        icon: Hammer,
      },
      {
        id: 'sub-prod-floor-gantt',
        tab: 'production',
        navParams: {
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: 'PRODUCTION_FLOOR_GANTT',
        },
        label: 'گانت‌چارت کارگاه و گلوگاه‌ها (WIP)',
        keywords: 'گانت چارت gantt کارگاه تولید گلوگاه برش خم جوش ماشین آلات wip',
        icon: Gauge,
      },
      {
        id: 'sub-prod-mo-list',
        tab: 'production',
        navParams: {
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
        },
        label: 'مدیریت دستورات ساخت (MO)',
        keywords: 'لیست دستورات ساخت mo فیلتر وضعیت حذف دستور ساخت پیشرفت تولید سرکلاف راهنمای op10',
        icon: Layers,
      },
      {
        id: 'sub-prod-scheduler',
        tab: 'production',
        navParams: {
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: 'MULTI_PART_SCHEDULER',
        },
        label: 'برنامه و مراحل تولید (OP)',
        keywords: 'زمان بندی ماتریس 20 قطعه پرسکاری شیفت صبح عصر شب انتقال مانده',
        icon: CalendarDays,
      },
      {
        id: 'sub-prod-dispatch',
        tab: 'production',
        navParams: {
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: 'DAILY_DISPATCH_SHEET',
        },
        label: 'برگه کار روزانه شیفت',
        keywords: 'کاربرگ دیسپچ پرینت چاپ برگه شیفت اپراتور تحویل کارگاهی',
        icon: Printer,
      },
      {
        id: 'sub-prod-wip-tracker',
        tab: 'production',
        navParams: {
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: 'LIVE_WIP_OP_TRACKER',
        },
        label: 'موجودی پای خط (WIP)',
        keywords: 'رهگیری کار در جریان wip op گلوگاه انباشت پالت پای خط رسید خودکار',
        icon: GitCommit,
      },
      {
        id: 'sub-prod-vouchers',
        tab: 'production',
        navParams: {
          productionViewMode: 'VOUCHERS',
        },
        label: 'ثبت قبض تکی کارگاه',
        keywords: 'اسناد کارگاهی ثبت تولید سالم ورود ورق ضایعات قبض حواله کارگاه ایستگاهی',
        icon: Hammer,
      },
    ],
    []
  );

  // 3. Production Planning Sub-Modules (برنامه‌ریزی و نیازسنجی MRP - بدون تکرار)
  const planningSubModules: SubModuleLink[] = useMemo(
    () => [
      {
        id: 'sub-plan-mrp',
        tab: 'planning',
        navParams: { planningSubTab: 'mrp' },
        label: 'انفجار BOM و نیاز ورق',
        keywords: 'انفجار مواد bom mrp نیاز ناخالص خالص کسری قطعات ساخت ساختار درختی',
        icon: Cpu,
      },
      {
        id: 'sub-plan-capacity',
        tab: 'planning',
        navParams: { planningSubTab: 'capacity_planning' },
        label: 'تقویم ظرفیت ماشین‌آلات',
        keywords: 'تقویم ظرفیت ماشین آلات گانت چارت تایم لاین تداخل زمانی پرس capacity planning',
        icon: CalendarDays,
      },
      {
        id: 'sub-plan-orders',
        tab: 'planning',
        navParams: { planningSubTab: 'orders' },
        label: 'سفارشات تحویل مشتری',
        keywords: 'سفارش مشتری ساپکو قرارداد تعهدات تحویل ماهانه',
        icon: Truck,
      },
      {
        id: 'sub-plan-recommendations',
        tab: 'planning',
        navParams: { planningSubTab: 'recommendations' },
        label: 'پیشنهاد برنامه و پرس‌ها',
        keywords: 'پیشنهاد خرید مواد تخصیص پرس ها سفارش کویل ماشین آلات',
        icon: Sparkles,
      },
    ],
    []
  );

  // 4. Equipment & Maintenance Sub-Modules (ماشین‌آلات و تعمیرات PM - بدون تکرار)
  const machineSubModules: SubModuleLink[] = useMemo(
    () => [
      {
        id: 'sub-mach-machines',
        tab: 'machines',
        navParams: { machineSubTab: 'machines' },
        label: 'پرس‌ها و خطوط تولید',
        keywords: 'پرس هیدرولیک ضربه ای تناژ ابعاد میز تناژ ضربه قیچی گیوتین خط برش مشخصات فنی',
        icon: Cpu,
      },
      {
        id: 'sub-mach-maintenance',
        tab: 'machines',
        navParams: { machineSubTab: 'maintenance' },
        label: 'تعمیرات و نگهداری (PM)',
        keywords: 'تعمیرات نگهداری نت tpm pm کارتابل خرابی قطعات یدکی پیشگیرانه کانبان mtbf mttr بازرسی چک لیست',
        icon: Wrench,
      },
      {
        id: 'sub-mach-dies',
        tab: 'machines',
        navParams: { machineSubTab: 'dies' },
        label: 'قالب‌ها و سنبه/ماتریس',
        keywords: 'قالب سنبه ماتریس کشش برش خم کالیبره عمر ضربه سقف ضربات',
        icon: Layers,
      },
    ],
    []
  );

  // 5. Master Data Sub-Modules (اطلاعات پایه و ساختار محصول مهندسی)
  const masterDataSubModules: SubModuleLink[] = useMemo(
    () => [
      {
        id: 'sub-mst-parts',
        tab: 'master_data',
        navParams: { masterSubSection: 'PARTS' },
        label: 'کاتالوگ قطعات و اقلام',
        keywords: 'قطعه کالا محصول پارت نامبر کد فنی قطعات نیمه ساخته',
        icon: Boxes,
      },
      {
        id: 'sub-mst-bom',
        tab: 'master_data',
        navParams: { masterSubSection: 'BOM' },
        label: 'ساختار محصول و BOM پیشرفته',
        keywords: 'درخت محصول چندسطحی bom انفجار مواد ضریب مصرف قطعات فرعی',
        icon: ListTree,
      },
      {
        id: 'sub-mst-tree',
        tab: 'master_data',
        navParams: { masterSubSection: 'PRODUCT_STRUCTURE' },
        label: 'نمودار درختی کالا',
        keywords: 'گراف درختی ساختار محصول سلسله مراتب اجزا',
        icon: FolderTree,
      },
      {
        id: 'sub-mst-routings',
        tab: 'master_data',
        navParams: { masterSubSection: 'ROUTINGS' },
        label: 'مسیرهای ساخت و روتینگ',
        keywords: 'مسیر ساخت توالی عملیات فرآیند تولید کارت روتینگ',
        icon: GitBranch,
      },
      {
        id: 'sub-mst-operations',
        tab: 'master_data',
        navParams: { masterSubSection: 'OPERATIONS' },
        label: 'عملیات‌های استاندارد تولید',
        keywords: 'عملیات استاندارد ایستگاه زمان چرخه زمان ستاپ smed',
        icon: Settings2,
      },
      {
        id: 'sub-mst-machines',
        tab: 'master_data',
        navParams: { masterSubSection: 'MACHINES' },
        label: 'پرس‌ها و ماشین‌آلات',
        keywords: 'پرس هیدرولیک ضربه ای تناژ میز پرس گیوتین خط برش دستگاه',
        icon: Cpu,
      },
      {
        id: 'sub-mst-dies',
        tab: 'master_data',
        navParams: { masterSubSection: 'DIES' },
        label: 'قالب‌ها و سنبه/ماتریس',
        keywords: 'قالب کشش برش خم سنبه ماتریس سازگاری با پرس',
        icon: Wrench,
      },
      {
        id: 'sub-mst-halls',
        tab: 'master_data',
        navParams: { masterSubSection: 'FACTORY_HALLS' },
        label: 'سالن‌های استقرار و خطوط',
        keywords: 'سالن تولید سالن پرس جوشکاری خط رنگ کاتافورز انبار مرکزی',
        icon: Building,
      },
      {
        id: 'sub-mst-warehouses',
        tab: 'master_data',
        navParams: { masterSubSection: 'WAREHOUSES' },
        label: 'انبارها و موقعیت‌ها',
        keywords: 'انبار مواد قطعات ضایعات قفسه انبارداری',
        icon: Warehouse,
      },
      {
        id: 'sub-mst-carmodels',
        tab: 'master_data',
        navParams: { masterSubSection: 'CAR_MODELS' },
        label: 'مدل‌های خودرو ساپکو',
        keywords: 'مدل خودرو ایران خودرو سایپا پژو ۲۰۶ تارا دنا شاهین کوییک',
        icon: Car,
      },
    ],
    []
  );

  const isSubItemActive = (sub: SubModuleLink) => {
    if (activeTab !== sub.tab) return false;
    if (sub.tab === 'master_data') {
      const target = sub.navParams?.masterSubSection || 'PARTS';
      return activeMasterSubSection === target;
    }
    if (sub.tab === 'inventory') {
      const target = sub.navParams?.inventorySubTab || sub.inventorySubTab;
      return activeInventorySubTab === target;
    }
    if (sub.tab === 'production') {
      if (sub.navParams?.productionViewMode === 'VOUCHERS') {
        return activeProductionViewMode === 'VOUCHERS';
      }
      return (
        (activeProductionViewMode === 'ERP_WORKBENCH' || !activeProductionViewMode) &&
        activeProductionModuleTab === (sub.navParams?.productionModuleTab || 'MULTI_PART_SCHEDULER')
      );
    }
    if (sub.tab === 'planning') {
      return activePlanningSubTab === (sub.navParams?.planningSubTab || 'mrp');
    }
    if (sub.tab === 'machines') {
      return activeMachineSubTab === (sub.navParams?.machineSubTab || 'machines');
    }
    return false;
  };

  const handleTriggerNavigation = (
    tab: TabKey,
    params?: SubModuleNavParams | InventorySubTab
  ) => {
    onTabChange(tab, params);
  };

  // Minimal 7-Module Navigation (Zero Duplication)
  const flatTenItems: NavGroup['items'] = useMemo(
    () => [
      {
        id: 'flat-dashboard',
        tab: 'dashboard' as TabKey,
        label: 'پیشخوان کارخانه',
        flatLabel: 'پیشخوان کارخانه',
        keywords: 'داشبورد خانه پیشخوان خلاصه وضعیت روزانه',
        icon: LayoutDashboard,
        roles: ['ADMIN', 'WAREHOUSE_KEEPER', 'PRODUCTION_MANAGER', 'LINE_SUPERVISOR', 'QC_INSPECTOR'] as UserRoleProfile['role'][],
      },
      {
        id: 'flat-master',
        tab: 'master_data' as TabKey,
        defaultNavParams: { masterSubSection: 'PARTS' },
        label: 'اطلاعات پایه و BOM',
        flatLabel: 'اطلاعات پایه و BOM',
        keywords: 'اطلاعات پایه کالا قطعه ضخامت جنس ورق مسیر ساخت فرمول bom حداقل موجودی شیفت انبار مشتری ساختار درختی محصول',
        icon: ScrollText,
        count: toPersianDigits(partsCount),
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'] as UserRoleProfile['role'][],
        subModules: masterDataSubModules,
      },
      {
        id: 'flat-inventory',
        tab: 'inventory' as TabKey,
        inventorySubTab: 'INQUIRY' as InventorySubTab,
        defaultNavParams: { inventorySubTab: 'INQUIRY' as InventorySubTab },
        label: 'انبار و رول ورق',
        flatLabel: 'انبار و رول ورق',
        keywords: 'انبار موجودی ورق رول کویل پک قرارداد کاردکس اکسل کسری نقطه سفارش استعلام موجودی کالا ساپکو',
        icon: Boxes,
        count: coilsCount > 0 ? `${toPersianDigits(coilsCount)} رول` : undefined,
        roles: ['ADMIN', 'WAREHOUSE_KEEPER', 'PRODUCTION_MANAGER', 'LINE_SUPERVISOR', 'QC_INSPECTOR'] as UserRoleProfile['role'][],
        subModules: inventorySubModules,
      },
      {
        id: 'flat-contracts',
        tab: 'contracts' as TabKey,
        label: 'قراردادها و سفارشات (Sales & Contracts)',
        flatLabel: 'قراردادها و سفارشات (Sales & Contracts)',
        keywords: 'قراردادها و سفارشات sales contracts فروش مشتری ساپکو تعهدات تحویل سهمیه زنجیره mrp صدور mo',
        icon: FileSignature,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'] as UserRoleProfile['role'][],
      },
      {
        id: 'flat-planning',
        tab: 'planning' as TabKey,
        defaultNavParams: {
          planningSubTab: 'mrp',
        },
        label: 'برنامه‌ریزی و MRP',
        flatLabel: 'برنامه‌ریزی و MRP',
        keywords: 'برنامه ریزی تولید نیازسنجی مواد سفارشات مشتری ساپکو تخصیص ماشین آلات mrp انفجار مواد',
        icon: CalendarDays,
        count: plansCount > 0 ? toPersianDigits(plansCount) : undefined,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'] as UserRoleProfile['role'][],
        subModules: planningSubModules,
      },
      {
        id: 'flat-production',
        tab: 'production' as TabKey,
        defaultNavParams: {
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
        },
        label: 'خط تولید و دستورات ساخت (MO/OP)',
        flatLabel: 'خط تولید و دستورات ساخت (MO/OP)',
        keywords: 'تولید دستورات ساخت mo سرکلاف فرآیند جامع سفارش تا برنامه روزانه مانده کار ثبت تکی اسناد کارگاهی پرسکاری wip دیسپچ',
        icon: Hammer,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'LINE_SUPERVISOR', 'QC_INSPECTOR'] as UserRoleProfile['role'][],
        subModules: productionSubModules,
      },
      {
        id: 'flat-wip',
        tab: 'wip' as TabKey,
        label: 'رهگیری جریان ساخت (WIP)',
        flatLabel: 'رهگیری جریان ساخت (WIP)',
        keywords: 'جریان ساخت wip کارتابل دستورات کار mo حذف دستور ساخت درخت تولید ثبت خروجی op10',
        icon: GitCommit,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'LINE_SUPERVISOR', 'QC_INSPECTOR'] as UserRoleProfile['role'][],
      },
      {
        id: 'flat-machines',
        tab: 'machines' as TabKey,
        defaultNavParams: {
          machineSubTab: 'machines',
        },
        label: 'ماشین‌آلات و نت (PM)',
        flatLabel: 'ماشین‌آلات و نت (PM)',
        keywords: 'تجهیزات ماشین آلات تعمیرات نگهداری نت tpm pm cm خرابی توقف دستگاه پرس قالب سنبه ماتریس',
        icon: Wrench,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'LINE_SUPERVISOR'] as UserRoleProfile['role'][],
        subModules: machineSubModules,
      },
      {
        id: 'flat-reports',
        tab: 'reports' as TabKey,
        label: 'گزارش‌ها و شاخص OEE',
        flatLabel: 'گزارش‌ها و شاخص OEE',
        keywords: 'گزارش مدیریتی بهای تمام شده راندمان oee ضایعات تحلیل انحراف برنامه توقفات نت',
        icon: FileSpreadsheet,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER', 'QC_INSPECTOR'] as UserRoleProfile['role'][],
      },
    ],
    [
      partsCount,
      coilsCount,
      plansCount,
      inventorySubModules,
      productionSubModules,
      planningSubModules,
      machineSubModules,
      masterDataSubModules,
    ]
  );

  // Dynamic Menu Mapping from Database (Prisma Menu Table)
  const displayNavItems: NavGroup['items'] = useMemo(() => {
    if (dbMenus.length === 0) {
      return flatTenItems;
    }

    return flatTenItems.map(staticItem => {
      const dbMatch = dbMenus.find((m: any) => {
        if (staticItem.tab === 'dashboard' && m.path === '/dashboard') return true;
        if (staticItem.tab === 'master_data' && m.path === '/master-data') return true;
        if (staticItem.tab === 'production' && m.path === '/production') return true;
        if (staticItem.tab === 'inventory' && m.path === '/inventory') return true;
        return m.path?.includes(staticItem.tab);
      });

      if (!dbMatch) return staticItem;

      const IconComponent =
        dbMatch.icon && DYNAMIC_ICON_MAP[dbMatch.icon]
          ? DYNAMIC_ICON_MAP[dbMatch.icon]
          : staticItem.icon;

      // Always prioritize fully functional and configured subModules for production, planning, inventory and machines
      let dynamicSubs = staticItem.subModules;
      if (!dynamicSubs && dbMatch.children && Array.isArray(dbMatch.children) && dbMatch.children.length > 0) {
        dynamicSubs = dbMatch.children.map((child: any) => {
          const ChildIcon =
            child.icon && DYNAMIC_ICON_MAP[child.icon]
              ? DYNAMIC_ICON_MAP[child.icon]
              : Layers;
          return {
            id: child.id,
            tab: staticItem.tab,
            label: child.title,
            keywords: `${child.title} ${child.path || ''}`,
            icon: ChildIcon,
            navParams: {
              productionViewMode: child.path?.includes('logs') ? 'VOUCHERS' : 'ERP_WORKBENCH',
              productionModuleTab: child.path?.includes('wip') ? 'LIVE_WIP_OP_TRACKER' : 'MULTI_PART_SCHEDULER',
            },
          };
        });
      }

      return {
        ...staticItem,
        label: dbMatch.title || staticItem.label,
        flatLabel: dbMatch.title || staticItem.flatLabel,
        icon: IconComponent,
        subModules: dynamicSubs,
      };
    });
  }, [dbMenus, flatTenItems]);

  const navGroups: NavGroup[] = useMemo(
    () => [
      {
        id: 'daily_ops',
        groupTitle: 'عملیات روزانه',
        collapsible: true,
        defaultOpen: true,
        items: displayNavItems.filter(item => ['production', 'wip', 'inventory'].includes(item.tab)),
      },
      {
        id: 'planning_supply',
        groupTitle: 'برنامه‌ریزی و تأمین',
        collapsible: true,
        items: displayNavItems.filter(item => ['planning', 'contracts', 'sapco'].includes(item.tab)),
      },
      {
        id: 'master_admin',
        groupTitle: 'اطلاعات پایه و مدیریت',
        collapsible: true,
        items: displayNavItems.filter(item => ['master_data', 'machines', 'reports', 'settings'].includes(item.tab)),
      },
      {
        id: 'overview',
        groupTitle: 'نمای کلی',
        collapsible: true,
        items: displayNavItems.filter(item => item.tab === 'dashboard'),
      },
    ],
    [displayNavItems]
  );

  const isRoleFiltered = currentRole !== 'ADMIN' && !showAllForRole;
  const searchNormalized = moduleSearch.trim().toLowerCase();

  return (
    <aside className={`${
      collapsed ? 'w-full md:w-16' : 'w-full md:w-60'
    } bg-white text-[#333333] border-b md:border-b-0 md:border-l border-[#d9d9d9] p-2.5 shrink-0 flex flex-col justify-between transition-all select-none`}>
      <div className="space-y-2.5">
        <div className="flex items-center justify-between px-1.5 pt-0.5">
          {!collapsed && (
            <span className="text-[11px] font-medium text-[#666666]">
              ناوبری ماژول‌ها (SAP HANA)
            </span>
          )}
          <button
            type="button"
            onClick={() => setCollapsed(!collapsed)}
            title={collapsed ? 'باز کردن منوی کناری' : 'جمع کردن منوی کناری'}
            className="p-1.5 text-[#666666] hover:text-[#007cc0] hover:bg-[#e5f3fa] rounded transition-colors cursor-pointer"
          >
            {collapsed ? <PanelRightOpen className="w-4 h-4" /> : <PanelRightClose className="w-4 h-4" />}
          </button>
        </div>

        {/* Instant Module & Sub-Module Search Input */}
        {!collapsed && (
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute right-2.5 top-2 pointer-events-none text-[#666666]" />
            <input
              type="text"
              value={moduleSearch}
              onChange={e => setModuleSearch(e.target.value)}
              placeholder="فیلتر ماژول یا تراکنش..."
              className="w-full rounded pr-8 pl-6 py-1.5 text-xs focus:outline-none transition-colors bg-[#f7f7f7] border border-[#d9d9d9] focus:bg-white focus:border-[#007cc0] text-[#333333] placeholder:text-[#767676]"
            />
            {moduleSearch && (
              <button
                type="button"
                onClick={() => setModuleSearch('')}
                className="absolute left-2 top-2 text-[#666666] hover:text-[#333333] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {/* SAP Joule-style Quick Assistant Button */}
        {onOpenAiAssistant && (
          <button
            type="button"
            onClick={onOpenAiAssistant}
            title="دستیار هوشمند کارخانه (Ctrl + Space)"
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs font-medium bg-[#f7f7f7] hover:bg-[#e5f3fa] text-[#007cc0] border border-[#d9d9d9] transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 text-[#007cc0] shrink-0" />
              {!collapsed && <span>دستیار هوشمند (Copilot)</span>}
            </span>
            {!collapsed && (
              <span className="px-1.5 py-0.2 rounded bg-white text-[9px] font-mono text-[#666666] border border-[#d9d9d9]">
                Ctrl+Space
              </span>
            )}
          </button>
        )}

        {/* =================================================================
            SAP FIORI SIDE NAVIGATION (tnt:SideNavigation)
           ================================================================= */}
        {isFlatListMode && !searchNormalized ? (
          <nav className="space-y-0.5 pt-1">
            {displayNavItems.map(item => {
              const isMainActive = activeTab === item.tab;
              const Icon = item.icon;
              const showSubModules =
                !collapsed &&
                item.subModules &&
                item.subModules.length > 0 &&
                activeTab === item.tab;

              return (
                <div key={item.id} className="space-y-0.5">
                  <button
                    type="button"
                    onClick={() => handleTriggerNavigation(item.tab, item.defaultNavParams || item.inventorySubTab)}
                    title={collapsed ? item.label : undefined}
                    className={`w-full flex items-center ${
                      collapsed ? 'justify-center px-2' : 'justify-between px-2.5'
                    } py-2 rounded text-xs transition-colors cursor-pointer text-right ${
                      isMainActive
                        ? 'bg-[#e5f3fa] text-[#007cc0] font-semibold border-r-[3px] border-[#007cc0]'
                        : 'text-[#333333] hover:bg-[#f5f5f5] font-normal border-r-[3px] border-transparent'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isMainActive ? 'text-[#007cc0]' : 'text-[#666666]'
                        }`}
                      />
                      {!collapsed && <span className="truncate">{item.label}</span>}
                    </div>
                    {!collapsed && item.tab === 'inventory' && reorderAlertsCount > 0 && (
                      <span className="px-1.5 py-0.2 rounded text-[10px] font-medium tabular-nums bg-[#fff4e5] text-[#b45309] border border-[#f5cba7]">
                        {toPersianDigits(reorderAlertsCount)}
                      </span>
                    )}
                  </button>

                  {/* Sub-Modules under Active Tab */}
                  {showSubModules && (
                    <div className="mr-3 pr-2 border-r border-[#d9d9d9] space-y-0.5 py-0.5">
                      {item.subModules?.map(sub => {
                        const isSubActive = isSubItemActive(sub);
                        const SubIcon = sub.icon;
                        return (
                          <button
                            key={sub.id}
                            type="button"
                            onClick={() => handleTriggerNavigation(sub.tab, sub.navParams || sub.inventorySubTab)}
                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-[11px] transition-colors cursor-pointer text-right ${
                              isSubActive
                                ? 'bg-[#e5f3fa] text-[#007cc0] font-semibold border-r-2 border-[#007cc0]'
                                : 'text-[#666666] hover:text-[#333333] hover:bg-[#f5f5f5] font-normal'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <SubIcon className={`w-3.5 h-3.5 shrink-0 ${isSubActive ? 'text-[#007cc0]' : 'text-[#767676]'}`} />
                              <span className="truncate">{sub.label}</span>
                            </div>
                            {sub.badge && (
                              <span
                                className={`px-1.5 py-0.2 rounded text-[10px] font-medium tabular-nums ${
                                  sub.badgeHighlight
                                    ? 'bg-[#fff4e5] text-[#b45309]'
                                    : 'bg-[#f0f0f0] text-[#666666]'
                                }`}
                              >
                                {sub.badge}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
        ) : (
          /* =================================================================
              GROUPED NAVIGATION OR SEARCH RESULTS
             ================================================================= */
          <div className="space-y-3">
            {navGroups.map(group => {
              const roleItems = isRoleFiltered
                ? group.items.filter(item => item.roles.includes(currentRole))
                : group.items;

              const filteredItems = roleItems
                .map(item => {
                  if (!searchNormalized) return { ...item, matchedSubs: item.subModules || [] };

                  const itemMatches =
                    item.label.toLowerCase().includes(searchNormalized) ||
                    item.keywords.toLowerCase().includes(searchNormalized);

                  const matchedSubs = (item.subModules || []).filter(
                    sub =>
                      sub.label.toLowerCase().includes(searchNormalized) ||
                      sub.keywords.toLowerCase().includes(searchNormalized)
                  );

                  if (itemMatches || matchedSubs.length > 0) {
                    return {
                      ...item,
                      matchedSubs: matchedSubs.length > 0 ? matchedSubs : item.subModules || [],
                    };
                  }
                  return null;
                })
                .filter(Boolean) as Array<
                (typeof group.items)[number] & { matchedSubs: SubModuleLink[] }
              >;

              if (filteredItems.length === 0) return null;

              const isGroupHasActiveTab = filteredItems.some(item => item.tab === activeTab);
              const isGroupExpanded =
                !group.collapsible ||
                Boolean(searchNormalized) ||
                isGroupHasActiveTab ||
                expandedGroups[group.id];

              return (
                <div key={group.id} className="space-y-1">
                  {!collapsed && (
                    <button
                      type="button"
                      onClick={() => group.collapsible && toggleGroup(group.id)}
                      className={`w-full flex items-center justify-between px-2 py-1 text-[11px] font-bold ${
                        isDarkSidebar
                          ? 'text-slate-400 hover:text-white'
                          : group.collapsible
                          ? 'text-[#666666] hover:text-[#333333] cursor-pointer rounded hover:bg-[#f5f5f5]'
                          : 'text-[#666666] cursor-default'
                      }`}
                    >
                      <span>{group.groupTitle}</span>
                      {group.collapsible && (
                        <span>
                          {isGroupExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronLeft className="w-3.5 h-3.5" />
                          )}
                        </span>
                      )}
                    </button>
                  )}

                  {isGroupExpanded && (
                    <nav className="space-y-1">
                      {filteredItems.map(item => {
                        const isMainActive = activeTab === item.tab;
                        const Icon = item.icon;
                        const showSubModules =
                          !collapsed &&
                          item.matchedSubs &&
                          item.matchedSubs.length > 0 &&
                          (activeTab === item.tab || Boolean(searchNormalized));

                        return (
                          <div key={item.id} className="space-y-1">
                            <button
                              type="button"
                              onClick={() => handleTriggerNavigation(item.tab, item.defaultNavParams || item.inventorySubTab)}
                              title={collapsed ? item.label : undefined}
                              style={
                                isMainActive
                                  ? { backgroundColor: themeMeta.primaryHex || '#007cc0' }
                                  : undefined
                              }
                              className={`w-full flex items-center ${
                                collapsed ? 'justify-center px-2' : 'justify-between px-3'
                              } py-1.5 rounded text-xs transition-colors cursor-pointer text-right ${
                                isMainActive
                                  ? 'text-white font-semibold'
                                  : isDarkSidebar
                                  ? 'text-slate-300 hover:text-white hover:bg-white/10'
                                  : 'text-[#333333] hover:text-[#007cc0] hover:bg-[#e5f3fa]/60'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <Icon
                                  className={`w-4 h-4 shrink-0 transition-colors ${
                                    isMainActive
                                      ? 'text-white'
                                      : isDarkSidebar
                                      ? 'text-slate-400'
                                      : 'text-[#666666]'
                                  }`}
                                />
                                {!collapsed && <span className="truncate">{item.label}</span>}
                              </div>
                              {!collapsed && item.count && (
                                <span
                                  className={`text-[11px] shrink-0 tabular-nums ${
                                    isMainActive ? 'text-white/85' : 'text-[#666666]'
                                  }`}
                                >
                                  {item.count}
                                </span>
                              )}
                            </button>

                            {showSubModules && (
                              <div
                                className={`mr-3.5 pr-2.5 border-r space-y-0.5 py-0.5 ${
                                  isDarkSidebar ? 'border-slate-700' : 'border-[#d9d9d9]'
                                }`}
                              >
                                {item.matchedSubs.map(sub => {
                                  const isSubActive = isSubItemActive(sub);
                                  const SubIcon = sub.icon;

                                  return (
                                    <button
                                      key={sub.id}
                                      type="button"
                                      onClick={() => handleTriggerNavigation(sub.tab, sub.navParams || sub.inventorySubTab)}
                                      className={`w-full flex items-center justify-between px-2.5 py-1 rounded text-[11px] transition-colors cursor-pointer text-right ${
                                        isSubActive
                                          ? isDarkSidebar
                                            ? 'bg-white/15 text-white font-bold'
                                            : 'bg-[#e5f3fa] text-[#007cc0] font-semibold border-r-2 border-[#007cc0]'
                                          : isDarkSidebar
                                          ? 'text-slate-400 hover:text-white hover:bg-white/5'
                                          : 'text-[#666666] hover:text-[#333333] hover:bg-[#f5f5f5]'
                                      }`}
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <SubIcon className="w-3.5 h-3.5 shrink-0" />
                                        <span className="truncate">{sub.label}</span>
                                      </div>
                                      {sub.badge && (
                                        <span
                                          className={`px-1.5 py-0.2 rounded text-[10px] font-bold tabular-nums ${
                                            sub.badgeHighlight
                                              ? 'bg-amber-100 text-amber-900 border border-amber-200'
                                              : 'bg-[#f5f5f5] text-[#666666] border border-[#e8e8e8]'
                                          }`}
                                        >
                                          {sub.badge}
                                        </span>
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </nav>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Profile Card or Role Filter */}
      <div
        className={`mt-6 pt-3 border-t space-y-2.5 ${
          isDarkSidebar ? 'border-slate-800' : 'border-[#e8e8e8]'
        }`}
      >
        {!collapsed && onOpenTemplateModal && (
          <button
            type="button"
            onClick={onOpenTemplateModal}
            className={`w-full flex items-center justify-between px-3 py-1.5 rounded text-xs font-semibold border transition-all cursor-pointer ${
              isDarkSidebar
                ? 'bg-white/5 hover:bg-white/10 text-[#b3ddf2] border-white/10'
                : 'bg-[#e5f3fa]/70 hover:bg-[#e5f3fa] text-[#007cc0] border-[#b3ddf2]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Palette className="w-3.5 h-3.5" />
              <span>تغییر قالب و رنگ‌بندی (۴ قالب)</span>
            </span>
          </button>
        )}

        {!collapsed && isDarkSidebar ? (
          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-between gap-2 bg-white/5 border border-white/10 rounded p-2.5">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full bg-slate-700 text-white flex items-center justify-center text-xs font-bold">
                  م
                </div>
                <div className="leading-tight">
                  <div className="text-xs font-bold text-white">مدیر سامانه (نمونه)</div>
                  <div className="text-[10px] text-slate-400">مدیر سامانه</div>
                </div>
              </div>
              <span className="px-2.5 py-1 rounded border border-slate-700 text-[11px] text-slate-300 hover:text-white cursor-pointer">
                خروج
              </span>
            </div>
            <div className="text-[10px] text-slate-500 text-center">
              نسخه ۰/۶/۰ — فازهای ۰ تا ۶
            </div>
          </div>
        ) : (
          !collapsed && (
            <>
              {currentRole !== 'ADMIN' && (
                <button
                  type="button"
                  onClick={() => setShowAllForRole(!showAllForRole)}
                  className="w-full flex items-center justify-between px-2.5 py-1.5 rounded bg-[#f5f5f5] hover:bg-[#e5f3fa] text-[11px] text-[#333333] border border-[#d9d9d9] transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    <Filter className="w-3 h-3 text-[#666666]" />
                    <span>
                      {showAllForRole ? 'نمایش منوی تخصصی نقش من' : 'نمایش همه منوهای سیستم'}
                    </span>
                  </span>
                </button>
              )}
              <div className="px-2 text-[11px] text-[#666666] flex items-center justify-between">
                <span className="font-semibold text-[10px]">KPIMS ERP</span>
                <span>تقویم شمسی فعال</span>
              </div>
            </>
          )
        )}
      </div>
    </aside>
  );
};
