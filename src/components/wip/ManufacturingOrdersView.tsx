import React, { useEffect, useState } from 'react';
import {
  Layers,
  Plus,
  Play,
  CheckCircle2,
  ArrowRightLeft,
  Scale,
  ChevronDown,
  ChevronUp,
  Trash2,
  MapPin,
  Cpu,
  Hammer,
  PackagePlus,
  Flag,
} from 'lucide-react';
import {
  ManufacturingOrder,
  ManufacturingOperation,
} from '../../types/productionWip';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import {
  getProductionStatusRank,
  isCompletedProductionStatus,
  isCancelledProductionStatus,
} from '../../utils/productionOrderSort';
import { TableSkeleton } from '../ui/Skeleton';
import { useErpRouter } from '../../context/RouterContext';
import { usePersistedExpandMap } from '../../hooks/usePersistedCollapse';
import {
  FioriDynamicPage,
  FioriFilterBar,
  FioriMessageStrip,
  FioriObjectStatus,
  FioriToolbar,
} from '../fiori/ui';
import { EmptyState } from '../common/EmptyState';
import {
  CompleteOperationModal,
  type CompleteOperationTarget,
} from './CompleteOperationModal';

interface ManufacturingOrdersViewProps {
  orders: ManufacturingOrder[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onOpenCreateMo: () => void;
  onOpenInput: (operation: ManufacturingOperation) => void;
  onOpenProduction: (operation: ManufacturingOperation) => void;
  onOpenTransfer: (mo: ManufacturingOrder, operation: ManufacturingOperation) => void;
  onOpenReconciliation: (moId: string) => void;
  onOpenLoadMaterial?: (mo: ManufacturingOrder) => void;
  onRequestDeleteRollback?: (mo: ManufacturingOrder) => void;
  initialSearchQuery?: string;
  embeddedInParent?: boolean;
}

export const ManufacturingOrdersView: React.FC<ManufacturingOrdersViewProps> = ({
  orders,
  loading,
  onRefresh,
  onOpenCreateMo,
  onOpenProduction,
  onOpenTransfer,
  onOpenReconciliation,
  onOpenLoadMaterial,
  onRequestDeleteRollback,
  initialSearchQuery,
  embeddedInParent = false,
}) => {
  const { traceDocument, navigate } = useErpRouter();
  const [searchTerm, setSearchTerm] = useState(initialSearchQuery || '');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [hideCompleted, setHideCompleted] = useState<boolean>(false);
  const [sortOrder, setSortOrder] = useState<'NEWEST' | 'OLDEST'>('NEWEST');
  const [completeOpTarget, setCompleteOpTarget] = useState<CompleteOperationTarget | null>(null);
  const [completeBanner, setCompleteBanner] = useState<string | null>(null);
  const {
    isExpanded: isMoExpanded,
    setExpanded: setMoExpanded,
    toggle: toggleMoExpanded,
    expandAll: expandAllMos,
    collapseAll: collapseAllMos,
    expandedCount: expandedMosCount,
  } = usePersistedExpandMap('wip_orders_expanded', {});

  useEffect(() => {
    if (!embeddedInParent && initialSearchQuery !== undefined) {
      setSearchTerm(initialSearchQuery);
    }
  }, [initialSearchQuery, embeddedInParent]);

  // Auto-expand when a targeted MO/MP search narrows the view to 1-3 orders
  useEffect(() => {
    const activeQuery = (embeddedInParent ? initialSearchQuery : searchTerm) || '';
    if (activeQuery.trim() && orders.length > 0 && orders.length <= 3) {
      orders.forEach(o => setMoExpanded(o.id, true));
    }
  }, [initialSearchQuery, searchTerm, embeddedInParent, orders, setMoExpanded]);

  if (loading && orders.length === 0) {
    return <TableSkeleton rows={6} columns={6} theme="light" />;
  }

  const completedCount = orders.filter(
    o => isCompletedProductionStatus(o.status) || isCancelledProductionStatus(o.status),
  ).length;
  const activeCount = orders.length - completedCount;

  const sortDir = sortOrder === 'NEWEST' ? -1 : 1;
  const filteredOrders = orders
    .filter(mo => {
      if (
        hideCompleted &&
        statusFilter === 'ALL' &&
        (isCompletedProductionStatus(mo.status) || isCancelledProductionStatus(mo.status))
      ) {
        return false;
      }
      if (statusFilter === 'ACTIVE') {
        if (isCompletedProductionStatus(mo.status) || isCancelledProductionStatus(mo.status)) {
          return false;
        }
      } else if (statusFilter !== 'ALL' && mo.status !== statusFilter) {
        return false;
      }
      if (!embeddedInParent && searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const matchesMo = mo.moNumber.toLowerCase().includes(q);
        const matchesPartName = mo.partName.toLowerCase().includes(q);
        const matchesPartCode = mo.partCode.toLowerCase().includes(q);
        const matchesNotes = mo.notes ? mo.notes.toLowerCase().includes(q) : false;
        const matchesPlan = String((mo as any).planNumber || '').toLowerCase().includes(q);
        if (!matchesMo && !matchesPartName && !matchesPartCode && !matchesNotes && !matchesPlan) {
          return false;
        }
      }
      return true;
    })
    .slice()
    .sort((a, b) => {
      const rankDiff = getProductionStatusRank(a.status) - getProductionStatusRank(b.status);
      if (rankDiff !== 0) return rankDiff;
      const tA = new Date(a.createdAt || a.startDate || 0).getTime();
      const tB = new Date(b.createdAt || b.startDate || 0).getTime();
      if (tA !== tB) return (tA - tB) * sortDir;
      return a.moNumber.localeCompare(b.moNumber, 'en', { numeric: true }) * sortDir;
    });

  const statusMeta: Record<
    string,
    { label: string; tone: 'positive' | 'critical' | 'negative' | 'info' | 'brand' | 'neutral' }
  > = {
    PLANNED: { label: 'برنامه‌ریزی‌شده', tone: 'neutral' },
    RELEASED: { label: 'صادرشده به سالن', tone: 'info' },
    IN_PROGRESS: { label: 'در جریان ساخت', tone: 'critical' },
    COMPLETED: { label: 'تکمیل‌شده', tone: 'positive' },
    CANCELLED: { label: 'لغوشده', tone: 'negative' },
  };

  const ordersListContent = (
    <div className="space-y-3">
      {filteredOrders.length > 0 && (
        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
          <FioriToolbar
            variant="table"
            title="فهرست دستورات ساخت و مراحل عملیات (متصل به کنسول تولید PP)"
            count={filteredOrders.length}
            countLabel="دستور کار"
            subtitle={`باز: ${toPersianDigits(expandedMosCount(filteredOrders.map(o => o.id)))} · تکمیل‌شده‌ها در پایین فهرست`}
            endContent={
              <div className="flex items-center gap-1.5 flex-wrap">
                {!embeddedInParent && completedCount > 0 && statusFilter === 'ALL' && (
                  <label className="inline-flex items-center gap-1.5 px-2 h-7 text-[11px] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] cursor-pointer select-none whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={hideCompleted}
                      onChange={e => setHideCompleted(e.target.checked)}
                      className="rounded border-[var(--fiori-border-input)] accent-[var(--fiori-brand)]"
                    />
                    <span>مخفی‌سازی تکمیل‌شده‌ها ({toPersianDigits(completedCount)})</span>
                  </label>
                )}
                <select
                  value={sortOrder}
                  onChange={e => setSortOrder(e.target.value as 'NEWEST' | 'OLDEST')}
                  aria-label="مرتب‌سازی دستورات کار"
                  className="fiori-input h-7 px-2 text-[11px] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] cursor-pointer"
                >
                  <option value="NEWEST">جدید به قدیم</option>
                  <option value="OLDEST">قدیم به جدید</option>
                </select>
                <button
                  type="button"
                  onClick={() => expandAllMos(filteredOrders.map(o => o.id))}
                  className="sap-btn-standard px-2.5 py-1 text-[11px] whitespace-nowrap cursor-pointer"
                >
                  باز کردن همه
                </button>
                <button
                  type="button"
                  onClick={collapseAllMos}
                  className="sap-btn-standard px-2.5 py-1 text-[11px] whitespace-nowrap cursor-pointer"
                >
                  بستن همه
                </button>
              </div>
            }
          />
        </div>
      )}

      {filteredOrders.length === 0 ? (
        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-6">
          <EmptyState
            title="دستور کاری با فیلترهای انتخابی یافت نشد"
            description="فیلتر وضعیت یا عبارت جستجو را تغییر دهید."
          />
        </div>
      ) : (
        filteredOrders.map(mo => {
          const isExpanded = isMoExpanded(mo.id);
          const isMoCompleted = isCompletedProductionStatus(mo.status);
          const completedOpsCount = mo.operations.filter(o => o.status === 'COMPLETED').length;
          const activeOp =
            mo.operations.find(o => o.inProgressQty > 0) ||
            mo.operations.find(o => o.waitingInputQty > 0 && o.status !== 'COMPLETED') ||
            mo.operations.find(o => o.readyForTransferQty > 0) ||
            mo.operations.find(o => o.status !== 'COMPLETED');
          const totalWaiting = mo.operations.reduce((s, o) => s + (o.waitingInputQty || 0), 0);
          const totalInProgress = mo.operations.reduce((s, o) => s + (o.inProgressQty || 0), 0);
          const totalReady = mo.operations.reduce((s, o) => s + (o.readyForTransferQty || 0), 0);
          const statusInfo = statusMeta[mo.status] || { label: mo.status, tone: 'neutral' as const };

          const finalPct =
            mo.targetQuantity > 0
              ? Math.min(100, Math.round(((mo.completedQuantity || 0) / mo.targetQuantity) * 100))
              : 0;
          const opPct =
            mo.operations.length > 0 && mo.targetQuantity > 0
              ? Math.min(
                  100,
                  Math.round(
                    (mo.operations.reduce(
                      (s, o) => s + Math.min(1, (o.goodOutputQty || 0) / mo.targetQuantity),
                      0,
                    ) /
                      mo.operations.length) *
                      100,
                  ),
                )
              : finalPct;
          const progressPct = Math.max(finalPct, opPct);
          const moRemainingQty = Math.max(0, (mo.targetQuantity || 0) - (mo.completedQuantity || 0));

          // Determine single clearest PP-aligned next action for this MO header
          const shortOpCode = activeOp ? activeOp.stepCode.split('_')[0] : '';
          const activeOpCanProduce =
            !isMoCompleted &&
            Boolean(activeOp) &&
            activeOp!.status !== 'COMPLETED' &&
            ((activeOp!.inProgressQty || 0) > 0 || (activeOp!.waitingInputQty || 0) > 0);
          const activeOpIsContinuing =
            Boolean(activeOp) &&
            ((activeOp!.goodOutputQty || 0) > 0 ||
              (activeOp!.inProgressQty || 0) > 0 ||
              activeOp!.status === 'IN_PROGRESS');

          const nextActionBtn =
            !isMoCompleted && activeOp ? (
              activeOpCanProduce ? (
                <button
                  type="button"
                  onClick={() => onOpenProduction(activeOp)}
                  className="fiori-btn-positive inline-flex items-center gap-1 px-2.5 py-1 text-xs whitespace-nowrap cursor-pointer"
                  title={
                    activeOpIsContinuing
                      ? `ادامه کار و ثبت گزارش تولید مرحله ${activeOp.stepCode} (${activeOp.stepName}) — تولید قبلی: ${formatNumber(activeOp.goodOutputQty || 0)} عدد`
                      : `شروع کار و ثبت گزارش تولید مرحله ${activeOp.stepCode} (${activeOp.stepName})`
                  }
                >
                  {activeOpIsContinuing ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <Play className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {activeOpIsContinuing
                      ? `ادامه کار و ثبت تولید (${shortOpCode})`
                      : `شروع کار و ثبت تولید (${shortOpCode})`}
                  </span>
                </button>
              ) : activeOp.readyForTransferQty > 0 ? (
                <button
                  type="button"
                  onClick={() => onOpenTransfer(mo, activeOp)}
                  className="sap-btn-emphasized inline-flex items-center gap-1 px-2.5 py-1 text-xs whitespace-nowrap cursor-pointer"
                  title={`انتقال از مرحله ${activeOp.stepCode} (${activeOp.stepName})`}
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" />
                  <span>انتقال ({shortOpCode})</span>
                </button>
              ) : onOpenLoadMaterial ? (
                <button
                  type="button"
                  onClick={() => onOpenLoadMaterial(mo)}
                  className="sap-btn-emphasized inline-flex items-center gap-1 px-2.5 py-1 text-xs whitespace-nowrap cursor-pointer"
                  title="بارگذاری مواد اولیه / سرکلاف جهت شارژ ایستگاه اول"
                >
                  <PackagePlus className="w-3.5 h-3.5" />
                  <span>بارگذاری مواد</span>
                </button>
              ) : null
            ) : null;

          return (
            <div
              key={mo.id}
              className={`bg-[var(--fiori-bg-surface)] border rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] transition-colors ${
                isExpanded
                  ? 'border-[var(--fiori-brand)]'
                  : 'border-[var(--fiori-border-default)] hover:border-[var(--fiori-border-strong)]'
              } ${isMoCompleted ? 'opacity-75' : ''}`}
            >
              {/* Header Row */}
              <div className="p-3 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0 flex-1">
                  <div className="p-2 bg-[var(--fiori-info-bg)] text-[var(--fiori-brand)] border border-[var(--fiori-info-border)] rounded-[var(--fiori-radius-sm)] shrink-0 mt-0.5">
                    <Layers className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => traceDocument(mo.moNumber, 'WIP_TRACEABILITY')}
                        className="sap-doc-link fiori-ltr-code font-mono font-bold text-sm cursor-pointer"
                        title="رهگیری دستور ساخت"
                      >
                        {mo.moNumber}
                      </button>
                      <FioriObjectStatus tone={statusInfo.tone} label={statusInfo.label} size="sm" />
                      <span className="text-xs font-bold text-[var(--fiori-text-primary)]">{mo.partName}</span>
                      <button
                        type="button"
                        onClick={() => traceDocument(mo.partCode, 'INVENTORY_LEDGER')}
                        className="sap-doc-link fiori-ltr-code font-mono text-[11px] cursor-pointer"
                      >
                        ({mo.partCode})
                      </button>
                    </div>

                    {/* Current Operation & Location + Quantitative Summary */}
                    <div className="text-xs text-[var(--fiori-text-secondary)] flex items-center gap-x-3 gap-y-1.5 flex-wrap tabular-nums">
                      {activeOp && (
                        <span className="inline-flex items-center gap-1 text-[var(--fiori-text-primary)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] px-1.5 py-0.5 text-[11px] flex-wrap">
                          <MapPin className="w-3 h-3 text-[var(--fiori-brand)] shrink-0" />
                          <span>ایستگاه جاری:</span>
                          <strong className="fiori-ltr-code font-mono text-[var(--fiori-brand)]">
                            {activeOp.stepCode}
                          </strong>
                          <span>({activeOp.stepName})</span>
                          {(activeOp.goodOutputQty || 0) > 0 && (
                            <span className="text-[10px] font-semibold text-[var(--fiori-positive)]">
                              · تولید قبلی: {formatNumber(activeOp.goodOutputQty)}
                            </span>
                          )}
                          {activeOp.warehouseLocation && (
                            <span className="fiori-ltr-code font-mono text-[10px] text-[var(--fiori-text-secondary)]">
                              • {activeOp.warehouseLocation}
                            </span>
                          )}
                        </span>
                      )}
                      <span className="whitespace-nowrap">
                        هدف:{' '}
                        <strong className="font-mono text-[var(--fiori-text-primary)]">
                          {formatNumber(mo.targetQuantity)}
                        </strong>
                      </span>
                      <span className="whitespace-nowrap">
                        تولید نهایی:{' '}
                        <strong className="font-mono text-[var(--fiori-positive)]">
                          {formatNumber(mo.completedQuantity)}
                        </strong>
                      </span>
                      <span className="whitespace-nowrap">
                        مانده:{' '}
                        <strong className="font-mono text-[var(--fiori-critical)]">
                          {formatNumber(moRemainingQty)}
                        </strong>
                      </span>
                      <span className="whitespace-nowrap">
                        صف:{' '}
                        <strong className="font-mono text-[var(--fiori-critical)]">
                          {formatNumber(totalWaiting)}
                        </strong>
                      </span>
                      <span className="whitespace-nowrap">
                        پای دستگاه:{' '}
                        <strong className="font-mono text-[var(--fiori-brand)]">
                          {formatNumber(totalInProgress)}
                        </strong>
                      </span>
                      {totalReady > 0 && (
                        <span className="whitespace-nowrap">
                          آماده انتقال:{' '}
                          <strong className="font-mono text-[var(--fiori-positive)]">
                            {formatNumber(totalReady)}
                          </strong>
                        </span>
                      )}
                      {mo.totalScrapQuantity > 0 && (
                        <span className="whitespace-nowrap">
                          ضایعات:{' '}
                          <strong className="font-mono text-[var(--fiori-negative)]">
                            {formatNumber(mo.totalScrapQuantity)}
                          </strong>
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                        <span className="w-16 h-1.5 bg-[var(--fiori-border-subtle)] rounded-full overflow-hidden inline-block">
                          <span
                            className={`block h-full ${progressPct >= 100 ? 'bg-[var(--fiori-positive)]' : 'bg-[var(--fiori-brand)]'}`}
                            style={{ width: `${progressPct}%` }}
                          />
                        </span>
                        <strong className="font-mono text-[11px] text-[var(--fiori-brand)]">
                          {toPersianDigits(progressPct)}٪
                        </strong>
                      </span>
                    </div>
                  </div>
                </div>

                {/* Primary + Secondary Actions */}
                <div className="flex items-center gap-1.5 flex-wrap self-end lg:self-center shrink-0">
                  {nextActionBtn}

                  <button
                    type="button"
                    onClick={() =>
                      navigate({
                        tab: 'production',
                        productionModuleTab: 'SHOP_FLOOR_EXECUTION',
                        docQuery: mo.moNumber,
                      })
                    }
                    className="sap-btn-standard inline-flex items-center gap-1 px-2.5 py-1 text-xs cursor-pointer"
                    title="باز کردن مستقیم این دستور کار در کنسول اجرای کارگاه (PP)"
                  >
                    <Hammer className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                    <span>کنسول کارگاه (PP)</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenReconciliation(mo.id)}
                    className="sap-btn-standard inline-flex items-center gap-1 px-2.5 py-1 text-xs cursor-pointer"
                    title="مشاهده گواهی موازنه پایستگی قطعات"
                  >
                    <Scale className="w-3.5 h-3.5 text-[var(--fiori-positive)]" />
                    <span>موازنه تراز</span>
                  </button>

                  {onRequestDeleteRollback && (
                    <button
                      type="button"
                      onClick={() => onRequestDeleteRollback(mo)}
                      className="fiori-btn-danger-outline inline-flex items-center gap-1 px-2 py-1 text-xs cursor-pointer"
                      title="حذف دستور تولید به همراه زیرمجموعه‌ها و بازگشت کامل موجودی مصرفی به انبار"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">حذف و بازگشت</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => toggleMoExpanded(mo.id)}
                    className="sap-btn-standard inline-flex items-center gap-1 px-2.5 py-1 text-xs cursor-pointer"
                  >
                    <span>
                      {isExpanded ? 'بستن مراحل' : `مراحل (${toPersianDigits(mo.operations.length)})`}
                    </span>
                    {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              {/* Expanded Operations Sequence & Cards */}
              {isExpanded && (
                <div className="border-t border-[var(--fiori-border-default)] p-3.5 bg-[var(--fiori-bg-subtle)] space-y-3">
                  <div className="flex items-center justify-between text-xs text-[var(--fiori-text-secondary)] flex-wrap gap-2">
                    <div className="font-semibold text-[var(--fiori-text-primary)]">
                      زنجیره عملیات ساخت ({toPersianDigits(completedOpsCount)} از{' '}
                      {toPersianDigits(mo.operations.length)} تکمیل‌شده • نسخه مسیر{' '}
                      <span className="fiori-ltr-code font-mono">{mo.routingVersion}</span>)
                    </div>
                    <div className="text-[11px]">
                      ثبت تولید از فرم یکپارچه PP انجام می‌شود و مقادیر تولید قبلی، مانده و موجودی ایستگاه به‌صورت زنده همگام‌سازی می‌شوند.
                    </div>
                  </div>

                  {/* Operations Cards Grid */}
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                    {mo.operations.map((op, idx) => {
                      const opPlannedQty = Number(op.plannedQty || mo.targetQuantity || 0);
                      const opProducedGood = Number(op.goodOutputQty || 0);
                      const opRemainingQty = Math.max(0, opPlannedQty - opProducedGood);
                      const opPctHere =
                        opPlannedQty > 0
                          ? Math.min(100, Math.round((opProducedGood / opPlannedQty) * 100))
                          : 0;
                      const isOpDone = op.status === 'COMPLETED';
                      const hasWaiting = (op.waitingInputQty || 0) > 0;
                      const hasInProgress = (op.inProgressQty || 0) > 0;
                      const availableStationQty = (op.waitingInputQty || 0) + (op.inProgressQty || 0);
                      const hasReadyToTransfer = (op.readyForTransferQty || 0) > 0;
                      const canReportProduction = !isOpDone && availableStationQty > 0;
                      const isContinuing =
                        opProducedGood > 0 || hasInProgress || op.status === 'IN_PROGRESS';

                      const opStatusTone = isOpDone
                        ? 'positive'
                        : isContinuing
                        ? 'brand'
                        : hasReadyToTransfer
                        ? 'positive'
                        : hasWaiting
                        ? 'critical'
                        : 'neutral';
                      const opStatusLabel = isOpDone
                        ? `گام ${toPersianDigits(idx + 1)} · تکمیل‌شده`
                        : isContinuing
                        ? `گام ${toPersianDigits(idx + 1)} · حین تولید`
                        : hasWaiting
                        ? `گام ${toPersianDigits(idx + 1)} · آماده شروع`
                        : `گام ${toPersianDigits(idx + 1)} · منتظر ورود`;

                      return (
                        <div
                          key={op.id}
                          className={`p-3 rounded-[var(--fiori-radius-sm)] border bg-[var(--fiori-bg-surface)] flex flex-col justify-between space-y-2.5 transition-colors ${
                            isOpDone
                              ? 'border-[var(--fiori-positive-border)] opacity-80'
                              : isContinuing
                              ? 'border-[var(--fiori-brand)]'
                              : hasReadyToTransfer
                              ? 'border-[var(--fiori-positive-border)]'
                              : hasWaiting
                              ? 'border-[var(--fiori-critical-border)]'
                              : 'border-[var(--fiori-border-default)] opacity-90'
                          }`}
                        >
                          <div>
                            <div className="flex items-start justify-between gap-1.5">
                              <div className="min-w-0">
                                <span className="fiori-ltr-code font-mono text-xs font-bold text-[var(--fiori-brand)]">
                                  {op.stepCode}
                                </span>
                                <h4
                                  className="text-xs font-bold text-[var(--fiori-text-primary)] mt-0.5 line-clamp-1"
                                  title={op.stepName}
                                >
                                  {op.stepName}
                                </h4>
                              </div>
                              <FioriObjectStatus tone={opStatusTone} label={opStatusLabel} size="sm" />
                            </div>

                            <div className="mt-1.5 text-[10px] text-[var(--fiori-text-secondary)] flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1 fiori-ltr-code font-mono text-[var(--fiori-brand)] truncate">
                                <MapPin className="w-3 h-3 shrink-0" />
                                {op.warehouseLocation}
                              </span>
                              {op.machineName && (
                                <span className="inline-flex items-center gap-1 truncate max-w-[130px]" title={op.machineName}>
                                  <Cpu className="w-3 h-3 shrink-0" />
                                  {op.machineName}
                                </span>
                              )}
                            </div>

                            {/* Operation Progress Bar */}
                            <div className="mt-2 space-y-1">
                              <div className="flex items-center justify-between text-[10px] tabular-nums">
                                <span className="text-[var(--fiori-text-secondary)]">پیشرفت تولید این مرحله</span>
                                <span className="font-mono font-bold text-[var(--fiori-brand)]">
                                  {toPersianDigits(opPctHere)}٪ ({formatNumber(opProducedGood)} از {formatNumber(opPlannedQty)})
                                </span>
                              </div>
                              <div className="w-full h-1.5 bg-[var(--fiori-border-subtle)] rounded-full overflow-hidden">
                                <div
                                  className={`h-full ${isOpDone || opPctHere >= 100 ? 'bg-[var(--fiori-positive)]' : 'bg-[var(--fiori-brand)]'}`}
                                  style={{ width: `${opPctHere}%` }}
                                />
                              </div>
                            </div>

                            {/* Quantitative Breakdown including Previous Produced & Remaining */}
                            <div className="mt-2.5 pt-2 border-t border-[var(--fiori-border-subtle)] grid grid-cols-3 gap-2 text-[11px] tabular-nums">
                              <div>
                                <span className="text-[var(--fiori-text-secondary)] block text-[10px]">تولید قبلی</span>
                                <span
                                  className={`font-mono font-bold ${
                                    opProducedGood > 0 ? 'text-[var(--fiori-positive)]' : 'text-[var(--fiori-text-muted)]'
                                  }`}
                                >
                                  {formatNumber(opProducedGood)}
                                </span>
                              </div>
                              <div>
                                <span className="text-[var(--fiori-text-secondary)] block text-[10px]">مانده تولید</span>
                                <span
                                  className={`font-mono font-bold ${
                                    opRemainingQty > 0 ? 'text-[var(--fiori-critical)]' : 'text-[var(--fiori-positive)]'
                                  }`}
                                >
                                  {formatNumber(opRemainingQty)}
                                </span>
                              </div>
                              <div>
                                <span className="text-[var(--fiori-text-secondary)] block text-[10px]">برنامه (هدف)</span>
                                <span className="font-mono font-bold text-[var(--fiori-text-primary)]">
                                  {formatNumber(opPlannedQty)}
                                </span>
                              </div>
                              <div>
                                <span
                                  className="text-[var(--fiori-text-secondary)] block text-[10px]"
                                  title={`صف ورودی: ${formatNumber(op.waitingInputQty)} | پای دستگاه: ${formatNumber(op.inProgressQty)}`}
                                >
                                  آماده پردازش
                                </span>
                                <span
                                  className={`font-mono font-bold ${
                                    availableStationQty > 0 ? 'text-[var(--fiori-brand)]' : 'text-[var(--fiori-text-muted)]'
                                  }`}
                                >
                                  {formatNumber(availableStationQty)}
                                </span>
                              </div>
                              <div>
                                <span className="text-[var(--fiori-text-secondary)] block text-[10px]">آماده انتقال</span>
                                <span
                                  className={`font-mono font-bold ${
                                    hasReadyToTransfer ? 'text-[var(--fiori-positive)]' : 'text-[var(--fiori-text-muted)]'
                                  }`}
                                >
                                  {formatNumber(op.readyForTransferQty)}
                                </span>
                              </div>
                              <div>
                                <span className="text-[var(--fiori-text-secondary)] block text-[10px]">ضایعات ثبتی</span>
                                <span
                                  className={`font-mono font-bold ${
                                    op.scrapQty > 0 ? 'text-[var(--fiori-negative)]' : 'text-[var(--fiori-text-muted)]'
                                  }`}
                                >
                                  {formatNumber(op.scrapQty)}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Card Action Buttons (Unified with PP Production Reporting) */}
                          <div className="pt-2 border-t border-[var(--fiori-border-subtle)] flex items-center gap-1.5 flex-wrap">
                            {canReportProduction && (
                              <button
                                type="button"
                                onClick={() => onOpenProduction(op)}
                                className="fiori-btn-positive flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] cursor-pointer"
                                title={
                                  isContinuing
                                    ? `ادامه کار و ثبت گزارش تولید (تولید قبلی: ${formatNumber(opProducedGood)} عدد، مانده: ${formatNumber(opRemainingQty)} عدد)`
                                    : 'شروع کار و ثبت گزارش تولید از فرم یکپارچه PP'
                                }
                              >
                                {isContinuing ? (
                                  <CheckCircle2 className="w-3 h-3" />
                                ) : (
                                  <Play className="w-3 h-3" />
                                )}
                                <span>{isContinuing ? 'ادامه کار و ثبت تولید' : 'شروع کار و ثبت تولید'}</span>
                              </button>
                            )}

                            {!canReportProduction && !isOpDone && idx === 0 && onOpenLoadMaterial && (
                              <button
                                type="button"
                                onClick={() => onOpenLoadMaterial(mo)}
                                className="sap-btn-emphasized flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] cursor-pointer"
                                title="بارگذاری ورق/مواد اولیه جهت شروع مرحله اول"
                              >
                                <PackagePlus className="w-3 h-3" />
                                <span>بارگذاری مواد</span>
                              </button>
                            )}

                            {hasReadyToTransfer && (
                              <button
                                type="button"
                                onClick={() => onOpenTransfer(mo, op)}
                                className="sap-btn-standard flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] text-[var(--fiori-brand)] border-[var(--fiori-brand)] cursor-pointer"
                                title="ارسال قطعات به مرحله بعد یا انبار"
                              >
                                <ArrowRightLeft className="w-3 h-3" />
                                <span>انتقال ({formatNumber(op.readyForTransferQty)})</span>
                              </button>
                            )}

                            {!isOpDone &&
                              mo.status !== 'COMPLETED' &&
                              mo.status !== 'CANCELLED' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCompleteOpTarget({
                                      operationId: op.id,
                                      moId: mo.id,
                                      moNumber: mo.moNumber,
                                      partCode: mo.partCode,
                                      partName: mo.partName,
                                      stepNumber: op.stepNumber,
                                      stepCode: op.stepCode,
                                      stepName: op.stepName,
                                      isFinalOp: idx === mo.operations.length - 1,
                                      plannedQty: opPlannedQty,
                                      goodOutputQty: opProducedGood,
                                      scrapQty: op.scrapQty || 0,
                                      waitingInputQty: op.waitingInputQty || 0,
                                      inProgressQty: op.inProgressQty || 0,
                                      readyForTransferQty: op.readyForTransferQty || 0,
                                      version: op.version,
                                    })
                                  }
                                  className={`inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] cursor-pointer rounded-[var(--fiori-radius-sm)] border font-semibold ${
                                    idx === mo.operations.length - 1
                                      ? 'bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border-[var(--fiori-positive-border)] hover:brightness-95'
                                      : 'sap-btn-standard text-[var(--fiori-brand)] border-[var(--fiori-brand-border)]'
                                  }`}
                                  title={
                                    idx === mo.operations.length - 1
                                      ? 'پایان مرحله آخر، بستن دستور ساخت و رسید به انبار'
                                      : `اعلام پایان عملیات ${op.stepName}`
                                  }
                                >
                                  <Flag className="w-3 h-3" />
                                  <span>
                                    {idx === mo.operations.length - 1 ? 'پایان و رسید انبار' : 'پایان عملیات'}
                                  </span>
                                </button>
                              )}

                            {isOpDone && !hasReadyToTransfer && (
                              <span className="w-full text-center text-[10px] text-[var(--fiori-positive)] font-semibold py-1">
                                تکمیل‌شده ({formatNumber(opProducedGood)} عدد سالم)
                              </span>
                            )}

                            {!isOpDone && !canReportProduction && !hasReadyToTransfer && idx > 0 && (
                              <span className="w-full text-center text-[10px] text-[var(--fiori-text-muted)] py-0.5">
                                منتظر انتقال قطعات از مرحله قبل
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          );
        })
      )}

      {completeBanner && (
        <FioriMessageStrip tone="success" compact onClose={() => setCompleteBanner(null)}>
          {completeBanner}
        </FioriMessageStrip>
      )}

      <CompleteOperationModal
        isOpen={Boolean(completeOpTarget)}
        onClose={() => setCompleteOpTarget(null)}
        target={completeOpTarget}
        onCompleted={async result => {
          setCompleteBanner(result.message);
          await onRefresh();
        }}
      />
    </div>
  );

  if (embeddedInParent) {
    return ordersListContent;
  }

  return (
    <FioriDynamicPage
      title="دستورهای کار تولید و فرآیندهای ساخت"
      subtitle="پیگیری چندمرحله‌ای عملیات، ثبت گزارش تولید یکپارچه با PP، پایش ضایعات و صدور حواله انتقال بین‌مراحل"
      headerActions={
        <button
          type="button"
          onClick={onOpenCreateMo}
          className="sap-btn-emphasized inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>صدور دستور کار جدید (MO)</span>
        </button>
      }
      filterBar={
        <FioriFilterBar
          searchValue={searchTerm}
          onSearchChange={setSearchTerm}
          searchPlaceholder="جستجوی شماره دستور (MO)، برنامه MP، کد یا عنوان قطعه..."
          segments={[
            { id: 'ALL', label: 'همه (تکمیل‌شده در پایین)', count: orders.length },
            { id: 'ACTIVE', label: 'فعال (در جریان و برنامه‌ریزی)', count: activeCount },
            {
              id: 'IN_PROGRESS',
              label: 'در جریان ساخت',
              count: orders.filter(o => o.status === 'IN_PROGRESS').length,
            },
            {
              id: 'RELEASED',
              label: 'صادرشده',
              count: orders.filter(o => o.status === 'RELEASED').length,
            },
            {
              id: 'COMPLETED',
              label: 'تکمیل‌شده',
              count: orders.filter(o => o.status === 'COMPLETED').length,
            },
          ]}
          activeSegment={statusFilter}
          onSegmentChange={setStatusFilter}
          hasActiveFilters={
            (statusFilter !== 'ALL' ? 1 : 0) + (searchTerm.trim() ? 1 : 0) + (hideCompleted ? 1 : 0) > 0
          }
          onReset={() => {
            setSearchTerm('');
            setStatusFilter('ALL');
            setHideCompleted(false);
          }}
        />
      }
      activeFiltersCount={
        (statusFilter !== 'ALL' ? 1 : 0) + (searchTerm.trim() ? 1 : 0) + (hideCompleted ? 1 : 0)
      }
      onResetFilters={() => {
        setSearchTerm('');
        setStatusFilter('ALL');
        setHideCompleted(false);
      }}
    >
      {ordersListContent}
    </FioriDynamicPage>
  );
};
