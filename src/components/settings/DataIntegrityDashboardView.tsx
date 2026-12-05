import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ShieldAlert,
  ShieldCheck,
  RefreshCw,
  Trash2,
  Wrench,
  Database,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Info,
  Download,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Layers,
  CheckSquare,
  Square,
  Lock,
} from 'lucide-react';
import { UserRoleProfile } from '../../types/inventory';
import { toPersianDigits } from '../../utils/formatters';
import { clearAllClientDemoAndOperationalCaches } from '../../utils/systemResetStorage';
import { FioriMessageStrip, FioriObjectStatus, FioriDialog } from '../fiori/ui';

type IntegritySeverity = 'CRITICAL' | 'WARNING' | 'INFO';

type IntegrityEntityType =
  | 'MANUFACTURING_ORDER'
  | 'PRODUCTION_REPORT'
  | 'PRODUCTION_OPERATION'
  | 'MACHINE_ASSIGNMENT'
  | 'BOM'
  | 'BOM_ITEM'
  | 'PART_ROUTE'
  | 'PHYSICAL_COIL'
  | 'STOCK_BALANCE'
  | 'PRODUCTION_PLAN'
  | 'PURCHASE_REQUISITION';

type SelectivePurgeModuleKey =
  | 'WIP_AND_MOS'
  | 'PRODUCTION_REPORTS'
  | 'INVENTORY_AND_COILS'
  | 'PLANS_AND_MRP'
  | 'PURCHASE_REQUISITIONS'
  | 'QUALITY_RECORDS'
  | 'BOMS_AND_ROUTINGS'
  | 'MASTER_DATA_ALL';

interface IntegrityIssueItem {
  id: string;
  code: string;
  label: string;
  reason: string;
  entityType: IntegrityEntityType;
  meta?: Record<string, string | number | boolean | null>;
}

interface IntegrityCategoryReport {
  categoryKey: string;
  title: string;
  description: string;
  severity: IntegritySeverity;
  module: string;
  count: number;
  purgeable: boolean;
  autoRepairable?: boolean;
  items: IntegrityIssueItem[];
}

interface ModuleTableCounts {
  parts: number;
  boms: number;
  bomItems: number;
  routings: number;
  routeOperations: number;
  machines: number;
  dies: number;
  manufacturingOrders: number;
  productionOperations: number;
  productionReports: number;
  machineAssignments: number;
  physicalCoils: number;
  inventoryDocuments: number;
  inventoryTransactions: number;
  stockBalances: number;
  contracts: number;
  customerOrders: number;
  productionPlans: number;
  purchaseRequisitions: number;
  qualityRecords: number;
}

interface DataIntegrityAuditReport {
  scannedAt: string;
  databaseConnected: boolean;
  healthScore: number;
  totalIssues: number;
  criticalCount: number;
  warningCount: number;
  infoCount: number;
  totalDatabaseRecords: number;
  moduleCounts: ModuleTableCounts;
  categories: IntegrityCategoryReport[];
}

interface DataIntegrityDashboardViewProps {
  currentUser: UserRoleProfile;
  onAfterCleanup?: () => Promise<void> | void;
}

const MODULE_PURGE_OPTIONS: Array<{
  key: SelectivePurgeModuleKey;
  title: string;
  description: string;
  getCount: (c: ModuleTableCounts) => number;
  dangerNote?: string;
}> = [
  {
    key: 'WIP_AND_MOS',
    title: 'دستورات ساخت (MO)، مراحل عملیاتی و موجودی پای خط (WIP)',
    description: 'حذف کلیه دستورات ساخت، عملیات‌ها، حواله‌های انتقال WIP، تخصیص‌های دستگاه و گزارش‌های تولید متصل.',
    getCount: c => c.manufacturingOrders + c.productionOperations + c.machineAssignments,
  },
  {
    key: 'PRODUCTION_REPORTS',
    title: 'گزارش‌های تولید روزانه شیفت و داده‌های OEE',
    description: 'حذف گزارش‌های عملکرد شیفت و ریز ضایعات ثبت‌شده بدون حذف ساختار دستورات کار.',
    getCount: c => c.productionReports,
  },
  {
    key: 'INVENTORY_AND_COILS',
    title: 'انبار، اسناد ورود/خروج، کاردکس، کلاف‌های فیزیکی و قراردادها',
    description: 'حذف کلیه کلاف‌های ورق، اسناد و تراکنش‌های انبار، مانده‌های موجودی و قراردادهای تامین مواد.',
    getCount: c => c.physicalCoils + c.inventoryDocuments + c.inventoryTransactions + c.stockBalances + c.contracts,
  },
  {
    key: 'PLANS_AND_MRP',
    title: 'برنامه‌های تولید (MPS)، پیشنهادات و سفارشات مشتری',
    description: 'حذف برنامه‌های کلان تولید، خطوط پیشنهادی و سفارشات تحویل مشتری.',
    getCount: c => c.productionPlans + c.customerOrders,
  },
  {
    key: 'PURCHASE_REQUISITIONS',
    title: 'درخواست‌های خرید کسری‌ها (PR / MRP)',
    description: 'حذف تمامی درخواست‌های خرید صادرشده از موتور پیش‌بینی مصرف و MRP.',
    getCount: c => c.purchaseRequisitions,
  },
  {
    key: 'QUALITY_RECORDS',
    title: 'سوابق کنترل کیفیت (بازرسی‌ها، NCR و دوباره‌کاری)',
    description: 'حذف برگه‌های بازرسی، گزارش‌های عدم انطباق و دستورهای دوباره‌کاری.',
    getCount: c => c.qualityRecords,
  },
  {
    key: 'BOMS_AND_ROUTINGS',
    title: 'درخت‌های محصول (BOM) و مسیرهای فرآیند (Routings)',
    description: 'حذف کلیه درخت‌های محصول و مسیرهای مهندسی. (دستورات ساخت وابسته نیز همزمان پاک می‌شوند)',
    getCount: c => c.boms + c.bomItems + c.routings + c.routeOperations,
    dangerNote: 'شامل پاک‌سازی دستورات ساخت وابسته به مسیرها',
  },
];

