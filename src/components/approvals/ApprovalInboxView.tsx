import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  XCircle,
  Clock,
  GitBranch,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react';
import {
  APPROVAL_DOCUMENT_TYPE_LABELS,
  APPROVAL_STATUS_LABELS,
  APPROVAL_STEP_DECISION_LABELS,
  type ApprovalDocumentType,
  type ApprovalOverviewDto,
  type ApprovalRequestDto,
  type ApprovalRequestStatus,
  type ApprovalRuleDto,
  type ApprovalStepRoleConfig,
} from '../../types/approvalWorkflow';
import {
  DataStateView,
  FioriDialog,
  FioriIconTabBar,
  FioriMessageStrip,
  FioriObjectStatus,
} from '../fiori/ui';
import { formatToJalali } from '../../utils/jalali';
import { formatNumber, toPersianDigits } from '../../utils/formatters';

type ApprovalTab = 'inbox' | 'rules';

const ALL_DOC_TYPES: ApprovalDocumentType[] = [
  'INVENTORY_REVERSAL',
  'COUNT_ADJUSTMENT',
  'PURCHASE_REQUISITION',
  'PO_APPROVAL',
  'MO_SCRAP_OVER_NORM',
];

function statusTone(status: ApprovalRequestStatus): 'critical' | 'positive' | 'negative' | 'info' | 'neutral' {
  switch (status) {
    case 'PENDING':
      return 'critical';
    case 'EXECUTED':
      return 'positive';
    case 'APPROVED':
      return 'info';
    case 'REJECTED':
      return 'negative';
    default:
      return 'neutral';
  }
}

interface ApprovalInboxViewProps {
  currentUserName?: string;
}

