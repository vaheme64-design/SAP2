import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { Machine } from '../../types/inventory';
import { toPersianDigits, formatNumber } from '../../utils/formatters';
import { FioriMessageStrip } from '../fiori/ui';
import { EmptyState } from '../common/EmptyState';
import { ClearFiltersButton } from '../common/ClearFiltersButton';

type DiagnosticStatus = 'COMPATIBLE' | 'SYNC_NEEDED' | 'CAPABILITY_ERROR';

interface AssignedOperationDiagnostic {
  sourceType: 'ROUTING' | 'MANUFACTURING_ORDER';
  sourceId: string;
  sourceRef: string;
  partCode: string;
  partName: string;
  stepNumber: number;
  stepCode: string;
  stepName: string;
  operationId: string;
  dbOperationProcessType: string;
  inferredProcessType: string;
  requiredTonnage: number;
  thicknessMm: number | null;
  moStatus?: string;
  opStatus?: string;
  status: DiagnosticStatus;
  reasons: string[];
  autoFixable: boolean;
  fixAction?: 'SYNC_CAPABILITY' | 'RELINK_OPERATION_AND_SYNC';
}

interface MachineCapabilityDiagnosticRow {
  machineId: string;
  machineCode: string;
  machineName: string;
  machineType: string;
  hallLocation: string;
  status: string;
  active: boolean;
  tonnageCapacity: number;
  uiCapabilities: string[];
  dbCapabilityProcessTypes: string[];
  dbCapabilityOperationCodes: string[];
  missingDbSyncCapabilities: string[];
  assignedOperations: AssignedOperationDiagnostic[];
  compatibleOpsCount: number;
  syncNeededOpsCount: number;
  errorOpsCount: number;
  overallStatus: DiagnosticStatus;
}

interface MachineCapabilityDiagnosticsReport {
  source: 'postgresql' | 'memory';
  generatedAt: string;
  summary: {
    totalMachines: number;
    totalAssignedOperations: number;
    compatibleOperations: number;
    syncNeededOperations: number;
    errorOperations: number;
    machinesWithDiscrepancies: number;
    autoFixableCount: number;
  };
  machines: MachineCapabilityDiagnosticRow[];
}

interface MachineCapabilityDiagnosticsViewProps {
  machines: Machine[];
  onEditMachine?: (machine: Machine) => void;
  onDiagnosticsResolved?: () => void;
}

const STATUS_META: Record<
  DiagnosticStatus,
  { label: string; textClass: string; rowTint: string }
> = {
  COMPATIBLE: {
    label: 'سازگار و آماده اجرا',
    textClass: 'text-[#16A34A]',
    rowTint: '',
  },
  SYNC_NEEDED: {
    label: 'نیازمند همگام‌سازی قابلیت',
    textClass: 'text-[#D97706]',
    rowTint: 'bg-[#fffbeb]/60',
  },
  CAPABILITY_ERROR: {
    label: 'مغایرت قابلیت فنی',
    textClass: 'text-[#DC2626]',
    rowTint: 'bg-[#fef2f2]/70',
  },
};

