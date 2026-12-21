import React from 'react';
import {
  LayoutDashboard,
  Hammer,
  GitCommit,
  Boxes,
  CalendarDays,
  FileSignature,
  Layers,
  ScrollText,
  Wrench,
  FileSpreadsheet,
  Settings,
  Search,
  BellRing,
  FileText,
  Disc,
  Truck,
  Sparkles,
  Cpu,
  Printer,
  ListTree,
  FolderTree,
  GitBranch,
  Settings2,
  Building,
  Warehouse,
  Car,
  ShieldCheck,
  Scale,
  Upload,
  TrendingUp,
  Activity,
  UserCheck,
  Database,
  Clock,
  BarChart3,
  BookOpen,
  Gauge,
  Scissors,
  ClipboardCheck,
} from 'lucide-react';
import { UserRoleProfile } from '../../../types/inventory';
import { TabKey } from '../../Sidebar';
import { RouteNavigateParams, RouteState } from '../../../context/RouterContext';
import { toPersianDigits } from '../../../utils/formatters';

export type ShellNavGroupId =
  | 'dashboard'
  | 'inventory'
  | 'planning'
  | 'shop_floor'
  | 'quality_maintenance'
  | 'reports'
  | 'settings';

export type ShellBadgeMetricKey = 'partsCount' | 'coilsCount' | 'plansCount' | 'reorderAlertsCount';

export interface ShellNavSubItem {
  id: string;
  label: string;
  keywords: string;
  icon: React.ComponentType<{ className?: string }>;
  routeParams: RouteNavigateParams;
  isActive: (route: RouteState) => boolean;
  badgeKey?: ShellBadgeMetricKey;
  badgeTone?: 'neutral' | 'warning';
}

export interface ShellNavItem {
  id: string;
  tab: TabKey;
  label: string;
  shortLabel: string;
  keywords: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: Array<UserRoleProfile['role']>;
  routeParams: RouteNavigateParams;
  badgeKey?: ShellBadgeMetricKey;
  badgeSuffix?: string;
  badgeTone?: 'neutral' | 'warning';
  subItems?: ShellNavSubItem[];
}

export interface ShellNavGroup {
  id: ShellNavGroupId;
  title: string;
  defaultExpanded: boolean;
  items: ShellNavItem[];
}

export interface ShellNavMetrics {
  partsCount?: number;
  coilsCount?: number;
  plansCount?: number;
  reorderAlertsCount?: number;
}

const ALL_ROLES: Array<UserRoleProfile['role']> = [
  'ADMIN',
  'PRODUCTION_MANAGER',
  'WAREHOUSE_KEEPER',
  'LINE_SUPERVISOR',
  'QC_INSPECTOR',
];

