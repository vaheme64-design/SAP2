import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  SlidersHorizontal,
  Grid3X3,
  ShieldAlert,
  ClipboardCheck,
  Coins,
  RefreshCw,
  Printer,
  CheckCircle2,
  Lock,
  Unlock,
  AlertTriangle,
  Search,
  X,
  Wrench,
} from 'lucide-react';
import {
  FioriIconTabBar,
  FioriIconTabItem,
  FioriKpiStrip,
  FioriDataTable,
  FioriTableColumn,
  FioriObjectStatus,
  FioriMessageStrip,
  Code,
  DataStateView,
  A4PrintDocumentLayout,
} from '../fiori/ui';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { useEnterpriseUx } from '../../context/EnterpriseUxContext';
import { useErpRouter, useRouteSubView } from '../../context/RouterContext';
import { InventoryExtensionsPanel } from './InventoryExtensionsPanel';
import { ClearFiltersButton } from '../common/ClearFiltersButton';

type ControlSubTab = 'qr_lot' | 'abc_xyz' | 'stock_status' | 'cycle_count' | 'costing_wip' | 'risk_fefo_health';

type ServiceLevelPct = 90 | 95 | 98 | 99;
type LotSizingMethod = 'L4L' | 'EOQ' | 'MOQ_MULTIPLE' | 'FOQ';
type StockStatusThree = 'UNRESTRICTED' | 'QUALITY_INSPECTION' | 'BLOCKED';
type AdjustmentReasonCode =
  | 'SHRINKAGE'
  | 'QUALITY_DEFECT'
  | 'RECORDING_ERROR'
  | 'COUNT_RECONCILIATION';

interface PolicyItem {
  partId: string;
  partNumber: string;
  partName: string;
  category: string;
  unitCode: string;
  onHandQty: number;
  hasConsumptionHistory?: boolean;
  avgDailyDemand: number;
  demandStdDevDaily: number;
  leadTimeDays: number;
  leadTimeStdDevDays: number;
  serviceLevelPct: ServiceLevelPct;
  zScore: number;
  safetyStock: number;
  reorderPoint: number;
  belowRop: boolean;
  annualDemand: number;
  unitCostToman: number;
  annualConsumptionValue: number;
  cv: number | null;
  lotSizingMethod: LotSizingMethod;
  moq: number;
  orderMultiple: number;
  orderCap: number;
  aggregationDays: number;
  eoqQty: number;
  recommendedLotQty: number;
  reviewCycleDays: number;
  lastReviewedJalali: string | null;
  policyExpired: boolean;
  abcClass: 'A' | 'B' | 'C';
  xyzClass: 'X' | 'Y' | 'Z' | 'N/A';
  abcXyzCell: string;
  recommendation: {
    cell: string;
    countCadence: string;
    suggestedServiceLevel: ServiceLevelPct;
    forecastRule: string;
    policyHint: string;
  };
}

interface PoliciesResponse {
  summary: {
    totalParts: number;
    belowRopCount: number;
    expiredPoliciesCount: number;
    classACount: number;
    totalAnnualValueToman: number;
  };
  matrix: Record<
    string,
    {
      count: number;
      valueToman: number;
      policy: PolicyItem['recommendation'];
    }
  >;
  items: PolicyItem[];
}

interface StockStatusRow {
  partId: string;
  partNumber: string;
  partName: string;
  category: string;
  unitCode: string;
  warehouseId?: string | null;
  warehouseName?: string | null;
  unrestrictedQty: number;
  qiQty: number;
  blockedQty: number;
  totalQty: number;
  dominantStatus: StockStatusThree;
  issueBlocked: boolean;
  lastReason: string;
  updatedAt: string;
}

interface CycleScheduleRow {
  partId: string;
  partNumber: string;
  partName: string;
  warehouseId?: string | null;
  abcClass: 'A' | 'B' | 'C';
  cadenceFa: string;
  systemQty: number;
  lastCountedQty: number | null;
  lastVarianceQty: number;
  lastReasonCode: AdjustmentReasonCode | null;
  lastCountedAt: string;
  accuracyPct: number | null;
}

interface CycleCountLogRow {
  id: string;
  partId: string;
  partNumber: string;
  partName: string;
  abcClass: 'A' | 'B' | 'C';
  systemQty: number;
  countedQty: number;
  varianceQty: number;
  accuracyPct: number;
  reasonCode: AdjustmentReasonCode;
  linkedScrapQty: number;
  adjustmentDocNumber?: string | null;
  scrapDocNumber?: string | null;
  countedBy: string;
  countedAt: string;
  notes?: string;
}

interface CostingRow {
  partId: string;
  partNumber: string;
  partName: string;
  category: string;
  stdMaterialCost: number;
  stdOverheadCost: number;
  stdTotalCost: number;
  actualUnitCost: number;
  ppvToman: number;
  usageVarianceToman: number;
  efficiencyVarianceToman: number;
  inventoryValuationToman: number;
}

interface ActiveWipRow {
  moNumber: string;
  partNumber: string;
  partName: string;
  wipUnits: number;
  completionPct: number;
  wipValueToman: number;
}

interface ContractProfitRow {
  contractNumber: string;
  title: string;
  customerName: string;
  receivedKg: number;
  estRevenueToman: number;
  estCostToman: number;
  profitToman: number;
  marginPct: number;
}

interface StockCycleCostingResponse {
  stockStatusSummary: {
    unrestrictedTotal: number;
    qiTotal: number;
    blockedTotal: number;
    blockedPartsCount: number;
  };
  stockStatusRows: StockStatusRow[];
  cycleCountSummary: {
    avgInventoryAccuracyPct: number | null;
    totalCountsLogged: number;
    totalShrinkageUnits: number;
  };
  cycleSchedule: CycleScheduleRow[];
  cycleCounts: CycleCountLogRow[];
  costingSummary: {
    totalWipValuationToman: number;
    totalPpvToman: number;
    totalUsageVarianceToman: number;
    totalEfficiencyVarianceToman: number;
  };
  costingRows: CostingRow[];
  activeWipValuation: ActiveWipRow[];
  contractProfitability: ContractProfitRow[];
}

const LOT_LABELS: Record<LotSizingMethod, string> = {
  L4L: 'تطبیقی (L4L)',
  EOQ: 'اقتصادی (EOQ)',
  MOQ_MULTIPLE: 'حداقل/مضرب (MOQ)',
  FOQ: 'مقدار ثابت (FOQ)',
};

const REASON_LABELS: Record<AdjustmentReasonCode, string> = {
  SHRINKAGE: 'کسری و افت انبار (Shrinkage)',
  QUALITY_DEFECT: 'ضایعات و عیب کیفی (Quality Defect)',
  RECORDING_ERROR: 'خطای ثبت سیستمی (Recording Error)',
  COUNT_RECONCILIATION: 'تعدیل شمارش دوره‌ای (Reconciliation)',
};

const STATUS_THREE_META: Record<
  StockStatusThree,
  { label: string; tone: 'positive' | 'critical' | 'negative' }
> = {
  UNRESTRICTED: { label: 'قابل مصرف (Unrestricted)', tone: 'positive' },
  QUALITY_INSPECTION: { label: 'بازرسی کیفی (QI)', tone: 'critical' },
  BLOCKED: { label: 'مسدود / قفل حواله (Blocked)', tone: 'negative' },
};