export const ApprovalInboxView: React.FC<ApprovalInboxViewProps> = ({ currentUserName }) => {
  const [activeTab, setActiveTab] = useState<ApprovalTab>('inbox');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);

  const [overview, setOverview] = useState<ApprovalOverviewDto | null>(null);
  const [requests, setRequests] = useState<ApprovalRequestDto[]>([]);
  const [rules, setRules] = useState<ApprovalRuleDto[]>([]);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>('PENDING');
  const [docTypeFilter, setDocTypeFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  // Decision modal
  const [decisionTarget, setDecisionTarget] = useState<{
    request: ApprovalRequestDto;
    decision: 'APPROVED' | 'REJECTED';
  } | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [decisionActorName, setDecisionActorName] = useState(currentUserName || 'مدیر تاییدکننده');
  const [submittingDecision, setSubmittingDecision] = useState(false);

  // Rule editor modal
  const [isRuleDialogOpen, setIsRuleDialogOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleCode, setRuleCode] = useState('');
  const [ruleName, setRuleName] = useState('');
  const [ruleDocType, setRuleDocType] = useState<ApprovalDocumentType>('PO_APPROVAL');
  const [ruleDescription, setRuleDescription] = useState('');
  const [rulePriority, setRulePriority] = useState<number>(100);
  const [ruleAlwaysRequire, setRuleAlwaysRequire] = useState(false);
  const [ruleMinAmountToman, setRuleMinAmountToman] = useState('');
  const [ruleMinScrapPercent, setRuleMinScrapPercent] = useState('');
  const [ruleMinAbsVarianceQty, setRuleMinAbsVarianceQty] = useState('');
  const [ruleStepCount, setRuleStepCount] = useState<number>(1);
  const [ruleStepRoles, setRuleStepRoles] = useState<ApprovalStepRoleConfig[]>([
    { stepNumber: 1, roleLabel: 'مدیر تولید / تدارکات' },
  ]);
  const [savingRule, setSavingRule] = useState(false);

  const [selectedRequest, setSelectedRequest] = useState<ApprovalRequestDto | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const reqParams = new URLSearchParams();
      if (statusFilter !== 'ALL') reqParams.set('status', statusFilter);
      if (docTypeFilter !== 'ALL') reqParams.set('documentType', docTypeFilter);
      if (searchQuery.trim()) reqParams.set('search', searchQuery.trim());

      const [ovRes, rqRes, rlRes] = await Promise.all([
        fetch('/api/approvals/overview').then(r => r.json()),
        fetch(`/api/approvals/requests?${reqParams.toString()}`).then(r => r.json()),
        fetch('/api/approvals/rules').then(r => r.json()),
      ]);
      if (!ovRes.success || !rqRes.success || !rlRes.success) {
        throw new Error(ovRes.error || rqRes.error || rlRes.error || 'خطا در دریافت اطلاعات کارتابل تایید.');
      }
      setOverview(ovRes.data);
      setRequests(Array.isArray(rqRes.data) ? rqRes.data : []);
      setRules(Array.isArray(rlRes.data) ? rlRes.data : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ارتباط با سرور کارتابل تایید.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, docTypeFilter, searchQuery]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (currentUserName?.trim()) {
      setDecisionActorName(currentUserName.trim());
    }
  }, [currentUserName]);

  const handleStepCountChange = (count: number) => {
    const safe = Math.min(Math.max(count, 1), 5);
    setRuleStepCount(safe);
    const defaults = ['سرپرست واحد', 'مدیر تولید / تدارکات', 'مدیر کارخانه', 'مدیر مالی', 'مدیرعامل'];
    setRuleStepRoles(prev => {
      const next: ApprovalStepRoleConfig[] = [];
      for (let i = 1; i <= safe; i += 1) {
        const found = prev.find(r => r.stepNumber === i);
        next.push({ stepNumber: i, roleLabel: found?.roleLabel || defaults[i - 1] || `تاییدکننده ${i}` });
      }
      return next;
    });
  };

  const openNewRuleDialog = () => {
    setEditingRuleId(null);
    setRuleCode('');
    setRuleName('');
    setRuleDocType('PO_APPROVAL');
    setRuleDescription('');
    setRulePriority(100);
    setRuleAlwaysRequire(false);
    setRuleMinAmountToman('');
    setRuleMinScrapPercent('');
    setRuleMinAbsVarianceQty('');
    setRuleStepCount(1);
    setRuleStepRoles([{ stepNumber: 1, roleLabel: 'مدیر تولید / تدارکات' }]);
    setIsRuleDialogOpen(true);
  };

  const openEditRuleDialog = (rule: ApprovalRuleDto) => {
    setEditingRuleId(rule.id);
    setRuleCode(rule.code);
    setRuleName(rule.name);
    setRuleDocType(rule.documentType);
    setRuleDescription(rule.description || '');
    setRulePriority(rule.priority);
    setRuleAlwaysRequire(rule.alwaysRequire);
    setRuleMinAmountToman(rule.minAmountToman != null ? String(rule.minAmountToman) : '');
    setRuleMinScrapPercent(rule.minScrapPercent != null ? String(rule.minScrapPercent) : '');
    setRuleMinAbsVarianceQty(rule.minAbsVarianceQty != null ? String(rule.minAbsVarianceQty) : '');
    setRuleStepCount(rule.requiredSteps);
    setRuleStepRoles(rule.stepRoles.length > 0 ? rule.stepRoles : [{ stepNumber: 1, roleLabel: 'مدیر تاییدکننده' }]);
    setIsRuleDialogOpen(true);
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRule(true);
    setNotice(null);
    try {
      const payload = {
        code: ruleCode.trim(),
        name: ruleName.trim(),
        documentType: ruleDocType,
        description: ruleDescription.trim() || null,
        priority: Number(rulePriority) || 100,
        alwaysRequire: ruleAlwaysRequire,
        minAmountToman: ruleMinAmountToman.trim() ? Number(ruleMinAmountToman) : null,
        minScrapPercent: ruleMinScrapPercent.trim() ? Number(ruleMinScrapPercent) : null,
        minAbsVarianceQty: ruleMinAbsVarianceQty.trim() ? Number(ruleMinAbsVarianceQty) : null,
        requiredSteps: ruleStepCount,
        stepRoles: ruleStepRoles.slice(0, ruleStepCount),
        updatedByName: decisionActorName.trim() || 'مدیر سیستم',
      };
      const url = editingRuleId ? `/api/approvals/rules/${encodeURIComponent(editingRuleId)}` : '/api/approvals/rules';
      const method = editingRuleId ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).then(r => r.json());
      if (!res.success) {
        throw new Error(res.error || 'خطا در ذخیره قانون تایید.');
      }
      setNotice({ tone: 'success', text: `قانون «${res.data.name}» با موفقیت ذخیره شد.` });
      setIsRuleDialogOpen(false);
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ذخیره قانون.' });
    } finally {
      setSavingRule(false);
    }
  };

  const handleToggleRule = async (rule: ApprovalRuleDto) => {
    setNotice(null);
    try {
      const res = await fetch(`/api/approvals/rules/${encodeURIComponent(rule.id)}/toggle`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !rule.isActive, actorName: decisionActorName.trim() || 'مدیر سیستم' }),
      }).then(r => r.json());
      if (!res.success) {
        throw new Error(res.error || 'تغییر وضعیت قانون ناموفق بود.');
      }
      setNotice({
        tone: 'success',
        text: `قانون «${rule.name}» ${!rule.isActive ? 'فعال' : 'غیرفعال'} شد.`,
      });
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در تغییر وضعیت قانون.' });
    }
  };

  const handleSubmitDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!decisionTarget) return;
    if (decisionTarget.decision === 'REJECTED' && !decisionReason.trim()) {
      setNotice({ tone: 'warning', text: 'برای رد درخواست، ذکر دلیل الزامی است.' });
      return;
    }
    setSubmittingDecision(true);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/approvals/requests/${encodeURIComponent(decisionTarget.request.id)}/decide`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            decision: decisionTarget.decision,
            reason: decisionReason.trim(),
            actorName: decisionActorName.trim() || 'مدیر تاییدکننده',
            expectedVersion: decisionTarget.request.version,
          }),
        },
      ).then(r => r.json());
      if (!res.success) {
        throw new Error(res.error || 'ثبت تصمیم در کارتابل ناموفق بود.');
      }
      const msg = res.executed
        ? `درخواست ${decisionTarget.request.requestNumber} تایید نهایی شد و سند به‌صورت اتمیک اجرا گردید.`
        : decisionTarget.decision === 'REJECTED'
          ? `درخواست ${decisionTarget.request.requestNumber} رد شد و هیچ تغییری در اسناد اعمال نشد.`
          : `مرحله فعلی درخواست ${decisionTarget.request.requestNumber} تایید و به مرحله بعدی ارجاع شد.`;
      setNotice({ tone: 'success', text: msg });
      setDecisionTarget(null);
      setDecisionReason('');
      setSelectedRequest(null);
      await loadAll();
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof Error ? err.message : 'خطا در ثبت تصمیم تایید.' });
    } finally {
      setSubmittingDecision(false);
    }
  };

  const kpis = useMemo(() => ([
    {
      label: 'منتظر تایید',
      value: overview?.pendingCount ?? 0,
      icon: Clock,
      tone: 'text-[#b45309]',
    },
    {
      label: 'تایید و اجرا شده',
      value: overview?.executedCount ?? 0,
      icon: CheckCircle2,
      tone: 'text-[#107e3e]',
    },
    {
      label: 'رد شده',
      value: overview?.rejectedCount ?? 0,
      icon: XCircle,
      tone: 'text-[#bb0000]',
    },
    {
      label: 'قوانین فعال',
      value: overview?.activeRulesCount ?? 0,
      sub: overview ? `از ${toPersianDigits(overview.totalRulesCount)} قانون` : undefined,
      icon: ShieldCheck,
      tone: 'text-[#0a6ed1]',
    },
  ]), [overview]);

  return (
    <div className="space-y-4 font-sans text-right" dir="rtl">
      {/* Header */}
      <div className="sap-card p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <div className="w-9 h-9 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] flex items-center justify-center shrink-0">
              <ClipboardCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[var(--fiori-text-primary)]">
                کارتابل تایید و موتور قوانین گردش‌کار (Approval Workflow)
              </h2>
              <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
                بررسی درخواست‌های حساس انبار، تدارکات و تولید و تنظیم آستانه‌های تایید چندمرحله‌ای
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-end lg:self-auto">
            <button
              type="button"
              onClick={loadAll}
              className="sap-btn-default inline-flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>بروزرسانی</span>
            </button>
            <button
              type="button"
              onClick={openNewRuleDialog}
              className="sap-btn-emphasized inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>تعریف قانون تایید جدید</span>
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {kpis.map(item => {
            const Icon = item.icon;
            return (
              <div
                key={item.label}
                className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] px-3.5 py-3"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-[var(--fiori-text-secondary)]">
                  <span>{item.label}</span>
                  <Icon className={`w-4 h-4 ${item.tone}`} />
                </div>
                <div className="mt-1.5 flex items-baseline gap-2">
                  <span className={`text-xl font-bold tabular-nums ${item.tone}`}>
                    {toPersianDigits(item.value)}
                  </span>
                  {item.sub && (
                    <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                      {item.sub}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <FioriIconTabBar
          activeTab={activeTab}
          onChange={id => setActiveTab(id as ApprovalTab)}
          tabs={[
            {
              id: 'inbox',
              label: 'کارتابل درخواست‌های منتظر تایید',
              count: overview?.pendingCount ?? 0,
            },
            {
              id: 'rules',
              label: 'تنظیم قوانین و آستانه‌های تایید',
              count: overview?.totalRulesCount ?? 0,
            },
          ]}
        />
      </div>

      {notice && (
        <FioriMessageStrip tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}
        </FioriMessageStrip>
      )}

      {activeTab === 'inbox' && (
        <div className="sap-card p-4 space-y-3.5">
          {/* Filters */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="جستجو بر اساس شماره درخواست، سند یا کاربر..."
                className="fiori-input w-full pr-8 pl-3 py-1.5 text-xs"
              />
            </div>
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="fiori-input px-3 py-1.5 text-xs"
            >
              <option value="ALL">همه وضعیت‌ها</option>
              <option value="PENDING">منتظر تایید</option>
              <option value="EXECUTED">تایید و اجرا شده</option>
              <option value="APPROVED">تایید شده (در انتظار اجرا)</option>
              <option value="REJECTED">رد شده</option>
              <option value="CANCELLED">لغو شده</option>
            </select>
            <select
              value={docTypeFilter}
              onChange={e => setDocTypeFilter(e.target.value)}
              className="fiori-input px-3 py-1.5 text-xs"
            >
              <option value="ALL">همه انواع سند</option>
              {ALL_DOC_TYPES.map(dt => (
                <option key={dt} value={dt}>
                  {APPROVAL_DOCUMENT_TYPE_LABELS[dt]}
                </option>
              ))}
            </select>
          </div>

          <DataStateView
            loading={loading}
            error={error}
            onRetry={loadAll}
            isEmpty={!loading && !error && requests.length === 0}
            emptyTitle="درخواستی در کارتابل یافت نشد"
            emptyDescription="در حال حاضر هیچ درخواست تایید فعالی با فیلترهای انتخابی وجود ندارد."
          >
            <div className="overflow-x-auto border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
              <table className="w-full text-xs">
                <thead className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]">
                  <tr>
                    <th className="text-right font-semibold px-3 py-2.5">شماره درخواست</th>
                    <th className="text-right font-semibold px-3 py-2.5">نوع سند</th>
                    <th className="text-right font-semibold px-3 py-2.5">شرح و سند مرجع</th>
                    <th className="text-right font-semibold px-3 py-2.5">آستانه ماشه</th>
                    <th className="text-right font-semibold px-3 py-2.5">پیشرفت زنجیره</th>
                    <th className="text-right font-semibold px-3 py-2.5">درخواست‌دهنده / تاریخ</th>
                    <th className="text-right font-semibold px-3 py-2.5">وضعیت</th>
                    <th className="text-left font-semibold px-3 py-2.5">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-default)]">
                  {requests.map(req => (
                    <tr key={req.id} className="hover:bg-[var(--fiori-bg-subtle)]/60">
                      <td className="px-3 py-2.5 font-mono tabular-nums font-bold text-[var(--fiori-brand)]">
                        {req.requestNumber}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--fiori-text-primary)]">
                        {APPROVAL_DOCUMENT_TYPE_LABELS[req.documentType]}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-[var(--fiori-text-primary)]">{req.summaryTitle}</div>
                        {req.summaryDescription && (
                          <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                            {req.summaryDescription}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums text-[var(--fiori-text-secondary)]">
                        {req.thresholdMetricValue != null ? (
                          <div>
                            <div className="font-semibold text-[var(--fiori-text-primary)]">
                              {formatNumber(req.thresholdMetricValue)}
                            </div>
                            <div className="text-[10px]">
                              {req.thresholdMetricLabel || 'آستانه'}: {req.ruleThresholdValue != null ? formatNumber(req.ruleThresholdValue) : '-'}
                            </div>
                          </div>
                        ) : (
                          'الزامی'
                        )}
                      </td>
                      <td className="px-3 py-2.5 tabular-nums">
                        <span className="font-semibold text-[var(--fiori-text-primary)]">
                          گام {toPersianDigits(req.currentStep)} از {toPersianDigits(req.totalSteps)}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="text-[var(--fiori-text-primary)]">{req.requesterName}</div>
                        <div className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                          {formatToJalali(req.requestedAt)}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <FioriObjectStatus
                          tone={statusTone(req.status)}
                          label={APPROVAL_STATUS_LABELS[req.status]}
                        />
                        {req.executionError && (
                          <div className="text-[10px] text-[#bb0000] mt-1 max-w-[180px] truncate" title={req.executionError}>
                            {req.executionError}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-left">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedRequest(req)}
                            className="sap-btn-default px-2.5 py-1 text-[11px] cursor-pointer"
                          >
                            جزئیات
                          </button>
                          {req.status === 'PENDING' && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setDecisionReason('');
                                  setDecisionTarget({ request: req, decision: 'APPROVED' });
                                }}
                                className="px-2.5 py-1 text-[11px] font-semibold rounded-[var(--fiori-radius-sm)] bg-[#eef8f2] text-[#107e3e] border border-[#b5e0c6] hover:bg-[#ddf0e5] cursor-pointer"
                              >
                                تایید
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setDecisionReason('');
                                  setDecisionTarget({ request: req, decision: 'REJECTED' });
                                }}
                                className="px-2.5 py-1 text-[11px] font-semibold rounded-[var(--fiori-radius-sm)] bg-[#fef2f2] text-[#bb0000] border border-[#fecaca] hover:bg-[#fee2e2] cursor-pointer"
                              >
                                رد
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </DataStateView>
        </div>
      )}

      {activeTab === 'rules' && (
        <div className="sap-card p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-xs text-[var(--fiori-text-secondary)]">
              <Settings2 className="w-4 h-4 text-[var(--fiori-brand)]" />
              <span>
                اگر برای یک نوع سند هیچ قانون فعالی تعریف نشده باشد یا آستانه رد نشود، عملیات بدون توقف و به‌صورت مستقیم اجرا می‌گردد.
              </span>
            </div>
          </div>

          <DataStateView
            loading={loading}
            error={error}
            onRetry={loadAll}
            isEmpty={!loading && !error && rules.length === 0}
            emptyTitle="هنوز قانون تاییدی تعریف نشده است"
            emptyDescription="برای کنترل اسناد حساس (ابطال، تعدیل انبارگردانی، PR، PO یا ضایعات بیش از نرم)، اولین قانون را تعریف کنید."
          >
            <div className="overflow-x-auto border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
              <table className="w-full text-xs">
                <thead className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]">
                  <tr>
                    <th className="text-right font-semibold px-3 py-2.5">کد</th>
                    <th className="text-right font-semibold px-3 py-2.5">نام قانون</th>
                    <th className="text-right font-semibold px-3 py-2.5">نوع سند</th>
                    <th className="text-right font-semibold px-3 py-2.5">شرایط آستانه</th>
                    <th className="text-right font-semibold px-3 py-2.5">مراحل تایید</th>
                    <th className="text-right font-semibold px-3 py-2.5">وضعیت</th>
                    <th className="text-left font-semibold px-3 py-2.5">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-default)]">
                  {rules.map(rule => (
                    <tr key={rule.id} className="hover:bg-[var(--fiori-bg-subtle)]/60">
                      <td className="px-3 py-2.5 font-mono text-[var(--fiori-text-primary)]">{rule.code}</td>
                      <td className="px-3 py-2.5">
                        <div className="font-bold text-[var(--fiori-text-primary)]">{rule.name}</div>
                        {rule.description && (
                          <div className="text-[11px] text-[var(--fiori-text-secondary)]">{rule.description}</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">{APPROVAL_DOCUMENT_TYPE_LABELS[rule.documentType]}</td>
                      <td className="px-3 py-2.5 tabular-nums text-[var(--fiori-text-secondary)]">
                        {rule.alwaysRequire ? (
                          <span>همه موارد (الزامی)</span>
                        ) : (
                          <div className="space-y-0.5">
                            {rule.minAmountToman != null && (
                              <div>مبلغ ≥ {formatNumber(rule.minAmountToman)} تومان</div>
                            )}
                            {rule.minScrapPercent != null && (
                              <div>ضایعات ≥ {toPersianDigits(rule.minScrapPercent)}٪</div>
                            )}
                            {rule.minAbsVarianceQty != null && (
                              <div>قدر مطلق تعداد ≥ {formatNumber(rule.minAbsVarianceQty)}</div>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-1 flex-wrap text-[11px]">
                          <GitBranch className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] shrink-0" />
                          <span>
                            {toPersianDigits(rule.requiredSteps)} مرحله ({rule.stepRoles.map(s => s.roleLabel).join(' ← ')})
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <FioriObjectStatus
                          tone={rule.isActive ? 'positive' : 'neutral'}
                          label={rule.isActive ? 'فعال' : 'غیرفعال'}
                        />
                      </td>
                      <td className="px-3 py-2.5 text-left">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditRuleDialog(rule)}
                            className="sap-btn-default px-2.5 py-1 text-[11px] cursor-pointer"
                          >
                            ویرایش
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleRule(rule)}
                            className="sap-btn-default px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            title={rule.isActive ? 'غیرفعال کردن قانون' : 'فعال کردن قانون'}
                          >
                            {rule.isActive ? (
                              <ToggleRight className="w-4 h-4 text-[#107e3e]" />
                            ) : (
                              <ToggleLeft className="w-4 h-4 text-[var(--fiori-text-secondary)]" />
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </DataStateView>
        </div>
      )}

      {/* Details Dialog */}
      {selectedRequest && (
        <FioriDialog
          isOpen={Boolean(selectedRequest)}
          onClose={() => setSelectedRequest(null)}
          title={`جزئیات درخواست ${selectedRequest.requestNumber}`}
          size="lg"
        >
          <div className="space-y-4 text-xs text-right" dir="rtl">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)]">
              <div>
                <div className="text-[var(--fiori-text-secondary)]">نوع سند</div>
                <div className="font-bold mt-0.5">{APPROVAL_DOCUMENT_TYPE_LABELS[selectedRequest.documentType]}</div>
              </div>
              <div>
                <div className="text-[var(--fiori-text-secondary)]">وضعیت فعلی</div>
                <div className="mt-0.5">
                  <FioriObjectStatus
                    tone={statusTone(selectedRequest.status)}
                    label={APPROVAL_STATUS_LABELS[selectedRequest.status]}
                  />
                </div>
              </div>
              <div>
                <div className="text-[var(--fiori-text-secondary)]">درخواست‌دهنده</div>
                <div className="font-semibold mt-0.5">{selectedRequest.requesterName}</div>
              </div>
              <div>
                <div className="text-[var(--fiori-text-secondary)]">تاریخ ثبت</div>
                <div className="font-semibold mt-0.5 tabular-nums">{formatToJalali(selectedRequest.requestedAt)}</div>
              </div>
            </div>

            <div>
              <h4 className="font-bold text-[var(--fiori-text-primary)] mb-2">تاریخچه مراحل تایید (Audit Trail)</h4>
              <div className="space-y-2">
                {selectedRequest.steps.map(step => (
                  <div
                    key={step.id}
                    className="p-2.5 border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] flex items-start justify-between gap-3"
                  >
                    <div>
                      <div className="font-bold">
                        گام {toPersianDigits(step.stepNumber)} — {step.approverRoleLabel}
                      </div>
                      <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                        {step.approverName ? `تصمیم‌گیرنده: ${step.approverName}` : 'هنوز بررسی نشده است'}
                        {step.decidedAt ? ` · ${formatToJalali(step.decidedAt)}` : ''}
                      </div>
                      {step.reason && (
                        <div className="text-[11px] text-[var(--fiori-text-primary)] mt-1">
                          توضیحات: {step.reason}
                        </div>
                      )}
                    </div>
                    <FioriObjectStatus
                      tone={
                        step.decision === 'APPROVED'
                          ? 'positive'
                          : step.decision === 'REJECTED'
                            ? 'negative'
                            : 'critical'
                      }
                      label={APPROVAL_STEP_DECISION_LABELS[step.decision]}
                    />
                  </div>
                ))}
              </div>
            </div>

            {selectedRequest.executionResultJson && (
              <div className="p-3 border border-[#b5e0c6] bg-[#f2f9f5] rounded-[var(--fiori-radius-sm)]">
                <div className="font-bold text-[#107e3e] mb-1">نتیجه اجرای اتمیک سند</div>
                <pre className="text-[11px] font-mono text-left overflow-x-auto" dir="ltr">
                  {JSON.stringify(selectedRequest.executionResultJson, null, 2)}
                </pre>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--fiori-border-default)]">
              <button
                type="button"
                onClick={() => setSelectedRequest(null)}
                className="sap-btn-default px-3.5 py-1.5 cursor-pointer"
              >
                بستن
              </button>
              {selectedRequest.status === 'PENDING' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setDecisionReason('');
                      setDecisionTarget({ request: selectedRequest, decision: 'REJECTED' });
                    }}
                    className="px-3.5 py-1.5 rounded-[var(--fiori-radius-sm)] font-semibold bg-[#fef2f2] text-[#bb0000] border border-[#fecaca] cursor-pointer"
                  >
                    رد درخواست
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDecisionReason('');
                      setDecisionTarget({ request: selectedRequest, decision: 'APPROVED' });
                    }}
                    className="sap-btn-emphasized px-3.5 py-1.5 cursor-pointer"
                  >
                    تایید گام فعلی
                  </button>
                </>
              )}
            </div>
          </div>
        </FioriDialog>
      )}

      {/* Approve / Reject Decision Dialog */}
      {decisionTarget && (
        <FioriDialog
          isOpen={Boolean(decisionTarget)}
          onClose={() => setDecisionTarget(null)}
          title={
            decisionTarget.decision === 'APPROVED'
              ? `تایید درخواست ${decisionTarget.request.requestNumber}`
              : `رد درخواست ${decisionTarget.request.requestNumber}`
          }
          size="md"
        >
          <form onSubmit={handleSubmitDecision} className="space-y-3.5 text-xs text-right" dir="rtl">
            <p className="text-[var(--fiori-text-secondary)]">
              {decisionTarget.decision === 'APPROVED'
                ? `گام ${toPersianDigits(decisionTarget.request.currentStep)} از ${toPersianDigits(decisionTarget.request.totalSteps)} بررسی می‌شود. در صورت تایید گام نهایی، سند به‌صورت اتمیک اجرا خواهد شد.`
                : 'با رد این درخواست، فرآیند متوقف می‌شود و هیچ تغییری در موجودی یا اسناد سیستم ثبت نمی‌گردد.'}
            </p>
            <div>
              <label className="block font-semibold mb-1">نام اقدام‌کننده (ثبت در تاریخچه ممیزی)</label>
              <input
                type="text"
                required
                value={decisionActorName}
                onChange={e => setDecisionActorName(e.target.value)}
                className="fiori-input w-full px-3 py-1.5"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                دلیل / یادداشت {decisionTarget.decision === 'REJECTED' ? '(الزامی)' : '(اختیاری)'}
              </label>
              <textarea
                rows={3}
                required={decisionTarget.decision === 'REJECTED'}
                value={decisionReason}
                onChange={e => setDecisionReason(e.target.value)}
                placeholder="علت تایید یا رد را بنویسید..."
                className="fiori-input w-full px-3 py-1.5"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--fiori-border-default)]">
              <button
                type="button"
                onClick={() => setDecisionTarget(null)}
                className="sap-btn-default px-3.5 py-1.5 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={submittingDecision}
                className={`px-4 py-1.5 rounded-[var(--fiori-radius-sm)] font-bold cursor-pointer ${
                  decisionTarget.decision === 'APPROVED'
                    ? 'sap-btn-emphasized'
                    : 'bg-[#bb0000] text-white hover:bg-[#990000]'
                }`}
              >
                {submittingDecision
                  ? 'در حال ثبت...'
                  : decisionTarget.decision === 'APPROVED'
                    ? 'ثبت تایید'
                    : 'ثبت رد درخواست'}
              </button>
            </div>
          </form>
        </FioriDialog>
      )}

      {/* Create / Edit Rule Dialog */}
      {isRuleDialogOpen && (
        <FioriDialog
          isOpen={isRuleDialogOpen}
          onClose={() => setIsRuleDialogOpen(false)}
          title={editingRuleId ? 'ویرایش قانون گردش‌کار تایید' : 'تعریف قانون گردش‌کار تایید جدید'}
          size="lg"
        >
          <form onSubmit={handleSaveRule} className="space-y-3.5 text-xs text-right" dir="rtl">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold mb-1">کد یکتای قانون (انگلیسی)</label>
                <input
                  type="text"
                  required
                  value={ruleCode}
                  onChange={e => setRuleCode(e.target.value)}
                  placeholder="مثلاً PO_OVER_50M"
                  className="fiori-input w-full px-3 py-1.5 font-mono"
                  dir="ltr"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">نوع سند مشمول</label>
                <select
                  value={ruleDocType}
                  onChange={e => setRuleDocType(e.target.value as ApprovalDocumentType)}
                  className="fiori-input w-full px-3 py-1.5"
                >
                  {ALL_DOC_TYPES.map(dt => (
                    <option key={dt} value={dt}>
                      {APPROVAL_DOCUMENT_TYPE_LABELS[dt]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1">عنوان قانون</label>
                <input
                  type="text"
                  required
                  value={ruleName}
                  onChange={e => setRuleName(e.target.value)}
                  placeholder="مثلاً تایید دو مرحله‌ای سفارش خرید بالای ۵۰ میلیون تومان"
                  className="fiori-input w-full px-3 py-1.5"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold mb-1">شرح قانون (اختیاری)</label>
                <input
                  type="text"
                  value={ruleDescription}
                  onChange={e => setRuleDescription(e.target.value)}
                  className="fiori-input w-full px-3 py-1.5"
                />
              </div>
            </div>

            <div className="p-3 border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] space-y-2.5">
              <label className="inline-flex items-center gap-2 font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={ruleAlwaysRequire}
                  onChange={e => setRuleAlwaysRequire(e.target.checked)}
                  className="w-4 h-4 accent-[var(--fiori-brand)]"
                />
                <span>الزام تایید برای همه اسناد این نوع (بدون در نظر گرفتن آستانه عددی)</span>
              </label>

              {!ruleAlwaysRequire && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block font-semibold mb-1">حداقل مبلغ (تومان)</label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={ruleMinAmountToman}
                      onChange={e => setRuleMinAmountToman(e.target.value)}
                      placeholder="مثلاً 50000000"
                      className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">حداقل درصد ضایعات (%)</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="any"
                      value={ruleMinScrapPercent}
                      onChange={e => setRuleMinScrapPercent(e.target.value)}
                      placeholder="مثلاً 5"
                      className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-1">حداقل مغایرت / تعداد</label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      value={ruleMinAbsVarianceQty}
                      onChange={e => setRuleMinAbsVarianceQty(e.target.value)}
                      placeholder="مثلاً 10"
                      className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold mb-1">تعداد مراحل تایید (۱ تا ۵)</label>
                <select
                  value={ruleStepCount}
                  onChange={e => handleStepCountChange(Number(e.target.value))}
                  className="fiori-input w-full px-3 py-1.5"
                >
                  {[1, 2, 3, 4, 5].map(n => (
                    <option key={n} value={n}>
                      {toPersianDigits(n)} مرحله‌ای
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">اولویت ارزیابی (عدد کمتر = اولویت بالاتر)</label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={rulePriority}
                  onChange={e => setRulePriority(Number(e.target.value))}
                  className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-semibold">عنوان نقش تاییدکننده در هر مرحله</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {ruleStepRoles.slice(0, ruleStepCount).map((sr, idx) => (
                  <div key={sr.stepNumber} className="flex items-center gap-2">
                    <span className="text-[11px] font-bold text-[var(--fiori-text-secondary)] w-14 shrink-0 tabular-nums">
                      گام {toPersianDigits(sr.stepNumber)}:
                    </span>
                    <input
                      type="text"
                      required
                      value={sr.roleLabel}
                      onChange={e =>
                        setRuleStepRoles(prev =>
                          prev.map((item, i) => (i === idx ? { ...item, roleLabel: e.target.value } : item)),
                        )
                      }
                      className="fiori-input w-full px-2.5 py-1.5"
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--fiori-border-default)]">
              <button
                type="button"
                onClick={() => setIsRuleDialogOpen(false)}
                className="sap-btn-default px-3.5 py-1.5 cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                disabled={savingRule}
                className="sap-btn-emphasized px-4 py-1.5 cursor-pointer"
              >
                {savingRule ? 'در حال ذخیره...' : 'ذخیره قانون'}
              </button>
            </div>
          </form>
        </FioriDialog>
      )}
    </div>
  );
};
