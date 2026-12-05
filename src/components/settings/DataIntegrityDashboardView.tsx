import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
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
  Upload,
  History,
  BookmarkPlus,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Layers,
  CheckSquare,
  Square,
  Lock,
  KeyRound,
  HardDrive,
} from 'lucide-react';
import { UserRoleProfile } from '../../types/inventory';
import { toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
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

interface BackupSnapshotSummary {
  fileName: string;
  createdAt: string;
  sizeBytes: number;
  version: string;
  snapshotType: 'CLEAN_BASELINE' | 'MANUAL_BACKUP' | 'PRE_RESET' | 'PRE_PURGE' | 'PRE_RESTORE' | string;
  label: string;
  createdBy: string;
  counts: {
    parts: number;
    machines: number;
    boms: number;
    routings: number;
    manufacturingOrders: number;
    physicalCoils: number;
  };
}

type PendingRecoveryAction =
  | {
      kind: 'SERVER_SNAPSHOT';
      snapshot: BackupSnapshotSummary;
      title: string;
      description: string;
    }
  | {
      kind: 'UPLOADED_JSON';
      fileName: string;
      backupPayload: any;
      title: string;
      description: string;
    }
  | {
      kind: 'CLEAN_FACTORY_RESET';
      resetScope: 'OPERATIONAL_ONLY' | 'FULL_FACTORY_ZERO';
      title: string;
      description: string;
    };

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

/** Generates a human-readable, unpredictable one-time Recovery Code (e.g. KP-7M4K-92RX). */
function generateRecoveryCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(8);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const part1 = Array.from(bytes.slice(0, 4))
    .map(b => alphabet[b % alphabet.length])
    .join('');
  const part2 = Array.from(bytes.slice(4, 8))
    .map(b => alphabet[b % alphabet.length])
    .join('');
  return `KP-${part1}-${part2}`;
}

function formatFileSizeKb(bytes: number): string {
  if (!bytes || bytes < 1024) return `${toPersianDigits(bytes || 0)} بایت`;
  if (bytes < 1024 * 1024) return `${toPersianDigits((bytes / 1024).toFixed(1))} کیلوبایت`;
  return `${toPersianDigits((bytes / (1024 * 1024)).toFixed(2))} مگابایت`;
}

