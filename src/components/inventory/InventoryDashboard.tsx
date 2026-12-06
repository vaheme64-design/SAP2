import React from 'react';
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
} from 'lucide-react';
import {
  InventoryDashboardMetrics,
  DetailedStockBalance,
  SapcoContract,
  WarehouseDefinition,
} from '../../types/inventory';
import { formatNumber, formatWeightKg, toPersianDigits } from '../../utils/formatters';
import { getUomShortLabelFa, normalizeUomCode } from '../../utils/uomConversion';
import { KpiCardsSkeleton, TableSkeleton } from '../ui/Skeleton';
import { FioriDynamicPage } from '../fiori/ui';

interface InventoryDashboardProps {
  metrics: InventoryDashboardMetrics | null;
  contracts: SapcoContract[];
  warehouses: WarehouseDefinition[];
  balances: DetailedStockBalance[];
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
}

export const InventoryDashboard: React.FC<InventoryDashboardProps> = ({
  metrics,
  contracts,
  warehouses,
  balances,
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
}) => {
  if (loading && !metrics && balances.length === 0) {
    return (
      <div className="space-y-4">
        <KpiCardsSkeleton count={4} columns={4} theme="light" />
        <TableSkeleton rows={6} columns={6} theme="light" />
      </div>
    );
  }

  // Industrial SAP Fiori Horizon Analytical KPI Strip (compact, flat hairline dividers, zero oversized icon boxes)
  const kpiStrip = (
    <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
      <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x lg:divide-x-reverse divide-[var(--fiori-border-subtle)]">
        <div className="px-3.5 py-2.5 flex flex-col justify-between">
          <div className="text-[11px] font-medium text-[var(--fiori-text-secondary)]">
            موجودی فیزیکی کل کارخانه
          </div>
          <div className="mt-1 text-base font-bold text-[var(--fiori-text-primary)] font-mono tabular-nums">
            {formatWeightKg(metrics?.totalPhysicalKg || 0)}
          </div>
          <div className="mt-1 text-[10px] text-[var(--fiori-text-muted)] flex items-center justify-between tabular-nums">
            <span>اقلام عددی و مجموعه‌ها</span>
            <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">
              {formatNumber(metrics?.totalPhysicalPcs || 0)} عدد
            </span>
          </div>
        </div>

        <div className="px-3.5 py-2.5 flex flex-col justify-between">
          <div className="text-[11px] font-medium text-[var(--fiori-text-secondary)]">
            موجودی آزاد و قابل تخصیص (ATP)
          </div>
          <div className="mt-1 text-base font-bold text-[var(--fiori-positive)] font-mono tabular-nums">
            {formatWeightKg(metrics?.totalAvailableKg || 0)}
          </div>
          <div className="mt-1 text-[10px] text-[var(--fiori-text-muted)] flex items-center justify-between tabular-nums">
            <span>آزاد جهت صدور حواله ۲۶۱</span>
            <span className="font-mono font-semibold text-[var(--fiori-positive)]">
              {formatNumber(metrics?.totalAvailablePcs || 0)} عدد
            </span>
          </div>
        </div>

        <div className="px-3.5 py-2.5 flex flex-col justify-between">
          <div className="text-[11px] font-medium text-[var(--fiori-text-secondary)]">
            ورق امانی ساپکو (تامین‌کننده)
          </div>
          <div className="mt-1 text-base font-bold text-[var(--fiori-critical)] font-mono tabular-nums">
            {formatWeightKg(metrics?.totalSapcoConsignmentKg || 0)}
          </div>
          <div className="mt-1 text-[10px] text-[var(--fiori-text-muted)] flex items-center justify-between tabular-nums">
            <span>مالکیت شرکتی کارخانه</span>
            <span className="font-mono font-semibold text-[var(--fiori-text-primary)]">
              {formatWeightKg(metrics?.totalCompanyOwnedKg || 0)}
            </span>
          </div>
        </div>

        <div className="px-3.5 py-2.5 flex flex-col justify-between">
          <div className="text-[11px] font-medium text-[var(--fiori-text-secondary)]">
            رزرو تولید / قرنطینه کیفی (QM)
          </div>
          <div className="mt-1 text-base font-bold text-[var(--fiori-text-primary)] font-mono tabular-nums">
            {formatWeightKg(metrics?.totalReservedKg || 0)}
          </div>
          <div className="mt-1 text-[10px] text-[var(--fiori-text-muted)] flex items-center justify-between tabular-nums">
            <span>بلوکه کیفی / قرنطینه</span>
            <span
              className={`font-mono font-semibold ${
                (metrics?.totalQualityBlockedKg || 0) > 0
                  ? 'text-[var(--fiori-negative)]'
                  : 'text-[var(--fiori-text-secondary)]'
              }`}
            >
              {formatWeightKg(metrics?.totalQualityBlockedKg || 0)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  // Aggregate warehouse rows cleanly including non-weight units (ROLL, PCS, M, etc.)
  const warehouseRows = warehouses.map(wh => {
    const whBalances = balances.filter(b => b.warehouseId === wh.id);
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

  return (
    <FioriDynamicPage
      embedded={embedded}
      title="سامانه مدیریت و کاردکس انبار قطعات و ورق (SAP MM / WM)"
      subtitle="موجودی لحظه‌ای مبتنی بر اسناد قطعی، تفکیک مالکیت امانی ساپکو و توزیع انبارها"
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
      {/* Dense Industrial 12-Column Grid: Warehouse Distribution Table (8 cols) + SAPCO Contracts Ledger (4 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Warehouses Distribution Table */}
        <div className="lg:col-span-8 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden flex flex-col">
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
                  return (
                    <tr
                      key={wh.id}
                      onClick={onNavigateToInquiry}
                      className="hover:bg-[var(--fiori-bg-hover)] transition-colors cursor-pointer"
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
        <div className="lg:col-span-4 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden flex flex-col justify-between">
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
    </FioriDynamicPage>
  );
};
