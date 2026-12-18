import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Scissors,
  Warehouse,
  RefreshCw,
  Search,
  Printer,
  Download,
  CheckCircle2,
  Clock,
  PackageCheck,
  ExternalLink,
  Layers,
  FileSpreadsheet,
  ArrowUpLeft,
} from 'lucide-react';
import { CuttingProgramDocument, CuttingProgramRow } from '../../types/cuttingProgram';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { useErpRouter } from '../../context/RouterContext';
import { FioriMessageStrip } from '../fiori/ui';
import {
  CuttingProgramPrintModal,
  mapRowsToPrintData,
} from '../production/CuttingProgramPrintModal';
import { PartDisplayModeToggle } from '../common/PartDisplayModeToggle';
import {
  getPartShopFloorAlias,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';

interface WarehouseCuttingReportRow extends CuttingProgramRow {
  programId: string;
  cuttingNumber: string;
  programDateJalali: string;
  programDateIso: string;
  dayOfWeekFa: string;
  operatorCode: string;
  programStatus: string;
  liveCoilRemainingKg: number | null;
  liveCoilOriginalKg: number | null;
  liveCoilWarehouseName: string | null;
  liveCoilStatus: string | null;
}

interface WarehouseCoilSummaryRow {
  id: string;
  coilId: string;
  coilPackNumber: string;
  partId: string;
  partCode: string;
  partName: string;
  materialGrade: string;
  heatNumber: string;
  thicknessMm: number;
  widthMm: number;
  originalWeightKg: number;
  remainingWeightKg: number;
  warehouseId: string;
  warehouseName: string;
  warehouseLocationCode: string;
  ownership: string;
  qualityStatus: string;
  physicalStatus: string;
  cutProgramPlannedKg: number;
  cutProgramIssuedKg: number;
  cutProgramsCount: number;
  cutProgramNumbers: string[];
  consumedPercent: number;
}

interface WarehouseCuttingReportPayload {
  summary: {
    totalPrograms: number;
    totalRows: number;
    totalPlannedWeightKg: number;
    totalIssuedWeightKg: number;
    pendingIssueWeightKg: number;
    totalSheets: number;
    activeCoilsCount: number;
    totalActiveCoilsRemainingKg: number;
    totalActiveCoilsOriginalKg: number;
  };
  programs: CuttingProgramDocument[];
  rows: WarehouseCuttingReportRow[];
  coils: WarehouseCoilSummaryRow[];
}

export interface WarehouseCuttingReportViewProps {
  onRefreshInventory?: () => Promise<void> | void;
}

export const WarehouseCuttingReportView: React.FC<WarehouseCuttingReportViewProps> = ({
  onRefreshInventory,
}) => {
  const router = useErpRouter();
  const { mode: partDisplayMode } = usePartDisplayMode();
  const [loading, setLoading] = useState(true);
  const [report, setReport] = useState<WarehouseCuttingReportPayload | null>(null);
  const [activeTab, setActiveTab] = useState<'CUTTING_ROWS' | 'COIL_BALANCES'>('CUTTING_ROWS');
  const [searchQuery, setSearchQuery] = useState('');
  const [issueFilter, setIssueFilter] = useState<'ALL' | 'ISSUED' | 'PENDING'>('ALL');
  const [activeCoilsOnly, setActiveCoilsOnly] = useState(true);
  const [printDoc, setPrintDoc] = useState<CuttingProgramDocument | null>(null);
  const [issuingRowKey, setIssuingRowKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    tone: 'success' | 'warning' | 'error' | 'info';
    title: string;
    detail?: string;
  } | null>(null);

  const loadReport = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/cutting-programs/warehouse-report');
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.message || 'خطا در دریافت گزارش برشکاری انبار');
      }
      setReport(json.data);
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در بارگذاری گزارش برشکاری و رول‌های انبار',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  const handleQuickIssueRow = async (row: WarehouseCuttingReportRow) => {
    setIssuingRowKey(row.id);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/cutting-programs/${encodeURIComponent(row.programId)}/issue-warehouse`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rowIds: [row.id] }),
        },
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json?.message || 'ثبت حواله خروجی ۲۶۱ ناموفق بود');
      }
      setNotice({
        tone: 'success',
        title: json.message || 'حواله خروجی انبار (۲۶۱) با موفقیت ثبت شد',
      });
      await loadReport();
      await onRefreshInventory?.();
    } catch (err) {
      setNotice({
        tone: 'error',
        title: 'خطا در ثبت حواله ۲۶۱',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setIssuingRowKey(null);
    }
  };

  const filteredRows = useMemo(() => {
    const list = report?.rows || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter(row => {
      if (issueFilter === 'ISSUED' && !row.warehouseIssueDocNumber) return false;
      if (issueFilter === 'PENDING' && row.warehouseIssueDocNumber) return false;
      if (!q) return true;
      const alias = getPartShopFloorAlias({
        partId: row.partId,
        partCode: row.partCode,
        shopFloorAlias: row.partAlias,
      });
      const hay = [
        row.cuttingNumber,
        row.programDateJalali,
        row.coilPackSerial,
        row.materialGrade,
        row.rawMaterialCode,
        row.partCode,
        row.partName,
        alias,
        row.manufacturingOrderNumber || '',
        row.warehouseIssueDocNumber || '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [report, searchQuery, issueFilter]);

  const filteredCoils = useMemo(() => {
    const list = report?.coils || [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter(c => {
      if (activeCoilsOnly) {
        const phys = String(c.physicalStatus || '').toUpperCase();
        if (c.remainingWeightKg <= 0.01 || phys === 'CONSUMED' || phys === 'SCRAPPED') {
          return false;
        }
      }
      if (!q) return true;
      const hay = [
        c.coilPackNumber,
        c.coilId,
        c.partCode,
        c.partName,
        c.materialGrade,
        c.heatNumber,
        c.warehouseName,
        ...c.cutProgramNumbers,
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [report, searchQuery, activeCoilsOnly]);

  const handleExportCsv = () => {
    const headers = [
      'شماره برش',
      'تاریخ',
      'شماره سریال رول',
      'جنس ورق',
      'ضخامت (mm)',
      'عرض رول (mm)',
      'کد مواد اولیه',
      'کد قطعه',
      'نام قطعه',
      'اسم مستعار کف کارخانه',
      'ابعاد برش (mm)',
      'تعداد برگ',
      'وزن برش (kg)',
      'مانده فعلی رول (kg)',
      'شماره MO',
      'شماره حواله ۲۶۱ انبار',
    ];
    const escapeCell = (val: any) => {
      const s = String(val ?? '');
      return `"${s.replace(/"/g, '""')}"`;
    };
    const csvRows = [
      headers.map(escapeCell).join(','),
      ...filteredRows.map(r =>
        [
          r.cuttingNumber,
          r.programDateJalali,
          r.coilPackSerial,
          r.materialGrade,
          r.thicknessMm,
          r.coilWidthMm,
          r.rawMaterialCode,
          r.partCode,
          resolvePartDisplayName(
            { partId: r.partId, partCode: r.partCode, partName: r.partName, shopFloorAlias: r.partAlias },
            partDisplayMode,
          ),
          getPartShopFloorAlias({ partId: r.partId, partCode: r.partCode, shopFloorAlias: r.partAlias }),
          r.cutDimensionMm,
          r.sheetCount,
          r.cutWeightKg,
          r.liveCoilRemainingKg ?? '',
          r.manufacturingOrderNumber || '',
          r.warehouseIssueDocNumber || 'در انتظار ثبت ۲۶۱',
        ]
          .map(escapeCell)
          .join(','),
      ),
    ];
    const blob = new Blob(['\uFEFF' + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `warehouse-cutting-report-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const summary = report?.summary;

  return (
    <div dir="rtl" className="space-y-4 text-right fiori-enter">
      {/* Header Toolbar */}
      <div className="fiori-horizon-card bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] flex items-center justify-center shrink-0">
            <Scissors className="w-4.5 h-4.5 text-[var(--fiori-brand)]" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-[var(--fiori-text-primary)]">
              گزارش برشکاری ورق رول، حواله‌های ۲۶۱ و مانده رول‌های فعال انبار
            </h2>
            <p className="text-[11px] text-[var(--fiori-text-secondary)]">
              اتصال مستقیم فرم‌های برشکاری (FR-023) به کاردکس انبار، کسر وزنی رول‌ها و صدور حواله خروج مواد به تولید
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <PartDisplayModeToggle compact size="xs" />
          <button
            type="button"
            onClick={() =>
              router.navigate({
                tab: 'production',
                productionViewMode: 'ERP_WORKBENCH',
                productionModuleTab: 'COIL_CUTTING_PROGRAM',
              })
            }
            className="sap-btn-emphasized px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>صدور / ویرایش فرم برشکاری (FR-023)</span>
            <ArrowUpLeft className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredRows.length === 0}
            className="sap-btn-standard px-3 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
          >
            <Download className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
            <span>خروجی اکسل</span>
          </button>

          <button
            type="button"
            onClick={loadReport}
            className="sap-btn-standard px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>بروزرسانی</span>
          </button>
        </div>
      </div>

      {notice && (
        <FioriMessageStrip tone={notice.tone} title={notice.title} onClose={() => setNotice(null)}>
          {notice.detail}
        </FioriMessageStrip>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <div className="fiori-kpi-hover bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5">
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span>کل وزن برنامه‌های برشکاری</span>
            <FileSpreadsheet className="w-4 h-4 text-[var(--fiori-brand)]" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 tabular-nums">
            <span className="text-xl font-bold font-mono text-[var(--fiori-text-primary)]">
              {formatNumber(Math.round(summary?.totalPlannedWeightKg || 0))}
            </span>
            <span className="text-xs text-[var(--fiori-text-muted)]">کیلوگرم</span>
          </div>
          <div className="mt-1 text-[11px] text-[var(--fiori-text-muted)] tabular-nums">
            {toPersianDigits(summary?.totalPrograms || 0)} فرم برش ·{' '}
            {formatNumber(summary?.totalSheets || 0)} برگ
          </div>
        </div>

        <div className="fiori-kpi-hover bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5">
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span>خروجی ثبت‌شده در انبار (حواله ۲۶۱)</span>
            <CheckCircle2 className="w-4 h-4 text-[var(--fiori-positive)]" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 tabular-nums">
            <span className="text-xl font-bold font-mono text-[var(--fiori-positive)]">
              {formatNumber(Math.round(summary?.totalIssuedWeightKg || 0))}
            </span>
            <span className="text-xs text-[var(--fiori-text-muted)]">کیلوگرم</span>
          </div>
          <div className="mt-1 text-[11px] text-[var(--fiori-text-muted)] tabular-nums">
            در انتظار ثبت ۲۶۱:{' '}
            <span
              className={
                (summary?.pendingIssueWeightKg || 0) > 0
                  ? 'font-semibold text-[var(--fiori-critical)]'
                  : 'font-semibold text-[var(--fiori-positive)]'
              }
            >
              {formatNumber(Math.round(summary?.pendingIssueWeightKg || 0))} kg
            </span>
          </div>
        </div>

        <div className="fiori-kpi-hover bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5">
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span>تعداد رول‌های فعال در انبار</span>
            <Layers className="w-4 h-4 text-[var(--fiori-brand)]" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 tabular-nums">
            <span className="text-xl font-bold font-mono text-[var(--fiori-brand)]">
              {formatNumber(summary?.activeCoilsCount || 0)}
            </span>
            <span className="text-xs text-[var(--fiori-text-muted)]">رول قابل برش</span>
          </div>
          <div className="mt-1 text-[11px] text-[var(--fiori-text-muted)] tabular-nums">
            کل رول‌های ثبت‌شده: {formatNumber(report?.coils?.length || 0)} رول
          </div>
        </div>

        <div className="fiori-kpi-hover bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5">
          <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
            <span>مجموع مانده وزنی رول‌های فعال</span>
            <Warehouse className="w-4 h-4 text-[var(--fiori-positive)]" />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 tabular-nums">
            <span className="text-xl font-bold font-mono text-[var(--fiori-text-primary)]">
              {formatNumber(Math.round(summary?.totalActiveCoilsRemainingKg || 0))}
            </span>
            <span className="text-xs text-[var(--fiori-text-muted)]">کیلوگرم</span>
          </div>
          <div className="mt-1 text-[11px] text-[var(--fiori-text-muted)] tabular-nums">
            از وزن اولیه {formatNumber(Math.round(summary?.totalActiveCoilsOriginalKg || 0))} kg
          </div>
        </div>
      </div>

      {/* Main Tabbed Content Card */}
      <div className="sap-card overflow-hidden">
        <div className="sap-icon-tab-bar px-2">
          <button
            type="button"
            onClick={() => setActiveTab('CUTTING_ROWS')}
            className={`sap-icon-tab ${activeTab === 'CUTTING_ROWS' ? 'sap-icon-tab-active' : ''}`}
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>گزارش ردیف‌های برشکاری و حواله‌های ۲۶۱ ({toPersianDigits(report?.rows?.length || 0)})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('COIL_BALANCES')}
            className={`sap-icon-tab ${activeTab === 'COIL_BALANCES' ? 'sap-icon-tab-active' : ''}`}
          >
            <Warehouse className="w-3.5 h-3.5" />
            <span>تراز رول‌های فعال و مصرف برشکاری ({toPersianDigits(summary?.activeCoilsCount || 0)})</span>
          </button>
        </div>

        {/* Filter Bar */}
        <div className="p-3 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-subtle)] flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[240px] max-w-md">
            <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-2" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="جستجو بر اساس شماره برش، شماره رول، قطعه، MO یا سند ۲۶۱..."
              className="fiori-input w-full pr-8"
            />
          </div>

          {activeTab === 'CUTTING_ROWS' ? (
            <div className="flex items-center gap-2">
              <select
                value={issueFilter}
                onChange={e => setIssueFilter(e.target.value as any)}
                className="fiori-input cursor-pointer"
              >
                <option value="ALL">همه ردیف‌ها</option>
                <option value="ISSUED">ثبت‌شده در انبار (دارای حواله ۲۶۱)</option>
                <option value="PENDING">در انتظار ثبت حواله ۲۶۱</option>
              </select>
            </div>
          ) : (
            <label className="inline-flex items-center gap-2 text-xs text-[var(--fiori-text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={activeCoilsOnly}
                onChange={e => setActiveCoilsOnly(e.target.checked)}
                className="rounded border-[var(--fiori-border-input)]"
              />
              <span>فقط رول‌های فعال (دارای مانده وزنی بیشتر از صفر)</span>
            </label>
          )}
        </div>

        {/* TAB 1: CUTTING ROWS & MIGO 261 ISSUES */}
        {activeTab === 'CUTTING_ROWS' && (
          <div className="overflow-x-auto">
            <table className="sap-table-compact w-full text-right text-xs">
              <thead>
                <tr>
                  <th>شماره برش / تاریخ</th>
                  <th>شماره سریال رول</th>
                  <th>مشخصات ورق</th>
                  <th>قطعه مرتبط</th>
                  <th className="text-center">ابعاد × برگ</th>
                  <th className="text-center">وزن برش (kg)</th>
                  <th className="text-center">مانده فعلی رول (kg)</th>
                  <th>دستور تولید (MO)</th>
                  <th>حواله خروج انبار (۲۶۱)</th>
                  <th className="text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {loading && !report ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-[var(--fiori-text-muted)]">
                      در حال دریافت گزارش برشکاری از انبار...
                    </td>
                  </tr>
                ) : filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-[var(--fiori-text-muted)]">
                      موردی مطابق با فیلتر انتخابی یافت نشد.
                    </td>
                  </tr>
                ) : (
                  filteredRows.map(row => {
                    const parentDoc = report?.programs.find(p => p.id === row.programId) || null;
                    return (
                      <tr key={`${row.programId}-${row.id}`}>
                        <td className="whitespace-nowrap">
                          <div className="font-mono font-bold text-[var(--fiori-brand)]">
                            #{toPersianDigits(row.cuttingNumber)}
                          </div>
                          <div className="text-[10px] text-[var(--fiori-text-muted)] font-mono">
                            {toPersianDigits(row.programDateJalali)}
                          </div>
                        </td>
                        <td>
                          <div className="font-mono font-semibold text-[var(--fiori-text-primary)]" dir="ltr">
                            {row.coilPackSerial || '—'}
                          </div>
                          {row.liveCoilWarehouseName && (
                            <div className="text-[10px] text-[var(--fiori-text-muted)]">
                              {row.liveCoilWarehouseName}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap">
                          <div className="font-mono text-[11px] font-medium">
                            {row.materialGrade || 'ورق'} · {toPersianDigits(row.thicknessMm)}×
                            {toPersianDigits(row.coilWidthMm)}
                          </div>
                          <div className="text-[10px] text-[var(--fiori-text-muted)] font-mono">
                            کد: {toPersianDigits(row.rawMaterialCode || '—')}
                          </div>
                        </td>
                        <td>
                          <div
                            className="font-semibold text-[var(--fiori-text-primary)]"
                            title={row.partName || ''}
                          >
                            {resolvePartDisplayName(
                              {
                                partId: row.partId,
                                partCode: row.partCode,
                                partName: row.partName,
                                shopFloorAlias: row.partAlias,
                              },
                              partDisplayMode,
                            ) || '—'}
                          </div>
                          <div className="text-[10px] text-[var(--fiori-text-muted)] font-mono">
                            {row.partCode || ''}
                          </div>
                        </td>
                        <td className="text-center font-mono whitespace-nowrap">
                          {toPersianDigits(row.cutDimensionMm)}mm × {formatNumber(row.sheetCount)}
                        </td>
                        <td className="text-center font-mono font-bold text-[#1c6b36]">
                          {formatNumber(Math.round(row.cutWeightKg))}
                        </td>
                        <td className="text-center font-mono">
                          {row.liveCoilRemainingKg != null ? (
                            <span
                              className={
                                row.liveCoilRemainingKg <= 0.1
                                  ? 'text-[var(--fiori-text-muted)]'
                                  : 'font-semibold text-[var(--fiori-brand)]'
                              }
                            >
                              {formatNumber(Math.round(row.liveCoilRemainingKg))}
                            </span>
                          ) : (
                            <span className="text-[var(--fiori-text-muted)]">—</span>
                          )}
                        </td>
                        <td>
                          {row.manufacturingOrderNumber ? (
                            <button
                              type="button"
                              onClick={() =>
                                router.navigate({
                                  tab: 'production',
                                  productionViewMode: 'ERP_WORKBENCH',
                                  productionModuleTab: 'MANUFACTURING_ORDERS_LIST',
                                  moId: row.manufacturingOrderId || null,
                                })
                              }
                              className="sap-doc-link text-[11px] inline-flex items-center gap-1"
                            >
                              <span>{row.manufacturingOrderNumber}</span>
                              <ExternalLink className="w-3 h-3" />
                            </button>
                          ) : (
                            <span className="text-[10px] text-[var(--fiori-text-muted)]">بدون MO</span>
                          )}
                        </td>
                        <td>
                          {row.warehouseIssueDocNumber ? (
                            <button
                              type="button"
                              onClick={() => router.traceDocument(row.warehouseIssueDocNumber!)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--fiori-positive-bg)] border border-[var(--fiori-positive-border)] text-[var(--fiori-positive)] font-mono text-[10.5px] font-semibold cursor-pointer hover:bg-[#ddf3e4]"
                            >
                              <CheckCircle2 className="w-3 h-3" />
                              <span>{row.warehouseIssueDocNumber}</span>
                            </button>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--fiori-critical)]">
                                <Clock className="w-3 h-3" />
                                در انتظار ۲۶۱
                              </span>
                              {row.coilId && row.cutWeightKg > 0 && (
                                <button
                                  type="button"
                                  disabled={issuingRowKey === row.id}
                                  onClick={() => handleQuickIssueRow(row)}
                                  className="sap-btn-standard px-1.5 py-0.5 text-[10px] inline-flex items-center gap-1 cursor-pointer"
                                  title="ثبت فوری حواله ۲۶۱ و کسر از رول"
                                >
                                  <PackageCheck className="w-3 h-3 text-[var(--fiori-positive)]" />
                                  <span>{issuingRowKey === row.id ? '...' : 'ثبت ۲۶۱'}</span>
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="text-center">
                          {parentDoc && (
                            <button
                              type="button"
                              onClick={() => setPrintDoc(parentDoc)}
                              className="sap-btn-standard px-2 py-1 text-[10.5px] inline-flex items-center gap-1 cursor-pointer"
                              title="پیش‌نمایش و چاپ فرم رسمی FR-023"
                            >
                              <Printer className="w-3 h-3 text-[var(--fiori-brand)]" />
                              <span>FR-023</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* TAB 2: ACTIVE COIL BALANCES & CONSUMPTION */}
        {activeTab === 'COIL_BALANCES' && (
          <div className="overflow-x-auto">
            <table className="sap-table-compact w-full text-right text-xs">
              <thead>
                <tr>
                  <th>شماره سریال کویل‌پک</th>
                  <th>مشخصات ورق و کد کالا</th>
                  <th>انبار / جایگاه</th>
                  <th className="text-center">وزن اولیه (kg)</th>
                  <th className="text-center">حواله ۲۶۱ برشکاری (kg)</th>
                  <th className="text-center">مانده فعلی انبار (kg)</th>
                  <th className="text-center w-36">درصد مصرف کل</th>
                  <th>برنامه‌های برش مرتبط</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {filteredCoils.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-[var(--fiori-text-muted)]">
                      رول فعالی مطابق با فیلتر جستجو یافت نشد.
                    </td>
                  </tr>
                ) : (
                  filteredCoils.map(coil => (
                    <tr key={coil.id}>
                      <td>
                        <div className="font-mono font-bold text-[var(--fiori-text-primary)]" dir="ltr">
                          {coil.coilPackNumber}
                        </div>
                        {coil.heatNumber && (
                          <div className="text-[10px] text-[var(--fiori-text-muted)] font-mono">
                            ذوب: {coil.heatNumber}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="font-semibold text-[var(--fiori-text-primary)]">
                          {coil.materialGrade || 'ورق'} · {toPersianDigits(coil.thicknessMm)}×
                          {toPersianDigits(coil.widthMm)} mm
                        </div>
                        <div className="text-[10px] text-[var(--fiori-text-muted)] font-mono">
                          {coil.partCode} {coil.partName ? `· ${coil.partName}` : ''}
                        </div>
                      </td>
                      <td>
                        <div className="text-[11px] text-[var(--fiori-text-primary)]">
                          {coil.warehouseName || 'انبار ورق'}
                        </div>
                        {coil.warehouseLocationCode && (
                          <div className="text-[10px] text-[var(--fiori-text-muted)] font-mono">
                            {coil.warehouseLocationCode}
                          </div>
                        )}
                      </td>
                      <td className="text-center font-mono">
                        {formatNumber(Math.round(coil.originalWeightKg))}
                      </td>
                      <td className="text-center font-mono font-semibold text-[var(--fiori-brand)]">
                        {coil.cutProgramIssuedKg > 0
                          ? formatNumber(Math.round(coil.cutProgramIssuedKg))
                          : '۰'}
                      </td>
                      <td className="text-center font-mono font-bold text-[var(--fiori-positive)]">
                        {formatNumber(Math.round(coil.remainingWeightKg))}
                      </td>
                      <td>
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-2 bg-slate-200 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                coil.consumedPercent >= 90
                                  ? 'bg-[var(--fiori-negative)]'
                                  : coil.consumedPercent >= 65
                                    ? 'bg-[var(--fiori-critical)]'
                                    : 'bg-[var(--fiori-brand)]'
                              }`}
                              style={{ width: `${Math.min(100, coil.consumedPercent)}%` }}
                            />
                          </div>
                          <span className="text-[10.5px] font-mono w-9 text-left">
                            {toPersianDigits(Math.round(coil.consumedPercent))}%
                          </span>
                        </div>
                      </td>
                      <td>
                        {coil.cutProgramNumbers.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {coil.cutProgramNumbers.map(num => (
                              <span
                                key={num}
                                className="px-1.5 py-0.5 rounded bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] font-mono text-[10px] text-[var(--fiori-text-primary)]"
                              >
                                #{toPersianDigits(num)}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[10px] text-[var(--fiori-text-muted)]">—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Official FR-023 A4 Landscape Print Modal */}
      <CuttingProgramPrintModal
        isOpen={Boolean(printDoc)}
        onClose={() => setPrintDoc(null)}
        data={printDoc ? mapRowsToPrintData(printDoc) : null}
      />
    </div>
  );
};