export const DataIntegrityDashboardView: React.FC<DataIntegrityDashboardViewProps> = ({
  currentUser,
  onAfterCleanup,
}) => {
  const isAdmin = currentUser.role === 'ADMIN';
  const [activeSection, setActiveSection] = useState<'SCANNER' | 'SELECTIVE_PURGE' | 'FACTORY_RESET'>('SCANNER');
  const [audit, setAudit] = useState<DataIntegrityAuditReport | null>(null);
  const [backups, setBackups] = useState<BackupSnapshotSummary[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingBackups, setLoadingBackups] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  // Expanded categories & selected invalid records
  const [expandedCats, setExpandedCats] = useState<Record<string, boolean>>({});
  const [selectedRecords, setSelectedRecords] = useState<Record<string, { entityType: IntegrityEntityType; id: string }>>({});

  // Selective Module Purge selection
  const [selectedModules, setSelectedModules] = useState<SelectivePurgeModuleKey[]>([]);
  const [purgeConfirmOpen, setPurgeConfirmOpen] = useState<'INVALID_RECORDS' | 'MODULES' | null>(null);

  // System Factory Reset & Point-in-Time Restore state
  const [baselineLabel, setBaselineLabel] = useState('نقطه مرجع تمیز پس از تنظیم اطلاعات پایه');
  const [resetScope, setResetScope] = useState<'OPERATIONAL_ONLY' | 'FULL_FACTORY_ZERO'>('OPERATIONAL_ONLY');
  const [pendingRecovery, setPendingRecovery] = useState<PendingRecoveryAction | null>(null);
  const [recoveryCode, setRecoveryCode] = useState<string>('');
  const [typedRecoveryCode, setTypedRecoveryCode] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadBackups = useCallback(async () => {
    setLoadingBackups(true);
    try {
      const res = await fetch('/api/system/backups');
      const json = await res.json();
      if (res.ok && json.success && Array.isArray(json.data)) {
        setBackups(json.data);
      }
    } catch {
      // keep existing list
    } finally {
      setLoadingBackups(false);
    }
  }, []);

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
    void loadBackups();
  }, [runScan, loadBackups]);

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

  const handleDownloadBackup = async (snapshotType: 'MANUAL_BACKUP' | 'CLEAN_BASELINE' = 'MANUAL_BACKUP') => {
    if (!isAdmin) return;
    setBusyAction(snapshotType === 'CLEAN_BASELINE' ? 'CREATE_BASELINE' : 'BACKUP');
    setFeedback(null);
    try {
      const res = await fetch('/api/system/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snapshotType,
          label:
            snapshotType === 'CLEAN_BASELINE'
              ? baselineLabel.trim() || 'نقطه مرجع تمیز اولیه (Clean Baseline)'
              : 'پشتیبان کامل سیستم (دانلود دستی)',
          createdBy: currentUser.displayName,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در تهیه نسخه پشتیبان');
      }

      if (snapshotType === 'MANUAL_BACKUP' && data.backup) {
        const blob = new Blob([JSON.stringify(data.backup, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = data.fileName || `kpims-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
      }

      await loadBackups();
      setFeedback({
        type: 'success',
        text:
          snapshotType === 'CLEAN_BASELINE'
            ? `اسنپ‌شات نقطه مرجع تمیز با فایل «${data.fileName}» ثبت شد و اکنون در فهرست بازگردانی نقطه‌ای در دسترس است.`
            : `نسخه پشتیبان کامل سیستم دانلود و با نام «${data.fileName}» در نقاط بازیابی سرور ذخیره شد.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'خطا در تهیه نسخه پشتیبان' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteBackupFile = async (fileName: string) => {
    if (!isAdmin) return;
    setBusyAction(`DEL_${fileName}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/system/backups/${encodeURIComponent(fileName)}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در حذف فایل پشتیبان');
      }
      await loadBackups();
      setFeedback({ type: 'info', text: `فایل پشتیبان «${fileName}» از سرور حذف شد.` });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'خطا در حذف فایل پشتیبان' });
    } finally {
      setBusyAction(null);
    }
  };

  const openRecoveryConfirmation = (action: PendingRecoveryAction) => {
    if (!isAdmin) return;
    setRecoveryCode(generateRecoveryCode());
    setTypedRecoveryCode('');
    setPendingRecovery(action);
  };

  const handleBackupUploadChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}'));
        if (!parsed || (!parsed.inventoryState && !parsed.parts)) {
          throw new Error('فایل انتخاب‌شده ساختار معتبر پشتیبان KPIMS ندارد.');
        }
        openRecoveryConfirmation({
          kind: 'UPLOADED_JSON',
          fileName: file.name,
          backupPayload: parsed,
          title: 'تایید بازگردانی نقطه‌ای از فایل پشتیبان آپلودشده',
          description: `کلیه وضعیت فعلی نرم‌افزار با محتوای فایل «${file.name}» جایگزین خواهد شد. پیش از اعمال، یک پشتیبان ایمنی خودکار از وضعیت فعلی ذخیره می‌شود.`,
        });
      } catch (err) {
        setFeedback({
          type: 'error',
          text: err instanceof Error ? err.message : 'خطا در خواندن فایل JSON پشتیبان',
        });
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleExecuteRecoveryAction = async () => {
    if (!isAdmin || !pendingRecovery) return;
    if (typedRecoveryCode.trim().toUpperCase() !== recoveryCode.trim().toUpperCase()) return;

    setBusyAction('POINT_IN_TIME_RESTORE');
    setFeedback(null);
    try {
      const payload: Record<string, any> = {
        restoreSource: pendingRecovery.kind,
        recoveryCode,
        typedRecoveryCode: typedRecoveryCode.trim().toUpperCase(),
      };
      if (pendingRecovery.kind === 'SERVER_SNAPSHOT') {
        payload.fileName = pendingRecovery.snapshot.fileName;
      } else if (pendingRecovery.kind === 'UPLOADED_JSON') {
        payload.backup = pendingRecovery.backupPayload;
      } else if (pendingRecovery.kind === 'CLEAN_FACTORY_RESET') {
        payload.resetScope = pendingRecovery.resetScope;
      }

      const res = await fetch('/api/system/point-in-time-restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در اجرای بازگردانی نقطه‌ای / بازنشانی کارخانه');
      }

      clearAllClientDemoAndOperationalCaches();
      setPendingRecovery(null);
      setTypedRecoveryCode('');
      if (json.audit) setAudit(json.audit);
      await loadBackups();
      setFeedback({
        type: 'success',
        text: `${json.message}${json.savedSafetyBackup ? ` (پشتیبان ایمنی خودکار: ${json.savedSafetyBackup})` : ''}`,
      });
      await onAfterCleanup?.();
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'خطا در اجرای عملیات بازیابی',
      });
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
      await loadBackups();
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
      await loadBackups();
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
      await loadBackups();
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

  const isRecoveryCodeMatched =
    Boolean(recoveryCode) && typedRecoveryCode.trim().toUpperCase() === recoveryCode.trim().toUpperCase();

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
              داشبورد یکپارچگی داده‌ها، پاک‌سازی و بازنشانی کارخانه (Data Integrity & Factory Reset)
            </h3>
            <p className="text-xs text-[#666666] mt-0.5">
              اسکن جامع پایگاه داده، پاک‌سازی انتخابی، بازگردانی نقطه‌ای (Point-in-Time Restore) و بازنشانی کارخانه با کد بازیابی امنیتی
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void handleDownloadBackup('MANUAL_BACKUP')}
            disabled={!isAdmin || busyAction !== null}
            className="px-3 py-1.5 rounded-sm text-xs font-semibold bg-white border border-[#d9d9d9] text-[#333333] hover:bg-[#f5f5f5] transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 text-[#007cc0]" />
            دریافت و ذخیره پشتیبان کامل (JSON)
          </button>
          <button
            type="button"
            onClick={() => {
              void runScan();
              void loadBackups();
            }}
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
          شما می‌توانید گزارش یکپارچگی داده‌ها و فهرست نقاط بازیابی را مشاهده کنید، اما اجرای عملیات پاک‌سازی، بازگردانی نقطه‌ای یا بازنشانی کارخانه تنها برای نقش «مدیر سیستم (ADMIN)» مجاز است.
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
            <span>نقاط بازیابی ذخیره‌شده (Restore Points)</span>
            <History className="w-4 h-4 text-[#007cc0]" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-black text-[#333333]">{toPersianDigits(backups.length)}</span>
            <span className="text-[11px] text-[#666666]">
              ({toPersianDigits(audit?.totalDatabaseRecords ?? 0)} رکورد فعال DB)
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
          onClick={() => setActiveSection('FACTORY_RESET')}
          className={`px-3 py-1.5 rounded-sm text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
            activeSection === 'FACTORY_RESET'
              ? 'bg-[#ffecec] text-[#bb0000] border border-[#bb0000]'
              : 'bg-white text-[#333333] border border-[#d9d9d9] hover:bg-[#f5f5f5]'
          }`}
        >
          <RotateCcw className="w-3.5 h-3.5" />
          ۳. بازنشانی کارخانه و بازگردانی نقطه‌ای (System Factory Reset & Point-in-Time Restore)
        </button>
      </div>

      {/* SECTION 1: INTEGRITY SCANNER */}
      {activeSection === 'SCANNER' && (
        <div className="space-y-3">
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

      {/* SECTION 3: SYSTEM FACTORY RESET & POINT-IN-TIME RESTORE */}
      {activeSection === 'FACTORY_RESET' && (
        <div className="space-y-4">
          <FioriMessageStrip
            tone="error"
            title="ماژول بازنشانی کارخانه و بازگردانی نقطه‌ای (System Factory Reset & Point-in-Time Restore)"
          >
            این ماژول صرفاً برای مدیر سیستم (ADMIN) فعال است. برای جلوگیری از حذف یا بازنویسی تصادفی اطلاعات، تمام عملیات بازگردانی و بازنشانی نیازمند <strong>تایپ مجدد کد بازیابی یک‌بارمصرف (Recovery Code)</strong> هستند و پیش از اعمال هر تغییر، یک نسخه پشتیبان ایمنی به‌صورت خودکار ذخیره می‌شود.
          </FioriMessageStrip>

          {/* 3A. Create Clean Initial Baseline Snapshot */}
          <div className="sap-card p-4 space-y-3">
            <div className="flex items-start justify-between gap-3 flex-wrap">
              <div className="flex items-start gap-2.5">
                <div className="w-8 h-8 rounded-sm bg-[#ebf7ef] border border-[#a9dfbf] text-[#107e3e] flex items-center justify-center shrink-0">
                  <BookmarkPlus className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="text-xs font-bold text-[#333333]">
                    ثبت اسنپ‌شات نقطه مرجع تمیز (Create Clean Initial Baseline)
                  </h4>
                  <p className="text-[11px] text-[#666666] mt-0.5">
                    وضعیت فعلی سیستم (کاتالوگ، BOMها، مسیرها و داده‌های سالم) را به‌عنوان یک نقطه مرجع قابل بازگشت ذخیره کنید تا در آینده با یک کلیک به همین وضعیت برگردید.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                value={baselineLabel}
                onChange={e => setBaselineLabel(e.target.value)}
                placeholder="عنوان نقطه مرجع (مثلاً: وضعیت تمیز پس از تعریف قطعات و مسیرها)"
                className="flex-1 px-3 py-1.5 rounded-sm border border-[#d9d9d9] text-xs focus:outline-none focus:border-[#007cc0]"
              />
              <button
                type="button"
                disabled={!isAdmin || busyAction !== null}
                onClick={() => void handleDownloadBackup('CLEAN_BASELINE')}
                className="px-3.5 py-1.5 rounded-sm text-xs font-bold bg-[#107e3e] text-white hover:bg-[#0d6933] transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                {busyAction === 'CREATE_BASELINE' ? 'در حال ثبت...' : 'ثبت نقطه مرجع تمیز روی سرور'}
              </button>
            </div>
          </div>

          {/* 3B. Point-in-Time Restore Table (Server Snapshots + Local JSON Upload) */}
          <div className="sap-card overflow-hidden">
            <div className="p-3.5 border-b border-[#e8e8e8] flex flex-wrap items-center justify-between gap-3 bg-[#fafafa]">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-[#007cc0]" />
                <div>
                  <h4 className="text-xs font-bold text-[#333333]">
                    بازگردانی نقطه‌ای در زمان (Point-in-Time Restore)
                  </h4>
                  <p className="text-[11px] text-[#666666]">
                    انتخاب یکی از اسنپ‌شات‌های ذخیره‌شده روی سرور یا آپلود مستقیم فایل پشتیبان JSON
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleBackupUploadChange}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={!isAdmin || busyAction !== null}
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-sm text-xs font-semibold bg-white border border-[#007cc0] text-[#007cc0] hover:bg-[#e5f3fa] transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Upload className="w-3.5 h-3.5" />
                  بازگردانی از فایل JSON محلی
                </button>
                <button
                  type="button"
                  onClick={() => void loadBackups()}
                  disabled={loadingBackups}
                  className="px-2.5 py-1.5 rounded-sm text-xs font-semibold bg-white border border-[#d9d9d9] text-[#333333] hover:bg-[#f5f5f5] cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingBackups ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {backups.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#666666] space-y-2">
                <HardDrive className="w-7 h-7 text-[#999999] mx-auto" />
                <div>هنوز هیچ اسنپ‌شات یا پشتیبان نقطه‌ای روی سرور ثبت نشده است.</div>
                <div className="text-[11px] text-[#888888]">
                  با کلیک روی «ثبت نقطه مرجع تمیز روی سرور» در کادر بالا اولین نقطه بازیابی خود را ایجاد کنید.
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right border-collapse">
                  <thead>
                    <tr className="bg-[#f5f5f5] text-[11px] text-[#666666] border-b border-[#e5e5e5]">
                      <th className="py-2 px-3">نوع و عنوان نقطه بازیابی</th>
                      <th className="py-2 px-3">تاریخ و زمان</th>
                      <th className="py-2 px-3">محتوای اسنپ‌شات</th>
                      <th className="py-2 px-3">حجم</th>
                      <th className="py-2 px-3 text-left">عملیات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eeeeee] text-xs">
                    {backups.map(snap => {
                      const tone =
                        snap.snapshotType === 'CLEAN_BASELINE'
                          ? 'positive'
                          : snap.snapshotType === 'MANUAL_BACKUP'
                            ? 'info'
                            : 'critical';
                      const typeLabel =
                        snap.snapshotType === 'CLEAN_BASELINE'
                          ? 'نقطه مرجع تمیز'
                          : snap.snapshotType === 'MANUAL_BACKUP'
                            ? 'پشتیبان دستی'
                            : snap.snapshotType === 'PRE_RESTORE'
                              ? 'پشتیبان پیش از بازگردانی'
                              : snap.snapshotType === 'PRE_PURGE'
                                ? 'پشتیبان پیش از پاک‌سازی'
                                : 'پشتیبان پیش از بازنشانی';

                      return (
                        <tr key={snap.fileName} className="hover:bg-[#fafafa]">
                          <td className="py-2.5 px-3">
                            <div className="flex items-center gap-2 flex-wrap">
                              <FioriObjectStatus tone={tone} label={typeLabel} size="sm" />
                              <span className="font-bold text-[#333333]">{snap.label}</span>
                            </div>
                            <div className="text-[10px] font-mono text-[#777777] mt-0.5">{snap.fileName}</div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap text-[11px] text-[#555555]">
                            <div>{toPersianDigits(formatToJalali(snap.createdAt))}</div>
                            <div className="text-[10px] text-[#888888] font-mono">
                              {new Date(snap.createdAt).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' })}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-[11px] text-[#555555]">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span>{toPersianDigits(snap.counts.parts)} قطعه</span>
                              <span>•</span>
                              <span>{toPersianDigits(snap.counts.boms)} BOM</span>
                              <span>•</span>
                              <span>{toPersianDigits(snap.counts.routings)} مسیر</span>
                              <span>•</span>
                              <span>{toPersianDigits(snap.counts.manufacturingOrders)} MO</span>
                              <span>•</span>
                              <span>{toPersianDigits(snap.counts.physicalCoils)} کلاف</span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap text-[11px] text-[#666666]">
                            {formatFileSizeKb(snap.sizeBytes)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={!isAdmin || busyAction !== null}
                                onClick={() =>
                                  openRecoveryConfirmation({
                                    kind: 'SERVER_SNAPSHOT',
                                    snapshot: snap,
                                    title: 'تایید بازگردانی نقطه‌ای (Point-in-Time Restore)',
                                    description: `آیا از بازگردانی کامل وضعیت نرم‌افزار به نقطه زمانی «${snap.label}» (${snap.fileName}) اطمینان دارید؟ پیش از بازگردانی، یک پشتیبان ایمنی از وضعیت فعلی ذخیره می‌شود.`,
                                  })
                                }
                                className="px-2.5 py-1 rounded-sm text-[11px] font-bold bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2] hover:bg-[#cde8f7] transition flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              >
                                <RotateCcw className="w-3 h-3" />
                                بازگردانی به این نقطه
                              </button>
                              <button
                                type="button"
                                disabled={!isAdmin || busyAction !== null}
                                onClick={() => void handleDeleteBackupFile(snap.fileName)}
                                title="حذف این فایل پشتیبان"
                                className="p-1.5 rounded-sm text-[#bb0000] hover:bg-[#ffecec] transition cursor-pointer disabled:opacity-40"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 3C. Clean Factory Reset */}
          <div className="sap-card p-4 space-y-3">
            <div className="flex items-center gap-2">
              <RotateCcw className="w-4 h-4 text-[#bb0000]" />
              <h4 className="text-xs font-bold text-[#333333]">
                بازنشانی کارخانه به وضعیت اولیه تمیز (Clean Initial Factory Reset)
              </h4>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div
                onClick={() => setResetScope('OPERATIONAL_ONLY')}
                className={`p-3.5 rounded-sm cursor-pointer border-2 transition ${
                  resetScope === 'OPERATIONAL_ONLY'
                    ? 'border-[#e9730c] bg-[#fffaf2]'
                    : 'border-[#e5e5e5] bg-white hover:border-[#cccccc]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#333333]">۱. بازنشانی عملیاتی (Clean Operational State)</span>
                  <FioriObjectStatus tone="critical" label="حفظ اطلاعات پایه" size="sm" />
                </div>
                <p className="text-[11px] text-[#666666] mt-1.5 leading-relaxed">
                  کلیه دستورات ساخت (MO)، موجودی پای خط (WIP)، گزارش‌های شیفت، کلاف‌ها، اسناد انبار، قراردادها، برنامه‌ها و درخواست‌های خرید پاک می‌شوند؛ اما{' '}
                  <strong className="text-[#333333]">قطعات، ماشین‌آلات، قالب‌ها، BOMها و مسیرهای تولید</strong> حفظ می‌گردند.
                </p>
              </div>

              <div
                onClick={() => setResetScope('FULL_FACTORY_ZERO')}
                className={`p-3.5 rounded-sm cursor-pointer border-2 transition ${
                  resetScope === 'FULL_FACTORY_ZERO'
                    ? 'border-[#bb0000] bg-[#fff5f5]'
                    : 'border-[#e5e5e5] bg-white hover:border-[#cccccc]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#bb0000]">۲. بازنشانی کامل کارخانه (Full Factory Reset)</span>
                  <FioriObjectStatus tone="negative" label="پاک‌سازی ۱۰۰٪" size="sm" />
                </div>
                <p className="text-[11px] text-[#666666] mt-1.5 leading-relaxed">
                  علاوه بر تمام داده‌های عملیاتی، کلیه اطلاعات پایه شامل{' '}
                  <strong className="text-[#bb0000]">قطعات، ماشین‌آلات، قالب‌ها، BOMها، مسیرها و مشتریان</strong> نیز به‌طور کامل حذف شده و سیستم به وضعیت خام اولیه بازمی‌گردد.
                </p>
              </div>
            </div>

            <div className="pt-2 border-t border-[#eeeeee] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-[#666666]">
                <Lock className="w-4 h-4 text-[#bb0000]" />
                <span>
                  حالت انتخاب‌شده:{' '}
                  <strong className="text-[#333333]">
                    {resetScope === 'FULL_FACTORY_ZERO'
                      ? 'بازنشانی کامل کارخانه (عملیاتی + اطلاعات پایه)'
                      : 'بازنشانی عملیاتی (حفظ اطلاعات پایه)'}
                  </strong>
                </span>
              </div>
              <button
                type="button"
                disabled={!isAdmin || busyAction !== null}
                onClick={() =>
                  openRecoveryConfirmation({
                    kind: 'CLEAN_FACTORY_RESET',
                    resetScope,
                    title:
                      resetScope === 'FULL_FACTORY_ZERO'
                        ? 'تایید نهایی بازنشانی کامل کارخانه (Full Factory Reset)'
                        : 'تایید نهایی بازنشانی عملیاتی به وضعیت تمیز',
                    description:
                      resetScope === 'FULL_FACTORY_ZERO'
                        ? 'کلیه اطلاعات عملیاتی و اطلاعات پایه (قطعات، BOMها، مسیرها، ماشین‌آلات، کلاف‌ها و دستورات ساخت) به‌طور کامل پاک خواهند شد. پیش از حذف، یک پشتیبان ایمنی خودکار ذخیره می‌شود.'
                        : 'کلیه دستورات ساخت، WIP، گزارش‌های تولید، کلاف‌ها و تراکنش‌های انبار پاک می‌شوند و فقط اطلاعات پایه حفظ خواهد شد. پیش از حذف، یک پشتیبان ایمنی خودکار ذخیره می‌شود.',
                  })
                }
                className="px-4 py-2 rounded-sm text-xs font-bold bg-[#bb0000] text-white hover:bg-[#990000] transition flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                شروع بازنشانی با کد بازیابی امنیتی
              </button>
            </div>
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

      {/* Mandatory Re-Type Recovery Code Confirmation Dialog */}
      <FioriDialog
        isOpen={pendingRecovery !== null}
        onClose={() => {
          if (busyAction === 'POINT_IN_TIME_RESTORE') return;
          setPendingRecovery(null);
          setTypedRecoveryCode('');
        }}
        tone="danger"
        title={pendingRecovery?.title || 'تایید امنیتی عملیات بازیابی'}
        subtitle="احراز هویت دو مرحله‌ای جلوگیری از حذف تصادفی داده‌ها (Recovery Code)"
        icon={<KeyRound className="w-4 h-4" />}
        size="md"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={busyAction === 'POINT_IN_TIME_RESTORE'}
              onClick={() => {
                setPendingRecovery(null);
                setTypedRecoveryCode('');
              }}
              className="px-3 py-1.5 rounded-sm text-xs font-semibold bg-white border border-[#d9d9d9] text-[#333333] hover:bg-[#f5f5f5] cursor-pointer disabled:opacity-50"
            >
              انصراف
            </button>
            <button
              type="button"
              disabled={busyAction !== null || !isRecoveryCodeMatched}
              onClick={handleExecuteRecoveryAction}
              className="px-4 py-1.5 rounded-sm text-xs font-bold bg-[#bb0000] text-white hover:bg-[#990000] disabled:opacity-40 cursor-pointer flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {busyAction === 'POINT_IN_TIME_RESTORE' ? 'در حال اجرا...' : 'تایید کد بازیابی و اجرای قطعی'}
            </button>
          </div>
        }
      >
        <div className="space-y-4 text-xs text-[#333333] leading-relaxed">
          <p>{pendingRecovery?.description}</p>

          <div className="p-3.5 rounded-sm bg-[#fff5f5] border border-[#f5b7b1] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-[#bb0000] flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5" />
                کد بازیابی امنیتی یک‌بارمصرف (Recovery Code):
              </span>
              <button
                type="button"
                onClick={() => {
                  setRecoveryCode(generateRecoveryCode());
                  setTypedRecoveryCode('');
                }}
                className="text-[10px] font-semibold text-[#007cc0] hover:underline cursor-pointer"
              >
                تولید کد جدید
              </button>
            </div>

            <div
              dir="ltr"
              className="py-2.5 px-3 rounded-sm bg-white border border-dashed border-[#bb0000] text-center font-mono text-lg font-black tracking-[0.22em] text-[#bb0000] select-none"
            >
              {recoveryCode}
            </div>

            <p className="text-[11px] text-[#666666]">
              برای تایید نهایی و فعال شدن دکمه اجرا، کد بازیابی بالا را دقیقاً (به‌صورت دستی) در کادر زیر تایپ کنید:
            </p>

            <input
              type="text"
              dir="ltr"
              autoComplete="off"
              spellCheck={false}
              value={typedRecoveryCode}
              onChange={e => setTypedRecoveryCode(e.target.value.toUpperCase())}
              onPaste={e => e.preventDefault()}
              placeholder="KP-XXXX-XXXX"
              className={`w-full px-3 py-2 rounded-sm border font-mono text-sm font-bold text-center tracking-widest focus:outline-none ${
                typedRecoveryCode.length === 0
                  ? 'border-[#cccccc] focus:border-[#007cc0]'
                  : isRecoveryCodeMatched
                    ? 'border-[#107e3e] bg-[#ebf7ef] text-[#107e3e]'
                    : 'border-[#bb0000] bg-[#fff8f8] text-[#bb0000]'
              }`}
            />

            {typedRecoveryCode.length > 0 && (
              <div className={`text-[11px] font-bold flex items-center gap-1 ${isRecoveryCodeMatched ? 'text-[#107e3e]' : 'text-[#bb0000]'}`}>
                {isRecoveryCodeMatched ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    کد بازیابی منطبق است؛ اکنون می‌توانید عملیات را تایید کنید.
                  </>
                ) : (
                  <>
                    <XCircle className="w-3.5 h-3.5" />
                    کد واردشده هنوز با کد بازیابی بالا مطابقت ندارد.
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </FioriDialog>
    </div>
  );
};