export const InventoryControlSuiteView: React.FC<{
  currentUser?: { displayName?: string };
}> = ({ currentUser }) => {
  const { runOptimisticMutation, recordAudit } = useEnterpriseUx();
  const { route } = useErpRouter();

  const [activeTab, setActiveTab] = useRouteSubView<ControlSubTab>('qr_lot', [
    'qr_lot',
    'abc_xyz',
    'stock_status',
    'cycle_count',
    'costing_wip',
    'risk_fefo_health',
  ]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [policiesData, setPoliciesData] = useState<PoliciesResponse | null>(null);
  const [stockData, setStockData] = useState<StockCycleCostingResponse | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState<string>(route.docQuery || '');
  const [onlyBelowRop, setOnlyBelowRop] = useState(false);
  const [onlyExpired, setOnlyExpired] = useState(false);
  const [selectedMatrixCell, setSelectedMatrixCell] = useState<string | null>(null);
  const [showPrintPreview, setShowPrintPreview] = useState(false);

  // Cycle count quick entry state
  const [selectedCountPartId, setSelectedCountPartId] = useState<string>('');
  const [countedQtyInput, setCountedQtyInput] = useState<string>('');
  const [reasonCodeInput, setReasonCodeInput] = useState<AdjustmentReasonCode>('COUNT_RECONCILIATION');
  const [countNotesInput, setCountNotesInput] = useState<string>('');
  const [submittingCount, setSubmittingCount] = useState(false);

  useEffect(() => {
    if (route.docQuery) {
      setSearchQuery(route.docQuery);
    }
  }, [route.docQuery]);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pRes, sRes] = await Promise.all([
        fetch('/api/planning-control/inventory-policies').then(r => r.json()),
        fetch('/api/planning-control/stock-cycle-costing').then(r => r.json()),
      ]);
      if (!pRes.success) throw new Error(pRes.error || 'خطا در دریافت سیاست‌های موجودی');
      if (!sRes.success) throw new Error(sRes.error || 'خطا در دریافت وضعیت سه‌گانه و بهای تمام‌شده');
      setPoliciesData(pRes.data);
      setStockData(sRes.data);
      if (!selectedCountPartId && sRes.data?.cycleSchedule?.length > 0) {
        const first = sRes.data.cycleSchedule[0];
        setSelectedCountPartId(first.partId);
        setCountedQtyInput(String(first.systemQty));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطای ارتباط با سرور کنترل موجودی');
    } finally {
      setLoading(false);
    }
  }, [selectedCountPartId]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const savePolicyPatch = useCallback(
    async (part: PolicyItem, patch: Record<string, unknown>, label: string) => {
      const prevData = policiesData;
      await runOptimisticMutation({
        applyOptimistic: () => {
          setPoliciesData(cur => {
            if (!cur) return cur;
            return {
              ...cur,
              items: cur.items.map(it =>
                it.partId === part.partId ? ({ ...it, ...patch, policyExpired: false } as PolicyItem) : it
              ),
            };
          });
        },
        rollback: () => setPoliciesData(prevData),
        request: async () => {
          const res = await fetch(`/api/planning-control/inventory-policies/${encodeURIComponent(part.partId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
          }).then(r => r.json());
          if (!res.success) throw new Error(res.error || 'خطا در ذخیره سیاست قطعه');
          await fetchAll();
        },
        successTitle: `سیاست کنترل موجودی ${part.partNumber} به‌روزرسانی شد`,
        successDetail: label,
      });
      recordAudit({
        entityId: part.partId,
        entityCode: part.partNumber,
        moduleName: 'کنترل موجودی (Q,R)',
        actionType: 'UPDATE',
        title: `به‌روزرسانی ${label} برای ${part.partNumber}`,
        details: JSON.stringify(patch),
      });
    },
    [policiesData, runOptimisticMutation, fetchAll, recordAudit]
  );

  const saveCostingPatch = useCallback(
    async (row: CostingRow, patch: Record<string, number>, label: string) => {
      const prevStock = stockData;
      await runOptimisticMutation({
        applyOptimistic: () => {
          setStockData(cur => {
            if (!cur) return cur;
            return {
              ...cur,
              costingRows: cur.costingRows.map(c => {
                if (c.partId !== row.partId) return c;
                const mat = patch.unitStdMaterialCost ?? c.stdMaterialCost;
                const ovh = patch.unitStdOverheadCost ?? c.stdOverheadCost;
                const act = patch.unitActualCost ?? c.actualUnitCost;
                return {
                  ...c,
                  stdMaterialCost: mat,
                  stdOverheadCost: ovh,
                  stdTotalCost: mat + ovh,
                  actualUnitCost: act,
                };
              }),
            };
          });
        },
        rollback: () => setStockData(prevStock),
        request: async () => {
          const res = await fetch(`/api/planning-control/inventory-policies/${encodeURIComponent(row.partId)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
          }).then(r => r.json());
          if (!res.success) throw new Error(res.error || 'خطا در ذخیره بهای استاندارد');
          await fetchAll();
        },
        successTitle: `بهای استاندارد ${row.partNumber} ذخیره شد`,
        successDetail: label,
      });
    },
    [stockData, runOptimisticMutation, fetchAll]
  );

  const handleStockTransition = useCallback(
    async (row: StockStatusRow, targetStatus: StockStatusThree) => {
      const moveQty =
        targetStatus === 'UNRESTRICTED'
          ? row.qiQty + row.blockedQty
          : targetStatus === 'QUALITY_INSPECTION'
          ? row.unrestrictedQty + row.blockedQty
          : row.unrestrictedQty + row.qiQty;
      if (moveQty <= 0) {
        setError(`موجودی قابل انتقال برای تغییر وضعیت قطعه ${row.partNumber} وجود ندارد.`);
        return;
      }
      const prevStock = stockData;
      const reason =
        targetStatus === 'UNRESTRICTED'
          ? 'آزادسازی کیفی جهت صدور حواله تولید (UD-Accept)'
          : targetStatus === 'QUALITY_INSPECTION'
          ? 'ارسال محموله به بازرسی کنترل کیفیت (QI Hold)'
          : 'مسدودسازی موجودی و قفل حواله تا تعیین تکلیف NCR';

      await runOptimisticMutation({
        applyOptimistic: () => {
          setStockData(cur => {
            if (!cur) return cur;
            return {
              ...cur,
              stockStatusRows: cur.stockStatusRows.map(r =>
                r.partId === row.partId
                  ? {
                      ...r,
                      dominantStatus: targetStatus,
                      unrestrictedQty: targetStatus === 'UNRESTRICTED' ? row.totalQty : 0,
                      qiQty: targetStatus === 'QUALITY_INSPECTION' ? row.totalQty : 0,
                      blockedQty: targetStatus === 'BLOCKED' ? row.totalQty : 0,
                      issueBlocked: targetStatus !== 'UNRESTRICTED',
                      lastReason: reason,
                    }
                  : r
              ),
            };
          });
        },
        rollback: () => setStockData(prevStock),
        request: async () => {
          const res = await fetch('/api/planning-control/stock-status/transition', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              partId: row.partId,
              warehouseId: row.warehouseId || undefined,
              targetStatus,
              quantity: moveQty,
              reason,
              updatedBy: currentUser?.displayName || 'بازرس کنترل کیفیت',
            }),
          }).then(r => r.json());
          if (!res.success) throw new Error(res.error || 'خطا در تغییر وضعیت موجودی');
          await fetchAll();
        },
        successTitle: `وضعیت موجودی ${row.partNumber} به «${STATUS_THREE_META[targetStatus].label}» تغییر یافت`,
        successDetail: targetStatus !== 'UNRESTRICTED' ? 'سند انتقال کیفی ثبت و قفل صدور حواله فعال شد.' : 'سند آزادسازی ۳۲۱ ثبت و صدور حواله آزاد شد.',
      });
    },
    [stockData, runOptimisticMutation, currentUser?.displayName, fetchAll]
  );

  const handleSubmitCycleCount = async (e: React.FormEvent) => {
    e.preventDefault();
    const target = stockData?.cycleSchedule.find(c => c.partId === selectedCountPartId);
    const countedNum = Number(countedQtyInput);
    if (!target || !Number.isFinite(countedNum) || countedNum < 0) return;

    setSubmittingCount(true);
    try {
      const res = await fetch('/api/planning-control/cycle-count/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partId: target.partId,
          partNumber: target.partNumber,
          partName: target.partName,
          warehouseId: target.warehouseId || undefined,
          abcClass: target.abcClass,
          systemQty: target.systemQty,
          countedQty: countedNum,
          reasonCode: reasonCodeInput,
          countedBy: currentUser?.displayName || 'انباردار کنترل موجودی',
          notes: countNotesInput.trim(),
        }),
      }).then(r => r.json());
      if (!res.success) throw new Error(res.error || 'خطا در ثبت شمارش دوره‌ای');
      setCountNotesInput('');
      await fetchAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ثبت شمارش');
    } finally {
      setSubmittingCount(false);
    }
  };

  const filteredPolicyItems = useMemo(() => {
    const items = policiesData?.items || [];
    const q = searchQuery.trim().toLowerCase();
    return items.filter(it => {
      if (onlyBelowRop && !it.belowRop) return false;
      if (onlyExpired && !it.policyExpired) return false;
      if (activeTab === 'abc_xyz' && selectedMatrixCell && it.abcXyzCell !== selectedMatrixCell) {
        return false;
      }
      if (!q) return true;
      return (
        it.partNumber.toLowerCase().includes(q) ||
        it.partName.toLowerCase().includes(q) ||
        it.abcXyzCell.toLowerCase().includes(q)
      );
    });
  }, [policiesData?.items, searchQuery, onlyBelowRop, onlyExpired, activeTab, selectedMatrixCell]);

  const qrColumns: FioriTableColumn<PolicyItem>[] = useMemo(
    () => [
      {
        key: 'partNumber',
        header: 'کد قطعه',
        headerLabel: 'کد قطعه',
        sortable: true,
        sortValue: r => r.partNumber,
        exportValue: r => r.partNumber,
        render: r => <Code value={r.partNumber} />,
      },
      {
        key: 'partName',
        header: 'شرح کالا',
        headerLabel: 'شرح کالا',
        sortable: true,
        sortValue: r => r.partName,
        exportValue: r => r.partName,
        render: r => (
          <div className="min-w-[160px]">
            <div className="font-semibold text-[var(--fiori-text-primary)]">{r.partName}</div>
            <div className="text-[11px] text-[var(--fiori-text-secondary)]">
              {r.hasConsumptionHistory === false ? (
                <span className="text-[var(--fiori-critical)] font-medium">بدون سابقه مصرف ثبت‌شده</span>
              ) : (
                <>
                  کلاس {r.abcXyzCell} · مصرف روزانه: {toPersianDigits(r.avgDailyDemand)} {r.unitCode}
                </>
              )}
            </div>
          </div>
        ),
      },
      {
        key: 'onHandQty',
        header: 'موجودی آزاد',
        headerLabel: 'موجودی آزاد',
        align: 'center',
        sortable: true,
        sortValue: r => r.onHandQty,
        exportValue: r => r.onHandQty,
        render: r => (
          <span
            className={`font-semibold tabular-nums ${
              r.belowRop ? 'text-[var(--fiori-negative)]' : 'text-[var(--fiori-text-primary)]'
            }`}
          >
            {formatNumber(r.onHandQty)}
          </span>
        ),
      },
      {
        key: 'serviceLevelPct',
        header: 'سطح سرویس',
        headerLabel: 'سطح سرویس',
        align: 'center',
        exportValue: r => `${r.serviceLevelPct}%`,
        render: r => (
          <select
            aria-label={`سطح سرویس ${r.partNumber}`}
            value={r.serviceLevelPct}
            onChange={e =>
              savePolicyPatch(r, { serviceLevelPct: Number(e.target.value) as ServiceLevelPct }, 'سطح سرویس')
            }
            className="fiori-input h-7 py-0 px-2 text-xs tabular-nums w-20"
          >
            {[90, 95, 98, 99].map(v => (
              <option key={v} value={v}>
                {toPersianDigits(v)}٪
              </option>
            ))}
          </select>
        ),
      },
      {
        key: 'leadTimeDays',
        header: 'زمان تأمین (روز)',
        headerLabel: 'زمان تأمین (روز)',
        align: 'center',
        sortable: true,
        sortValue: r => r.leadTimeDays,
        exportValue: r => r.leadTimeDays,
        editable: {
          type: 'number',
          getValue: r => r.leadTimeDays,
          validate: val => {
            const n = Number(val);
            if (!Number.isFinite(n) || n < 1 || n > 365) return 'بین ۱ تا ۳۶۵ روز';
            return null;
          },
          onCommit: (row, val) => savePolicyPatch(row, { leadTimeDays: Number(val) }, 'زمان تأمین'),
        },
        render: r => <span className="tabular-nums font-medium">{toPersianDigits(r.leadTimeDays)}</span>,
      },
      {
        key: 'demandStdDevDaily',
        header: 'انحراف معیار σ',
        headerLabel: 'انحراف معیار تقاضا',
        align: 'center',
        exportValue: r => r.demandStdDevDaily,
        editable: {
          type: 'number',
          getValue: r => r.demandStdDevDaily,
          validate: val => (Number(val) < 0 ? 'مقدار نامعتبر' : null),
          onCommit: (row, val) =>
            savePolicyPatch(row, { demandStdDevDaily: Number(val) }, 'انحراف معیار تقاضا'),
        },
        render: r => <span className="tabular-nums">{toPersianDigits(r.demandStdDevDaily)}</span>,
      },
      {
        key: 'safetyStock',
        header: 'موجودی اطمینان (SS)',
        headerLabel: 'موجودی اطمینان',
        align: 'center',
        sortable: true,
        sortValue: r => r.safetyStock,
        exportValue: r => r.safetyStock,
        render: r => <span className="tabular-nums font-semibold text-[var(--fiori-brand)]">{formatNumber(r.safetyStock)}</span>,
      },
      {
        key: 'reorderPoint',
        header: 'نقطه سفارش (ROP)',
        headerLabel: 'نقطه سفارش (ROP)',
        align: 'center',
        sortable: true,
        sortValue: r => r.reorderPoint,
        exportValue: r => r.reorderPoint,
        render: r => (
          <div className="flex flex-col items-center gap-0.5">
            <span className="tabular-nums font-bold">{formatNumber(r.reorderPoint)}</span>
            {r.belowRop && <FioriObjectStatus tone="negative" label="زیر ROP" icon={false} />}
          </div>
        ),
      },
      {
        key: 'lotSizingMethod',
        header: 'سیاست لات‌سایز',
        headerLabel: 'سیاست لات‌سایز',
        exportValue: r => LOT_LABELS[r.lotSizingMethod],
        render: r => (
          <select
            aria-label={`لات‌سایز ${r.partNumber}`}
            value={r.lotSizingMethod}
            onChange={e =>
              savePolicyPatch(r, { lotSizingMethod: e.target.value as LotSizingMethod }, 'روش لات‌سایز')
            }
            className="fiori-input h-7 py-0 px-2 text-xs min-w-[130px]"
          >
            {(Object.keys(LOT_LABELS) as LotSizingMethod[]).map(k => (
              <option key={k} value={k}>
                {LOT_LABELS[k]}
              </option>
            ))}
          </select>
        ),
      },
      {
        key: 'moq',
        header: 'MOQ / سقف',
        headerLabel: 'MOQ',
        align: 'center',
        exportValue: r => r.moq,
        editable: {
          type: 'number',
          getValue: r => r.moq,
          validate: val => (Number(val) < 1 ? 'حداقل ۱' : null),
          onCommit: (row, val) => savePolicyPatch(row, { moq: Number(val) }, 'حداقل سفارش (MOQ)'),
        },
        render: r => (
          <div className="tabular-nums text-xs">
            <div className="font-semibold">{formatNumber(r.moq)}</div>
            <div className="text-[10.5px] text-[var(--fiori-text-muted)]">سقف {formatNumber(r.orderCap)}</div>
          </div>
        ),
      },
      {
        key: 'recommendedLotQty',
        header: 'مقدار سفارش (Q)',
        headerLabel: 'مقدار سفارش پیشنهادی',
        align: 'center',
        sortable: true,
        sortValue: r => r.recommendedLotQty,
        exportValue: r => r.recommendedLotQty,
        render: r => (
          <span className="tabular-nums font-bold text-[var(--fiori-positive)]">
            {formatNumber(r.recommendedLotQty)}
          </span>
        ),
      },
      {
        key: 'policyExpired',
        header: 'بازبینی پارامتر',
        headerLabel: 'وضعیت بازبینی',
        align: 'center',
        exportValue: r => (r.policyExpired ? 'منقضی' : 'معتبر'),
        render: r =>
          !r.lastReviewedJalali ? (
            <FioriObjectStatus tone="critical" label="بازبینی نشده" />
          ) : r.policyExpired ? (
            <FioriObjectStatus tone="critical" label={`منقضی (${r.lastReviewedJalali})`} />
          ) : (
            <FioriObjectStatus tone="positive" label={`معتبر (${r.lastReviewedJalali})`} icon={false} />
          ),
      },
    ],
    [savePolicyPatch]
  );

  const stockStatusColumns: FioriTableColumn<StockStatusRow>[] = useMemo(
    () => [
      {
        key: 'partNumber',
        header: 'کد قطعه',
        headerLabel: 'کد قطعه',
        exportValue: r => r.partNumber,
        render: r => <Code value={r.partNumber} />,
      },
      {
        key: 'partName',
        header: 'شرح کالا',
        headerLabel: 'شرح کالا',
        exportValue: r => r.partName,
        render: r => <span className="font-semibold">{r.partName}</span>,
      },
      {
        key: 'unrestrictedQty',
        header: 'قابل مصرف',
        headerLabel: 'قابل مصرف',
        align: 'center',
        exportValue: r => r.unrestrictedQty,
        render: r => <span className="tabular-nums font-semibold text-[var(--fiori-positive)]">{formatNumber(r.unrestrictedQty)}</span>,
      },
      {
        key: 'qiQty',
        header: 'بازرسی کیفی (QI)',
        headerLabel: 'بازرسی کیفی',
        align: 'center',
        exportValue: r => r.qiQty,
        render: r => <span className="tabular-nums font-semibold text-[var(--fiori-critical)]">{formatNumber(r.qiQty)}</span>,
      },
      {
        key: 'blockedQty',
        header: 'مسدود (Blocked)',
        headerLabel: 'مسدود',
        align: 'center',
        exportValue: r => r.blockedQty,
        render: r => <span className="tabular-nums font-semibold text-[var(--fiori-negative)]">{formatNumber(r.blockedQty)}</span>,
      },
      {
        key: 'issueLock',
        header: 'کنترل حواله خط',
        headerLabel: 'قفل حواله',
        align: 'center',
        exportValue: r => (r.issueBlocked ? 'قفل حواله' : 'مجاز'),
        render: r =>
          r.issueBlocked ? (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--fiori-negative)] whitespace-nowrap">
              <Lock className="w-3.5 h-3.5" />
              قفل حواله
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--fiori-positive)] whitespace-nowrap">
              <Unlock className="w-3.5 h-3.5" />
              مجاز به مصرف
            </span>
          ),
      },
      {
        key: 'actions',
        header: 'تصمیم کاربری (Usage Decision)',
        headerLabel: 'اقدام',
        render: r => (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => handleStockTransition(r, 'UNRESTRICTED')}
              disabled={r.dominantStatus === 'UNRESTRICTED' && !r.issueBlocked}
              className="sap-btn-default px-2 py-1 text-[11px] whitespace-nowrap shrink-0 disabled:opacity-40 cursor-pointer"
            >
              آزادسازی
            </button>
            <button
              type="button"
              onClick={() => handleStockTransition(r, 'QUALITY_INSPECTION')}
              disabled={r.dominantStatus === 'QUALITY_INSPECTION'}
              className="sap-btn-default px-2 py-1 text-[11px] whitespace-nowrap shrink-0 disabled:opacity-40 cursor-pointer"
            >
              ارسال QI
            </button>
            <button
              type="button"
              onClick={() => handleStockTransition(r, 'BLOCKED')}
              disabled={r.dominantStatus === 'BLOCKED'}
              className="sap-btn-default px-2 py-1 text-[11px] text-[var(--fiori-negative)] whitespace-nowrap shrink-0 disabled:opacity-40 cursor-pointer"
            >
              مسدودسازی
            </button>
          </div>
        ),
      },
    ],
    [handleStockTransition]
  );

  const costingColumns: FioriTableColumn<CostingRow>[] = useMemo(
    () => [
      {
        key: 'partNumber',
        header: 'کد قطعه',
        headerLabel: 'کد قطعه',
        exportValue: r => r.partNumber,
        render: r => <Code value={r.partNumber} />,
      },
      {
        key: 'partName',
        header: 'نام کالا',
        headerLabel: 'نام کالا',
        exportValue: r => r.partName,
        render: r => <span className="font-semibold">{r.partName}</span>,
      },
      {
        key: 'stdMaterialCost',
        header: 'بهای مواد استاندارد',
        headerLabel: 'مواد استاندارد (تومان)',
        align: 'center',
        exportValue: r => r.stdMaterialCost,
        editable: {
          type: 'number',
          getValue: r => r.stdMaterialCost,
          validate: v => (Number(v) < 0 ? 'مقدار منفی مجاز نیست' : null),
          onCommit: (row, v) =>
            saveCostingPatch(row, { unitStdMaterialCost: Number(v) }, 'بهای استاندارد مواد'),
        },
        render: r => <span className="tabular-nums">{formatNumber(r.stdMaterialCost)}</span>,
      },
      {
        key: 'stdOverheadCost',
        header: 'سربار استاندارد',
        headerLabel: 'سربار استاندارد (تومان)',
        align: 'center',
        exportValue: r => r.stdOverheadCost,
        editable: {
          type: 'number',
          getValue: r => r.stdOverheadCost,
          validate: v => (Number(v) < 0 ? 'مقدار منفی مجاز نیست' : null),
          onCommit: (row, v) =>
            saveCostingPatch(row, { unitStdOverheadCost: Number(v) }, 'سربار استاندارد'),
        },
        render: r => <span className="tabular-nums">{formatNumber(r.stdOverheadCost)}</span>,
      },
      {
        key: 'actualUnitCost',
        header: 'بهای واقعی واحد',
        headerLabel: 'بهای واقعی (تومان)',
        align: 'center',
        exportValue: r => r.actualUnitCost,
        editable: {
          type: 'number',
          getValue: r => r.actualUnitCost,
          validate: v => (Number(v) < 0 ? 'مقدار منفی مجاز نیست' : null),
          onCommit: (row, v) =>
            saveCostingPatch(row, { unitActualCost: Number(v) }, 'بهای واقعی واحد'),
        },
        render: r => <span className="tabular-nums font-semibold">{formatNumber(r.actualUnitCost)}</span>,
      },
      {
        key: 'ppvToman',
        header: 'انحراف نرخ (PPV)',
        headerLabel: 'انحراف نرخ خرید',
        align: 'center',
        sortable: true,
        sortValue: r => r.ppvToman,
        exportValue: r => r.ppvToman,
        render: r => (
          <span
            className={`tabular-nums font-semibold ${
              r.ppvToman > 0 ? 'text-[var(--fiori-negative)]' : 'text-[var(--fiori-positive)]'
            }`}
          >
            {r.ppvToman > 0 ? '+' : ''}
            {formatNumber(r.ppvToman)}
          </span>
        ),
      },
      {
        key: 'usageVarianceToman',
        header: 'انحراف مصرف',
        headerLabel: 'انحراف مصرف',
        align: 'center',
        exportValue: r => r.usageVarianceToman,
        render: r => <span className="tabular-nums">{formatNumber(r.usageVarianceToman)}</span>,
      },
      {
        key: 'efficiencyVarianceToman',
        header: 'انحراف کارایی',
        headerLabel: 'انحراف کارایی',
        align: 'center',
        exportValue: r => r.efficiencyVarianceToman,
        render: r => <span className="tabular-nums">{formatNumber(r.efficiencyVarianceToman)}</span>,
      },
      {
        key: 'inventoryValuationToman',
        header: 'ارزش موجودی (تومان)',
        headerLabel: 'ارزش موجودی',
        align: 'center',
        sortable: true,
        sortValue: r => r.inventoryValuationToman,
        exportValue: r => r.inventoryValuationToman,
        render: r => <span className="tabular-nums font-bold">{formatNumber(r.inventoryValuationToman)}</span>,
      },
    ],
    [saveCostingPatch]
  );

  const tabItems: FioriIconTabItem[] = useMemo(
    () => [
      {
        id: 'qr_lot',
        label: 'سیاست (Q,R) و لات‌سایز',
        icon: <SlidersHorizontal className="w-4 h-4" />,
        count: policiesData?.summary.belowRopCount,
        badgeTone: (policiesData?.summary.belowRopCount || 0) > 0 ? 'negative' : 'neutral',
      },
      {
        id: 'abc_xyz',
        label: 'ماتریس ABC / XYZ',
        icon: <Grid3X3 className="w-4 h-4" />,
        count: policiesData?.summary.classACount,
      },
      {
        id: 'stock_status',
        label: 'وضعیت سه‌گانه و قفل حواله',
        icon: <ShieldAlert className="w-4 h-4" />,
        count: stockData?.stockStatusSummary.blockedPartsCount,
        badgeTone: (stockData?.stockStatusSummary.blockedPartsCount || 0) > 0 ? 'critical' : 'positive',
      },
      {
        id: 'cycle_count',
        label: 'شمارش دوره‌ای و دقت',
        icon: <ClipboardCheck className="w-4 h-4" />,
        count: stockData?.cycleCountSummary.totalCountsLogged,
      },
      {
        id: 'costing_wip',
        label: 'بهای استاندارد و WIP',
        icon: <Coins className="w-4 h-4" />,
      },
      {
        id: 'risk_fefo_health',
        label: 'حیاتی‌بودن، FEFO، ظرفیت، رزرو و سلامت قالب',
        icon: <Wrench className="w-4 h-4" />,
      },
    ],
    [policiesData, stockData]
  );

  const selectedCountSchedule = stockData?.cycleSchedule.find(c => c.partId === selectedCountPartId);
  const previewVariance =
    selectedCountSchedule && countedQtyInput !== ''
      ? Math.round((Number(countedQtyInput) - selectedCountSchedule.systemQty) * 100) / 100
      : 0;

  return (
    <div className="space-y-4">
      {/* Header Bar */}
      <div className="fiori-card p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[var(--fiori-text-primary)]">
            میز کار پیشرفته کنترل موجودی، شمارش دوره‌ای و بهای تمام‌شده
          </h2>
          <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
            سیاست (Q,R) و لات‌سایز (PL-01/03) · طبقه‌بندی ABC/XYZ (PL-02) · وضعیت سه‌گانه و قفل حواله (PL-10) · شمارش دوره‌ای (PL-11) · بهای استاندارد و WIP (PL-12)
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowPrintPreview(p => !p)}
            className="sap-btn-default px-3 py-1.5 text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>{showPrintPreview ? 'بستن پیش‌نمایش چاپ A4' : 'نسخه چاپ رسمی A4'}</span>
          </button>
          <button
            type="button"
            onClick={fetchAll}
            className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>بروزرسانی</span>
          </button>
        </div>
      </div>

      {/* Sub-Tabs */}
      <FioriIconTabBar
        tabs={tabItems}
        activeTab={activeTab}
        onChange={k => setActiveTab(k as ControlSubTab)}
      />

      <DataStateView
        loading={loading && !policiesData}
        error={error}
        errorCode="ERR-INV-CTRL"
        onRetry={fetchAll}
      >
        {showPrintPreview && policiesData && stockData ? (
          <div className="fiori-card p-5">
            <A4PrintDocumentLayout
              documentTitle="گزارش رسمی سیاست کنترل موجودی، وضعیت کیفی و ارزش‌گذاری WIP"
              documentNumber={`INV-CTRL-${toPersianDigits(new Date().getFullYear())}`}
              metaFields={[
                { label: 'تعداد اقلام تحت کنترل', value: formatNumber(policiesData.summary.totalParts) },
                { label: 'اقلام زیر نقطه سفارش (ROP)', value: formatNumber(policiesData.summary.belowRopCount) },
                {
                  label: 'دقت موجودی انبار',
                  value:
                    stockData.cycleCountSummary.avgInventoryAccuracyPct === null
                      ? 'ثبت نشده'
                      : `${toPersianDigits(stockData.cycleCountSummary.avgInventoryAccuracyPct)}٪`,
                },
                {
                  label: 'ارزش کل WIP فعال',
                  value: `${formatNumber(stockData.costingSummary.totalWipValuationToman)} تومان`,
                },
              ]}
            >
              <table className="w-full text-xs border-collapse border border-[#c2ccd6] tabular-nums">
                <thead>
                  <tr className="bg-[#f5f6f7]">
                    <th className="border border-[#c2ccd6] p-2 text-right">کد قطعه</th>
                    <th className="border border-[#c2ccd6] p-2 text-right">شرح کالا</th>
                    <th className="border border-[#c2ccd6] p-2 text-center">ABC/XYZ</th>
                    <th className="border border-[#c2ccd6] p-2 text-center">موجودی</th>
                    <th className="border border-[#c2ccd6] p-2 text-center">موجودی اطمینان</th>
                    <th className="border border-[#c2ccd6] p-2 text-center">نقطه سفارش</th>
                    <th className="border border-[#c2ccd6] p-2 text-center">مقدار سفارش (Q)</th>
                  </tr>
                </thead>
                <tbody>
                  {policiesData.items.slice(0, 20).map(it => (
                    <tr key={it.partId}>
                      <td className="border border-[#c2ccd6] p-1.5 font-mono" dir="ltr">
                        {it.partNumber}
                      </td>
                      <td className="border border-[#c2ccd6] p-1.5">{it.partName}</td>
                      <td className="border border-[#c2ccd6] p-1.5 text-center font-semibold">{it.abcXyzCell}</td>
                      <td className="border border-[#c2ccd6] p-1.5 text-center">{formatNumber(it.onHandQty)}</td>
                      <td className="border border-[#c2ccd6] p-1.5 text-center">{formatNumber(it.safetyStock)}</td>
                      <td className="border border-[#c2ccd6] p-1.5 text-center font-bold">{formatNumber(it.reorderPoint)}</td>
                      <td className="border border-[#c2ccd6] p-1.5 text-center">{formatNumber(it.recommendedLotQty)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </A4PrintDocumentLayout>
          </div>
        ) : (
          <>
            {/* TAB 1: (Q,R) & Lot Sizing */}
            {activeTab === 'qr_lot' && policiesData && (
              <div className="space-y-4">
                <FioriKpiStrip
                  items={[
                    {
                      id: 'total-parts',
                      label: 'اقلام تحت کنترل (Q,R)',
                      value: formatNumber(policiesData.summary.totalParts),
                      tone: 'brand',
                    },
                    {
                      id: 'below-rop',
                      label: 'زیر نقطه سفارش (نیازمند تأمین)',
                      value: formatNumber(policiesData.summary.belowRopCount),
                      tone: policiesData.summary.belowRopCount > 0 ? 'negative' : 'positive',
                    },
                    {
                      id: 'expired-policy',
                      label: 'نیازمند بازبینی دوره‌ای پارامتر',
                      value: formatNumber(policiesData.summary.expiredPoliciesCount),
                      tone: policiesData.summary.expiredPoliciesCount > 0 ? 'critical' : 'positive',
                    },
                    {
                      id: 'annual-val',
                      label: 'ارزش مصرف سالانه کل (تومان)',
                      value: formatNumber(policiesData.summary.totalAnnualValueToman),
                      tone: 'neutral',
                    },
                  ]}
                />

                {policiesData.summary.expiredPoliciesCount > 0 && (
                  <FioriMessageStrip
                    tone="warning"
                    title="هشدار انقضای بازبینی پارامترهای (Q,R)"
                  >
                    {`${toPersianDigits(policiesData.summary.expiredPoliciesCount)} قطعه بیش از چرخه ۹۰ روزه بازبینی نشده‌اند. با دابل‌کلیک روی سلول‌های زمان تأمین، σ یا MOQ می‌توانید پارامترها را مستقیم با کیبورد (Enter/Tab/Esc) ویرایش و بازبینی کنید.`}
                  </FioriMessageStrip>
                )}

                <FioriDataTable
                  viewId="inv-qr-policy"
                  exportFileName="inventory-qr-policy"
                  enableViewControls
                  columns={qrColumns}
                  data={filteredPolicyItems}
                  rowKey={r => r.partId}
                  autoPaginate
                  defaultPageSize={12}
                  toolbar={
                    <div className="flex flex-wrap items-center gap-2 w-full">
                      <div className="relative flex-1 min-w-[200px] max-w-xs">
                        <Search className="w-3.5 h-3.5 absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--fiori-text-muted)]" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={e => setSearchQuery(e.target.value)}
                          placeholder="جستجوی کد قطعه، شرح یا کلاس ABC/XYZ..."
                          className="fiori-input w-full pr-8 pl-7 h-8 text-xs"
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            onClick={() => setSearchQuery('')}
                            className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--fiori-text-muted)] cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                      <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={onlyBelowRop}
                          onChange={e => setOnlyBelowRop(e.target.checked)}
                          className="rounded border-[var(--fiori-border)]"
                        />
                        <span>فقط زیر نقطه سفارش</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={onlyExpired}
                          onChange={e => setOnlyExpired(e.target.checked)}
                          className="rounded border-[var(--fiori-border)]"
                        />
                        <span>فقط پارامترهای منقضی</span>
                      </label>
                      <ClearFiltersButton
                        size="xs"
                        visible={Boolean(searchQuery.trim()) || onlyBelowRop || onlyExpired}
                        onClick={() => {
                          setSearchQuery('');
                          setOnlyBelowRop(false);
                          setOnlyExpired(false);
                        }}
                      />
                    </div>
                  }
                />
              </div>
            )}

            {/* TAB 2: ABC/XYZ 3x3 Matrix */}
            {activeTab === 'abc_xyz' && policiesData && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  {/* 3x3 Matrix */}
                  <div className="lg:col-span-7 fiori-card p-4">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                        ماتریس ۳×۳ ارزش مصرف (ABC) و نوسان تقاضا (XYZ)
                      </h3>
                      {selectedMatrixCell && (
                        <button
                          type="button"
                          onClick={() => setSelectedMatrixCell(null)}
                          className="sap-btn-default px-2.5 py-1 text-xs whitespace-nowrap cursor-pointer"
                        >
                          نمایش همه سلول‌ها
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-4 gap-2 text-xs">
                      <div className="p-2 font-semibold text-[var(--fiori-text-secondary)] text-center">
                        کلاس ارزش / نوسان
                      </div>
                      <div className="p-2 font-bold text-center bg-[var(--fiori-surface-subtle)] rounded">
                        X (پایدار · CV≤۰.۲۵)
                      </div>
                      <div className="p-2 font-bold text-center bg-[var(--fiori-surface-subtle)] rounded">
                        Y (نوسانی · CV≤۰.۵۵)
                      </div>
                      <div className="p-2 font-bold text-center bg-[var(--fiori-surface-subtle)] rounded">
                        Z (نامنظم · CV&gt;۰.۵۵)
                      </div>

                      {(['A', 'B', 'C'] as const).map(abc => (
                        <React.Fragment key={abc}>
                          <div className="p-2.5 font-bold flex items-center justify-center bg-[var(--fiori-surface-subtle)] rounded">
                            کلاس {abc} ({abc === 'A' ? '۸۰٪' : abc === 'B' ? '۱۵٪' : '۵٪'})
                          </div>
                          {(['X', 'Y', 'Z'] as const).map(xyz => {
                            const cellKey = `${abc}${xyz}`;
                            const cell = policiesData.matrix[cellKey];
                            const isSelected = selectedMatrixCell === cellKey;
                            return (
                              <button
                                key={cellKey}
                                type="button"
                                onClick={() => setSelectedMatrixCell(isSelected ? null : cellKey)}
                                className={`p-3 rounded-[var(--fiori-radius-sm)] border text-right transition-colors cursor-pointer ${
                                  isSelected
                                    ? 'border-[var(--fiori-brand)] bg-[var(--fiori-brand-tint)]'
                                    : 'border-[var(--fiori-border)] bg-[var(--fiori-surface)] hover:bg-[var(--fiori-surface-hover)]'
                                }`}
                              >
                                <div className="flex items-center justify-between">
                                  <span className="font-bold text-sm text-[var(--fiori-text-primary)]">{cellKey}</span>
                                  <span className="tabular-nums font-bold text-[var(--fiori-brand)]">
                                    {toPersianDigits(cell?.count || 0)} قلم
                                  </span>
                                </div>
                                <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-1 truncate tabular-nums">
                                  {formatNumber(Math.round((cell?.valueToman || 0) / 1_000_000))} میلیون تومان
                                </div>
                              </button>
                            );
                          })}
                        </React.Fragment>
                      ))}
                    </div>
                  </div>

                  {/* Policy Recommendation Card */}
                  <div className="lg:col-span-5 fiori-card p-4 flex flex-col justify-between">
                    {(() => {
                      const activeCell = selectedMatrixCell || 'AX';
                      const info = policiesData.matrix[activeCell];
                      return (
                        <div className="space-y-3">
                          <div className="flex items-center justify-between border-b border-[var(--fiori-border-subtle)] pb-2">
                            <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                              پیشنهاد خودکار سیاست انبار — سلول {activeCell}
                            </h3>
                            <span className="text-xs font-semibold text-[var(--fiori-brand)] tabular-nums">
                              {toPersianDigits(info?.count || 0)} قطعه
                            </span>
                          </div>
                          <dl className="space-y-2 text-xs">
                            <div className="flex justify-between py-1 border-b border-[var(--fiori-border-subtle)]">
                              <dt className="text-[var(--fiori-text-secondary)]">دوره شمارش دوره‌ای:</dt>
                              <dd className="font-semibold text-[var(--fiori-text-primary)]">
                                {info?.policy.countCadence}
                              </dd>
                            </div>
                            <div className="flex justify-between py-1 border-b border-[var(--fiori-border-subtle)]">
                              <dt className="text-[var(--fiori-text-secondary)]">سطح سرویس پیشنهادی:</dt>
                              <dd className="font-bold text-[var(--fiori-brand)] tabular-nums">
                                {toPersianDigits(info?.policy.suggestedServiceLevel || 95)}٪
                              </dd>
                            </div>
                            <div className="flex justify-between py-1 border-b border-[var(--fiori-border-subtle)]">
                              <dt className="text-[var(--fiori-text-secondary)]">الگوریتم پیش‌بینی و سفارش:</dt>
                              <dd className="font-semibold text-[var(--fiori-text-primary)]">
                                {info?.policy.forecastRule}
                              </dd>
                            </div>
                            <div className="pt-1">
                              <dt className="text-[var(--fiori-text-secondary)] mb-1">توصیه اجرایی:</dt>
                              <dd className="p-2.5 rounded bg-[var(--fiori-surface-subtle)] text-[var(--fiori-text-primary)] leading-relaxed">
                                {info?.policy.policyHint}
                              </dd>
                            </div>
                          </dl>
                        </div>
                      );
                    })()}
                  </div>
                </div>

                <FioriDataTable
                  viewId="inv-abc-xyz-table"
                  exportFileName="abc-xyz-classification"
                  enableViewControls
                  columns={qrColumns.slice(0, 8)}
                  data={filteredPolicyItems}
                  rowKey={r => r.partId}
                  autoPaginate
                  defaultPageSize={10}
                />
              </div>
            )}

            {/* TAB 3: 3-Status Stock & Issue Lock (PL-10) */}
            {activeTab === 'stock_status' && stockData && (
              <div className="space-y-4">
                <FioriKpiStrip
                  items={[
                    {
                      id: 'st-unr',
                      label: 'موجودی آزاد (Unrestricted)',
                      value: formatNumber(stockData.stockStatusSummary.unrestrictedTotal),
                      tone: 'positive',
                    },
                    {
                      id: 'st-qi',
                      label: 'در بازرسی کیفی (QI)',
                      value: formatNumber(stockData.stockStatusSummary.qiTotal),
                      tone: 'critical',
                    },
                    {
                      id: 'st-blk',
                      label: 'موجودی مسدود (Blocked)',
                      value: formatNumber(stockData.stockStatusSummary.blockedTotal),
                      tone: stockData.stockStatusSummary.blockedTotal > 0 ? 'negative' : 'neutral',
                    },
                    {
                      id: 'st-blk-cnt',
                      label: 'اقلام دارای قفل حواله / قرنطینه',
                      value: formatNumber(stockData.stockStatusSummary.blockedPartsCount),
                      tone: stockData.stockStatusSummary.blockedPartsCount > 0 ? 'negative' : 'positive',
                    },
                  ]}
                />

                <FioriMessageStrip
                  tone="info"
                  title="کنترل سیستمی قفل حواله (PL-10)"
                >
                  موجودی در وضعیت «بازرسی کیفی (QI)» یا «مسدود (Blocked)» تا زمان ثبت تصمیم کاربری (Usage Decision) و آزادسازی، اجازه صدور حواله مصرف برای خطوط تولید را ندارد.
                </FioriMessageStrip>

                <FioriDataTable
                  viewId="inv-three-status"
                  exportFileName="inventory-three-status"
                  enableViewControls
                  columns={stockStatusColumns}
                  data={stockData.stockStatusRows}
                  rowKey={r => r.partId}
                  autoPaginate
                  defaultPageSize={12}
                />
              </div>
            )}

            {/* TAB 4: Cycle Counting & Reason-Coded Adjustments (PL-11) */}
            {activeTab === 'cycle_count' && stockData && (
              <div className="space-y-4">
                <FioriKpiStrip
                  items={[
                    {
                      id: 'cc-acc',
                      label: 'شاخص دقت موجودی انبار (Inventory Accuracy)',
                      value:
                        stockData.cycleCountSummary.avgInventoryAccuracyPct === null
                          ? 'ثبت نشده'
                          : `${toPersianDigits(stockData.cycleCountSummary.avgInventoryAccuracyPct)}٪`,
                      tone:
                        stockData.cycleCountSummary.avgInventoryAccuracyPct === null
                          ? 'neutral'
                          : stockData.cycleCountSummary.avgInventoryAccuracyPct >= 97
                          ? 'positive'
                          : 'critical',
                    },
                    {
                      id: 'cc-cnt',
                      label: 'تعداد شمارش‌های ثبت‌شده',
                      value: formatNumber(stockData.cycleCountSummary.totalCountsLogged),
                      tone: 'brand',
                    },
                    {
                      id: 'cc-shr',
                      label: 'کسری متصل به ضایعات/افت (واحد)',
                      value: formatNumber(stockData.cycleCountSummary.totalShrinkageUnits),
                      tone: stockData.cycleCountSummary.totalShrinkageUnits > 0 ? 'negative' : 'positive',
                    },
                  ]}
                />

                {/* Physical Count Entry Form */}
                <form onSubmit={handleSubmitCycleCount} className="fiori-card p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                      ثبت شمارش فیزیکی و تعدیل با کد علت (PL-11)
                    </h3>
                    {selectedCountSchedule && (
                      <span className="text-xs text-[var(--fiori-text-secondary)] tabular-nums">
                        موجودی سیستمی فعلی: <strong>{formatNumber(selectedCountSchedule.systemQty)}</strong> · مغایرت:{' '}
                        <strong
                          className={
                            previewVariance === 0
                              ? 'text-[var(--fiori-positive)]'
                              : 'text-[var(--fiori-negative)]'
                          }
                        >
                          {previewVariance > 0 ? '+' : ''}
                          {formatNumber(previewVariance)}
                        </strong>
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                    <div className="md:col-span-4">
                      <label className="block text-[11px] font-semibold mb-1">قطعه هدف (برنامه ABC)</label>
                      <select
                        value={selectedCountPartId}
                        onChange={e => {
                          const pid = e.target.value;
                          setSelectedCountPartId(pid);
                          const found = stockData.cycleSchedule.find(c => c.partId === pid);
                          if (found) setCountedQtyInput(String(found.systemQty));
                        }}
                        className="fiori-input w-full h-9 text-xs"
                      >
                        {stockData.cycleSchedule.map(c => (
                          <option key={c.partId} value={c.partId}>
                            [{c.abcClass} - {c.cadenceFa}] {c.partNumber} — {c.partName}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[11px] font-semibold mb-1">مقدار شمارش فیزیکی</label>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        required
                        value={countedQtyInput}
                        onChange={e => setCountedQtyInput(e.target.value)}
                        className="fiori-input w-full h-9 text-xs tabular-nums"
                      />
                    </div>
                    <div className="md:col-span-3">
                      <label className="block text-[11px] font-semibold mb-1">کد علت تعدیل</label>
                      <select
                        value={reasonCodeInput}
                        onChange={e => setReasonCodeInput(e.target.value as AdjustmentReasonCode)}
                        className="fiori-input w-full h-9 text-xs"
                      >
                        {(Object.keys(REASON_LABELS) as AdjustmentReasonCode[]).map(k => (
                          <option key={k} value={k}>
                            {REASON_LABELS[k]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-[11px] font-semibold mb-1">توضیح (اختیاری)</label>
                      <input
                        type="text"
                        value={countNotesInput}
                        onChange={e => setCountNotesInput(e.target.value)}
                        placeholder="شماره سند یا توضیح"
                        className="fiori-input w-full h-9 text-xs"
                      />
                    </div>
                    <div className="md:col-span-1">
                      <button
                        type="submit"
                        disabled={submittingCount || !selectedCountPartId}
                        className="sap-btn-emphasized w-full h-9 text-xs whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        {submittingCount ? '...' : 'ثبت'}
                      </button>
                    </div>
                  </div>
                </form>

                {/* Cycle Schedule & Audit Log */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
                  <div className="xl:col-span-7">
                    <FioriDataTable
                      viewId="inv-cycle-schedule"
                      exportFileName="cycle-count-schedule"
                      enableViewControls
                      data={stockData.cycleSchedule}
                      rowKey={r => r.partId}
                      autoPaginate
                      defaultPageSize={8}
                      columns={[
                        {
                          key: 'partNumber',
                          header: 'کد قطعه',
                          exportValue: r => r.partNumber,
                          render: r => <Code value={r.partNumber} />,
                        },
                        {
                          key: 'partName',
                          header: 'شرح کالا',
                          exportValue: r => r.partName,
                          render: r => <span className="font-semibold">{r.partName}</span>,
                        },
                        {
                          key: 'abcClass',
                          header: 'تواتر ABC',
                          align: 'center',
                          exportValue: r => `${r.abcClass} - ${r.cadenceFa}`,
                          render: r => (
                            <span className="text-xs font-semibold">
                              {r.abcClass} · {r.cadenceFa}
                            </span>
                          ),
                        },
                        {
                          key: 'systemQty',
                          header: 'موجودی سیستم',
                          align: 'center',
                          exportValue: r => r.systemQty,
                          render: r => <span className="tabular-nums">{formatNumber(r.systemQty)}</span>,
                        },
                        {
                          key: 'accuracyPct',
                          header: 'دقت شمارش',
                          align: 'center',
                          exportValue: r => (r.accuracyPct === null ? 'ثبت نشده' : `${r.accuracyPct}%`),
                          render: r =>
                            r.accuracyPct === null ? (
                              <span className="text-xs text-[var(--fiori-text-muted)]">ثبت نشده</span>
                            ) : (
                              <FioriObjectStatus
                                tone={r.accuracyPct >= 98 ? 'positive' : r.accuracyPct >= 95 ? 'critical' : 'negative'}
                                label={`${toPersianDigits(r.accuracyPct)}٪`}
                                icon={false}
                              />
                            ),
                        },
                      ]}
                    />
                  </div>
                  <div className="xl:col-span-5 fiori-card p-4 space-y-2.5">
                    <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                      تاریخچه تعدیلات شمارش و ارتباط با ضایعات
                    </h3>
                    {stockData.cycleCounts.length === 0 ? (
                      <p className="text-xs text-[var(--fiori-text-secondary)] py-6 text-center">
                        هنوز تعدیل شمارش فیزیکی ثبت نشده است. از فرم بالا اولین شمارش را ثبت کنید.
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-[380px] overflow-y-auto">
                        {stockData.cycleCounts.map(log => (
                          <div
                            key={log.id}
                            className="p-2.5 rounded border border-[var(--fiori-border-subtle)] bg-[var(--fiori-surface-subtle)] text-xs space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <Code value={log.partNumber} />
                              <span
                                className={`tabular-nums font-bold ${
                                  log.varianceQty === 0
                                    ? 'text-[var(--fiori-positive)]'
                                    : 'text-[var(--fiori-negative)]'
                                }`}
                              >
                                مغایرت: {log.varianceQty > 0 ? '+' : ''}
                                {formatNumber(log.varianceQty)}
                              </span>
                            </div>
                            <div className="font-semibold text-[var(--fiori-text-primary)]">{log.partName}</div>
                            <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
                              <span>{REASON_LABELS[log.reasonCode] || log.reasonCode}</span>
                              <span className="tabular-nums">دقت: {toPersianDigits(log.accuracyPct)}٪</span>
                            </div>
                            {log.adjustmentDocNumber && (
                              <div className="text-[11px] text-[var(--fiori-brand)] font-mono" dir="ltr">
                                سند تعدیل انبار: {log.adjustmentDocNumber}
                              </div>
                            )}
                            {log.linkedScrapQty > 0 && (
                              <div className="text-[11px] text-[var(--fiori-negative)] flex items-center gap-1">
                                <AlertTriangle className="w-3 h-3" />
                                <span>
                                  {formatNumber(log.linkedScrapQty)} واحد به پرونده ضایعات متصل شد
                                  {log.scrapDocNumber ? ` (${log.scrapDocNumber})` : ''}
                                </span>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 5: Standard Costing, Variances & Live WIP Valuation (PL-12) */}
            {activeTab === 'costing_wip' && stockData && (
              <div className="space-y-4">
                <FioriKpiStrip
                  items={[
                    {
                      id: 'cost-wip',
                      label: 'ارزش کل کار در جریان (Live WIP)',
                      value: `${formatNumber(stockData.costingSummary.totalWipValuationToman)} ت`,
                      tone: 'brand',
                    },
                    {
                      id: 'cost-ppv',
                      label: 'انحراف نرخ خرید (PPV)',
                      value: `${formatNumber(stockData.costingSummary.totalPpvToman)} ت`,
                      tone: stockData.costingSummary.totalPpvToman > 0 ? 'negative' : 'positive',
                    },
                    {
                      id: 'cost-use',
                      label: 'انحراف مصرف مواد',
                      value: `${formatNumber(stockData.costingSummary.totalUsageVarianceToman)} ت`,
                      tone: 'critical',
                    },
                    {
                      id: 'cost-eff',
                      label: 'انحراف کارایی تولید',
                      value: `${formatNumber(stockData.costingSummary.totalEfficiencyVarianceToman)} ت`,
                      tone: stockData.costingSummary.totalEfficiencyVarianceToman > 0 ? 'negative' : 'positive',
                    },
                  ]}
                />

                <FioriDataTable
                  viewId="inv-std-costing"
                  exportFileName="standard-costing-variances"
                  enableViewControls
                  columns={costingColumns}
                  data={stockData.costingRows}
                  rowKey={r => r.partId}
                  autoPaginate
                  defaultPageSize={10}
                />

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="fiori-card p-4 space-y-2">
                    <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[var(--fiori-brand)]" />
                      ارزش‌گذاری لحظه‌ای کار در جریان (WIP Valuation)
                    </h3>
                    <FioriDataTable
                      viewId="inv-wip-val"
                      exportFileName="wip-valuation"
                      data={stockData.activeWipValuation}
                      rowKey={r => r.moNumber}
                      compact
                      columns={[
                        { key: 'mo', header: 'دستور ساخت', render: r => <Code value={r.moNumber} /> },
                        { key: 'part', header: 'قطعه', render: r => <span>{r.partName}</span> },
                        {
                          key: 'wip',
                          header: 'تعداد در جریان',
                          align: 'center',
                          render: r => <span className="tabular-nums">{formatNumber(r.wipUnits)}</span>,
                        },
                        {
                          key: 'val',
                          header: 'ارزش WIP (تومان)',
                          align: 'center',
                          render: r => <span className="tabular-nums font-bold">{formatNumber(r.wipValueToman)}</span>,
                        },
                      ]}
                    />
                  </div>

                  <div className="fiori-card p-4 space-y-2">
                    <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                      <Coins className="w-4 h-4 text-[var(--fiori-positive)]" />
                      سودآوری قراردادهای تأمین و تولید
                    </h3>
                    <FioriDataTable
                      viewId="inv-contract-profit"
                      exportFileName="contract-profitability"
                      data={stockData.contractProfitability}
                      rowKey={r => r.contractNumber}
                      compact
                      columns={[
                        { key: 'num', header: 'شماره قرارداد', render: r => <Code value={r.contractNumber} /> },
                        { key: 'cust', header: 'طرف قرارداد', render: r => <span>{r.customerName}</span> },
                        {
                          key: 'profit',
                          header: 'سود برآوردی (تومان)',
                          align: 'center',
                          render: r => <span className="tabular-nums font-semibold">{formatNumber(r.profitToman)}</span>,
                        },
                        {
                          key: 'margin',
                          header: 'حاشیه سود',
                          align: 'center',
                          render: r => (
                            <FioriObjectStatus
                              tone={r.marginPct >= 20 ? 'positive' : r.marginPct >= 12 ? 'critical' : 'negative'}
                              label={`${toPersianDigits(r.marginPct)}٪`}
                              icon={false}
                            />
                          ),
                        },
                      ]}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* TAB 6: PLN-2/3/4/5/6 Inventory Control Extensions */}
            {activeTab === 'risk_fefo_health' && <InventoryExtensionsPanel />}
          </>
        )}
      </DataStateView>
    </div>
  );
};