export const DataIntegrityDashboardView: React.FC<DataIntegrityDashboardViewProps> = ({
  currentUser,
  onAfterCleanup,
}) => {
  const isAdmin = currentUser.role === 'ADMIN';
  const [activeSection, setActiveSection] = useState<'SCANNER' | 'SELECTIVE_PURGE' | 'ZERO_RESET'>('SCANNER');
  const [audit, setAudit] = useState<DataIntegrityAuditReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  // Expanded categories & selected invalid records
  const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({});
  const [selectedRecords, setSelectedRecords] = useState<Record<string, { entityType: IntegrityEntityType; id: string }>>({});

  // Selective Module Purge selection
  const [selectedModules, setSelectedModules] = useState<SelectivePurgeModuleKey[]>([]);
  const [purgeConfirmOpen, setPurgeConfirmOpen] = useState<'INVALID_RECORDS' | 'MODULES' | null>(null);

  // Full / Operational Zero Reset state
  const [resetMode, setResetMode] = useState<'OPERATIONAL_ONLY' | 'FULL_FACTORY_ZERO'>('OPERATIONAL_ONLY');
  const [resetConfirmPhrase, setResetConfirmPhrase] = useState('');
  const [resetDialogOpen, setResetDialogOpen] = useState(false);

  const runScan = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch('/api/system/integrity-audit');
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در اجرای اسکن یکپارچگی داده‌ها');
      }
      const report: DataIntegrityAuditReport = json.data;
      setAudit(report);
      // Auto-expand categories that actually have issues
      const autoExpanded: Record<string, boolean> = {};
      for (const cat of report.categories) {
        if (cat.count > 0) autoExpanded[cat.categoryKey] = true;
      }
      setExpandedCats(prev => ({ ...autoExpanded, ...prev }));
      setSelectedRecords({});
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'خطا در دریافت گزارش یکپارچگی پایگاه داده',
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void runScan();
  }, [runScan]);

  const selectedRecordList = useMemo(() => Object.values(selectedRecords), [selectedRecords]);

  const toggleRecordSelection = (item: IntegrityIssueItem) => {
    const key = `${item.entityType}:${item.id}`;
    setSelectedRecords(prev => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = { entityType: item.entityType, id: item.id };
      return next;
    });
  };

  const toggleCategorySelection = (cat: IntegrityCategoryReport) => {
    if (!cat.purgeable || cat.items.length === 0) return;
    const allSelected = cat.items.every(item => Boolean(selectedRecords[`${item.entityType}:${item.id}`]));
    setSelectedRecords(prev => {
      const next = { ...prev };
      for (const item of cat.items) {
        const key = `${item.entityType}:${item.id}`;
        if (allSelected) delete next[key];
        else next[key] = { entityType: item.entityType, id: item.id };
      }
      return next;
    });
  };

  const selectAllPurgeableIssues = () => {
    if (!audit) return;
    const next: Record<string, { entityType: IntegrityEntityType; id: string }> = {};
    for (const cat of audit.categories) {
      if (!cat.purgeable) continue;
      for (const item of cat.items) {
        next[`${item.entityType}:${item.id}`] = { entityType: item.entityType, id: item.id };
      }
    }
    setSelectedRecords(next);
  };

  const handleDownloadBackup = async () => {
    setBusyAction('BACKUP');
    setFeedback(null);
    try {
      const res = await fetch('/api/system/backup', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در تهیه نسخه پشتیبان');
      }
      const blob = new Blob([JSON.stringify(data.backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.fileName || `kpims-backup-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setFeedback({ type: 'success', text: 'نسخه پشتیبان کامل پایگاه داده دانلود و روی سرور نیز ذخیره شد.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'خطا در دانلود پشتیبان' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRepairPlannedStatus = async () => {
    if (!isAdmin) return;
    setBusyAction('REPAIR_PLANNED');
    setFeedback(null);
    try {
      const res = await fetch('/api/system/selective-purge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'REPAIR_PLANNED_STATUS' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در اصلاح وضعیت دستورات ساخت');
      }
      if (json.audit) setAudit(json.audit);
      setFeedback({ type: 'success', text: json.message || 'وضعیت دستورات ساخت همگام‌سازی شد.' });
      await onAfterCleanup?.();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'خطا در اصلاح خودکار وضعیت‌ها' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExecuteInvalidRecordsPurge = async () => {
    if (!isAdmin || selectedRecordList.length === 0) return;
    setBusyAction('PURGE_INVALID');
    setFeedback(null);
    try {
      const res = await fetch('/api/system/selective-purge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'PURGE_INVALID_RECORDS',
          records: selectedRecordList,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در پاک‌سازی رکوردهای نامعتبر');
      }
      setPurgeConfirmOpen(null);
      setSelectedRecords({});
      if (json.audit) setAudit(json.audit);
      setFeedback({
        type: 'success',
        text: `${json.message}${json.savedBackupFile ? ` (پشتیبان خودکار: ${json.savedBackupFile})` : ''}`,
      });
      await onAfterCleanup?.();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'خطا در پاک‌سازی رکوردهای انتخاب‌شده' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExecuteSelectiveModulePurge = async () => {
    if (!isAdmin || selectedModules.length === 0) return;
    setBusyAction('PURGE_MODULES');
    setFeedback(null);
    try {
      const res = await fetch('/api/system/selective-purge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'PURGE_MODULES',
          targetModules: selectedModules,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در پاک‌سازی انتخابی ماژول‌ها');
      }
      clearAllClientDemoAndOperationalCaches();
      setPurgeConfirmOpen(null);
      setSelectedModules([]);
      if (json.audit) setAudit(json.audit);
      setFeedback({
        type: 'success',
        text: `${json.message}${json.savedBackupFile ? ` (پشتیبان خودکار: ${json.savedBackupFile})` : ''}`,
      });
      await onAfterCleanup?.();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'خطا در پاک‌سازی ماژول‌ها' });
    } finally {
      setBusyAction(null);
    }
  };

  const expectedResetPhrase = resetMode === 'FULL_FACTORY_ZERO' ? 'DELETE-ALL' : 'ZERO-RESET';

  const handleExecuteZeroReset = async () => {
    if (!isAdmin || resetConfirmPhrase.trim().toUpperCase() !== expectedResetPhrase) return;
    setBusyAction('ZERO_RESET');
    setFeedback(null);
    try {
      const res = await fetch('/api/system/zero-point-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: resetMode,
          confirmationPhrase: 'ZERO-RESET',
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در اجرای بازگشت به نقطه صفر');
      }
      clearAllClientDemoAndOperationalCaches();
      setResetDialogOpen(false);
      setResetConfirmPhrase('');
      setFeedback({
        type: 'success',
        text: `${json.message}${json.savedBackupFile ? ` (فایل پشتیبان خودکار: ${json.savedBackupFile})` : ''}`,
      });
      await runScan(true);
      await onAfterCleanup?.();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'خطا در بازگشت به نقطه صفر' });
    } finally {
      setBusyAction(null);
    }
  };

  const toggleModuleKey = (key: SelectivePurgeModuleKey) => {
    setSelectedModules(prev => (prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]));
  };

  const totalPurgeableIssues = useMemo(() => {
    if (!audit) return 0;
    return audit.categories.filter(c => c.purgeable).reduce((sum, c) => sum + c.count, 0);
  }, [audit]);

  const statusDriftCategory = useMemo(
    () => audit?.categories.find(c => c.categoryKey === 'WIP_MO_WRONG_PLANNED_STATUS'),
    [audit]
  );

  const invalidWipCount = useMemo(() => {
    if (!audit) return 0;
    return audit.categories
      .filter(c => c.categoryKey === 'WIP_MO_NO_BOM' || c.categoryKey === 'WIP_MO_INVALID_CYCLE')
      .reduce((sum, c) => sum + c.count, 0);
  }, [audit]);

  return (
    <div className="space-y-4">
      {/* Header Action Bar */}
      <div className="sap-card p-4 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-sm bg-[#e5f3fa] border border-[#b3ddf2] flex items-center justify-center text-[#007cc0] shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-[#333333]">
              داشبورد یکپارچگی داده‌ها، تشخیص رکوردهای یتیم و پاک‌سازی سیستم (Data Integrity & Cleanup)
            </h3>
            <p className="text-xs text-[#666666] mt-0.5">
              پایش جامع جداول PostgreSQL در تمامی ماژول‌ها (WIP، BOM، مسیرها، گزارش‌های شیفت، کلاف‌ها و MRP) همراه با ابزار پاک‌سازی انتخابی و بازگشت به نقطه صفر
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleDownloadBackup}
            disabled={busyAction !== null}
            className="px-3 py-1.5 rounded-sm text-xs font-semibold bg-white border border-[#d9d9d9] text-[#333333] hover:bg-[#f5f5f5] transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-[#007cc0]" />
            دریافت پشتیبان کامل (JSON)
          </button>
          <button
            type="button"
            onClick={() => void runScan()}
            disabled={loading || busyAction !== null}
            className="px-3.5 py-1.5 rounded-sm text-xs font-bold bg-[#007cc0] text-white hover:bg-[#00649e] transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            اسکن مجدد کل پایگاه داده
          </button>
        </div>
      </div>

      {!isAdmin && (
        <FioriMessageStrip tone="warning" title="دسترسی مشاهده (فقط‌خواندنی)">
          شما می‌توانید گزارش کامل یکپارچگی داده‌ها را مشاهده کنید، اما اجرای عملیات پاک‌سازی، اصلاح وضعیت یا بازگشت به نقطه صفر تنها برای نقش «مدیر سیستم (ADMIN)» مجاز است.
        </FioriMessageStrip>
      )}

      {feedback && (
        <FioriMessageStrip tone={feedback.type} onClose={() => setFeedback(null)}>
          {feedback.text}
        </FioriMessageStrip>
      )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="sap-card p-3.5">
          <div className="text-[11px] font-semibold text-[#666666] flex items-center justify-between">
            <span>شاخص سلامت پایگاه داده</span>
            <Database className="w-4 h-4 text-[#007cc0]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className={`text-2xl font-black ${
                (audit?.healthScore ?? 100) >= 90
                  ? 'text-[#107e3e]'
                  : (audit?.healthScore ?? 100) >= 70
                    ? 'text-[#e9730c]'
                    : 'text-[#bb0000]'
              }`}
            >
              {toPersianDigits(audit?.healthScore ?? 100)}٪
            </span>
            <FioriObjectStatus
              tone={
                (audit?.healthScore ?? 100) >= 90
                  ? 'positive'
                  : (audit?.healthScore ?? 100) >= 70
                    ? 'critical'
                    : 'negative'
              }
              label={
                (audit?.healthScore ?? 100) >= 90
                  ? 'سالم و یکپارچه'
                  : (audit?.healthScore ?? 100) >= 70
                    ? 'نیازمند اصلاح'
                    : 'دارای خطای بحرانی'
              }
            />
          </div>
        </div>

        <div className="sap-card p-3.5">
          <div className="text-[11px] font-semibold text-[#666666] flex items-center justify-between">
            <span>مجموع مغایرت‌ها و ارجاعات یتیم</span>
            <ShieldAlert className="w-4 h-4 text-[#e9730c]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-black text-[#333333]">{toPersianDigits(audit?.totalIssues ?? 0)}</span>
            <span className="text-[11px] text-[#666666]">
              ({toPersianDigits(audit?.criticalCount ?? 0)} بحرانی • {toPersianDigits(audit?.warningCount ?? 0)} هشدار)
            </span>
          </div>
        </div>

        <div className="sap-card p-3.5">
          <div className="text-[11px] font-semibold text-[#666666] flex items-center justify-between">
            <span>WIP/MO فاقد BOM یا چرخه نامعتبر</span>
            <AlertTriangle className="w-4 h-4 text-[#bb0000]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className={`text-2xl font-black ${invalidWipCount > 0 ? 'text-[#bb0000]' : 'text-[#107e3e]'}`}>
              {toPersianDigits(invalidWipCount)}
            </span>
            <span className="text-[11px] text-[#666666]">رکورد فیلترشده از WIP</span>
          </div>
        </div>

        <div className="sap-card p-3.5">
          <div className="text-[11px] font-semibold text-[#666666] flex items-center justify-between">
            <span>کل رکوردهای فعال PostgreSQL</span>
            <Layers className="w-4 h-4 text-[#007cc0]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-black text-[#333333]">
              {toPersianDigits(audit?.totalDatabaseRecords ?? 0)}
            </span>
            <span className="text-[11px] text-[#666666]">
              ({toPersianDigits(audit?.moduleCounts.parts ?? 0)} قطعه • {toPersianDigits(audit?.moduleCounts.manufacturingOrders ?? 0)} MO)
            </span>
          </div>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="sap-card p-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setActiveSection('SCANNER')}
          className={`px-3 py-1.5 rounded-sm text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
            activeSection === 'SCANNER'
              ? 'bg-[#e5f3fa] text-[#007cc0] border border-[#007cc0]'
              : 'bg-white text-[#333333] border border-[#d9d9d9] hover:bg-[#f5f5f5]'
          }`}
        >
          <ShieldCheck className="w-3.5 h-3.5" />
          ۱. اسکن یکپارچگی و حذف رکوردهای نامعتبر
          {(audit?.totalIssues ?? 0) > 0 && (
            <span className="px-1.5 py-0.5 rounded-sm bg-[#bb0000] text-white text-[10px]">
              {toPersianDigits(audit?.totalIssues ?? 0)}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveSection('SELECTIVE_PURGE')}
          className={`px-3 py-1.5 rounded-sm text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
            activeSection === 'SELECTIVE_PURGE'
              ? 'bg-[#fff4e5] text-[#e9730c] border border-[#e9730c]'
              : 'bg-white text-[#333333] border border-[#d9d9d9] hover:bg-[#f5f5f5]'
          }`}
        >
          <Trash2 className="w-3.5 h-3.5" />
          ۲. پاک‌سازی انتخابی ماژول‌ها (Selective Purge)
        </button>

        <button
          type="button"
          onClick={() => setActiveSection('ZERO_RESET')}
          className={`px-3 py-1.5 rounded-sm text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
            activeSection === 'ZERO_RESET'
              ? 'bg-[#ffecec] text-[#bb0000] border border-[#bb0000]'
              : 'bg-white text-[#333333] border border-[#d9d9d9] hover:bg-[#f5f5f5]'
          }`}
        >
          <RotateCcw className="w-3.5 h-3.5" />
          ۳. حذف کامل داده‌ها و نقطه صفر (Delete All Data)
        </button>
      </div>

      {/* SECTION 1: INTEGRITY SCANNER */}
      {activeSection === 'SCANNER' && (
        <div className="space-y-3">
          {/* Quick Action Strip for Scanner */}
          {audit && (totalPurgeableIssues > 0 || (statusDriftCategory?.count ?? 0) > 0) && (
            <div className="sap-card p-3 flex flex-wrap items-center justify-between gap-3 bg-[#f9fafb]">
              <div className="flex items-center gap-2 flex-wrap">
                {totalPurgeableIssues > 0 && (
                  <button
                    type="button"
                    onClick={selectAllPurgeableIssues}
                    className="px-2.5 py-1.5 rounded-sm text-xs font-semibold bg-white border border-[#d9d9d9] text-[#333333] hover:bg-[#f5f5f5] cursor-pointer"
                  >
                    انتخاب همه رکوردهای نامعتبر قابل حذف ({toPersianDigits(totalPurgeableIssues)})
                  </button>
                )}
                {selectedRecordList.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedRecords({})}
                    className="px-2.5 py-1.5 rounded-sm text-xs font-semibold bg-white border border-[#d9d9d9] text-[#666666] hover:bg-[#f5f5f5] cursor-pointer"
                  >
                    لغو انتخاب ({toPersianDigits(selectedRecordList.length)})
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {(statusDriftCategory?.count ?? 0) > 0 && (
                  <button
                    type="button"
                    disabled={!isAdmin || busyAction !== null}
                    onClick={handleRepairPlannedStatus}
                    className="px-3 py-1.5 rounded-sm text-xs font-bold bg-[#e9730c] text-white hover:bg-[#c85f06] transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    اصلاح خودکار وضعیت‌های برنامه‌ریزی ({toPersianDigits(statusDriftCategory?.count ?? 0)})
                  </button>
                )}

                {selectedRecordList.length > 0 && (
                  <button
                    type="button"
                    disabled={!isAdmin || busyAction !== null}
                    onClick={() => setPurgeConfirmOpen('INVALID_RECORDS')}
                    className="px-3.5 py-1.5 rounded-sm text-xs font-bold bg-[#bb0000] text-white hover:bg-[#990000] transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    پاک‌سازی {toPersianDigits(selectedRecordList.length)} رکورد انتخاب‌شده
                  </button>
                )}
              </div>
            </div>
          )}

          {loading && !audit ? (
            <div className="sap-card p-8 text-center text-xs text-[#666666]">
              در حال اسکن یکپارچگی جداول پایگاه داده...
            </div>
          ) : audit && audit.categories.length === 0 ? (
            <div className="sap-card p-8 text-center text-xs text-[#666666]">
              اتصال پایگاه داده PostgreSQL برقرار نیست.
            </div>
          ) : (
            <div className="space-y-2.5">
              {audit?.totalIssues === 0 && (
                <FioriMessageStrip tone="success" title="پایگاه داده کاملاً سالم و یکپارچه است">
                  در آخرین اسکن تمامی ۹ گروه کنترلی (WIP بدون BOM، چرخه‌های تولید، وضعیت PLANNED، گزارش‌های شیفت، تخصیص‌ها، BOM، مسیرها، کلاف‌ها و برنامه‌ها) بدون هیچ رکورد یتیم یا نامعتبر تأیید شدند.
                </FioriMessageStrip>
              )}

              {audit?.categories.map(cat => {
                const isExpanded = Boolean(expandedCats[cat.categoryKey]);
                const selectedInCat = cat.items.filter(item => Boolean(selectedRecords[`${item.entityType}:${item.id}`])).length;
                const allInCatSelected = cat.items.length > 0 && selectedInCat === cat.items.length;

                return (
                  <div key={cat.categoryKey} className="sap-card overflow-hidden">
                    <div
                      onClick={() =>
                        setExpandedCats(prev => ({ ...prev, [cat.categoryKey]: !prev[cat.categoryKey] }))
                      }
                      className="p-3.5 flex flex-wrap items-center justify-between gap-3 cursor-pointer hover:bg-[#fafafa] transition"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        {cat.count === 0 ? (
                          <CheckCircle2 className="w-4 h-4 text-[#107e3e] shrink-0 mt-0.5" />
                        ) : cat.severity === 'CRITICAL' ? (
                          <XCircle className="w-4 h-4 text-[#bb0000] shrink-0 mt-0.5" />
                        ) : cat.severity === 'WARNING' ? (
                          <AlertTriangle className="w-4 h-4 text-[#e9730c] shrink-0 mt-0.5" />
                        ) : (
                          <Info className="w-4 h-4 text-[#007cc0] shrink-0 mt-0.5" />
                        )}

                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-xs font-bold text-[#333333]">{cat.title}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded-sm bg-[#f5f5f5] border border-[#e0e0e0] text-[#666666]">
                              {cat.module}
                            </span>
                          </div>
                          <p className="text-[11px] text-[#666666] mt-0.5">{cat.description}</p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <FioriObjectStatus
                          tone={
                            cat.count === 0
                              ? 'positive'
                              : cat.severity === 'CRITICAL'
                                ? 'negative'
                                : cat.severity === 'WARNING'
                                  ? 'critical'
                                  : 'info'
                          }
                          label={cat.count === 0 ? 'سالم (۰)' : `${toPersianDigits(cat.count)} مورد`}
                        />
                        {cat.count > 0 &&
                          (isExpanded ? (
                            <ChevronUp className="w-4 h-4 text-[#666666]" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-[#666666]" />
                          ))}
                      </div>
                    </div>

                    {cat.count > 0 && isExpanded && (
                      <div className="border-t border-[#e8e8e8] bg-white">
                        <div className="px-3.5 py-2 bg-[#f9fafb] border-b border-[#eeeeee] flex items-center justify-between gap-2 flex-wrap">
                          {cat.purgeable ? (
                            <button
                              type="button"
                              onClick={() => toggleCategorySelection(cat)}
                              className="text-[11px] font-semibold text-[#007cc0] hover:underline flex items-center gap-1.5 cursor-pointer"
                            >
                              {allInCatSelected ? (
                                <CheckSquare className="w-3.5 h-3.5" />
                              ) : (
                                <Square className="w-3.5 h-3.5" />
                              )}
                              {allInCatSelected ? 'لغو انتخاب همه موارد این دسته' : 'انتخاب همه موارد این دسته برای پاک‌سازی'}
                            </button>
                          ) : (
                            <span className="text-[11px] text-[#666666]">
                              این دسته با ابزار اصلاح خودکار وضعیت قابل رفع است و نیازی به حذف رکورد ندارد.
                            </span>
                          )}

                          {cat.autoRepairable && (
                            <button
                              type="button"
                              disabled={!isAdmin || busyAction !== null}
                              onClick={handleRepairPlannedStatus}
                              className="px-2.5 py-1 rounded-sm text-[11px] font-bold bg-[#fff4e5] text-[#e9730c] border border-[#f9d6a7] hover:bg-[#ffe8c7] transition cursor-pointer disabled:opacity-50"
                            >
                              اصلاح خودکار همه ({toPersianDigits(cat.count)})
                            </button>
                          )}
                        </div>

                        <div className="overflow-x-auto">
                          <table className="w-full text-right border-collapse">
                            <thead>
                              <tr className="bg-[#f5f5f5] text-[11px] text-[#666666] border-b border-[#e5e5e5]">
                                {cat.purgeable && <th className="py-2 px-3 w-10 text-center">انتخاب</th>}
                                <th className="py-2 px-3">کد / شناسه</th>
                                <th className="py-2 px-3">عنوان رکورد</th>
                                <th className="py-2 px-3">علت نامعتبر بودن</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#eeeeee] text-xs">
                              {cat.items.map(item => {
                                const key = `${item.entityType}:${item.id}`;
                                const checked = Boolean(selectedRecords[key]);
                                return (
                                  <tr key={key} className={checked ? 'bg-[#ffecec]/50' : 'hover:bg-[#fafafa]'}>
                                    {cat.purgeable && (
                                      <td className="py-2 px-3 text-center">
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={() => toggleRecordSelection(item)}
                                          className="w-3.5 h-3.5 accent-[#bb0000] cursor-pointer"
                                        />
                                      </td>
                                    )}
                                    <td className="py-2 px-3 font-mono font-bold text-[#007cc0] whitespace-nowrap">
                                      {item.code}
                                    </td>
                                    <td className="py-2 px-3 font-semibold text-[#333333]">{item.label}</td>
                                    <td className="py-2 px-3 text-[#666666]">{item.reason}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION 2: SELECTIVE MODULE PURGE */}
      {activeSection === 'SELECTIVE_PURGE' && (
        <div className="space-y-3">
          <FioriMessageStrip tone="warning" title="پاک‌سازی انتخابی ماژول‌ها با پشتیبان خودکار">
            در این بخش می‌توانید صرفاً داده‌های ماژول‌های دلخواه (مثلاً فقط دستورات ساخت و WIP یا فقط درخواست‌های خرید) را پاک کنید تا سایر اطلاعات پایه و عملیاتی کارخانه دست‌نخورده باقی بمانند. پیش از هر عملیات، یک نسخه پشتیبان خودکار روی سرور ذخیره می‌شود.
          </FioriMessageStrip>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {MODULE_PURGE_OPTIONS.map(opt => {
              const checked = selectedModules.includes(opt.key);
              const count = audit ? opt.getCount(audit.moduleCounts) : 0;
              return (
                <div
                  key={opt.key}
                  onClick={() => toggleModuleKey(opt.key)}
                  className={`sap-card p-4 cursor-pointer transition border ${
                    checked
                      ? 'border-[#bb0000] bg-[#fff8f8]'
                      : 'border-[#e0e0e0] bg-white hover:border-[#b3ddf2]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {}}
                        className="mt-1 w-4 h-4 accent-[#bb0000] cursor-pointer"
                      />
                      <div>
                        <div className="text-xs font-bold text-[#333333]">{opt.title}</div>
                        <p className="text-[11px] text-[#666666] mt-1 leading-relaxed">{opt.description}</p>
                        {opt.dangerNote && (
                          <div className="mt-1.5 text-[10px] font-bold text-[#bb0000]">{opt.dangerNote}</div>
                        )}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-sm bg-[#f5f5f5] border border-[#e0e0e0] text-[11px] font-bold text-[#333333] whitespace-nowrap">
                      {toPersianDigits(count)} رکورد
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="sap-card p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-[#666666]">
              تعداد ماژول‌های انتخاب‌شده برای پاک‌سازی:{' '}
              <span className="font-bold text-[#bb0000]">{toPersianDigits(selectedModules.length)} ماژول</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={selectedModules.length === 0}
                onClick={() => setSelectedModules([])}
                className="px-3 py-1.5 rounded-sm text-xs font-semibold bg-white border border-[#d9d9d9] text-[#333333] hover:bg-[#f5f5f5] disabled:opacity-50 cursor-pointer"
              >
                پاک کردن انتخاب‌ها
              </button>
              <button
                type="button"
                disabled={!isAdmin || selectedModules.length === 0 || busyAction !== null}
                onClick={() => setPurgeConfirmOpen('MODULES')}
                className="px-4 py-1.5 rounded-sm text-xs font-bold bg-[#bb0000] text-white hover:bg-[#990000] transition flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                اجرای پاک‌سازی انتخابی ({toPersianDigits(selectedModules.length)} ماژول)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SECTION 3: DELETE ALL DATA / ZERO-POINT RESET */}
      {activeSection === 'ZERO_RESET' && (
        <div className="space-y-3">
          <FioriMessageStrip tone="error" title="منطقه حساس: بازنشانی کلی پایگاه داده به نقطه صفر (Delete All Data)">
            از این ابزار زمانی استفاده کنید که قصد شروع پاک از ابتدا را دارید. پیش از حذف، یک فایل پشتیبان کامل به‌صورت خودکار در مسیر data/backups ذخیره می‌شود؛ با این حال توصیه می‌کنیم ابتدا دکمه «دریافت پشتیبان کامل (JSON)» را نیز بزنید.
          </FioriMessageStrip>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div
              onClick={() => setResetMode('OPERATIONAL_ONLY')}
              className={`sap-card p-4 cursor-pointer border-2 transition ${
                resetMode === 'OPERATIONAL_ONLY' ? 'border-[#e9730c] bg-[#fffaf2]' : 'border-transparent hover:border-[#d9d9d9]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#333333]">۱. نقطه صفر عملیاتی (پیشنهادی)</span>
                <FioriObjectStatus tone="critical" label="حفظ اطلاعات پایه" />
              </div>
              <p className="text-[11px] text-[#666666] mt-2 leading-relaxed">
                کلیه دستورات ساخت (MO)، موجودی پای خط (WIP)، گزارش‌های تولید، کلاف‌های ورق، اسناد انبار، قراردادها، برنامه‌های MPS و درخواست‌های خرید پاک می‌شوند؛ اما{' '}
                <strong className="text-[#333333]">کاتالوگ قطعات، ماشین‌آلات، قالب‌ها، درخت‌های محصول (BOM) و مسیرهای تولید</strong>{' '}
                شما حفظ خواهند شد.
              </p>
            </div>

            <div
              onClick={() => setResetMode('FULL_FACTORY_ZERO')}
              className={`sap-card p-4 cursor-pointer border-2 transition ${
                resetMode === 'FULL_FACTORY_ZERO' ? 'border-[#bb0000] bg-[#fff5f5]' : 'border-transparent hover:border-[#d9d9d9]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#bb0000]">۲. حذف کامل تمامی داده‌ها (Full Factory Zero)</span>
                <FioriObjectStatus tone="negative" label="پاک‌سازی ۱۰۰٪" />
              </div>
              <p className="text-[11px] text-[#666666] mt-2 leading-relaxed">
                علاوه بر تمام داده‌های عملیاتی، کلیه اطلاعات پایه شامل{' '}
                <strong className="text-[#bb0000]">قطعات، ماشین‌آلات، قالب‌ها، BOMها، مسیرها و مشتریان</strong>{' '}
                نیز به‌طور کامل حذف شده و سیستم به وضعیت کاملاً خالی بازمی‌گردد.
              </p>
            </div>
          </div>

          <div className="sap-card p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-[#666666]">
              <Lock className="w-4 h-4 text-[#bb0000]" />
              <span>
                حالت انتخاب‌شده:{' '}
                <strong className="text-[#333333]">
                  {resetMode === 'FULL_FACTORY_ZERO' ? 'حذف کامل همه داده‌ها (عملیاتی + پایه)' : 'نقطه صفر عملیاتی (حفظ اطلاعات پایه)'}
                </strong>
              </span>
            </div>
            <button
              type="button"
              disabled={!isAdmin || busyAction !== null}
              onClick={() => {
                setResetConfirmPhrase('');
                setResetDialogOpen(true);
              }}
              className="px-4 py-2 rounded-sm text-xs font-bold bg-[#bb0000] text-white hover:bg-[#990000] transition flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              اجرای بازنشانی انتخاب‌شده
            </button>
          </div>
        </div>
      )}

      {/* Confirmation Dialog for Selective Purges */}
      <FioriDialog
        isOpen={purgeConfirmOpen !== null}
        onClose={() => setPurgeConfirmOpen(null)}
        tone="danger"
        title={
          purgeConfirmOpen === 'INVALID_RECORDS'
            ? 'تایید پاک‌سازی رکوردهای نامعتبر انتخاب‌شده'
            : 'تایید پاک‌سازی انتخابی ماژول‌ها'
        }
        size="sm"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setPurgeConfirmOpen(null)}
              className="px-3 py-1.5 rounded-sm text-xs font-semibold bg-white border border-[#d9d9d9] text-[#333333] hover:bg-[#f5f5f5] cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={
                purgeConfirmOpen === 'INVALID_RECORDS'
                  ? handleExecuteInvalidRecordsPurge
                  : handleExecuteSelectiveModulePurge
              }
              className="px-3.5 py-1.5 rounded-sm text-xs font-bold bg-[#bb0000] text-white hover:bg-[#990000] disabled:opacity-50 cursor-pointer"
            >
              {busyAction ? 'در حال پاک‌سازی...' : 'تایید و اجرای پاک‌سازی'}
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-xs text-[#333333] leading-relaxed">
          {purgeConfirmOpen === 'INVALID_RECORDS' ? (
            <p>
              آیا از پاک‌سازی{' '}
              <strong className="text-[#bb0000]">{toPersianDigits(selectedRecordList.length)} رکورد نامعتبر / یتیم</strong>{' '}
              انتخاب‌شده از پایگاه داده PostgreSQL اطمینان دارید؟ پیش از حذف، یک نسخه پشتیبان خودکار روی سرور ذخیره خواهد شد.
            </p>
          ) : (
            <div className="space-y-2">
              <p>داده‌های ماژول‌های زیر به‌طور کامل از پایگاه داده پاک خواهند شد:</p>
              <ul className="list-disc pr-5 space-y-1 text-[#bb0000] font-semibold">
                {selectedModules.map(k => {
                  const found = MODULE_PURGE_OPTIONS.find(o => o.key === k);
                  return <li key={k}>{found?.title || k}</li>;
                })}
              </ul>
              <p className="text-[#666666]">پیش از اجرا، نسخه پشتیبان خودکار ذخیره می‌شود.</p>
            </div>
          )}
        </div>
      </FioriDialog>

      {/* Confirmation Dialog for Zero-Point Reset */}
      <FioriDialog
        isOpen={resetDialogOpen}
        onClose={() => setResetDialogOpen(false)}
        tone="danger"
        title={
          resetMode === 'FULL_FACTORY_ZERO'
            ? 'تایید نهایی حذف کامل تمامی داده‌ها'
            : 'تایید نهایی بازگشت به نقطه صفر عملیاتی'
        }
        size="sm"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setResetDialogOpen(false)}
              className="px-3 py-1.5 rounded-sm text-xs font-semibold bg-white border border-[#d9d9d9] text-[#333333] hover:bg-[#f5f5f5] cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="button"
              disabled={busyAction !== null || resetConfirmPhrase.trim().toUpperCase() !== expectedResetPhrase}
              onClick={handleExecuteZeroReset}
              className="px-3.5 py-1.5 rounded-sm text-xs font-bold bg-[#bb0000] text-white hover:bg-[#990000] disabled:opacity-40 cursor-pointer"
            >
              {busyAction === 'ZERO_RESET' ? 'در حال بازنشانی...' : 'اجرای قطعی بازنشانی'}
            </button>
          </div>
        }
      >
        <div className="space-y-3 text-xs text-[#333333] leading-relaxed">
          <p>
            برای تایید نهایی این عملیات غیرقابل بازگشت، عبارت{' '}
            <code className="px-1.5 py-0.5 rounded bg-[#ffecec] text-[#bb0000] font-mono font-bold">
              {expectedResetPhrase}
            </code>{' '}
            را در کادر زیر وارد کنید:
          </p>
          <input
            type="text"
            dir="ltr"
            value={resetConfirmPhrase}
            onChange={e => setResetConfirmPhrase(e.target.value)}
            placeholder={expectedResetPhrase}
            className="w-full px-3 py-2 rounded-sm border border-[#cccccc] font-mono text-sm text-center focus:outline-none focus:border-[#bb0000]"
          />
        </div>
      </FioriDialog>
    </div>
  );
};