export const MachineCapabilityDiagnosticsView: React.FC<MachineCapabilityDiagnosticsViewProps> = ({
  machines,
  onEditMachine,
  onDiagnosticsResolved,
}) => {
  const [report, setReport] = useState<MachineCapabilityDiagnosticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [resolvingKey, setResolvingKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'DISCREPANCIES' | 'SYNC_NEEDED' | 'COMPATIBLE'>('ALL');
  const [expandedMachineIds, setExpandedMachineIds] = useState<Record<string, boolean>>({});

  const loadDiagnostics = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/machines/capability-diagnostics');
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'خطا در دریافت گزارش عیب‌یابی قابلیت ماشین‌آلات');
      }
      const data = json.data as MachineCapabilityDiagnosticsReport;
      setReport(data);

      // Automatically expand machines that have discrepancies or active assigned operations
      const nextExpanded: Record<string, boolean> = {};
      for (const m of data.machines) {
        if (m.overallStatus !== 'COMPATIBLE' || m.assignedOperations.length > 0) {
          nextExpanded[m.machineId] = true;
        }
      }
      setExpandedMachineIds(prev => (Object.keys(prev).length > 0 ? prev : nextExpanded));
    } catch (err: any) {
      setErrorMsg(err?.message || 'خطا در ارتباط با سرور عیب‌یابی');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDiagnostics();
  }, [loadDiagnostics, machines.length]);

  const handleResolve = async (payload: {
    machineId?: string;
    operationId?: string;
    sourceType?: 'ROUTING' | 'MANUFACTURING_ORDER';
    sourceId?: string;
    syncAll?: boolean;
    key: string;
  }) => {
    setResolvingKey(payload.key);
    setErrorMsg(null);
    setFeedbackMsg(null);
    try {
      const res = await fetch('/api/machines/capability-diagnostics/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          machineId: payload.machineId,
          operationId: payload.operationId,
          sourceType: payload.sourceType,
          sourceId: payload.sourceId,
          syncAll: payload.syncAll,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'خطا در همگام‌سازی قابلیت ماشین');
      }
      if (json.data) {
        setReport(json.data as MachineCapabilityDiagnosticsReport);
      } else {
        await loadDiagnostics();
      }
      setFeedbackMsg(json.message || 'همگام‌سازی قابلیت با موفقیت انجام شد.');
      if (onDiagnosticsResolved) onDiagnosticsResolved();
    } catch (err: any) {
      setErrorMsg(err?.message || 'خطا در رفع مغایرت قابلیت');
    } finally {
      setResolvingKey(null);
    }
  };

  const toggleExpand = (machineId: string) => {
    setExpandedMachineIds(prev => ({ ...prev, [machineId]: !prev[machineId] }));
  };

  const filteredMachines = useMemo(() => {
    if (!report) return [];
    const q = searchQuery.trim().toLowerCase();
    return report.machines.filter(m => {
      if (statusFilter === 'DISCREPANCIES' && m.overallStatus !== 'CAPABILITY_ERROR') return false;
      if (statusFilter === 'SYNC_NEEDED' && m.overallStatus !== 'SYNC_NEEDED') return false;
      if (statusFilter === 'COMPATIBLE' && m.overallStatus !== 'COMPATIBLE') return false;
      if (!q) return true;
      const machineMatches =
        m.machineCode.toLowerCase().includes(q) ||
        m.machineName.toLowerCase().includes(q) ||
        m.hallLocation.toLowerCase().includes(q) ||
        m.uiCapabilities.some(c => c.toLowerCase().includes(q)) ||
        m.dbCapabilityProcessTypes.some(c => c.toLowerCase().includes(q));
      const opMatches = m.assignedOperations.some(
        op =>
          op.stepCode.toLowerCase().includes(q) ||
          op.stepName.toLowerCase().includes(q) ||
          op.partCode.toLowerCase().includes(q) ||
          op.partName.toLowerCase().includes(q) ||
          op.sourceRef.toLowerCase().includes(q),
      );
      return machineMatches || opMatches;
    });
  }, [report, searchQuery, statusFilter]);

  const findLocalMachine = (row: MachineCapabilityDiagnosticRow): Machine | undefined =>
    machines.find(
      m =>
        m.id === row.machineId ||
        String(m.code || '').toUpperCase() === row.machineCode.toUpperCase(),
    );

  return (
    <div className="space-y-4">
      {errorMsg && (
        <FioriMessageStrip tone="error" compact onClose={() => setErrorMsg(null)}>
          {errorMsg}
        </FioriMessageStrip>
      )}
      {feedbackMsg && (
        <FioriMessageStrip tone="success" compact onClose={() => setFeedbackMsg(null)}>
          {feedbackMsg}
        </FioriMessageStrip>
      )}

      {/* Single-elevation KPI summary strip */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-[var(--fiori-border-default)]">
        <div className="p-4">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">ماشین‌آلات بررسی‌شده</div>
          <div className="text-xl font-bold text-[var(--fiori-text-primary)] font-mono tabular-nums mt-1">
            {loading ? '—' : toPersianDigits(report?.summary.totalMachines ?? 0)}
          </div>
          <div className="text-[11px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
            {report ? `${toPersianDigits(report.summary.machinesWithDiscrepancies)} دستگاه نیازمند بررسی` : ''}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">عملیات‌های تخصیص‌یافته (مسیر و MO)</div>
          <div className="text-xl font-bold text-[var(--fiori-brand)] font-mono tabular-nums mt-1">
            {loading ? '—' : toPersianDigits(report?.summary.totalAssignedOperations ?? 0)}
          </div>
          <div className="text-[11px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
            {report ? `${toPersianDigits(report.summary.compatibleOperations)} مورد منطبق با قابلیت فنی` : ''}
          </div>
        </div>
        <div className="p-4">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">نیازمند همگام‌سازی پایگاه داده</div>
          <div className="text-xl font-bold text-[#D97706] font-mono tabular-nums mt-1">
            {loading ? '—' : toPersianDigits(report?.summary.syncNeededOperations ?? 0)}
          </div>
          <div className="text-[11px] text-[var(--fiori-text-muted)] mt-0.5">
            عدم انطباق تیک‌های فرم با machine_capabilities
          </div>
        </div>
        <div className="p-4">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">مغایرت قابلیت فنی (Capability Error)</div>
          <div className="text-xl font-bold text-[#DC2626] font-mono tabular-nums mt-1">
            {loading ? '—' : toPersianDigits(report?.summary.errorOperations ?? 0)}
          </div>
          <div className="text-[11px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
            {report && report.summary.autoFixableCount > 0
              ? `${toPersianDigits(report.summary.autoFixableCount)} مورد قابل همگام‌سازی خودکار`
              : 'کنترل تناژ، وضعیت و فرآیند مجاز'}
          </div>
        </div>
      </div>

      {/* Filter & Action Toolbar */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 flex-1">
          <div className="relative w-full sm:w-72">
            <Search className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-[var(--fiori-text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="جستجو (کد ماشین، کد قطعه، OP، دستور کار)..."
              className="fiori-input w-full pr-8 pl-3 py-1.5 text-xs"
            />
          </div>

          <div className="inline-flex items-center gap-1 p-1 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-x-auto">
            {(
              [
                { id: 'ALL', label: 'همه ماشین‌ها' },
                { id: 'DISCREPANCIES', label: 'دارای مغایرت' },
                { id: 'SYNC_NEEDED', label: 'نیازمند همگام‌سازی' },
                { id: 'COMPATIBLE', label: 'سازگار' },
              ] as const
            ).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-[var(--fiori-radius-sm)] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  statusFilter === tab.id
                    ? 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-brand)] border border-[var(--fiori-border-default)]'
                    : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <ClearFiltersButton
            visible={Boolean(searchQuery.trim()) || statusFilter !== 'ALL'}
            onClick={() => {
              setSearchQuery('');
              setStatusFilter('ALL');
            }}
          />
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {report && report.summary.autoFixableCount > 0 && (
            <button
              type="button"
              disabled={resolvingKey !== null}
              onClick={() => handleResolve({ syncAll: true, key: 'SYNC_ALL' })}
              className="sap-btn-emphasized inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Wrench className={`w-3.5 h-3.5 ${resolvingKey === 'SYNC_ALL' ? 'animate-spin' : ''}`} />
              <span>
                {resolvingKey === 'SYNC_ALL'
                  ? 'در حال همگام‌سازی...'
                  : `رفع و همگام‌سازی همه (${toPersianDigits(report.summary.autoFixableCount)})`}
              </span>
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadDiagnostics()}
            className="sap-btn-standard inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>بررسی مجدد</span>
          </button>
        </div>
      </div>

      {/* Main Comparison Table */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--fiori-border-default)] flex items-center justify-between gap-2 bg-[var(--fiori-bg-subtle)]">
          <div>
            <h3 className="text-xs font-bold text-[var(--fiori-text-primary)]">
              ماتریس تشخیص مغایرت: عملیات‌های تخصیص‌یافته در برابر قابلیت‌های فنی ماشین‌آلات
            </h3>
            <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
              مقایسه مستقیم مراحل مسیر تولید (Routing) و دستورات کار فعال (MO) با قابلیت‌های ثبت‌شده در فرم ماشین و جدول machine_capabilities
            </p>
          </div>
          <span className="text-[11px] text-[var(--fiori-text-secondary)] font-mono tabular-nums whitespace-nowrap shrink-0">
            {toPersianDigits(filteredMachines.length)} دستگاه
          </span>
        </div>

        {loading ? (
          <div className="p-6 space-y-2.5">
            {[1, 2, 3, 4].map(n => (
              <div
                key={n}
                className="h-10 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] animate-pulse"
              />
            ))}
          </div>
        ) : filteredMachines.length === 0 ? (
          <div className="p-6">
            <EmptyState
              compact
              variant={searchQuery.trim() || statusFilter !== 'ALL' ? 'SEARCH_NO_MATCH' : 'NO_DATA'}
              title="موردی با این فیلتر یافت نشد"
              description="فیلتر وضعیت یا عبارت جستجو را تغییر دهید تا فهرست ماشین‌آلات و عملیات‌های تخصیص‌یافته نمایش داده شوند."
              actionLabel="نمایش همه ماشین‌ها"
              onAction={() => {
                setSearchQuery('');
                setStatusFilter('ALL');
              }}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs border-collapse">
              <thead>
                <tr className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-primary)] font-semibold">
                  <th className="py-2.5 px-3 w-8" />
                  <th className="py-2.5 px-3">ماشین / پرس</th>
                  <th className="py-2.5 px-3">قابلیت‌های فنی ثبت‌شده (فرم / دیتابیس)</th>
                  <th className="py-2.5 px-3">عملیات‌های تخصیص‌یافته</th>
                  <th className="py-2.5 px-3">وضعیت تطبیق</th>
                  <th className="py-2.5 px-3 text-left">اقدام اصلاحی</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-default)]">
                {filteredMachines.map(row => {
                  const isExpanded = Boolean(expandedMachineIds[row.machineId]);
                  const meta = STATUS_META[row.overallStatus];
                  const localMachine = findLocalMachine(row);
                  const hasFixable =
                    row.missingDbSyncCapabilities.length > 0 ||
                    row.assignedOperations.some(a => a.autoFixable);

                  return (
                    <React.Fragment key={row.machineId}>
                      <tr className={`hover:bg-[var(--fiori-bg-hover)] transition-colors ${meta.rowTint}`}>
                        <td className="py-2.5 px-3 align-top">
                          <button
                            type="button"
                            onClick={() => toggleExpand(row.machineId)}
                            className="p-1 text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
                            aria-label="باز و بسته کردن جزئیات عملیات"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-4 h-4" />
                            ) : (
                              <ChevronLeft className="w-4 h-4" />
                            )}
                          </button>
                        </td>

                        <td className="py-2.5 px-3 align-top">
                          <div className="flex items-center gap-2">
                            <span className="fiori-ltr-code font-mono font-bold text-[var(--fiori-brand)]">
                              {row.machineCode}
                            </span>
                            <span className="text-[var(--fiori-text-muted)]">·</span>
                            <span className="font-semibold text-[var(--fiori-text-primary)]">
                              {row.machineName}
                            </span>
                          </div>
                          <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5 flex items-center gap-1.5 flex-wrap tabular-nums">
                            <span>{row.hallLocation}</span>
                            <span>·</span>
                            <span>{row.tonnageCapacity > 0 ? `${toPersianDigits(row.tonnageCapacity)} تن` : 'فاقد تناژ'}</span>
                            <span>·</span>
                            <span className={row.status === 'ACTIVE' ? 'text-[#16A34A] font-medium' : 'text-[#DC2626] font-medium'}>
                              {row.status === 'ACTIVE' ? 'فعال' : row.status}
                            </span>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 align-top max-w-xs">
                          <div className="text-[11px] text-[var(--fiori-text-primary)] font-mono leading-relaxed">
                            {row.dbCapabilityProcessTypes.length > 0
                              ? row.dbCapabilityProcessTypes.join(' · ')
                              : 'بدون قابلیت ثبت‌شده در دیتابیس'}
                          </div>
                          {row.missingDbSyncCapabilities.length > 0 && (
                            <div className="text-[11px] text-[#D97706] mt-0.5">
                              همگام‌نشده از فرم: <span className="font-mono">{row.missingDbSyncCapabilities.join(' · ')}</span>
                            </div>
                          )}
                        </td>

                        <td className="py-2.5 px-3 align-top tabular-nums">
                          <div className="font-semibold text-[var(--fiori-text-primary)]">
                            {toPersianDigits(row.assignedOperations.length)} عملیات تخصیص‌یافته
                          </div>
                          <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5 flex items-center gap-1.5 flex-wrap">
                            <span className="text-[#16A34A]">{toPersianDigits(row.compatibleOpsCount)} سازگار</span>
                            {row.syncNeededOpsCount > 0 && (
                              <>
                                <span>·</span>
                                <span className="text-[#D97706]">{toPersianDigits(row.syncNeededOpsCount)} نیاز به همگام‌سازی</span>
                              </>
                            )}
                            {row.errorOpsCount > 0 && (
                              <>
                                <span>·</span>
                                <span className="text-[#DC2626] font-semibold">{toPersianDigits(row.errorOpsCount)} مغایرت فنی</span>
                              </>
                            )}
                          </div>
                        </td>

                        <td className="py-2.5 px-3 align-top">
                          <div className={`inline-flex items-center gap-1.5 font-semibold ${meta.textClass}`}>
                            {row.overallStatus === 'COMPATIBLE' ? (
                              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                            ) : row.overallStatus === 'SYNC_NEEDED' ? (
                              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>{meta.label}</span>
                          </div>
                        </td>

                        <td className="py-2.5 px-3 align-top text-left">
                          <div className="flex items-center justify-end gap-2">
                            {hasFixable && (
                              <button
                                type="button"
                                disabled={resolvingKey !== null}
                                onClick={() => handleResolve({ machineId: row.machineId, key: `M-${row.machineId}` })}
                                className="sap-btn-emphasized px-2.5 py-1 text-[11px] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                              >
                                {resolvingKey === `M-${row.machineId}` ? 'در حال رفع...' : 'همگام‌سازی قابلیت‌ها'}
                              </button>
                            )}
                            {localMachine && onEditMachine && (
                              <button
                                type="button"
                                onClick={() => onEditMachine(localMachine)}
                                className="sap-btn-standard px-2.5 py-1 text-[11px] whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                ویرایش ماشین
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-[var(--fiori-bg-subtle)]/50">
                          <td colSpan={6} className="px-4 py-3 border-t border-[var(--fiori-border-subtle)]">
                            {row.assignedOperations.length === 0 ? (
                              <div className="text-[11px] text-[var(--fiori-text-muted)] py-1">
                                در حال حاضر هیچ مرحله مسیر تولید یا دستور کار فعالی به ماشین {row.machineCode} تخصیص داده نشده است.
                              </div>
                            ) : (
                              <div className="overflow-x-auto border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)]">
                                <table className="w-full text-right text-[11px] border-collapse">
                                  <thead>
                                    <tr className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]">
                                      <th className="py-2 px-2.5">منبع تخصیص</th>
                                      <th className="py-2 px-2.5">قطعه</th>
                                      <th className="py-2 px-2.5">عملیات تخصیص‌یافته</th>
                                      <th className="py-2 px-2.5">فرآیند مورد نیاز / ثبت‌شده</th>
                                      <th className="py-2 px-2.5">تناژ مورد نیاز</th>
                                      <th className="py-2 px-2.5">نتیجه تشخیص و شرح مغایرت</th>
                                      <th className="py-2 px-2.5 text-left">اقدام</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                                    {row.assignedOperations.map(op => {
                                      const opMeta = STATUS_META[op.status];
                                      const opKey = `${row.machineId}:${op.sourceType}:${op.sourceId}`;
                                      return (
                                        <tr key={opKey} className="hover:bg-[var(--fiori-bg-hover)]">
                                          <td className="py-2 px-2.5 whitespace-nowrap">
                                            <span className="font-semibold text-[var(--fiori-text-primary)]">
                                              {op.sourceType === 'MANUFACTURING_ORDER' ? 'دستور کار (MO)' : 'مسیر تولید'}
                                            </span>
                                            <span className="text-[var(--fiori-text-muted)] mx-1">·</span>
                                            <span className="font-mono fiori-ltr-code text-[var(--fiori-brand)]">
                                              {op.sourceRef}
                                            </span>
                                          </td>
                                          <td className="py-2 px-2.5">
                                            <span className="font-mono fiori-ltr-code font-semibold text-[var(--fiori-text-primary)]">
                                              {op.partCode}
                                            </span>
                                            <span className="text-[var(--fiori-text-muted)] mx-1">·</span>
                                            <span className="text-[var(--fiori-text-secondary)]">{op.partName}</span>
                                          </td>
                                          <td className="py-2 px-2.5">
                                            <span className="font-mono font-bold text-[var(--fiori-text-primary)]">
                                              {op.stepCode}
                                            </span>
                                            <span className="text-[var(--fiori-text-muted)] mx-1">·</span>
                                            <span className="text-[var(--fiori-text-primary)]">{op.stepName}</span>
                                          </td>
                                          <td className="py-2 px-2.5 font-mono whitespace-nowrap">
                                            <span className="font-semibold text-[var(--fiori-text-primary)]">
                                              {op.inferredProcessType}
                                            </span>
                                            {op.dbOperationProcessType &&
                                              op.dbOperationProcessType !== op.inferredProcessType && (
                                                <span className="text-[#DC2626] mr-1">
                                                  (دیتابیس: {op.dbOperationProcessType})
                                                </span>
                                              )}
                                          </td>
                                          <td className="py-2 px-2.5 font-mono tabular-nums whitespace-nowrap">
                                            {op.requiredTonnage > 0 ? `${formatNumber(op.requiredTonnage)} تن` : '—'}
                                          </td>
                                          <td className="py-2 px-2.5">
                                            <div className={`inline-flex items-center gap-1 font-semibold ${opMeta.textClass}`}>
                                              {op.status === 'COMPATIBLE' ? (
                                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                              ) : (
                                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                              )}
                                              <span>{opMeta.label}</span>
                                            </div>
                                            {op.reasons.length > 0 && (
                                              <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5 leading-relaxed">
                                                {op.reasons.join(' — ')}
                                              </div>
                                            )}
                                          </td>
                                          <td className="py-2 px-2.5 text-left whitespace-nowrap">
                                            {op.autoFixable ? (
                                              <button
                                                type="button"
                                                disabled={resolvingKey !== null}
                                                onClick={() =>
                                                  handleResolve({
                                                    machineId: row.machineId,
                                                    operationId: op.operationId,
                                                    sourceType: op.sourceType,
                                                    sourceId: op.sourceId,
                                                    key: opKey,
                                                  })
                                                }
                                                className="sap-btn-emphasized px-2 py-1 text-[11px] cursor-pointer disabled:opacity-50"
                                              >
                                                {resolvingKey === opKey ? 'در حال رفع...' : 'رفع مغایرت'}
                                              </button>
                                            ) : op.status === 'COMPATIBLE' ? (
                                              <span className="text-[var(--fiori-text-muted)]">تأییدشده</span>
                                            ) : (
                                              <span className="text-[#DC2626]">تغییر ماشین یا تعمیر</span>
                                            )}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
