import React, { useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  ArrowUpRight,
  ArrowDownLeft,
  FileEdit,
  ScrollText,
  Warehouse,
  RefreshCw,
  ExternalLink,
  Truck,
  ShieldCheck,
  Search,
  Filter,
  FilterX,
  ChevronUp,
  ChevronDown,
  AlertTriangle,
  PieChart,
  BarChart3,
  CheckCircle2,
} from 'lucide-react';
import {
  InventoryDashboardMetrics,
  DetailedStockBalance,
  SapcoContract,
  WarehouseDefinition,
  InventoryDocument,
  StockOwnership,
} from '../../types/inventory';
import { formatNumber, formatWeightKg, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { getUomShortLabelFa, normalizeUomCode } from '../../utils/uomConversion';
import { KpiCardsSkeleton, TableSkeleton } from '../ui/Skeleton';
import {
  FioriDynamicPage,
  FioriDonutChart,
  FioriGroupedBarChart,
  FioriHorizontalBarList,
  FioriDonutSlice,
  FioriGroupedBarDatum,
  FioriHorizontalBarItem,
} from '../fiori/ui';
import { StockTrendD3Chart } from './StockTrendD3Chart';

export interface DashboardReorderAlert {
  part: {
    id: string;
    code: string;
    name: string;
    unit?: string;
  };
  currentStock: number;
  reorderPoint: number;
  shortageAmount: number;
  coveragePercent: number;
  severity: 'CRITICAL' | 'WARNING';
}

interface InventoryDashboardProps {
  metrics: InventoryDashboardMetrics | null;
  contracts: SapcoContract[];
  warehouses: WarehouseDefinition[];
  balances: DetailedStockBalance[];
  documents?: InventoryDocument[];
  reorderAlerts?: DashboardReorderAlert[];
  loading: boolean;
  embedded?: boolean;
  onRefresh: () => Promise<void>;
  onOpenReceipt: () => void;
  onOpenIssue: () => void;
  onOpenCustomerDelivery?: () => void;
  onOpenTransfer: () => void;
  onOpenAdjustment: () => void;
  onNavigateToInquiry: () => void;
  onNavigateToSapco: () => void;
  onNavigateToLedger: () => void;
  onNavigateToAlerts?: () => void;
}

type QmQuickFilter = 'ALL' | 'UNRESTRICTED' | 'QI' | 'BLOCKED';

function formatCompactKg(kg: number): string {
  const safe = Number.isFinite(kg) ? kg : 0;
  if (safe >= 1000) {
    const tons = Math.round((safe / 1000) * 10) / 10;
    return `${toPersianDigits(tons.toLocaleString('en-US'))} تن`;
  }
  return `${formatNumber(Math.round(safe))} kg`;
}

export const InventoryDashboard: React.FC<InventoryDashboardProps> = ({
  metrics,
  contracts,
  warehouses,
  balances,
  documents = [],
  reorderAlerts = [],
  loading,
  embedded = false,
  onRefresh,
  onOpenReceipt,
  onOpenIssue,
  onOpenCustomerDelivery,
  onOpenTransfer,
  onOpenAdjustment,
  onNavigateToInquiry,
  onNavigateToSapco,
  onNavigateToLedger,
  onNavigateToAlerts,
}) => {
  // SAP Fiori Overview Collapsible Filter Bar state
  const [filterBarExpanded, setFilterBarExpanded] = useState(true);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState<string>('ALL');
  const [selectedOwnership, setSelectedOwnership] = useState<'ALL' | StockOwnership>('ALL');
  const [selectedQmStatus, setSelectedQmStatus] = useState<QmQuickFilter>('ALL');
  const [quickSearch, setQuickSearch] = useState<string>('');

  const hasActiveFilters =
    selectedWarehouseId !== 'ALL' ||
    selectedOwnership !== 'ALL' ||
    selectedQmStatus !== 'ALL' ||
    quickSearch.trim().length > 0;

  const activeFiltersCount =
    (selectedWarehouseId !== 'ALL' ? 1 : 0) +
    (selectedOwnership !== 'ALL' ? 1 : 0) +
    (selectedQmStatus !== 'ALL' ? 1 : 0) +
    (quickSearch.trim().length > 0 ? 1 : 0);

  const handleResetFilters = () => {
    setSelectedWarehouseId('ALL');
    setSelectedOwnership('ALL');
    setSelectedQmStatus('ALL');
    setQuickSearch('');
  };

  // Filtered balances for Overview Cards + Warehouse Distribution Table
  const filteredBalances = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    return balances.filter(b => {
      if (selectedWarehouseId !== 'ALL' && b.warehouseId !== selectedWarehouseId) return false;
      if (selectedOwnership !== 'ALL' && b.ownership !== selectedOwnership) return false;
      if (selectedQmStatus === 'UNRESTRICTED' && (b.unrestrictedKg || 0) <= 0 && (b.unrestrictedQty || 0) <= 0) {
        return false;
      }
      if (selectedQmStatus === 'QI' && (b.qualityInspectionKg || 0) <= 0 && (b.qualityInspectionQty || 0) <= 0) {
        return false;
      }
      if (selectedQmStatus === 'BLOCKED' && (b.blockedKg || 0) <= 0 && (b.blockedQty || 0) <= 0) {
        return false;
      }
      if (q) {
        const hay = `${b.partCode || ''} ${b.partName || ''} ${b.warehouseId || ''} ${b.warehouseName || ''} ${b.lotNumber || ''} ${b.contractNumber || ''} ${b.materialGrade || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [balances, selectedWarehouseId, selectedOwnership, selectedQmStatus, quickSearch]);

  // Base balances (respecting warehouse + search, before ownership/QM slice clicks) so donuts remain clickable
  const baseBalancesForCharts = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    return balances.filter(b => {
      if (selectedWarehouseId !== 'ALL' && b.warehouseId !== selectedWarehouseId) return false;
      if (q) {
        const hay = `${b.partCode || ''} ${b.partName || ''} ${b.warehouseName || ''} ${b.lotNumber || ''} ${b.contractNumber || ''} ${b.materialGrade || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [balances, selectedWarehouseId, quickSearch]);

  // Live KPI aggregates (uses server metrics when unfiltered for 100% parity, recomputes live when filtered)
  const effectiveMetrics = useMemo(() => {
    if (!hasActiveFilters && metrics) {
      return metrics;
    }
    let totalPhysicalKg = 0;
    let totalPhysicalPcs = 0;
    let totalAvailableKg = 0;
    let totalAvailablePcs = 0;
    let totalSapcoConsignmentKg = 0;
    let totalCompanyOwnedKg = 0;
    let totalReservedKg = 0;
    let totalQualityBlockedKg = 0;

    for (const b of filteredBalances) {
      const unitCode = normalizeUomCode(b.unit || 'PCS');
      totalPhysicalKg += b.physicalKg || 0;
      totalAvailableKg += b.availableKg ?? b.unrestrictedKg ?? 0;
      totalReservedKg += b.reservedKg || 0;
      totalQualityBlockedKg += (b.qualityInspectionKg || 0) + (b.blockedKg || 0);
      if (unitCode !== 'KG') {
        totalPhysicalPcs += b.physicalQty || 0;
        totalAvailablePcs += b.availableQty ?? b.unrestrictedQty ?? 0;
      }
      if (b.ownership === 'SAPCO_SUPPLIER_OWNED') {
        totalSapcoConsignmentKg += b.physicalKg || 0;
      } else if (b.ownership === 'COMPANY_OWNED') {
        totalCompanyOwnedKg += b.physicalKg || 0;
      }
    }

    return {
      totalPhysicalKg,
      totalPhysicalPcs,
      totalAvailableKg,
      totalAvailablePcs,
      totalSapcoConsignmentKg,
      totalCompanyOwnedKg,
      totalReservedKg,
      totalQualityBlockedKg,
    };
  }, [hasActiveFilters, metrics, filteredBalances]);

  // Card 1: Ownership Split Donut
  const ownershipChart = useMemo(() => {
    let sapcoKg = 0;
    let companyKg = 0;
    let customerKg = 0;
    for (const b of baseBalancesForCharts) {
      const kg = b.physicalKg || 0;
      if (b.ownership === 'SAPCO_SUPPLIER_OWNED') sapcoKg += kg;
      else if (b.ownership === 'COMPANY_OWNED') companyKg += kg;
      else customerKg += kg;
    }
    const totalKg = sapcoKg + companyKg + customerKg;
    const slices: FioriDonutSlice[] = [
      {
        key: 'SAPCO_SUPPLIER_OWNED',
        label: 'امانی ساپکو',
        value: sapcoKg,
        displayValue: formatCompactKg(sapcoKg),
        color: '#e9730c',
      },
      {
        key: 'COMPANY_OWNED',
        label: 'ملکی شرکت',
        value: companyKg,
        displayValue: formatCompactKg(companyKg),
        color: '#0070f2',
      },
    ];
    if (customerKg > 0) {
      slices.push({
        key: 'CUSTOMER_SUPPLIED',
        label: 'امانی مشتری',
        value: customerKg,
        displayValue: formatCompactKg(customerKg),
        color: '#5b738b',
      });
    }
    return { slices, totalKg };
  }, [baseBalancesForCharts]);

  // Card 2: Quality Status (QM) Donut
  const qmChart = useMemo(() => {
    let unrestrictedKg = 0;
    let qiKg = 0;
    let blockedKg = 0;
    const source = selectedOwnership === 'ALL'
      ? baseBalancesForCharts
      : baseBalancesForCharts.filter(b => b.ownership === selectedOwnership);

    for (const b of source) {
      unrestrictedKg += b.unrestrictedKg ?? b.availableKg ?? 0;
      qiKg += b.qualityInspectionKg || 0;
      blockedKg += b.blockedKg || 0;
    }
    const totalKg = unrestrictedKg + qiKg + blockedKg;
    const slices: FioriDonutSlice[] = [
      {
        key: 'UNRESTRICTED',
        label: 'آزاد (ATP)',
        value: unrestrictedKg,
        displayValue: formatCompactKg(unrestrictedKg),
        color: '#256f3a',
      },
      {
        key: 'QI',
        label: 'قرنطینه (QI)',
        value: qiKg,
        displayValue: formatCompactKg(qiKg),
        color: '#e76500',
      },
      {
        key: 'BLOCKED',
        label: 'مسدود (Blocked)',
        value: blockedKg,
        displayValue: formatCompactKg(blockedKg),
        color: '#aa0808',
      },
    ];
    return { slices, totalKg };
  }, [baseBalancesForCharts, selectedOwnership]);

  // Card 3: Goods Receipt (101) vs Goods Issue (261) Grouped Bar Chart over recent active days
  const movementThroughput = useMemo(() => {
    const postedDocs = documents.filter(d => {
      if (d.postingStatus !== 'POSTED') return false;
      if (selectedWarehouseId !== 'ALL' && d.warehouseId !== selectedWarehouseId && d.targetWarehouseId !== selectedWarehouseId) {
        return false;
      }
      if (selectedOwnership !== 'ALL' && d.ownership !== selectedOwnership) return false;
      return true;
    });

    const dayBuckets = new Map<
      string,
      { isoDay: string; receiptCount: number; issueCount: number; receiptKg: number; issueKg: number }
    >();

    let totalReceipts = 0;
    let totalIssues = 0;

    for (const doc of postedDocs) {
      const mvt = doc.movementType;
      const isReceipt =
        mvt === '101' ||
        mvt === '561' ||
        doc.documentType === 'RECEIPT_RAW_MATERIAL' ||
        doc.documentType === 'RECEIPT_FINISHED_GOODS' ||
        doc.documentType === 'OPENING_BALANCE';
      const isIssue =
        mvt === '261' ||
        mvt === '601' ||
        doc.documentType === 'ISSUE_RAW_MATERIAL' ||
        doc.documentType === 'ISSUE_FINISHED_GOODS' ||
        doc.documentType === 'DELIVERY_CUSTOMER' ||
        doc.documentType === 'SHIPMENT_CUSTOMER';

      if (!isReceipt && !isIssue) continue;

      const rawDate = doc.documentDate || doc.postedAt || doc.createdAt || '';
      const isoDay = rawDate.slice(0, 10) || 'unknown';
      const entry = dayBuckets.get(isoDay) || {
        isoDay,
        receiptCount: 0,
        issueCount: 0,
        receiptKg: 0,
        issueKg: 0,
      };
      if (isReceipt) {
        entry.receiptCount += 1;
        entry.receiptKg += doc.totalWeightKg || 0;
        totalReceipts += 1;
      }
      if (isIssue) {
        entry.issueCount += 1;
        entry.issueKg += doc.totalWeightKg || 0;
        totalIssues += 1;
      }
      dayBuckets.set(isoDay, entry);
    }

    const sortedDays = Array.from(dayBuckets.values())
      .sort((a, b) => a.isoDay.localeCompare(b.isoDay))
      .slice(-7);

    const chartData: FioriGroupedBarDatum[] = sortedDays.map(bucket => {
      const jalaliFull = bucket.isoDay !== 'unknown' ? formatToJalali(bucket.isoDay) : '—';
      const parts = jalaliFull.split('/');
      const shortLabel = parts.length === 3 ? `${parts[1]}/${parts[2]}` : jalaliFull;
      return {
        key: bucket.isoDay,
        label: shortLabel,
        primaryValue: bucket.receiptCount,
        secondaryValue: bucket.issueCount,
        primaryDisplay: `${toPersianDigits(bucket.receiptCount)} سند (${formatCompactKg(bucket.receiptKg)})`,
        secondaryDisplay: `${toPersianDigits(bucket.issueCount)} سند (${formatCompactKg(bucket.issueKg)})`,
      };
    });

    return {
      chartData,
      totalReceipts,
      totalIssues,
      totalPosted: totalReceipts + totalIssues,
    };
  }, [documents, selectedWarehouseId, selectedOwnership]);

  // Card 4: ROP Shortages Top-4 Horizontal Bars
  const ropBarItems: FioriHorizontalBarItem[] = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    const filtered = reorderAlerts.filter(a => {
      if (!q) return true;
      return (
        a.part.code.toLowerCase().includes(q) ||
        a.part.name.toLowerCase().includes(q)
      );
    });
    return filtered.slice(0, 4).map(alert => {
      const unitFa = getUomShortLabelFa(alert.part.unit || 'KG');
      return {
        key: alert.part.id,
        label: alert.part.name,
        sublabel: alert.part.code,
        value: Math.max(0, alert.coveragePercent),
        maxValue: 100,
        displayValue: `${formatNumber(alert.currentStock)} / ${formatNumber(alert.reorderPoint)} ${unitFa}`,
        color: alert.severity === 'CRITICAL' ? '#aa0808' : '#e76500',
      };
    });
  }, [reorderAlerts, quickSearch]);

  const criticalRopCount = useMemo(
    () => reorderAlerts.filter(a => a.severity === 'CRITICAL').length,
    [reorderAlerts]
  );

  // Aggregate warehouse rows cleanly including non-weight units (ROLL, PCS, M, etc.)
  const warehouseRows = useMemo(() => {
    const visibleWarehouses =
      selectedWarehouseId === 'ALL'
        ? warehouses
        : warehouses.filter(w => w.id === selectedWarehouseId);

    return visibleWarehouses.map(wh => {
      const whBalances = filteredBalances.filter(b => b.warehouseId === wh.id);
      const totalKg = whBalances.reduce((sum, b) => sum + (b.physicalKg || 0), 0);
      const nonWeightByUnit = new Map<string, number>();
      for (const b of whBalances) {
        const unitCode = normalizeUomCode(b.unit || 'PCS');
        if (unitCode !== 'KG' && (b.physicalQty || 0) > 0) {
          nonWeightByUnit.set(
            unitCode,
            Math.round(((nonWeightByUnit.get(unitCode) || 0) + b.physicalQty) * 1000) / 1000
          );
        }
      }
      const activeItemsCount = whBalances.filter(
        b => (b.physicalKg || 0) > 0 || (b.physicalQty || 0) > 0
      ).length;
      const lotsCount = new Set(whBalances.map(b => b.lotNumber).filter(Boolean)).size;

      return {
        wh,
        totalKg,
        nonWeightSummary: Array.from(nonWeightByUnit.entries()).map(([u, q]) => ({
          unitCode: u,
          unitFa: getUomShortLabelFa(u),
          qty: q,
        })),
        activeItemsCount,
        lotsCount,
      };
    });
  }, [warehouses, filteredBalances, selectedWarehouseId]);

  if (loading && !metrics && balances.length === 0) {
    return (
      <div className="space-y-4">
        <KpiCardsSkeleton count={4} columns={4} theme="light" />
        <TableSkeleton rows={6} columns={6} theme="light" />
      </div>
    );
  }

  // Industrial SAP Fiori Horizon Analytical KPI Strip (compact, flat hairline dividers)
  const kpiStrip = (
    <div className="fiori-horizon-card bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] overflow-hidden">
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-[var(--fiori-border-subtle)]">
        <div className="fiori-facet-hover px-3.5 py-2.5 flex flex-col justify-between">
          <div className="text-[11px] font-medium text-[var(--fiori-text-secondary)]">
            موجودی فیزیکی کل {hasActiveFilters ? '(فیلترشده)' : 'کارخانه'}
          </div>
          <div className="mt-1 text-base font-bold text-[var(--fiori-text-primary)] font-mono tabular-nums">
            {formatWeightKg(effectiveMetrics.totalPhysicalKg || 0)}
          </div>
          <div className="mt-1 text-[10px] text-[var(--fiori-text-muted)] flex items-center justify-between tabular-nums">
            <span>اقلام عددی و مجموعه‌ها</span>
            <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">
              {formatNumber(effectiveMetrics.totalPhysicalPcs || 0)} عدد
            </span>
          </div>
        </div>

        <div className="fiori-facet-hover px-3.5 py-2.5 flex flex-col justify-between">
          <div className="text-[11px] font-medium text-[var(--fiori-text-secondary)]">
            موجودی آزاد و قابل تخصیص (ATP)
          </div>
          <div className="mt-1 text-base font-bold text-[var(--fiori-positive)] font-mono tabular-nums">
            {formatWeightKg(effectiveMetrics.totalAvailableKg || 0)}
          </div>
          <div className="mt-1 text-[10px] text-[var(--fiori-text-muted)] flex items-center justify-between tabular-nums">
            <span>آزاد جهت صدور حواله ۲۶۱</span>
            <span className="font-mono font-semibold text-[var(--fiori-positive)]">
              {formatNumber(effectiveMetrics.totalAvailablePcs || 0)} عدد
            </span>
          </div>
        </div>

        <div className="fiori-facet-hover px-3.5 py-2.5 flex flex-col justify-between">
          <div className="text-[11px] font-medium text-[var(--fiori-text-secondary)]">
            ورق امانی ساپکو (تامین‌کننده)
          </div>
          <div className="mt-1 text-base font-bold text-[var(--fiori-critical)] font-mono tabular-nums">
            {formatWeightKg(effectiveMetrics.totalSapcoConsignmentKg || 0)}
          </div>
          <div className="mt-1 text-[10px] text-[var(--fiori-text-muted)] flex items-center justify-between tabular-nums">
            <span>مالکیت شرکتی کارخانه</span>
            <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">
              {formatWeightKg(effectiveMetrics.totalCompanyOwnedKg || 0)}
            </span>
          </div>
        </div>

        <div className="fiori-facet-hover px-3.5 py-2.5 flex flex-col justify-between">
          <div className="text-[11px] font-medium text-[var(--fiori-text-secondary)]">
            رزرو تولید / قرنطینه کیفی (QM)
          </div>
          <div className="mt-1 text-base font-bold text-[var(--fiori-text-primary)] font-mono tabular-nums">
            {formatWeightKg(effectiveMetrics.totalReservedKg || 0)}
          </div>
          <div className="mt-1 text-[10px] text-[var(--fiori-text-muted)] flex items-center justify-between tabular-nums">
            <span>بلوکه کیفی / قرنطینه</span>
            <span
              className={`font-mono font-semibold ${
                (effectiveMetrics.totalQualityBlockedKg || 0) > 0
                  ? 'text-[var(--fiori-negative)]'
                  : 'text-[var(--fiori-text-secondary)]'
              }`}
            >
              {formatWeightKg(effectiveMetrics.totalQualityBlockedKg || 0)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <FioriDynamicPage
      embedded={embedded}
      title="سامانه مدیریت و کاردکس انبار قطعات و ورق (SAP MM / WM)"
      subtitle="پیشخوان تحلیلی موجودی، تفکیک مالکیت امانی ساپکو، وضعیت کیفی QM و توزیع انبارها"
      collapsibleFilters={false}
      kpiStrip={kpiStrip}
      headerActions={
        embedded ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="sap-btn-standard flex items-center gap-1.5 px-2.5 py-1 text-xs cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>به‌روزرسانی</span>
          </button>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="sap-btn-standard flex items-center gap-1.5 px-2.5 py-1.5 text-xs cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>به‌روزرسانی</span>
            </button>
            <button
              type="button"
              onClick={onOpenReceipt}
              className="sap-btn-emphasized flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
            >
              <ArrowDownLeft className="w-3.5 h-3.5" />
              <span>رسید کالا / ورق (۱۰۱)</span>
            </button>
            <button
              type="button"
              onClick={onOpenIssue}
              className="sap-btn-standard flex items-center gap-1.5 px-2.5 py-1.5 text-xs cursor-pointer"
            >
              <ArrowUpRight className="w-3.5 h-3.5" />
              <span>حواله خط (۲۶۱)</span>
            </button>
            {onOpenCustomerDelivery && (
              <button
                type="button"
                onClick={onOpenCustomerDelivery}
                className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[var(--fiori-positive)] hover:opacity-95 text-white rounded-[var(--fiori-radius-sm)] text-xs font-medium transition-all cursor-pointer"
              >
                <Truck className="w-3.5 h-3.5" />
                <span>تحویل مشتری (۶۰۱)</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenTransfer}
              className="sap-btn-standard flex items-center gap-1.5 px-2.5 py-1.5 text-xs cursor-pointer"
            >
              <ArrowRightLeft className="w-3.5 h-3.5" />
              <span>انتقال (۳۱۱)</span>
            </button>
            <button
              type="button"
              onClick={onOpenAdjustment}
              className="sap-btn-standard flex items-center gap-1.5 px-2.5 py-1.5 text-xs cursor-pointer"
            >
              <FileEdit className="w-3.5 h-3.5" />
              <span>تعدیل انبارگردانی</span>
            </button>
          </div>
        )
      }
    >
      <div className="space-y-3">
        {/* SAP Fiori Overview Collapsible Filter Bar */}
        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] shadow-[var(--fiori-shadow-card)] overflow-hidden">
          <div className="px-3.5 py-2 flex items-center justify-between gap-2 bg-[var(--fiori-bg-subtle)]/40">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--fiori-text-primary)]">
              <Filter className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
              <span>نوار فیلتر تحلیلی پیشخوان (SAP Overview Filter Bar)</span>
              {activeFiltersCount > 0 && (
                <span className="text-[11px] font-mono text-[var(--fiori-brand)] font-bold">
                  ({toPersianDigits(activeFiltersCount)} فیلتر فعال)
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                >
                  <FilterX className="w-3 h-3" />
                  <span>پاکسازی</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setFilterBarExpanded(prev => !prev)}
                className="sap-btn-standard px-2 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
              >
                {filterBarExpanded ? (
                  <>
                    <ChevronUp className="w-3 h-3" />
                    <span>بستن فیلتر</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-3 h-3" />
                    <span>باز کردن فیلتر</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {filterBarExpanded && (
            <div className="px-3.5 py-2.5 border-t border-[var(--fiori-border-subtle)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 items-end text-xs">
              <div className="lg:col-span-4">
                <label className="block text-[10px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  جستجوی سریع کالا، گرید، رول یا قرارداد
                </label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-2 pointer-events-none" />
                  <input
                    type="text"
                    value={quickSearch}
                    onChange={e => setQuickSearch(e.target.value)}
                    placeholder="مثلاً: 110033، DC01A، ساپکو..."
                    className="w-full pr-8 pl-2.5 py-1.5 bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
                  />
                </div>
              </div>

              <div className="lg:col-span-3">
                <label className="block text-[10px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  انبار
                </label>
                <select
                  value={selectedWarehouseId}
                  onChange={e => setSelectedWarehouseId(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
                >
                  <option value="ALL">همه انبارهای کارخانه ({toPersianDigits(warehouses.length)})</option>
                  {warehouses.map(wh => (
                    <option key={wh.id} value={wh.id}>
                      {wh.code} — {wh.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-3">
                <label className="block text-[10px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  مالکیت موجودی
                </label>
                <select
                  value={selectedOwnership}
                  onChange={e => setSelectedOwnership(e.target.value as 'ALL' | StockOwnership)}
                  className="w-full px-2.5 py-1.5 bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
                >
                  <option value="ALL">همه مالکیت‌ها</option>
                  <option value="SAPCO_SUPPLIER_OWNED">امانی ساپکو</option>
                  <option value="COMPANY_OWNED">ملکی شرکت</option>
                  <option value="CUSTOMER_SUPPLIED">امانی مشتری</option>
                </select>
              </div>

              <div className="lg:col-span-2">
                <label className="block text-[10px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                  وضعیت کیفی (QM)
                </label>
                <select
                  value={selectedQmStatus}
                  onChange={e => setSelectedQmStatus(e.target.value as QmQuickFilter)}
                  className="w-full px-2.5 py-1.5 bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
                >
                  <option value="ALL">همه وضعیت‌ها</option>
                  <option value="UNRESTRICTED">آزاد (Unrestricted)</option>
                  <option value="QI">قرنطینه (QI)</option>
                  <option value="BLOCKED">مسدود (Blocked)</option>
                </select>
              </div>
            </div>
          )}
        </div>

        {/* 4-Column SAP Fiori Inventory Overview Analytical Cards Row */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {/* Card 1: Ownership Split Donut */}
          <div className="fiori-card-hover bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] p-3 flex flex-col justify-between">
            <div className="flex items-start justify-between gap-2 pb-2 mb-2 border-b border-[var(--fiori-border-subtle)]">
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                  <PieChart className="w-3.5 h-3.5 text-[var(--fiori-brand)] shrink-0" />
                  <span className="truncate">ترکیب مالکیت موجودی</span>
                </div>
                <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5">
                  کلیک روی سهم برای فیلتر آنی
                </div>
              </div>
              <span className="text-xs font-bold font-mono tabular-nums text-[var(--fiori-text-primary)] shrink-0">
                {formatCompactKg(ownershipChart.totalKg)}
              </span>
            </div>
            <FioriDonutChart
              slices={ownershipChart.slices}
              centerValue={formatCompactKg(ownershipChart.totalKg)}
              centerLabel="مجموع"
              size={84}
              strokeWidth={11}
              activeKey={selectedOwnership === 'ALL' ? null : selectedOwnership}
              onSelectKey={key =>
                setSelectedOwnership(prev =>
                  prev === key ? 'ALL' : (key as StockOwnership)
                )
              }
              emptyLabel="موجودی وزنی ثبت نشده"
            />
          </div>

          {/* Card 2: Quality Status (QM) Donut */}
          <div className="fiori-card-hover bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] p-3 flex flex-col justify-between">
            <div className="flex items-start justify-between gap-2 pb-2 mb-2 border-b border-[var(--fiori-border-subtle)]">
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--fiori-positive)] shrink-0" />
                  <span className="truncate">وضعیت کیفی (SAP QM)</span>
                </div>
                <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5">
                  آزاد ATP · قرنطینه QI · مسدود
                </div>
              </div>
              <button
                type="button"
                onClick={onNavigateToInquiry}
                className="text-[10px] text-[var(--fiori-brand)] hover:underline font-semibold shrink-0 cursor-pointer"
              >
                کاردکس ←
              </button>
            </div>
            <FioriDonutChart
              slices={qmChart.slices}
              centerValue={formatCompactKg(qmChart.totalKg)}
              centerLabel="وضعیت QM"
              size={84}
              strokeWidth={11}
              activeKey={selectedQmStatus === 'ALL' ? null : selectedQmStatus}
              onSelectKey={key =>
                setSelectedQmStatus(prev =>
                  prev === key ? 'ALL' : (key as QmQuickFilter)
                )
              }
              emptyLabel="موجودی کیفی ثبت نشده"
            />
          </div>

          {/* Card 3: Warehouse Throughput (Receipts 101 vs Issues 261) */}
          <div className="fiori-card-hover bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] p-3 flex flex-col justify-between">
            <div className="flex items-start justify-between gap-2 pb-2 mb-2 border-b border-[var(--fiori-border-subtle)]">
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                  <BarChart3 className="w-3.5 h-3.5 text-[var(--fiori-brand)] shrink-0" />
                  <span className="truncate">گردش اسناد انبار (۱۰۱ / ۲۶۱)</span>
                </div>
                <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
                  {toPersianDigits(movementThroughput.totalReceipts)} رسید · {toPersianDigits(movementThroughput.totalIssues)} حواله قطعی
                </div>
              </div>
              <button
                type="button"
                onClick={onNavigateToLedger}
                className="text-[10px] text-[var(--fiori-brand)] hover:underline font-semibold shrink-0 cursor-pointer"
              >
                دفتر اسناد ←
              </button>
            </div>
            <FioriGroupedBarChart
              data={movementThroughput.chartData}
              primaryLabel="ورود (۱۰۱)"
              secondaryLabel="خروج (۲۶۱/۶۰۱)"
              primaryColor="#256f3a"
              secondaryColor="#0070f2"
              height={74}
              emptyLabel="هنوز سند قطعی در این بازه ثبت نشده"
            />
          </div>

          {/* Card 4: Critical ROP Shortages */}
          <div className="fiori-card-hover bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] p-3 flex flex-col justify-between">
            <div className="flex items-start justify-between gap-2 pb-2 mb-2 border-b border-[var(--fiori-border-subtle)]">
              <div className="min-w-0">
                <div className="text-xs font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                  <AlertTriangle
                    className={`w-3.5 h-3.5 shrink-0 ${
                      criticalRopCount > 0
                        ? 'text-[var(--fiori-negative)]'
                        : 'text-[var(--fiori-critical)]'
                    }`}
                  />
                  <span className="truncate">پایش نقطه سفارش (ROP)</span>
                </div>
                <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
                  {reorderAlerts.length > 0
                    ? `${toPersianDigits(reorderAlerts.length)} قلم زیر حد سفارش (${toPersianDigits(criticalRopCount)} بحرانی)`
                    : 'تمام اقلام بالای نقطه سفارش'}
                </div>
              </div>
              {onNavigateToAlerts && (
                <button
                  type="button"
                  onClick={onNavigateToAlerts}
                  className="text-[10px] text-[var(--fiori-brand)] hover:underline font-semibold shrink-0 cursor-pointer"
                >
                  مشاهده همه ←
                </button>
              )}
            </div>
            <FioriHorizontalBarList
              items={ropBarItems}
              onSelectKey={onNavigateToAlerts ? () => onNavigateToAlerts() : undefined}
              emptyLabel="کسری نقطه سفارش وجود ندارد"
            />
          </div>
        </div>

        {/* 30-Day D3 Stock Level Trends for Proactive Reordering */}
        <StockTrendD3Chart
          balances={balances}
          reorderAlerts={reorderAlerts}
          selectedWarehouseId={selectedWarehouseId}
          onOpenReceipt={onOpenReceipt}
        />

        {/* Dense Industrial 12-Column Grid: Warehouse Distribution Table (8 cols) + SAPCO Contracts Ledger (4 cols) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          {/* Warehouses Distribution Table */}
          <div className="lg:col-span-8 fiori-horizon-card bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] overflow-hidden flex flex-col">
            <div className="px-3.5 py-2 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/50 flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                <Warehouse className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                <span>وضعیت انبارهای کارخانه و توزیع فیزیکی موجودی</span>
                <span className="text-[10px] font-mono text-[var(--fiori-text-muted)] font-normal">
                  ({toPersianDigits(warehouseRows.length)} انبار)
                </span>
              </h3>
              <button
                type="button"
                onClick={onNavigateToInquiry}
                className="text-[11px] text-[var(--fiori-brand)] hover:underline font-semibold inline-flex items-center gap-1 cursor-pointer"
              >
                <span>کاردکس تفصیلی کالا</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>

            <div className="overflow-x-auto flex-1">
              <table className="w-full text-right text-xs border-collapse">
                <thead>
                  <tr className="bg-[var(--fiori-bg-subtle)]/60 border-b border-[var(--fiori-border-subtle)] text-[11px] text-[var(--fiori-text-secondary)]">
                    <th className="py-2 px-3 font-semibold whitespace-nowrap">کد انبار</th>
                    <th className="py-2 px-3 font-semibold">نام انبار و سرپرست</th>
                    <th className="py-2 px-3 font-semibold text-left whitespace-nowrap">موجودی وزنی</th>
                    <th className="py-2 px-3 font-semibold whitespace-nowrap">موجودی عددی / حلقه‌ای</th>
                    <th className="py-2 px-3 font-semibold text-center whitespace-nowrap">ردیف / رول</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                  {warehouseRows.map(({ wh, totalKg, nonWeightSummary, activeItemsCount, lotsCount }) => {
                    const hasStock = totalKg > 0 || nonWeightSummary.length > 0;
                    const isSelectedWh = selectedWarehouseId === wh.id;
                    return (
                      <tr
                        key={wh.id}
                        onClick={() =>
                          setSelectedWarehouseId(prev => (prev === wh.id ? 'ALL' : wh.id))
                        }
                        title="کلیک برای فیلتر کردن کل پیشخوان روی این انبار"
                        className={`transition-colors cursor-pointer ${
                          isSelectedWh
                            ? 'bg-[var(--fiori-bg-selected)]/70'
                            : 'hover:bg-[var(--fiori-bg-hover)]'
                        }`}
                      >
                        <td className="py-2 px-3 font-mono text-[11px] font-semibold text-[var(--fiori-brand)] fiori-ltr-code whitespace-nowrap">
                          {wh.code}
                        </td>
                        <td className="py-2 px-3">
                          <div className="font-medium text-[var(--fiori-text-primary)] leading-tight">
                            {wh.name}
                          </div>
                          <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5">
                            سرپرست: {wh.managerName || '—'} · {toPersianDigits(wh.locations.length)} جایگاه
                          </div>
                        </td>
                        <td className="py-2 px-3 text-left font-mono tabular-nums whitespace-nowrap">
                          <span
                            className={
                              totalKg > 0
                                ? 'font-bold text-[var(--fiori-text-primary)]'
                                : 'text-[var(--fiori-text-muted)]'
                            }
                          >
                            {formatWeightKg(totalKg)}
                          </span>
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-[11px]">
                          {nonWeightSummary.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[var(--fiori-text-primary)] font-semibold">
                              {nonWeightSummary.map(item => (
                                <span key={item.unitCode}>
                                  {formatNumber(item.qty)} {item.unitFa}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-[var(--fiori-text-muted)]">—</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-center text-[11px] tabular-nums whitespace-nowrap">
                          {hasStock ? (
                            <span className="text-[var(--fiori-text-secondary)]">
                              {lotsCount > 0
                                ? `${toPersianDigits(lotsCount)} رول/بچ`
                                : `${toPersianDigits(activeItemsCount)} قلم`}
                            </span>
                          ) : (
                            <span className="text-[var(--fiori-text-muted)]">خالی</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* SAPCO Active Contracts Compact Quota Panel */}
          <div className="lg:col-span-4 fiori-horizon-card bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-lg)] overflow-hidden flex flex-col justify-between">
            <div>
              <div className="px-3.5 py-2 border-b border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/50 flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                  <ScrollText className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                  <span>سهمیه‌های فعال ورق ساپکو</span>
                </h3>
                <button
                  type="button"
                  onClick={onNavigateToSapco}
                  className="text-[11px] text-[var(--fiori-brand)] hover:underline font-semibold cursor-pointer"
                >
                  دفتر سهمیه‌ها
                </button>
              </div>

              {contracts.length === 0 ? (
                <div className="p-4 text-center text-xs text-[var(--fiori-text-muted)]">
                  قرارداد سهمیه فعالی ثبت نشده است.
                </div>
              ) : (
                <div className="divide-y divide-[var(--fiori-border-subtle)]">
                  {contracts.slice(0, 5).map(c => {
                    const consumedPercent =
                      c.allocatedWeightKg > 0
                        ? Math.round((c.totalConsumedKg / c.allocatedWeightKg) * 100)
                        : 0;

                    return (
                      <div
                        key={c.id}
                        onClick={onNavigateToSapco}
                        className="px-3.5 py-2 hover:bg-[var(--fiori-bg-hover)] transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-[var(--fiori-text-primary)] font-mono fiori-ltr-code">
                            {c.contractNumber}
                          </span>
                          <span className="text-[10px] font-mono text-[var(--fiori-brand)] font-semibold fiori-ltr-code">
                            {c.materialGrade || '—'}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--fiori-text-secondary)] truncate mt-0.5">
                          {c.title}
                        </div>
                        <div className="mt-1.5 flex items-center gap-2 tabular-nums">
                          <div className="flex-1 bg-[var(--fiori-border-subtle)] h-1.5 rounded-[2px] overflow-hidden">
                            <div
                              className={`h-full ${
                                consumedPercent > 80
                                  ? 'bg-[var(--fiori-negative)]'
                                  : 'bg-[var(--fiori-brand)]'
                              }`}
                              style={{ width: `${Math.min(100, consumedPercent)}%` }}
                            />
                          </div>
                          <span className="text-[10px] font-mono text-[var(--fiori-text-secondary)] whitespace-nowrap">
                            مانده {formatWeightKg(c.closingBalanceKg)} · {toPersianDigits(consumedPercent)}٪
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="px-3.5 py-2 border-t border-[var(--fiori-border-subtle)] bg-[var(--fiori-bg-subtle)]/30 flex items-center justify-between gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1 text-[var(--fiori-text-muted)] truncate">
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--fiori-positive)] shrink-0" />
                <span className="truncate">ثبت اتمیک بدون منفی‌شدن موجودی</span>
              </span>
              <button
                type="button"
                onClick={onNavigateToLedger}
                className="text-[var(--fiori-brand)] hover:underline font-semibold whitespace-nowrap cursor-pointer shrink-0"
              >
                دفتر روزنامه اسناد ←
              </button>
            </div>
          </div>
        </div>
      </div>
    </FioriDynamicPage>
  );
};