export const SHELL_NAV_GROUPS: ShellNavGroup[] = [
  /* 1. پیشخوان */
  {
    id: 'dashboard',
    title: 'پیشخوان',
    defaultExpanded: true,
    items: [
      {
        id: 'nav-dashboard',
        tab: 'dashboard',
        label: 'لانچ‌پد و پیشخوان کارخانه',
        shortLabel: 'لانچ‌پد Fiori',
        keywords: 'داشبورد خانه پیشخوان خلاصه وضعیت روزانه launchpad',
        icon: LayoutDashboard,
        roles: ALL_ROLES,
        routeParams: {
          tab: 'dashboard',
          moId: null,
          timelineMoId: null,
          modal: null,
          docQuery: null,
        },
      },
    ],
  },

  /* 2. انبار و مواد */
  {
    id: 'inventory',
    title: 'انبار و مواد',
    defaultExpanded: true,
    items: [
      {
        id: 'nav-inventory',
        tab: 'inventory',
        label: 'انبار، موجودی و کنترل کالا (MM)',
        shortLabel: 'انبار و کنترل کالا',
        keywords: 'انبار موجودی ورق رول کویل کاردکس اسناد حواله رسید کنترل موجودی abc xyz شمارش بهای تمام شده',
        icon: Boxes,
        roles: ALL_ROLES,
        badgeKey: 'reorderAlertsCount',
        badgeTone: 'warning',
        routeParams: {
          tab: 'inventory',
          inventorySubTab: 'DASHBOARD',
          moId: null,
          docQuery: null,
        },
        subItems: [
          {
            id: 'inv-dashboard',
            label: 'پیشخوان و ثبت رسید و حواله',
            keywords: 'پیشخوان انبار رسید حواله برگشت انتقال',
            icon: Boxes,
            routeParams: { tab: 'inventory', inventorySubTab: 'DASHBOARD', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'DASHBOARD',
          },
          {
            id: 'inv-control-suite',
            label: 'کنترل موجودی پیشرفته (Q,R / ABC / شمارش / بها)',
            keywords: 'سیاست موجودی نقطه سفارش abc xyz لات سایز eoq قرنطینه شمارش دوره ای بهای تمام شده wip',
            icon: Scale,
            routeParams: { tab: 'inventory', inventorySubTab: 'CONTROL_SUITE', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'CONTROL_SUITE',
          },
          {
            id: 'inv-inquiry',
            label: 'موجودی لحظه‌ای و کاردکس کالا',
            keywords: 'استعلام موجودی فیلتر ضخامت جنس ورق کاردکس',
            icon: Search,
            routeParams: { tab: 'inventory', inventorySubTab: 'INQUIRY', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'INQUIRY',
          },
          {
            id: 'inv-movement',
            label: 'اسناد و حواله‌های انبار (MIGO)',
            keywords: 'اسناد گردش انبار کاردکس migo ابطال سند',
            icon: FileText,
            routeParams: { tab: 'inventory', inventorySubTab: 'MOVEMENT', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'MOVEMENT',
          },
          {
            id: 'inv-coils',
            label: 'مدیریت رول‌ها و کویل‌پک',
            keywords: 'رول ورق کویل پک کلاف برش سرکلاف',
            icon: Layers,
            badgeKey: 'coilsCount',
            badgeTone: 'neutral',
            routeParams: { tab: 'inventory', inventorySubTab: 'COILS', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'COILS',
          },
          {
            id: 'inv-cutting-report',
            label: 'گزارش برشکاری و مصرف رول (FR-023)',
            keywords: 'گزارش برش برشکاری رول ورق کویل حواله ۲۶۱ fr-023 مصرف رول مانده وزنی',
            icon: Scissors,
            routeParams: { tab: 'inventory', inventorySubTab: 'CUTTING_REPORT', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'CUTTING_REPORT',
          },
          {
            id: 'inv-alerts',
            label: 'هشدارهای نقطه سفارش (ROP)',
            keywords: 'هشدار کسری نقطه سفارش حداقل موجودی reorder',
            icon: BellRing,
            badgeKey: 'reorderAlertsCount',
            badgeTone: 'warning',
            routeParams: { tab: 'inventory', inventorySubTab: 'ALERTS', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'ALERTS',
          },
          {
            id: 'inv-contracts',
            label: 'انبار امانی قراردادها',
            keywords: 'قرارداد امانی سهمیه انبار',
            icon: FileSignature,
            routeParams: { tab: 'inventory', inventorySubTab: 'CONTRACTS', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'CONTRACTS',
          },
          {
            id: 'inv-stages',
            label: 'موجودی مراحل تولید',
            keywords: 'موجودی مراحل ایستگاه انبار نیمه ساخته',
            icon: GitCommit,
            routeParams: { tab: 'inventory', inventorySubTab: 'STAGES', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'STAGES',
          },
          {
            id: 'inv-reconciliation',
            label: 'انبارگردانی و تطبیق موجودی',
            keywords: 'انبارگردانی شمارش تطبیق مغایرت موجودی',
            icon: Scale,
            routeParams: { tab: 'inventory', inventorySubTab: 'RECONCILIATION', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'RECONCILIATION',
          },
          {
            id: 'inv-custom-reports',
            label: 'گزارش‌ساز سفارشی انبار',
            keywords: 'گزارش سفارشی ستون اکسل',
            icon: FileSpreadsheet,
            routeParams: { tab: 'inventory', inventorySubTab: 'CUSTOM_REPORTS', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'CUSTOM_REPORTS',
          },
          {
            id: 'inv-import-export',
            label: 'ورود و خروج اکسل (CSV)',
            keywords: 'اکسل csv ایمپورت اکسپورت ورود اطلاعات',
            icon: Upload,
            routeParams: { tab: 'inventory', inventorySubTab: 'IMPORT_EXPORT', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'IMPORT_EXPORT',
          },
        ],
      },
      {
        id: 'nav-sapco',
        tab: 'sapco',
        label: 'رول‌ها و مواد امانی ساپکو',
        shortLabel: 'مواد ساپکو',
        keywords: 'مواد امانی ساپکو رول کویل شماره ذوب heat',
        icon: Disc,
        roles: ['ADMIN', 'WAREHOUSE_KEEPER', 'PRODUCTION_MANAGER', 'QC_INSPECTOR'],
        badgeKey: 'coilsCount',
        badgeSuffix: ' رول',
        badgeTone: 'neutral',
        routeParams: {
          tab: 'sapco',
          moId: null,
          docQuery: null,
        },
      },
    ],
  },

  /* 3. برنامه‌ریزی و خرید */
  {
    id: 'planning',
    title: 'برنامه‌ریزی و خرید',
    defaultExpanded: true,
    items: [
      {
        id: 'nav-planning',
        tab: 'planning',
        label: 'برنامه‌ریزی تولید، MRP و خرید',
        shortLabel: 'برنامه‌ریزی و MRP',
        keywords: 'برنامه ریزی تولید نیازسنجی mrp ظرفیت sop پیش بینی تقاضا smed conwip خرید تامین کننده otif',
        icon: CalendarDays,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'],
        badgeKey: 'plansCount',
        badgeTone: 'neutral',
        routeParams: {
          tab: 'planning',
          planningSubTab: 'erp_workbench',
          moId: null,
          docQuery: null,
        },
        subItems: [
          {
            id: 'plan-workbench',
            label: 'میز کار برنامه‌ریزی',
            keywords: 'میز کار برنامه ریزی تولید',
            icon: LayoutDashboard,
            routeParams: { tab: 'planning', planningSubTab: 'erp_workbench' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'erp_workbench',
          },
          {
            id: 'plan-advanced-suite',
            label: 'برنامه‌ریزی پیشرفته (S&OP / پیش‌بینی / SMED / خرید)',
            keywords: 'پیش بینی تقاضا mape bias sop ظرفیت rccp crp زمان بندی محدود تعویض قالب smed conwip pegging خرید تطبیق سه طرفه otif',
            icon: Sparkles,
            routeParams: { tab: 'planning', planningSubTab: 'advanced_suite' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'advanced_suite',
          },
          {
            id: 'plan-procurement',
            label: 'تدارکات و خرید (SAP MM / PO / RFQ)',
            keywords: 'تدارکات خرید سفارش خرید po استعلام قیمت rfq تامین کننده supplier avl تطبیق سه طرفه فاکتور otif',
            icon: ClipboardCheck,
            routeParams: { tab: 'planning', planningSubTab: 'procurement' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'procurement',
          },
          {
            id: 'plan-approvals',
            label: 'کارتابل تایید و قوانین گردش‌کار',
            keywords: 'کارتابل تایید گردش کار approval workflow قانون آستانه ابطال تعدیل ضایعات سفارش خرید',
            icon: ShieldCheck,
            routeParams: { tab: 'planning', planningSubTab: 'approvals' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'approvals',
          },
          {
            id: 'plan-mrp',
            label: 'موتور نیازسنجی مواد (MRP)',
            keywords: 'انفجار مواد bom mrp کسری خرید ورق',
            icon: Cpu,
            routeParams: { tab: 'planning', planningSubTab: 'mrp' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'mrp',
          },
          {
            id: 'plan-recommendations',
            label: 'پیشنهادات برنامه و صدور MO',
            keywords: 'پیشنهاد برنامه خرید مواد صدور دستور ساخت',
            icon: Sparkles,
            routeParams: { tab: 'planning', planningSubTab: 'recommendations' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'recommendations',
          },
          {
            id: 'plan-capacity',
            label: 'تقویم ظرفیت ماشین‌آلات',
            keywords: 'ظرفیت ماشین آلات پرس تداخل زمانی',
            icon: CalendarDays,
            routeParams: { tab: 'planning', planningSubTab: 'capacity_planning' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'capacity_planning',
          },
          {
            id: 'plan-daily',
            label: 'برنامه شیفت و خط روزانه',
            keywords: 'برنامه روزانه شیفت خط پرسکاری',
            icon: Clock,
            routeParams: { tab: 'planning', planningSubTab: 'daily_schedule' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'daily_schedule',
          },
          {
            id: 'plan-orders',
            label: 'سفارشات مشتری و تعهدات',
            keywords: 'سفارش مشتری ساپکو تعهد تحویل',
            icon: Truck,
            routeParams: { tab: 'planning', planningSubTab: 'orders' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'orders',
          },
          {
            id: 'plan-approved',
            label: 'برنامه‌های تاییدشده تولید',
            keywords: 'برنامه تایید شده مصوب تولید',
            icon: ShieldCheck,
            routeParams: { tab: 'planning', planningSubTab: 'approved_plans' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'approved_plans',
          },
          {
            id: 'plan-consumables',
            label: 'پیش‌بینی مصرف‌شدنی‌ها',
            keywords: 'مصرف شدنی ابزار روانکار مواد کمکی',
            icon: Wrench,
            routeParams: { tab: 'planning', planningSubTab: 'consumables' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'consumables',
          },
          {
            id: 'plan-dashboard',
            label: 'داشبورد شاخص‌های برنامه‌ریزی',
            keywords: 'داشبورد برنامه ریزی شاخص',
            icon: BarChart3,
            routeParams: { tab: 'planning', planningSubTab: 'dashboard' },
            isActive: route => route.tab === 'planning' && route.planningSubTab === 'dashboard',
          },
        ],
      },
      {
        id: 'nav-contracts',
        tab: 'contracts',
        label: 'قراردادها و سفارشات مشتری (SD)',
        shortLabel: 'فروش و قراردادها (SD)',
        keywords: 'قرارداد فروش مشتری ساپکو سهمیه تعهد تحویل sd',
        icon: FileSignature,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'],
        routeParams: {
          tab: 'contracts',
          contractsSubTab: 'CONTRACTS_QUOTAS',
          moId: null,
          docQuery: null,
        },
        subItems: [
          {
            id: 'contracts-quotas',
            label: 'قراردادها و سهمیه‌های تامین',
            keywords: 'قرارداد سهمیه ورق امانی ساپکو',
            icon: FileSignature,
            routeParams: { tab: 'contracts', contractsSubTab: 'CONTRACTS_QUOTAS' },
            isActive: route =>
              route.tab === 'contracts' &&
              (!route.contractsSubTab || route.contractsSubTab === 'CONTRACTS_QUOTAS'),
          },
          {
            id: 'contracts-orders',
            label: 'سفارشات تحویل به مشتری',
            keywords: 'سفارش مشتری برنامه تحویل sd',
            icon: Truck,
            routeParams: { tab: 'contracts', contractsSubTab: 'CUSTOMER_ORDERS' },
            isActive: route => route.tab === 'contracts' && route.contractsSubTab === 'CUSTOMER_ORDERS',
          },
        ],
      },
    ],
  },

  /* 4. کف کارخانه و تولید */
  {
    id: 'shop_floor',
    title: 'کف کارخانه و تولید',
    defaultExpanded: true,
    items: [
      {
        id: 'nav-production',
        tab: 'production',
        label: 'خط تولید و دستورات ساخت (PP)',
        shortLabel: 'سفارشات تولید (PP)',
        keywords: 'تولید دستورات ساخت mo سرکلاف پرسکاری کارگاه دیسپچ قبض',
        icon: Hammer,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'LINE_SUPERVISOR', 'QC_INSPECTOR'],
        routeParams: {
          tab: 'production',
          productionViewMode: 'ERP_WORKBENCH',
          productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
          moId: null,
          timelineMoId: null,
          docQuery: null,
        },
        subItems: [
          {
            id: 'prod-shop-floor',
            label: 'کنسول اجرای کارگاه و توقفات',
            keywords: 'اجرای کارگاه shop floor اپراتور شروع توقف تکمیل',
            icon: Hammer,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'SHOP_FLOOR_EXECUTION',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'SHOP_FLOOR_EXECUTION',
          },
          {
            id: 'prod-operator-kiosk',
            label: 'کیوسک اپراتور، عمر قالب (PM) و کارنامه شیفت',
            keywords: 'کیوسک اپراتور تبلت ثبت سریع توقف قطعه اول fai ضرب قالب نت پیشگیرانه pm کارنامه شیفت',
            icon: ClipboardCheck,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'OPERATOR_KIOSK',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'OPERATOR_KIOSK',
          },
          {
            id: 'prod-factory-ops-control',
            label: 'برون‌سپاری، کیفیت (NCR)، نوار مازاد و جلسه صبحگاهی',
            keywords: 'برون سپاری پیمانکار آبکاری رنگ حواله پکینگ لیست عدم انطباق ncr قرنطینه دوباره‌کاری نوار مازاد سرکلاف تکه ورق جلسه صبحگاهی تحویل شیفت',
            icon: Truck,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'FACTORY_OPS_CONTROL',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'FACTORY_OPS_CONTROL',
          },
          {
            id: 'prod-floor-gantt',
            label: 'گانت‌چارت کارگاه و گلوگاه‌ها (WIP)',
            keywords: 'گانت چارت gantt کارگاه تولید گلوگاه bottleneck برش خم جوش ماشین آلات wip',
            icon: Gauge,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'PRODUCTION_FLOOR_GANTT',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'PRODUCTION_FLOOR_GANTT',
          },
          {
            id: 'prod-coil-traceability',
            label: 'ردیابی کلاف و زیان وزنی ضایعات',
            keywords: 'ردیابی کلاف رول ورق ضایعات زیان وزنی بهره ورق traceability scrap yield شجره نامه',
            icon: Scale,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'COIL_TRACEABILITY_SCRAP',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'COIL_TRACEABILITY_SCRAP',
          },
          {
            id: 'prod-orders',
            label: 'مدیریت دستورات ساخت (MO)',
            keywords: 'لیست دستورات ساخت mo فیلتر وضعیت پیشرفت سرکلاف',
            icon: Layers,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'MANUFACTURING_ORDERS_LIST',
          },
          {
            id: 'prod-coil-cutting',
            label: 'برنامه برشکاری ورق رول (FR-023)',
            keywords: 'برش برشکاری ورق رول کویل ابعاد برش وزن برگ fr-023',
            icon: Scissors,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'COIL_CUTTING_PROGRAM',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'COIL_CUTTING_PROGRAM',
          },
          {
            id: 'prod-engineering-readiness',
            label: 'آمادگی تولید (مسیر و BOM)',
            keywords: 'آمادگی تولید مسیر تولید روتینگ bom درخت محصول شروع تولید mo تکمیل قطعات',
            icon: ClipboardCheck,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'ENGINEERING_READINESS',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'ENGINEERING_READINESS',
          },
          {
            id: 'prod-matrix',
            label: 'برنامه و مراحل تولید (OP)',
            keywords: 'زمان بندی ماتریس پرسکاری شیفت صبح عصر شب',
            icon: CalendarDays,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'MULTI_PART_SCHEDULER',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'MULTI_PART_SCHEDULER',
          },
          {
            id: 'prod-dispatch',
            label: 'برگه کار روزانه شیفت',
            keywords: 'کاربرگ دیسپچ پرینت چاپ برگه شیفت اپراتور',
            icon: Printer,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'DAILY_DISPATCH_SHEET',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'DAILY_DISPATCH_SHEET',
          },
          {
            id: 'prod-wip-tracker',
            label: 'موجودی پای خط (WIP)',
            keywords: 'رهگیری کار در جریان wip op گلوگاه پالت پای خط',
            icon: GitCommit,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'LIVE_WIP_OP_TRACKER',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'LIVE_WIP_OP_TRACKER',
          },
          {
            id: 'prod-log-report',
            label: 'گزارش تولید و کارکرد کارگاه',
            keywords: 'گزارش تولید کارکرد روزانه دستگاه پرس اپراتور شیفت ضایعات تاریخچه',
            icon: FileSpreadsheet,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'PRODUCTION_LOG_REPORT',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'PRODUCTION_LOG_REPORT',
          },
          {
            id: 'prod-oee-kpi',
            label: 'شاخص‌های OEE و راندمان خط',
            keywords: 'شاخص oee راندمان کارایی اثربخشی نیروی انسانی ماشین آلات',
            icon: Gauge,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'KPI_OEE_REPORTS',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'KPI_OEE_REPORTS',
          },
          {
            id: 'prod-mrp-projection',
            label: 'کسری ورق و مواد خط (MRP)',
            keywords: 'کسری ورق مواد اولیه پیش بینی مصرف mrp',
            icon: Boxes,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'MATERIAL_REQUIREMENT_PROJECTION',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'MATERIAL_REQUIREMENT_PROJECTION',
          },
          {
            id: 'prod-tree-timeline',
            label: 'نمودار درختی و توقفات',
            keywords: 'نمودار درختی تایم لاین توقفات گانت تولید',
            icon: Activity,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'TREE_TIMELINE_REPORT',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'TREE_TIMELINE_REPORT',
          },
          {
            id: 'prod-pp-workflow',
            label: 'راهنمای گردش کار تولید (PP)',
            keywords: 'راهنمای گردش کار sap pp آموزش فرآیند تولید',
            icon: GitBranch,
            routeParams: {
              tab: 'production',
              productionViewMode: 'ERP_WORKBENCH',
              productionModuleTab: 'SAP_PP_WORKFLOW',
              moId: null,
            },
            isActive: route =>
              route.tab === 'production' &&
              route.productionViewMode === 'ERP_WORKBENCH' &&
              route.productionModuleTab === 'SAP_PP_WORKFLOW',
          },
          {
            id: 'prod-vouchers',
            label: 'ثبت قبض تکی کارگاه (MIGO)',
            keywords: 'اسناد کارگاهی ثبت تولید سالم ضایعات قبض حواله',
            icon: FileText,
            routeParams: {
              tab: 'production',
              productionViewMode: 'VOUCHERS',
              moId: null,
            },
            isActive: route => route.tab === 'production' && route.productionViewMode === 'VOUCHERS',
          },
        ],
      },
      {
        id: 'nav-wip',
        tab: 'wip',
        label: 'جریان قطعات در ساخت (WIP)',
        shortLabel: 'جریان ساخت (WIP)',
        keywords: 'جریان ساخت wip کارتابل گلوگاه رهگیری حواله ایستگاه',
        icon: GitCommit,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'LINE_SUPERVISOR', 'QC_INSPECTOR'],
        routeParams: {
          tab: 'wip',
          wipSubTab: 'UNIFIED_DIRECTORY',
          moId: null,
          docQuery: null,
        },
        subItems: [
          {
            id: 'wip-unified',
            label: 'میز کار یکپارچه کارگاه و WIP',
            keywords: 'میز کار یکپارچه wip کارگاه عملیات',
            icon: LayoutDashboard,
            routeParams: { tab: 'wip', wipSubTab: 'UNIFIED_DIRECTORY', moId: null },
            isActive: route => route.tab === 'wip' && (!route.wipSubTab || route.wipSubTab === 'UNIFIED_DIRECTORY'),
          },
          {
            id: 'wip-orders',
            label: 'کارت دستورات تولید (MO)',
            keywords: 'کارت دستورات کار mo عملیات',
            icon: Layers,
            routeParams: { tab: 'wip', wipSubTab: 'ORDERS', moId: null },
            isActive: route => route.tab === 'wip' && route.wipSubTab === 'ORDERS',
          },
          {
            id: 'wip-bottleneck',
            label: 'تحلیل گلوگاه‌های تولید',
            keywords: 'گلوگاه صف ایستگاه تولید توقف',
            icon: Activity,
            routeParams: { tab: 'wip', wipSubTab: 'BOTTLENECK', moId: null },
            isActive: route => route.tab === 'wip' && route.wipSubTab === 'BOTTLENECK',
          },
          {
            id: 'wip-traceability',
            label: 'رهگیری سری ساخت و کلاف',
            keywords: 'رهگیری سری ساخت کلاف ذوب بچ',
            icon: Search,
            routeParams: { tab: 'wip', wipSubTab: 'TRACEABILITY', moId: null },
            isActive: route => route.tab === 'wip' && route.wipSubTab === 'TRACEABILITY',
          },
          {
            id: 'wip-transfers',
            label: 'حواله‌های بین‌ایستگاهی WIP',
            keywords: 'حواله انتقال بین ایستگاهی پالت',
            icon: Truck,
            routeParams: { tab: 'wip', wipSubTab: 'TRANSFERS', moId: null },
            isActive: route => route.tab === 'wip' && route.wipSubTab === 'TRANSFERS',
          },
        ],
      },
    ],
  },

  /* 5. کیفیت و نت */
  {
    id: 'quality_maintenance',
    title: 'کیفیت و نت',
    defaultExpanded: false,
    items: [
      {
        id: 'nav-machines',
        tab: 'machines',
        label: 'کیفیت (QM)، ماشین‌آلات و نت (PM)',
        shortLabel: 'کیفیت و نت (QM/PM)',
        keywords: 'ماشین آلات تجهیزات تعمیرات نگهداری نت pm قالب اپراتور oee کنترل کیفیت قرنطینه qm بازرسی',
        icon: Wrench,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'LINE_SUPERVISOR', 'QC_INSPECTOR'],
        routeParams: {
          tab: 'machines',
          machineSubTab: 'maintenance',
          moId: null,
          docQuery: null,
        },
        subItems: [
          {
            id: 'qm-quality-direct',
            label: 'کنترل کیفیت و قرنطینه (QM)',
            keywords: 'کنترل کیفیت قرنطینه تایید مصرف ud qm بازرسی ncr',
            icon: ShieldCheck,
            routeParams: { tab: 'inventory', inventorySubTab: 'QUALITY_QM', docQuery: null },
            isActive: route => route.tab === 'inventory' && route.inventorySubTab === 'QUALITY_QM',
          },
          {
            id: 'mch-maintenance',
            label: 'نگهداری و تعمیرات (PM)',
            keywords: 'تعمیرات نگهداری نت tpm pm خرابی پیشگیرانه',
            icon: Wrench,
            routeParams: { tab: 'machines', machineSubTab: 'maintenance' },
            isActive: route => route.tab === 'machines' && route.machineSubTab === 'maintenance',
          },
          {
            id: 'mch-machines',
            label: 'پرس‌ها و خطوط تولید',
            keywords: 'پرس هیدرولیک ضربه ای تناژ دستگاه',
            icon: Cpu,
            routeParams: { tab: 'machines', machineSubTab: 'machines' },
            isActive: route => route.tab === 'machines' && route.machineSubTab === 'machines',
          },
          {
            id: 'mch-dies',
            label: 'قالب‌ها و سنبه/ماتریس',
            keywords: 'قالب سنبه ماتریس عمر ضربه',
            icon: Layers,
            routeParams: { tab: 'machines', machineSubTab: 'dies' },
            isActive: route => route.tab === 'machines' && route.machineSubTab === 'dies',
          },
          {
            id: 'mch-diagnostics',
            label: 'عیب‌یابی قابلیت و تخصیص',
            keywords: 'عیب یابی قابلیت فنی ماشین عملیات مغایرت capability error',
            icon: Activity,
            routeParams: { tab: 'machines', machineSubTab: 'diagnostics' },
            isActive: route => route.tab === 'machines' && route.machineSubTab === 'diagnostics',
          },
          {
            id: 'mch-oee',
            label: 'بهره‌وری تجهیزات (OEE)',
            keywords: 'oee بهره‌وری دسترس‌پذیری کیفیت',
            icon: Activity,
            routeParams: { tab: 'machines', machineSubTab: 'oee' },
            isActive: route => route.tab === 'machines' && route.machineSubTab === 'oee',
          },
          {
            id: 'mch-utilization',
            label: 'تحلیل بار و ظرفیت ماشین‌ها',
            keywords: 'بار ماشین آلات ظرفیت بهره برداری',
            icon: TrendingUp,
            routeParams: { tab: 'machines', machineSubTab: 'utilization' },
            isActive: route => route.tab === 'machines' && route.machineSubTab === 'utilization',
          },
          {
            id: 'mch-operators',
            label: 'اپراتورها و مهارت‌ها',
            keywords: 'اپراتور پرسنل تولید مهارت',
            icon: UserCheck,
            routeParams: { tab: 'machines', machineSubTab: 'operators' },
            isActive: route => route.tab === 'machines' && route.machineSubTab === 'operators',
          },
        ],
      },
    ],
  },

  /* 6. گزارش‌ها و تحلیل */
  {
    id: 'reports',
    title: 'گزارش‌ها و تحلیل',
    defaultExpanded: false,
    items: [
      {
        id: 'nav-reports',
        tab: 'reports',
        label: 'گزارش‌های تحلیلی، جریان و OEE',
        shortLabel: 'گزارش‌ها و تحلیل',
        keywords: 'گزارش مدیریتی بهای تمام شده راندمان oee ضایعات تحلیل انحراف گردش موجودی fpy flow kpi',
        icon: FileSpreadsheet,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER', 'QC_INSPECTOR'],
        routeParams: {
          tab: 'reports',
          reportSubTab: 'flow_kpi',
          moId: null,
          docQuery: null,
        },
        subItems: [
          {
            id: 'rep-flow-kpi',
            label: 'شاخص‌های جریان تولید و انبار (Flow KPI)',
            keywords: 'گردش موجودی روز پوشش انبار تطابق برنامه fpy تاخیر سفارش flow kpi',
            icon: TrendingUp,
            routeParams: { tab: 'reports', reportSubTab: 'flow_kpi' },
            isActive: route => route.tab === 'reports' && route.reportSubTab === 'flow_kpi',
          },
          {
            id: 'rep-plan-actual',
            label: 'مقایسه برنامه و عملکرد تولید',
            keywords: 'برنامه عملکرد تحقق انحراف تولید',
            icon: BarChart3,
            routeParams: { tab: 'reports', reportSubTab: 'plan_vs_actual' },
            isActive: route => route.tab === 'reports' && (!route.reportSubTab || route.reportSubTab === 'plan_vs_actual'),
          },
          {
            id: 'rep-production-logs',
            label: 'گزارش تولید و کارکرد کارگاه',
            keywords: 'گزارش تولید کارکرد روزانه دستگاه پرس اپراتور شیفت فیلتر تاریخچه',
            icon: FileSpreadsheet,
            routeParams: { tab: 'reports', reportSubTab: 'production_log_report' },
            isActive: route => route.tab === 'reports' && route.reportSubTab === 'production_log_report',
          },
          {
            id: 'rep-oee',
            label: 'داشبورد شاخص OEE',
            keywords: 'oee راندمان تجهیزات توقفات',
            icon: Activity,
            routeParams: { tab: 'reports', reportSubTab: 'oee_module' },
            isActive: route => route.tab === 'reports' && route.reportSubTab === 'oee_module',
          },
          {
            id: 'rep-valuation',
            label: 'ارزش و موجودی انبار',
            keywords: 'موجودی ارزش گردش کالا انبار',
            icon: Boxes,
            routeParams: { tab: 'reports', reportSubTab: 'valuation_qty' },
            isActive: route => route.tab === 'reports' && route.reportSubTab === 'valuation_qty',
          },
          {
            id: 'rep-scrap',
            label: 'تحلیل ضایعات و علل کیفی',
            keywords: 'ضایعات خرابی کیفیت عیوب',
            icon: TrendingUp,
            routeParams: { tab: 'reports', reportSubTab: 'scrap_analysis' },
            isActive: route => route.tab === 'reports' && route.reportSubTab === 'scrap_analysis',
          },
          {
            id: 'rep-comprehensive',
            label: 'گزارش جامع تولید و انحرافات',
            keywords: 'گزارش جامع تولید کل خط',
            icon: FileSpreadsheet,
            routeParams: { tab: 'reports', reportSubTab: 'comprehensive_production' },
            isActive: route => route.tab === 'reports' && route.reportSubTab === 'comprehensive_production',
          },
          {
            id: 'rep-ai-analyses',
            label: 'بایگانی تحلیل‌های هوشمند (AI)',
            keywords: 'تحلیل هوش مصنوعی بایگانی تصمیم ذخیره ai copilot',
            icon: Sparkles,
            routeParams: { tab: 'reports', reportSubTab: 'ai_analyses' },
            isActive: route => route.tab === 'reports' && route.reportSubTab === 'ai_analyses',
          },
          {
            id: 'rep-system-change-log',
            label: 'دفتر جامع تغییرات و اسناد سیستم',
            keywords: 'تغییرات اسناد ممیزی لاگ audit ecn حواله رسید گزارش تولید تاریخچه سند',
            icon: ScrollText,
            routeParams: { tab: 'reports', reportSubTab: 'system_change_log' },
            isActive: route => route.tab === 'reports' && route.reportSubTab === 'system_change_log',
          },
        ],
      },
    ],
  },

  /* 7. اطلاعات پایه و تنظیمات */
  {
    id: 'settings',
    title: 'اطلاعات پایه و تنظیمات',
    defaultExpanded: false,
    items: [
      {
        id: 'nav-master-data',
        tab: 'master_data',
        label: 'اطلاعات پایه و درخت محصول',
        shortLabel: 'اطلاعات پایه و BOM',
        keywords: 'اطلاعات پایه کالا قطعه bom مسیر ساخت روتینگ سالن انبار مدل خودرو',
        icon: ScrollText,
        roles: ['ADMIN', 'PRODUCTION_MANAGER', 'WAREHOUSE_KEEPER'],
        badgeKey: 'partsCount',
        badgeTone: 'neutral',
        routeParams: {
          tab: 'master_data',
          masterSubSection: 'PARTS',
          moId: null,
          docQuery: null,
        },
        subItems: [
          {
            id: 'mst-parts',
            label: 'کاتالوگ قطعات و اقلام',
            keywords: 'قطعه کالا محصول پارت نامبر کد فنی',
            icon: Boxes,
            routeParams: { tab: 'master_data', masterSubSection: 'PARTS' },
            isActive: route => route.tab === 'master_data' && (!route.masterSubSection || route.masterSubSection === 'PARTS'),
          },
          {
            id: 'mst-bom',
            label: 'درخت محصول چندسطحی (BOM)',
            keywords: 'درخت محصول bom ضریب مصرف مواد',
            icon: ListTree,
            routeParams: { tab: 'master_data', masterSubSection: 'BOM' },
            isActive: route => route.tab === 'master_data' && route.masterSubSection === 'BOM',
          },
          {
            id: 'mst-tree',
            label: 'نمودار درختی ساختار محصول',
            keywords: 'گراف درختی ساختار محصول',
            icon: FolderTree,
            routeParams: { tab: 'master_data', masterSubSection: 'PRODUCT_STRUCTURE' },
            isActive: route => route.tab === 'master_data' && route.masterSubSection === 'PRODUCT_STRUCTURE',
          },
          {
            id: 'mst-routings',
            label: 'مسیرهای ساخت و روتینگ',
            keywords: 'مسیر ساخت توالی عملیات روتینگ',
            icon: GitBranch,
            routeParams: { tab: 'master_data', masterSubSection: 'ROUTINGS' },
            isActive: route => route.tab === 'master_data' && route.masterSubSection === 'ROUTINGS',
          },
          {
            id: 'mst-operations',
            label: 'عملیات‌های استاندارد تولید',
            keywords: 'عملیات استاندارد زمان چرخه smed',
            icon: Settings2,
            routeParams: { tab: 'master_data', masterSubSection: 'OPERATIONS' },
            isActive: route => route.tab === 'master_data' && route.masterSubSection === 'OPERATIONS',
          },
          {
            id: 'mst-machines',
            label: 'پرس‌ها و ماشین‌آلات',
            keywords: 'پرس هیدرولیک ضربه ای تناژ دستگاه',
            icon: Cpu,
            routeParams: { tab: 'master_data', masterSubSection: 'MACHINES' },
            isActive: route => route.tab === 'master_data' && route.masterSubSection === 'MACHINES',
          },
          {
            id: 'mst-dies',
            label: 'قالب‌ها و سنبه/ماتریس',
            keywords: 'قالب کشش برش خم سنبه ماتریس',
            icon: Wrench,
            routeParams: { tab: 'master_data', masterSubSection: 'DIES' },
            isActive: route => route.tab === 'master_data' && route.masterSubSection === 'DIES',
          },
          {
            id: 'mst-halls',
            label: 'سالن‌های استقرار و خطوط',
            keywords: 'سالن تولید خط پرس جوشکاری',
            icon: Building,
            routeParams: { tab: 'master_data', masterSubSection: 'FACTORY_HALLS' },
            isActive: route => route.tab === 'master_data' && route.masterSubSection === 'FACTORY_HALLS',
          },
          {
            id: 'mst-warehouses',
            label: 'انبارها و موقعیت‌ها',
            keywords: 'انبار موقعیت قفسه',
            icon: Warehouse,
            routeParams: { tab: 'master_data', masterSubSection: 'WAREHOUSES' },
            isActive: route => route.tab === 'master_data' && route.masterSubSection === 'WAREHOUSES',
          },
          {
            id: 'mst-carmodels',
            label: 'مدل‌های خودرو ساپکو',
            keywords: 'مدل خودرو پژو تارا دنا شاهین',
            icon: Car,
            routeParams: { tab: 'master_data', masterSubSection: 'CAR_MODELS' },
            isActive: route => route.tab === 'master_data' && route.masterSubSection === 'CAR_MODELS',
          },
        ],
      },
      {
        id: 'nav-settings',
        tab: 'settings',
        label: 'تنظیمات سیستم و دسترسی‌ها',
        shortLabel: 'کاربران و تنظیمات',
        keywords: 'کاربران دسترسی نقش rbac پایگاه داده همگام سازی تنظیمات',
        icon: Settings,
        roles: ['ADMIN'],
        routeParams: {
          tab: 'settings',
          settingsSubTab: 'rbac',
          moId: null,
          docQuery: null,
        },
        subItems: [
          {
            id: 'set-rbac',
            label: 'کاربران و سطوح دسترسی (RBAC)',
            keywords: 'کاربران نقش سطح دسترسی rbac',
            icon: ShieldCheck,
            routeParams: { tab: 'settings', settingsSubTab: 'rbac' },
            isActive: route => route.tab === 'settings' && (!route.settingsSubTab || route.settingsSubTab === 'rbac'),
          },
          {
            id: 'set-db',
            label: 'پایگاه داده و همگام‌سازی آنلاین',
            keywords: 'پایگاه داده postgresql همگام سازی sync local first',
            icon: Database,
            routeParams: { tab: 'settings', settingsSubTab: 'db_architecture' },
            isActive: route => route.tab === 'settings' && route.settingsSubTab === 'db_architecture',
          },
          {
            id: 'set-outbox',
            label: 'صف تراکنش‌های معلق (Offline Outbox)',
            keywords: 'صف آفلاین outbox تراکنش معلق همگام سازی indexeddb کش',
            icon: Database,
            routeParams: { tab: 'settings', settingsSubTab: 'offline_outbox' },
            isActive: route => route.tab === 'settings' && route.settingsSubTab === 'offline_outbox',
          },
          {
            id: 'set-integrity',
            label: 'یکپارچگی داده‌ها و پاک‌سازی سیستم',
            keywords: 'یکپارچگی سلامت داده پاکسازی حذف یتیم cleanup purge reset',
            icon: ShieldCheck,
            routeParams: { tab: 'settings', settingsSubTab: 'data_integrity' },
            isActive: route => route.tab === 'settings' && route.settingsSubTab === 'data_integrity',
          },
        ],
      },
    ],
  },
];

export function isRoleAuthorizedForItem(
  item: Pick<ShellNavItem, 'roles'>,
  role: UserRoleProfile['role']
): boolean {
  if (role === 'ADMIN') return true;
  return item.roles.includes(role);
}

export function getAccessibleNavGroups(
  role: UserRoleProfile['role'],
  showAllModules = false
): ShellNavGroup[] {
  return SHELL_NAV_GROUPS.map(group => ({
    ...group,
    items: showAllModules
      ? group.items
      : group.items.filter(item => isRoleAuthorizedForItem(item, role)),
  })).filter(group => group.items.length > 0);
}

export function getAccessibleNavItems(
  role: UserRoleProfile['role'],
  showAllModules = false
): ShellNavItem[] {
  return getAccessibleNavGroups(role, showAllModules).flatMap(group => group.items);
}

export function formatShellNavBadge(
  badgeKey: ShellBadgeMetricKey | undefined,
  metrics: ShellNavMetrics,
  suffix = ''
): string | null {
  if (!badgeKey) return null;
  const value = metrics[badgeKey];
  if (typeof value !== 'number' || value <= 0) return null;
  return `${toPersianDigits(value)}${suffix}`;
}

export function findActiveNavContext(route: RouteState): {
  groupId: ShellNavGroupId | null;
  item: ShellNavItem | null;
  subItem: ShellNavSubItem | null;
} {
  for (const group of SHELL_NAV_GROUPS) {
    for (const item of group.items) {
      if (item.tab === route.tab) {
        const matchedSub = item.subItems?.find(sub => sub.isActive(route)) || null;
        return {
          groupId: group.id,
          item,
          subItem: matchedSub,
        };
      }
    }
  }
  return { groupId: null, item: null, subItem: null };
}
