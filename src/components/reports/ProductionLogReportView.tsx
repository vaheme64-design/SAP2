import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  FileSpreadsheet,
  RefreshCw,
  Search,
  Printer,
  Filter,
  X,
  CalendarDays,
  Cpu,
  Layers,
  Users,
  BarChart3,
  Table2,
  Grid2x2,
  ChevronDown,
  ChevronUp,
  ArrowUpDown,
  Gauge,
  ExternalLink,
} from 'lucide-react';
import { exportToCsv } from '../../utils/csvExport';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { formatToJalali } from '../../utils/jalali';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { EmptyState } from '../common/EmptyState';
import { useErpRouter, useRouteSubView } from '../../context/RouterContext';
import type { OeeAnalyticsResponse } from '../../types/oeeAndConsumables';
import {
  FioriToolbar,
  FioriMessageStrip,
} from '../fiori/ui';
import {
  getPartShopFloorAlias,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';

export interface ProductionLogReportRow {
  id: string;
  reportNumber: string;
  timestamp: string;
  gregorianDate: string; // YYYY-MM-DD
  jalaliDate: string; // YYYY/MM/DD
  timeStr: string;
  moId: string;
  moNumber: string;
  moStatus: string;
  partId: string;
  partCode: string;
  partName: string;
  carModel: string;
  operationId: string | null;
  stepNumber: number;
  stepCode: string;
  stepName: string;
  processType: string;
  machineId: string | null;
  machineCode: string;
  machineName: string;
  hall: string;
  dieCode: string;
  dieName: string;
  shiftName: string;
  operatorName: string;
  goodQty: number;
  scrapQty: number;
  reworkQty: number;
  rejectedQty: number;
  totalQty: number;
  scrapRatePercent: number;
  netWeightKg: number;
  scrapWeightKg: number;
  runTimeMinutes: number;
  downtimeMinutes: number;
  downtimeReason: string;
  scrapReason: string;
  notes: string;
  sourceType: 'PRODUCTION_REPORT' | 'ACTIVITY_LOG';
}

type GroupViewMode =
  | 'DETAILED'
  | 'BY_DAY'
  | 'DAILY_OEE'
  | 'BY_MACHINE'
  | 'BY_DAY_MACHINE'
  | 'BY_PART_MO'
  | 'BY_OPERATOR_SHIFT';

type DatePreset = 'ALL' | 'TODAY' | 'WEEK' | 'MONTH' | 'CUSTOM';
type SortKey = 'NEWEST' | 'OLDEST' | 'GOOD_DESC' | 'SCRAP_DESC';

interface ProductionLogReportViewProps {
  embedded?: boolean;
}

const PROCESS_LABELS: Record<string, string> = {
  SHEARING: 'برشکاری / گیوتین',
  BLANKING: 'بلنک‌زنی / پرس ضربه‌ای',
  STAMPING: 'پرسکاری / فرم‌دهی',
  DRAWING: 'کشش عمیق / هیدرولیک',
  BENDING: 'خمکاری',
  PIERCING: 'سوراخکاری / پانچ',
  WELDING: 'جوشکاری (نقطه‌ای / CO2)',
  ASSEMBLY: 'مونتاژ',
  SURFACE_TREATMENT: 'پوشش‌دهی / رنگ',
  INSPECTION: 'کنترل کیفیت (QC)',
  PACKAGING: 'بسته‌بندی',
};

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const ProductionLogReportView: React.FC<ProductionLogReportViewProps> = ({
  embedded = false,
}) => {
  const { traceDocument, navigate } = useErpRouter();
  const { mode: partDisplayMode } = usePartDisplayMode();
  const [rows, setRows] = useState<ProductionLogReportRow[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [dataSourceLabel, setDataSourceLabel] = useState<string>('');
  const [oeeData, setOeeData] = useState<OeeAnalyticsResponse | null>(null);
  const [oeeLoading, setOeeLoading] = useState<boolean>(false);

  // View & Grouping
  const [viewMode, setViewMode] = useRouteSubView<GroupViewMode>('DETAILED', [
    'DETAILED',
    'BY_DAY',
    'DAILY_OEE',
    'BY_MACHINE',
    'BY_DAY_MACHINE',
    'BY_PART_MO',
    'BY_OPERATOR_SHIFT',
  ]);
  const [expandedGroupKey, setExpandedGroupKey] = useState<string | null>(null);

  // Filters
  const [datePreset, setDatePreset] = useState<DatePreset>('ALL');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [machineFilter, setMachineFilter] = useState<string>('ALL');
  const [hallFilter, setHallFilter] = useState<string>('ALL');
  const [partFilter, setPartFilter] = useState<string>('ALL');
  const [moFilter, setMoFilter] = useState<string>('ALL');
  const [stepFilter, setStepFilter] = useState<string>('ALL');
  const [shiftFilter, setShiftFilter] = useState<string>('ALL');
  const [operatorFilter, setOperatorFilter] = useState<string>('ALL');
  const [onlyWithScrap, setOnlyWithScrap] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<SortKey>('NEWEST');

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/reports/production-logs');
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در دریافت اطلاعات گزارش تولید');
      }
      setRows(Array.isArray(json.data) ? json.data : []);
      setDataSourceLabel(json.source === 'POSTGRESQL' ? 'پایگاه داده PostgreSQL' : 'حافظه و اسنپ‌شات تولید');
    } catch (err: any) {
      setError(err?.message || 'خطا در ارتباط با سرور برای دریافت گزارش تولید.');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchOee = useCallback(async () => {
    setOeeLoading(true);
    try {
      const qs = new URLSearchParams();
      if (startDate) qs.set('startDate', startDate);
      if (endDate) qs.set('endDate', endDate);
      if (hallFilter !== 'ALL') qs.set('hall', hallFilter);
      const res = await fetch(`/api/oee/analytics${qs.toString() ? `?${qs.toString()}` : ''}`);
      const json = await res.json();
      if (res.ok && json?.success && json.data) {
        setOeeData(json.data as OeeAnalyticsResponse);
      }
    } catch {
      // Keep previous OEE data silently if offline
    } finally {
      setOeeLoading(false);
    }
  }, [startDate, endDate, hallFilter]);

  useEffect(() => {
    fetchLogs();
    const onUpdated = () => {
      fetchLogs();
      fetchOee();
    };
    window.addEventListener('kpims-master-data-updated', onUpdated);
    window.addEventListener('kpims-wip-updated', onUpdated);
    return () => {
      window.removeEventListener('kpims-master-data-updated', onUpdated);
      window.removeEventListener('kpims-wip-updated', onUpdated);
    };
  }, [fetchLogs, fetchOee]);

  useEffect(() => {
    fetchOee();
  }, [fetchOee]);

  const applyDatePreset = (preset: DatePreset) => {
    setDatePreset(preset);
    const today = new Date();
    if (preset === 'ALL') {
      setStartDate('');
      setEndDate('');
    } else if (preset === 'TODAY') {
      const iso = toIsoDate(today);
      setStartDate(iso);
      setEndDate(iso);
    } else if (preset === 'WEEK') {
      const d = new Date(today);
      d.setDate(d.getDate() - 6);
      setStartDate(toIsoDate(d));
      setEndDate(toIsoDate(today));
    } else if (preset === 'MONTH') {
      const d = new Date(today);
      d.setDate(d.getDate() - 29);
      setStartDate(toIsoDate(d));
      setEndDate(toIsoDate(today));
    }
  };

  // Dynamic Filter Dropdown Options derived from real records
  const filterOptions = useMemo(() => {
    const machineMap = new Map<string, string>();
    const hallSet = new Set<string>();
    const partMap = new Map<string, string>();
    const moSet = new Set<string>();
    const stepSet = new Set<string>();
    const shiftSet = new Set<string>();
    const operatorSet = new Set<string>();

    for (const r of rows) {
      const mKey = r.machineCode || r.machineName;
      if (mKey && mKey !== '—') {
        machineMap.set(mKey, r.machineName && r.machineName !== mKey ? `${r.machineCode} — ${r.machineName}` : mKey);
      }
      if (r.hall && r.hall !== '—') hallSet.add(r.hall);
      if (r.partCode) {
        const displayName = resolvePartDisplayName(
          { partId: r.partId, partCode: r.partCode, partName: r.partName },
          partDisplayMode,
        );
        partMap.set(r.partCode, `${r.partCode} — ${displayName}`);
      }
      if (r.moNumber) moSet.add(r.moNumber);
      if (r.stepCode) stepSet.add(r.stepCode);
      if (r.shiftName && r.shiftName !== '—') shiftSet.add(r.shiftName);
      if (r.operatorName && r.operatorName !== '—') operatorSet.add(r.operatorName);
    }

    return {
      machines: [...machineMap.entries()].sort((a, b) => a[0].localeCompare(b[0])),
      halls: [...hallSet].sort((a, b) => a.localeCompare(b, 'fa')),
      parts: [...partMap.entries()].sort((a, b) => a[0].localeCompare(b[0])),
      mos: [...moSet].sort((a, b) => b.localeCompare(a)),
      steps: [...stepSet].sort((a, b) => a.localeCompare(b)),
      shifts: [...shiftSet].sort((a, b) => a.localeCompare(b, 'fa')),
      operators: [...operatorSet].sort((a, b) => a.localeCompare(b, 'fa')),
    };
  }, [rows, partDisplayMode]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = rows.filter(r => {
      if (startDate && r.gregorianDate < startDate) return false;
      if (endDate && r.gregorianDate > endDate) return false;
      if (machineFilter !== 'ALL' && (r.machineCode || r.machineName) !== machineFilter) return false;
      if (hallFilter !== 'ALL' && r.hall !== hallFilter) return false;
      if (partFilter !== 'ALL' && r.partCode !== partFilter) return false;
      if (moFilter !== 'ALL' && r.moNumber !== moFilter) return false;
      if (stepFilter !== 'ALL' && r.stepCode !== stepFilter) return false;
      if (shiftFilter !== 'ALL' && r.shiftName !== shiftFilter) return false;
      if (operatorFilter !== 'ALL' && r.operatorName !== operatorFilter) return false;
      if (onlyWithScrap && r.scrapQty <= 0) return false;
      if (q) {
        const hay = [
          r.reportNumber,
          r.moNumber,
          r.partCode,
          r.partName,
          getPartShopFloorAlias({ partId: r.partId, partCode: r.partCode }),
          r.carModel,
          r.stepCode,
          r.stepName,
          r.machineCode,
          r.machineName,
          r.hall,
          r.dieCode,
          r.shiftName,
          r.operatorName,
          r.scrapReason,
          r.downtimeReason,
          r.notes,
          r.jalaliDate,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...list];
    if (sortBy === 'NEWEST') {
      sorted.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    } else if (sortBy === 'OLDEST') {
      sorted.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    } else if (sortBy === 'GOOD_DESC') {
      sorted.sort((a, b) => b.goodQty - a.goodQty || new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    } else if (sortBy === 'SCRAP_DESC') {
      sorted.sort((a, b) => b.scrapQty - a.scrapQty || new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    }
    return sorted;
  }, [
    rows,
    startDate,
    endDate,
    machineFilter,
    hallFilter,
    partFilter,
    moFilter,
    stepFilter,
    shiftFilter,
    operatorFilter,
    onlyWithScrap,
    searchQuery,
    sortBy,
  ]);

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (datePreset !== 'ALL' || startDate || endDate) count += 1;
    if (machineFilter !== 'ALL') count += 1;
    if (hallFilter !== 'ALL') count += 1;
    if (partFilter !== 'ALL') count += 1;
    if (moFilter !== 'ALL') count += 1;
    if (stepFilter !== 'ALL') count += 1;
    if (shiftFilter !== 'ALL') count += 1;
    if (operatorFilter !== 'ALL') count += 1;
    if (onlyWithScrap) count += 1;
    if (searchQuery.trim()) count += 1;
    return count;
  }, [
    datePreset,
    startDate,
    endDate,
    machineFilter,
    hallFilter,
    partFilter,
    moFilter,
    stepFilter,
    shiftFilter,
    operatorFilter,
    onlyWithScrap,
    searchQuery,
  ]);

  const resetFilters = () => {
    setDatePreset('ALL');
    setStartDate('');
    setEndDate('');
    setSearchQuery('');
    setMachineFilter('ALL');
    setHallFilter('ALL');
    setPartFilter('ALL');
    setMoFilter('ALL');
    setStepFilter('ALL');
    setShiftFilter('ALL');
    setOperatorFilter('ALL');
    setOnlyWithScrap(false);
    setSortBy('NEWEST');
  };

  // KPI Metrics (reacting to filtered rows)
  const kpis = useMemo(() => {
    let totalGood = 0;
    let totalScrap = 0;
    let totalRework = 0;
    let totalNetWeightKg = 0;
    let totalRunMin = 0;
    let totalDowntimeMin = 0;
    const machineSet = new Set<string>();
    const moSet = new Set<string>();
    const daySet = new Set<string>();

    for (const r of filteredRows) {
      totalGood += r.goodQty;
      totalScrap += r.scrapQty;
      totalRework += r.reworkQty;
      totalNetWeightKg += r.netWeightKg;
      totalRunMin += r.runTimeMinutes;
      totalDowntimeMin += r.downtimeMinutes;
      if (r.machineCode && r.machineCode !== '—') machineSet.add(r.machineCode);
      if (r.moNumber) moSet.add(r.moNumber);
      if (r.gregorianDate) daySet.add(r.gregorianDate);
    }
    const totalProduced = totalGood + totalScrap;
    const scrapRate = totalProduced > 0 ? (totalScrap / totalProduced) * 100 : 0;
    return {
      recordsCount: filteredRows.length,
      totalGood,
      totalScrap,
      totalRework,
      totalProduced,
      scrapRate,
      totalNetWeightKg,
      totalRunMin,
      totalDowntimeMin,
      activeMachinesCount: machineSet.size,
      activeMosCount: moSet.size,
      activeDaysCount: daySet.size,
    };
  }, [filteredRows]);

  // Grouped Breakdowns
  const groupedByDay = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        gregorianDate: string;
        jalaliDate: string;
        recordsCount: number;
        goodQty: number;
        scrapQty: number;
        reworkQty: number;
        netWeightKg: number;
        runMin: number;
        downtimeMin: number;
        machines: Set<string>;
        parts: Set<string>;
        mos: Set<string>;
        items: ProductionLogReportRow[];
      }
    >();
    for (const r of filteredRows) {
      const k = r.gregorianDate;
      let g = map.get(k);
      if (!g) {
        g = {
          key: k,
          gregorianDate: r.gregorianDate,
          jalaliDate: r.jalaliDate,
          recordsCount: 0,
          goodQty: 0,
          scrapQty: 0,
          reworkQty: 0,
          netWeightKg: 0,
          runMin: 0,
          downtimeMin: 0,
          machines: new Set(),
          parts: new Set(),
          mos: new Set(),
          items: [],
        };
        map.set(k, g);
      }
      g.recordsCount += 1;
      g.goodQty += r.goodQty;
      g.scrapQty += r.scrapQty;
      g.reworkQty += r.reworkQty;
      g.netWeightKg += r.netWeightKg;
      g.runMin += r.runTimeMinutes;
      g.downtimeMin += r.downtimeMinutes;
      if (r.machineCode && r.machineCode !== '—') g.machines.add(r.machineCode);
      if (r.partCode) g.parts.add(r.partCode);
      if (r.moNumber) g.mos.add(r.moNumber);
      g.items.push(r);
    }
    const arr = [...map.values()];
    arr.sort((a, b) =>
      sortBy === 'OLDEST'
        ? a.gregorianDate.localeCompare(b.gregorianDate)
        : b.gregorianDate.localeCompare(a.gregorianDate)
    );
    return arr;
  }, [filteredRows, sortBy]);

  const groupedByMachine = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        machineCode: string;
        machineName: string;
        hall: string;
        recordsCount: number;
        goodQty: number;
        scrapQty: number;
        netWeightKg: number;
        runMin: number;
        downtimeMin: number;
        days: Set<string>;
        parts: Set<string>;
        mos: Set<string>;
        items: ProductionLogReportRow[];
      }
    >();
    for (const r of filteredRows) {
      const k = r.machineCode && r.machineCode !== '—' ? r.machineCode : 'UNASSIGNED';
      let g = map.get(k);
      if (!g) {
        g = {
          key: k,
          machineCode: r.machineCode || '—',
          machineName: r.machineName || 'دستگاه ثبت‌نشده',
          hall: r.hall || '—',
          recordsCount: 0,
          goodQty: 0,
          scrapQty: 0,
          netWeightKg: 0,
          runMin: 0,
          downtimeMin: 0,
          days: new Set(),
          parts: new Set(),
          mos: new Set(),
          items: [],
        };
        map.set(k, g);
      }
      g.recordsCount += 1;
      g.goodQty += r.goodQty;
      g.scrapQty += r.scrapQty;
      g.netWeightKg += r.netWeightKg;
      g.runMin += r.runTimeMinutes;
      g.downtimeMin += r.downtimeMinutes;
      g.days.add(r.gregorianDate);
      if (r.partCode) g.parts.add(r.partCode);
      if (r.moNumber) g.mos.add(r.moNumber);
      g.items.push(r);
    }
    return [...map.values()].sort((a, b) => b.goodQty - a.goodQty);
  }, [filteredRows]);

  const groupedByDayMachine = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        gregorianDate: string;
        jalaliDate: string;
        machineCode: string;
        machineName: string;
        hall: string;
        recordsCount: number;
        goodQty: number;
        scrapQty: number;
        netWeightKg: number;
        runMin: number;
        downtimeMin: number;
        partsList: Set<string>;
        mosList: Set<string>;
        shiftsList: Set<string>;
        items: ProductionLogReportRow[];
      }
    >();
    for (const r of filteredRows) {
      const mKey = r.machineCode && r.machineCode !== '—' ? r.machineCode : 'UNASSIGNED';
      const k = `${r.gregorianDate}::${mKey}`;
      let g = map.get(k);
      if (!g) {
        g = {
          key: k,
          gregorianDate: r.gregorianDate,
          jalaliDate: r.jalaliDate,
          machineCode: r.machineCode || '—',
          machineName: r.machineName || 'ثبت‌نشده',
          hall: r.hall || '—',
          recordsCount: 0,
          goodQty: 0,
          scrapQty: 0,
          netWeightKg: 0,
          runMin: 0,
          downtimeMin: 0,
          partsList: new Set(),
          mosList: new Set(),
          shiftsList: new Set(),
          items: [],
        };
        map.set(k, g);
      }
      g.recordsCount += 1;
      g.goodQty += r.goodQty;
      g.scrapQty += r.scrapQty;
      g.netWeightKg += r.netWeightKg;
      g.runMin += r.runTimeMinutes;
      g.downtimeMin += r.downtimeMinutes;
      if (r.partName) {
        g.partsList.add(
          `${r.partCode} (${resolvePartDisplayName({ partId: r.partId, partCode: r.partCode, partName: r.partName }, partDisplayMode)})`,
        );
      }
      if (r.moNumber) g.mosList.add(r.moNumber);
      if (r.shiftName && r.shiftName !== '—') g.shiftsList.add(r.shiftName);
      g.items.push(r);
    }
    return [...map.values()].sort((a, b) => {
      const cmpDate = sortBy === 'OLDEST'
        ? a.gregorianDate.localeCompare(b.gregorianDate)
        : b.gregorianDate.localeCompare(a.gregorianDate);
      if (cmpDate !== 0) return cmpDate;
      return b.goodQty - a.goodQty;
    });
  }, [filteredRows, sortBy, partDisplayMode]);

  const groupedByPartMo = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        partCode: string;
        partName: string;
        moNumber: string;
        recordsCount: number;
        goodQty: number;
        scrapQty: number;
        netWeightKg: number;
        steps: Set<string>;
        machines: Set<string>;
        lastDate: string;
        lastJalaliDate: string;
        items: ProductionLogReportRow[];
      }
    >();
    for (const r of filteredRows) {
      const k = `${r.moNumber || 'NO_MO'}::${r.partCode}`;
      let g = map.get(k);
      if (!g) {
        g = {
          key: k,
          partCode: r.partCode,
          partName: r.partName,
          moNumber: r.moNumber || '—',
          recordsCount: 0,
          goodQty: 0,
          scrapQty: 0,
          netWeightKg: 0,
          steps: new Set(),
          machines: new Set(),
          lastDate: r.gregorianDate,
          lastJalaliDate: r.jalaliDate,
          items: [],
        };
        map.set(k, g);
      }
      g.recordsCount += 1;
      g.goodQty += r.goodQty;
      g.scrapQty += r.scrapQty;
      g.netWeightKg += r.netWeightKg;
      if (r.stepCode) g.steps.add(r.stepCode);
      if (r.machineCode && r.machineCode !== '—') g.machines.add(r.machineCode);
      if (r.gregorianDate > g.lastDate) {
        g.lastDate = r.gregorianDate;
        g.lastJalaliDate = r.jalaliDate;
      }
      g.items.push(r);
    }
    return [...map.values()].sort((a, b) => b.lastDate.localeCompare(a.lastDate) || b.goodQty - a.goodQty);
  }, [filteredRows]);

  const groupedByOperatorShift = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        operatorName: string;
        shiftName: string;
        recordsCount: number;
        goodQty: number;
        scrapQty: number;
        netWeightKg: number;
        runMin: number;
        downtimeMin: number;
        machines: Set<string>;
        days: Set<string>;
        items: ProductionLogReportRow[];
      }
    >();
    for (const r of filteredRows) {
      const op = r.operatorName || 'نامشخص';
      const sh = r.shiftName || 'نامشخص';
      const k = `${op}::${sh}`;
      let g = map.get(k);
      if (!g) {
        g = {
          key: k,
          operatorName: op,
          shiftName: sh,
          recordsCount: 0,
          goodQty: 0,
          scrapQty: 0,
          netWeightKg: 0,
          runMin: 0,
          downtimeMin: 0,
          machines: new Set(),
          days: new Set(),
          items: [],
        };
        map.set(k, g);
      }
      g.recordsCount += 1;
      g.goodQty += r.goodQty;
      g.scrapQty += r.scrapQty;
      g.netWeightKg += r.netWeightKg;
      g.runMin += r.runTimeMinutes;
      g.downtimeMin += r.downtimeMinutes;
      if (r.machineCode && r.machineCode !== '—') g.machines.add(r.machineCode);
      g.days.add(r.gregorianDate);
      g.items.push(r);
    }
    return [...map.values()].sort((a, b) => b.goodQty - a.goodQty);
  }, [filteredRows]);

  const handleExportCsv = () => {
    const todayStr = formatToJalali(new Date().toISOString()).replace(/\//g, '-');
    if (viewMode === 'BY_DAY') {
      exportToCsv(
        `production-report-by-day-${todayStr}`,
        ['تاریخ شمسی', 'تعداد ثبت', 'تولید سالم (عدد)', 'ضایعات (عدد)', 'درصد ضایعات', 'وزن خالص (kg)', 'کارکرد (دقیقه)', 'توقف (دقیقه)', 'تعداد دستگاه فعال', 'تعداد دستور ساخت'],
        groupedByDay.map(g => {
          const tot = g.goodQty + g.scrapQty;
          const pct = tot > 0 ? ((g.scrapQty / tot) * 100).toFixed(2) : '0';
          return [g.jalaliDate, g.recordsCount, g.goodQty, g.scrapQty, `${pct}%`, g.netWeightKg.toFixed(2), g.runMin, g.downtimeMin, g.machines.size, g.mos.size];
        }),
      );
      return;
    }
    if (viewMode === 'DAILY_OEE') {
      const dailyRows = [...(oeeData?.byDate || [])].sort((a, b) =>
        sortBy === 'OLDEST' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date),
      );
      exportToCsv(
        `production-daily-oee-${todayStr}`,
        [
          'تاریخ شمسی',
          'تاریخ میلادی',
          'تعداد گزارش',
          'دستگاه‌های فعال',
          'تولید سالم',
          'ضایعات',
          'کارکرد واقعی (دقیقه)',
          'توقفات (دقیقه)',
          'دسترس‌پذیری A (%)',
          'کارایی / عملکرد P (%)',
          'کیفیت Q (%)',
          'اثربخشی کلی OEE (%)',
        ],
        dailyRows.map(d => [
          formatToJalali(d.date),
          d.date,
          d.reportsCount,
          d.activeMachinesCount,
          d.goodQty,
          d.scrapQty,
          Math.round(d.time?.operatingTimeMinutes || 0),
          Math.round(d.time?.availabilityLossMinutes || 0),
          d.availabilityPercent !== null ? d.availabilityPercent.toFixed(1) : '—',
          d.performancePercent !== null ? d.performancePercent.toFixed(1) : '—',
          d.qualityPercent !== null ? d.qualityPercent.toFixed(1) : '—',
          d.oeePercent !== null ? d.oeePercent.toFixed(1) : '—',
        ]),
      );
      return;
    }
    if (viewMode === 'BY_MACHINE') {
      exportToCsv(
        `production-report-by-machine-${todayStr}`,
        ['کد دستگاه', 'نام دستگاه', 'سالن', 'تعداد ثبت', 'روزهای کاری', 'تولید سالم (عدد)', 'ضایعات (عدد)', 'درصد ضایعات', 'وزن خالص (kg)', 'کارکرد (دقیقه)', 'توقف (دقیقه)'],
        groupedByMachine.map(g => {
          const tot = g.goodQty + g.scrapQty;
          const pct = tot > 0 ? ((g.scrapQty / tot) * 100).toFixed(2) : '0';
          return [g.machineCode, g.machineName, g.hall, g.recordsCount, g.days.size, g.goodQty, g.scrapQty, `${pct}%`, g.netWeightKg.toFixed(2), g.runMin, g.downtimeMin];
        }),
      );
      return;
    }
    if (viewMode === 'BY_DAY_MACHINE') {
      exportToCsv(
        `production-report-day-x-machine-${todayStr}`,
        ['تاریخ شمسی', 'کد دستگاه', 'نام دستگاه', 'سالن', 'تولید سالم', 'ضایعات', 'وزن خالص (kg)', 'کارکرد (دقیقه)', 'توقف (دقیقه)', 'دستورات ساخت', 'قطعات'],
        groupedByDayMachine.map(g => [
          g.jalaliDate,
          g.machineCode,
          g.machineName,
          g.hall,
          g.goodQty,
          g.scrapQty,
          g.netWeightKg.toFixed(2),
          g.runMin,
          g.downtimeMin,
          [...g.mosList].join(' | '),
          [...g.partsList].join(' | '),
        ]),
      );
      return;
    }
    exportToCsv(
      `production-report-detailed-${todayStr}`,
      [
        'تاریخ شمسی',
        'ساعت',
        'شماره گزارش',
        'شماره دستور ساخت (MO)',
        'کد قطعه',
        'نام قطعه',
        'مرحله (OP)',
        'نام عملیات',
        'کد دستگاه',
        'نام دستگاه',
        'سالن',
        'قالب',
        'شیفت',
        'اپراتور',
        'تولید سالم (عدد)',
        'ضایعات (عدد)',
        'دوباره‌کاری',
        'درصد ضایعات',
        'وزن خالص (kg)',
        'زمان کارکرد (دقیقه)',
        'زمان توقف (دقیقه)',
        'علت ضایعات / توقف',
        'توضیحات',
      ],
      filteredRows.map(r => [
        r.jalaliDate,
        r.timeStr,
        r.reportNumber,
        r.moNumber,
        r.partCode,
        resolvePartDisplayName({ partId: r.partId, partCode: r.partCode, partName: r.partName }, partDisplayMode),
        r.stepCode,
        r.stepName,
        r.machineCode,
        r.machineName,
        r.hall,
        r.dieCode,
        r.shiftName,
        r.operatorName,
        r.goodQty,
        r.scrapQty,
        r.reworkQty,
        `${r.scrapRatePercent.toFixed(2)}%`,
        r.netWeightKg.toFixed(2),
        r.runTimeMinutes,
        r.downtimeMinutes,
        [r.scrapReason, r.downtimeReason].filter(Boolean).join(' / '),
        r.notes,
      ]),
    );
  };

  const maxMachineGood = useMemo(
    () => Math.max(1, ...groupedByMachine.map(m => m.goodQty)),
    [groupedByMachine],
  );

  return (
    <div className={`space-y-4 ${embedded ? '' : 'p-1'}`} dir="rtl">
      {/* Header Toolbar */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
        <FioriToolbar
          variant="page"
          title="گزارش جامع تولید و کارکرد کارگاه (از ابتدا تا امروز)"
          subtitle={
            dataSourceLabel
              ? `تاریخچه کامل تمام کارکردهای ثبت‌شده با تفکیک روز، دستگاه، قطعه، دستور ساخت و اپراتور · منبع: ${dataSourceLabel}`
              : 'تاریخچه کامل تمام کارکردهای ثبت‌شده در کارگاه با قابلیت فیلتر چندبعدی و خروجی اکسل'
          }
          count={filteredRows.length}
          countLabel="رکورد کارکرد"
          endContent={
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  setViewMode('DAILY_OEE');
                  setExpandedGroupKey(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap cursor-pointer rounded-[var(--fiori-radius-sm)] border transition ${
                  viewMode === 'DAILY_OEE'
                    ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)] font-semibold'
                    : 'sap-btn-standard text-[var(--fiori-brand)] border-[var(--fiori-brand-border)]'
                }`}
                title="مشاهده جدول کارایی و اثربخشی روزانه (OEE)"
              >
                <Gauge className="w-3.5 h-3.5" />
                <span>کارایی و اثربخشی روزانه</span>
              </button>
              <button
                type="button"
                onClick={() => navigate({ tab: 'reports', reportSubTab: 'oee_module' })}
                className="sap-btn-standard inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap cursor-pointer text-[var(--fiori-brand)] border-[var(--fiori-brand-border)]"
                title="مشاهده ماژول کامل OEE و تحلیل ۶ ضایعه بزرگ"
              >
                <Gauge className="w-3.5 h-3.5" />
                <span>داشبورد جامع OEE</span>
                <ExternalLink className="w-3 h-3 opacity-75" />
              </button>
              <button
                type="button"
                onClick={() => {
                  fetchLogs();
                  fetchOee();
                }}
                disabled={loading || oeeLoading}
                className="sap-btn-standard inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading || oeeLoading ? 'animate-spin' : ''}`} />
                <span>بروزرسانی</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="sap-btn-standard inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap cursor-pointer print:hidden"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>چاپ</span>
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={viewMode === 'DAILY_OEE' ? (oeeData?.byDate?.length || 0) === 0 : filteredRows.length === 0}
                className="sap-btn-emphasized inline-flex items-center gap-1.5 px-3 py-1.5 text-xs whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>خروجی اکسل (CSV)</span>
              </button>
            </div>
          }
        />
      </div>

      {error && (
        <FioriMessageStrip
          tone="error"
          title="خطا در بارگذاری گزارش تولید"
          onClose={() => setError(null)}
        >
          {error}
        </FioriMessageStrip>
      )}

      {/* Multi-Dimensional Filter Panel */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3.5 space-y-3 print:hidden">
        {/* Row 1: Date Presets + Custom Jalali Range + Sort */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pb-2.5 border-b border-[var(--fiori-border-subtle)]">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs font-semibold text-[var(--fiori-text-secondary)] flex items-center gap-1 ml-1">
              <CalendarDays className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
              بازه زمانی:
            </span>
            {(
              [
                { id: 'ALL', label: 'همه (از ابتدا تا امروز)' },
                { id: 'TODAY', label: 'امروز' },
                { id: 'WEEK', label: '۷ روز اخیر' },
                { id: 'MONTH', label: '۳۰ روز اخیر' },
                { id: 'CUSTOM', label: 'بازه دلخواه' },
              ] as Array<{ id: DatePreset; label: string }>
            ).map(p => (
              <button
                key={p.id}
                type="button"
                onClick={() => applyDatePreset(p.id)}
                className={`px-2.5 py-1 text-xs rounded-[var(--fiori-radius-sm)] border transition cursor-pointer whitespace-nowrap ${
                  datePreset === p.id
                    ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)] font-semibold'
                    : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 text-xs">
              <ArrowUpDown className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)]" />
              <span className="text-[var(--fiori-text-secondary)]">مرتب‌سازی:</span>
              <select
                value={sortBy}
                onChange={e => setSortBy(e.target.value as SortKey)}
                className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1 text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
              >
                <option value="NEWEST">جدیدترین به قدیمی‌ترین (پیش‌فرض)</option>
                <option value="OLDEST">قدیمی‌ترین به جدیدترین</option>
                <option value="GOOD_DESC">بیشترین تولید سالم</option>
                <option value="SCRAP_DESC">بیشترین ضایعات</option>
              </select>
            </div>
            {activeFiltersCount > 0 && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-[var(--fiori-negative)] bg-[var(--fiori-negative-bg)] border border-[var(--fiori-negative-border)] rounded-[var(--fiori-radius-sm)] hover:opacity-90 cursor-pointer whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" />
                <span>پاک‌سازی فیلترها ({toPersianDigits(activeFiltersCount)})</span>
              </button>
            )}
          </div>
        </div>

        {/* Optional Custom Jalali Date Pickers */}
        {datePreset === 'CUSTOM' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-[var(--fiori-bg-subtle)] p-2.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)]">
            <div>
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                از تاریخ (شمسی)
              </label>
              <JalaliDatePicker
                value={startDate}
                onChange={(_jalali, iso) => setStartDate(iso)}
                placeholder="انتخاب تاریخ شروع"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                تا تاریخ (شمسی)
              </label>
              <JalaliDatePicker
                value={endDate}
                onChange={(_jalali, iso) => setEndDate(iso)}
                placeholder="انتخاب تاریخ پایان"
              />
            </div>
          </div>
        )}

        {/* Row 2: Search & Faceted Dropdowns */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6 gap-2.5 text-xs">
          <div className="sm:col-span-2 relative">
            <Search className="w-3.5 h-3.5 absolute right-2.5 top-2.5 text-[var(--fiori-text-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="جستجو در شماره MO، کد/نام قطعه، دستگاه، اپراتور، توضیحات..."
              className="w-full pr-8 pl-3 py-1.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] text-xs text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
            />
          </div>

          <select
            value={machineFilter}
            onChange={e => setMachineFilter(e.target.value)}
            className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)]"
          >
            <option value="ALL">همه دستگاه‌ها ({toPersianDigits(filterOptions.machines.length)})</option>
            {filterOptions.machines.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>

          <select
            value={partFilter}
            onChange={e => setPartFilter(e.target.value)}
            className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)]"
          >
            <option value="ALL">همه قطعات ({toPersianDigits(filterOptions.parts.length)})</option>
            {filterOptions.parts.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>

          <select
            value={moFilter}
            onChange={e => setMoFilter(e.target.value)}
            className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)]"
          >
            <option value="ALL">همه دستورات ساخت ({toPersianDigits(filterOptions.mos.length)})</option>
            {filterOptions.mos.map(mo => (
              <option key={mo} value={mo}>
                {mo}
              </option>
            ))}
          </select>

          <select
            value={stepFilter}
            onChange={e => setStepFilter(e.target.value)}
            className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)]"
          >
            <option value="ALL">همه مراحل (OP)</option>
            {filterOptions.steps.map(st => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <select
            value={shiftFilter}
            onChange={e => setShiftFilter(e.target.value)}
            className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)]"
          >
            <option value="ALL">همه شیفت‌ها</option>
            {filterOptions.shifts.map(sh => (
              <option key={sh} value={sh}>
                {sh}
              </option>
            ))}
          </select>

          <select
            value={operatorFilter}
            onChange={e => setOperatorFilter(e.target.value)}
            className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)]"
          >
            <option value="ALL">همه اپراتورها ({toPersianDigits(filterOptions.operators.length)})</option>
            {filterOptions.operators.map(op => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </select>

          <select
            value={hallFilter}
            onChange={e => setHallFilter(e.target.value)}
            className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2.5 py-1.5 text-xs text-[var(--fiori-text-primary)]"
          >
            <option value="ALL">همه سالن‌ها</option>
            {filterOptions.halls.map(h => (
              <option key={h} value={h}>
                {h}
              </option>
            ))}
          </select>

          <label className="inline-flex items-center gap-2 px-2.5 py-1.5 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyWithScrap}
              onChange={e => setOnlyWithScrap(e.target.checked)}
              className="rounded border-[var(--fiori-border-input)]"
            />
            <span className="text-[var(--fiori-text-primary)] whitespace-nowrap">فقط دارای ضایعات</span>
          </label>
        </div>
      </div>

      {/* Live KPI Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">مجموع تولید سالم</div>
          <div className="text-lg font-bold font-mono tabular-nums text-[var(--fiori-positive)] mt-1">
            {formatNumber(kpis.totalGood)}
            <span className="text-[11px] font-sans font-normal text-[var(--fiori-text-muted)] mr-1">عدد</span>
          </div>
          <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
            در {toPersianDigits(kpis.recordsCount)} گزارش ثبت‌شده
          </div>
        </div>

        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">مجموع ضایعات</div>
          <div className="text-lg font-bold font-mono tabular-nums text-[var(--fiori-negative)] mt-1">
            {formatNumber(kpis.totalScrap)}
            <span className="text-[11px] font-sans font-normal text-[var(--fiori-text-muted)] mr-1">عدد</span>
          </div>
          <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
            نرخ ضایعات: {toPersianDigits(kpis.scrapRate.toFixed(2))}٪
          </div>
        </div>

        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">وزن خالص تولید</div>
          <div className="text-lg font-bold font-mono tabular-nums text-[var(--fiori-text-primary)] mt-1">
            {formatNumber(Math.round(kpis.totalNetWeightKg * 10) / 10)}
            <span className="text-[11px] font-sans font-normal text-[var(--fiori-text-muted)] mr-1">kg</span>
          </div>
          <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
            دوباره‌کاری: {formatNumber(kpis.totalRework)} عدد
          </div>
        </div>

        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">ساعات کارکرد و توقف</div>
          <div className="text-lg font-bold font-mono tabular-nums text-[var(--fiori-brand)] mt-1">
            {toPersianDigits((kpis.totalRunMin / 60).toFixed(1))}
            <span className="text-[11px] font-sans font-normal text-[var(--fiori-text-muted)] mr-1">ساعت</span>
          </div>
          <div className="text-[10px] text-[var(--fiori-critical)] mt-0.5 tabular-nums">
            توقف ثبت‌شده: {formatNumber(kpis.totalDowntimeMin)} دقیقه
          </div>
        </div>

        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">دستگاه‌های فعال</div>
          <div className="text-lg font-bold font-mono tabular-nums text-[var(--fiori-text-primary)] mt-1">
            {toPersianDigits(kpis.activeMachinesCount)}
            <span className="text-[11px] font-sans font-normal text-[var(--fiori-text-muted)] mr-1">دستگاه</span>
          </div>
          <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
            در {toPersianDigits(kpis.activeDaysCount)} روز کاری
          </div>
        </div>

        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">دستورات ساخت (MO)</div>
          <div className="text-lg font-bold font-mono tabular-nums text-[var(--fiori-text-primary)] mt-1">
            {toPersianDigits(kpis.activeMosCount)}
            <span className="text-[11px] font-sans font-normal text-[var(--fiori-text-muted)] mr-1">دستور کار</span>
          </div>
          <div className="text-[10px] text-[var(--fiori-text-muted)] mt-0.5 tabular-nums">
            جمع کل تولید: {formatNumber(kpis.totalProduced)}
          </div>
        </div>
      </div>

      {/* View Mode Segmented Switcher */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-2 flex items-center gap-1.5 overflow-x-auto print:hidden">
        {(
          [
            { id: 'DETAILED', label: 'ریز کارکردها (جدول کامل)', icon: Table2 },
            { id: 'BY_DAY', label: 'تفکیک به روز', icon: CalendarDays },
            { id: 'DAILY_OEE', label: 'کارایی و اثربخشی روزانه (OEE)', icon: Gauge },
            { id: 'BY_MACHINE', label: 'تفکیک به دستگاه', icon: Cpu },
            { id: 'BY_DAY_MACHINE', label: 'تفکیک روز × دستگاه', icon: Grid2x2 },
            { id: 'BY_PART_MO', label: 'تفکیک قطعه و MO', icon: Layers },
            { id: 'BY_OPERATOR_SHIFT', label: 'تفکیک شیفت و اپراتور', icon: Users },
          ] as Array<{ id: GroupViewMode; label: string; icon: React.ComponentType<{ className?: string }> }>
        ).map(tab => {
          const Icon = tab.icon;
          const active = viewMode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setViewMode(tab.id);
                setExpandedGroupKey(null);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-[var(--fiori-radius-sm)] transition cursor-pointer whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-[var(--fiori-brand)] text-white font-semibold'
                  : 'text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-bg-hover)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Content Area */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
        {viewMode === 'DAILY_OEE' ? (
          <div className="space-y-3 p-3.5">
            {/* Summary Strip + Direct Jump to Full OEE Dashboard */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--fiori-border-subtle)]">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 flex-1 min-w-[260px]">
                {[
                  {
                    label: 'اثربخشی کلی (OEE)',
                    val: oeeData?.summary?.oeePercent ?? null,
                    sub: 'A × P × Q',
                  },
                  {
                    label: 'دسترس‌پذیری (Availability)',
                    val: oeeData?.summary?.availabilityPercent ?? null,
                    sub: 'نسبت زمان کارکرد به برنامه‌ریزی',
                  },
                  {
                    label: 'کارایی / عملکرد (Performance)',
                    val: oeeData?.summary?.performancePercent ?? null,
                    sub: 'نسبت سرعت واقعی به سیکل استاندارد',
                  },
                  {
                    label: 'کیفیت (Quality)',
                    val: oeeData?.summary?.qualityPercent ?? null,
                    sub: 'نسبت تولید سالم به کل تولید',
                  },
                ].map(card => {
                  const pct = card.val;
                  const toneColor =
                    pct === null
                      ? 'text-[var(--fiori-text-muted)]'
                      : pct >= 85
                      ? 'text-[var(--fiori-positive)]'
                      : pct >= 65
                      ? 'text-[var(--fiori-critical)]'
                      : 'text-[var(--fiori-negative)]';
                  const barColor =
                    pct === null
                      ? 'bg-[var(--fiori-border-default)]'
                      : pct >= 85
                      ? 'bg-[var(--fiori-positive)]'
                      : pct >= 65
                      ? 'bg-[var(--fiori-critical)]'
                      : 'bg-[var(--fiori-negative)]';
                  return (
                    <div
                      key={card.label}
                      className="p-2.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)]"
                    >
                      <div className="text-[11px] text-[var(--fiori-text-secondary)]">{card.label}</div>
                      <div className={`text-lg font-bold font-mono tabular-nums mt-0.5 ${toneColor}`}>
                        {pct !== null ? `${toPersianDigits(pct.toFixed(1))}٪` : '—'}
                      </div>
                      <div className="w-full h-1.5 bg-[var(--fiori-bg-surface)] rounded-full overflow-hidden mt-1.5">
                        <div
                          className={`h-full ${barColor}`}
                          style={{ width: `${pct !== null ? Math.min(100, Math.max(0, pct)) : 0}%` }}
                        />
                      </div>
                      <div className="text-[10px] text-[var(--fiori-text-muted)] mt-1">{card.sub}</div>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => navigate({ tab: 'reports', reportSubTab: 'oee_module' })}
                className="sap-btn-emphasized inline-flex items-center gap-1.5 px-3 py-2 text-xs whitespace-nowrap cursor-pointer self-start"
              >
                <Gauge className="w-4 h-4" />
                <span>تحلیل تفصیلی دستگاه‌ها و ۶ ضایعه بزرگ (ماژول OEE)</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
            </div>

            {oeeLoading && !oeeData ? (
              <div className="p-8 text-center text-xs text-[var(--fiori-text-secondary)]">
                در حال محاسبه شاخص‌های کارایی و اثربخشی روزانه...
              </div>
            ) : !oeeData || oeeData.byDate.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  variant="NO_DATA"
                  title="داده‌ای برای محاسبه کارایی و اثربخشی روزانه یافت نشد"
                  description="با ثبت کارکرد و زمان کارکرد در ایستگاه‌ها، شاخص‌های A، P، Q و OEE به تفکیک هر روز اینجا محاسبه می‌شوند."
                />
              </div>
            ) : (
              <div className="overflow-x-auto border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
                <table className="w-full text-xs text-right border-collapse">
                  <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-default)]">
                    <tr>
                      <th className="py-2.5 px-3 font-semibold">تاریخ شمسی</th>
                      <th className="py-2.5 px-3 font-semibold text-left">تعداد ثبت / دستگاه</th>
                      <th className="py-2.5 px-3 font-semibold text-left">تولید سالم / ضایعات</th>
                      <th className="py-2.5 px-3 font-semibold text-left">کارکرد / توقف (دقیقه)</th>
                      <th className="py-2.5 px-3 font-semibold text-left">دسترس‌پذیری (A)</th>
                      <th className="py-2.5 px-3 font-semibold text-left">کارایی (P)</th>
                      <th className="py-2.5 px-3 font-semibold text-left">کیفیت (Q)</th>
                      <th className="py-2.5 px-3 font-semibold text-left">اثربخشی کلی (OEE)</th>
                      <th className="py-2.5 px-3 font-semibold text-center">جزئیات روز</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                    {[...oeeData.byDate]
                      .sort((a, b) =>
                        sortBy === 'OLDEST' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date),
                      )
                      .map(d => {
                        const fmtPct = (v: number | null) =>
                          v !== null ? `${toPersianDigits(v.toFixed(1))}٪` : '—';
                        const colorOf = (v: number | null) =>
                          v === null
                            ? 'text-[var(--fiori-text-muted)]'
                            : v >= 85
                            ? 'text-[var(--fiori-positive)]'
                            : v >= 65
                            ? 'text-[var(--fiori-critical)]'
                            : 'text-[var(--fiori-negative)]';
                        const barOf = (v: number | null) =>
                          v === null
                            ? 'bg-[var(--fiori-border-default)]'
                            : v >= 85
                            ? 'bg-[var(--fiori-positive)]'
                            : v >= 65
                            ? 'bg-[var(--fiori-critical)]'
                            : 'bg-[var(--fiori-negative)]';
                        return (
                          <tr key={d.date} className="hover:bg-[var(--fiori-bg-hover)] transition-colors">
                            <td className="py-2.5 px-3 font-mono font-bold text-[var(--fiori-text-primary)] whitespace-nowrap">
                              {toPersianDigits(formatToJalali(d.date))}
                              <div className="text-[10px] font-normal text-[var(--fiori-text-muted)]">{d.date}</div>
                            </td>
                            <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                              {toPersianDigits(d.reportsCount)} گزارش · {toPersianDigits(d.activeMachinesCount)} دستگاه
                            </td>
                            <td className="py-2.5 px-3 text-left font-mono tabular-nums whitespace-nowrap">
                              <span className="font-bold text-[var(--fiori-positive)]">{formatNumber(d.goodQty)}</span>
                              <span className="text-[var(--fiori-text-muted)]"> / </span>
                              <span className={d.scrapQty > 0 ? 'font-semibold text-[var(--fiori-negative)]' : 'text-[var(--fiori-text-muted)]'}>
                                {formatNumber(d.scrapQty)}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-left font-mono tabular-nums whitespace-nowrap">
                              <span className="text-[var(--fiori-brand)] font-semibold">
                                {formatNumber(Math.round(d.time?.operatingTimeMinutes || 0))}
                              </span>
                              <span className="text-[var(--fiori-text-muted)]"> / </span>
                              <span className={(d.time?.availabilityLossMinutes || 0) > 0 ? 'text-[var(--fiori-critical)] font-semibold' : 'text-[var(--fiori-text-muted)]'}>
                                {formatNumber(Math.round(d.time?.availabilityLossMinutes || 0))}
                              </span>
                            </td>
                            <td className={`py-2.5 px-3 text-left font-mono tabular-nums font-semibold ${colorOf(d.availabilityPercent)}`}>
                              {fmtPct(d.availabilityPercent)}
                            </td>
                            <td className={`py-2.5 px-3 text-left font-mono tabular-nums font-semibold ${colorOf(d.performancePercent)}`}>
                              {fmtPct(d.performancePercent)}
                            </td>
                            <td className={`py-2.5 px-3 text-left font-mono tabular-nums font-semibold ${colorOf(d.qualityPercent)}`}>
                              {fmtPct(d.qualityPercent)}
                            </td>
                            <td className="py-2.5 px-3 text-left font-mono tabular-nums min-w-[130px]">
                              <div className={`font-bold ${colorOf(d.oeePercent)}`}>{fmtPct(d.oeePercent)}</div>
                              <div className="w-full h-1.5 bg-[var(--fiori-bg-subtle)] rounded-full overflow-hidden mt-1">
                                <div
                                  className={`h-full ${barOf(d.oeePercent)}`}
                                  style={{ width: `${d.oeePercent !== null ? Math.min(100, Math.max(0, d.oeePercent)) : 0}%` }}
                                />
                              </div>
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <button
                                type="button"
                                onClick={() => {
                                  setDatePreset('CUSTOM');
                                  setStartDate(d.date);
                                  setEndDate(d.date);
                                  setViewMode('DETAILED');
                                }}
                                className="sap-btn-standard px-2 py-1 text-[11px] whitespace-nowrap cursor-pointer"
                              >
                                ریز کارکرد روز
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : loading ? (
          <div className="p-8 text-center text-xs text-[var(--fiori-text-secondary)]">
            در حال بارگذاری سوابق تولید از پایگاه داده...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title="رکورد تولیدی مطابق با فیلترهای انتخابی یافت نشد"
              description={
                rows.length === 0
                  ? 'هنوز هیچ گزارش کارکرد تولیدی (ثبت تولید مراحل OP) در سیستم ثبت نشده است.'
                  : 'فیلتر تاریخ، دستگاه، قطعه یا متن جستجو را تغییر دهید.'
              }
              actionLabel={activeFiltersCount > 0 ? 'پاک‌سازی همه فیلترها' : undefined}
              onAction={activeFiltersCount > 0 ? resetFilters : undefined}
            />
          </div>
        ) : viewMode === 'DETAILED' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-default)]">
                <tr>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">تاریخ و ساعت</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">دستور ساخت (MO)</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">قطعه</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">مرحله (OP)</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">دستگاه / سالن</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">شیفت / اپراتور</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-left">تولید سالم</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-left">ضایعات</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-left">وزن خالص</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap text-left">کارکرد / توقف</th>
                  <th className="py-2.5 px-3 font-semibold whitespace-nowrap">توضیحات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                {filteredRows.map(r => (
                  <tr key={r.id} className="hover:bg-[var(--fiori-bg-hover)] transition-colors">
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="font-mono tabular-nums font-semibold text-[var(--fiori-text-primary)]">
                        {toPersianDigits(r.jalaliDate)}
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-[var(--fiori-text-muted)]">
                        {toPersianDigits(r.timeStr)} · {r.reportNumber}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => traceDocument(r.moNumber, 'WIP_TRACEABILITY')}
                        className="sap-doc-link font-mono fiori-ltr-code font-semibold cursor-pointer"
                      >
                        {r.moNumber}
                      </button>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-[var(--fiori-text-primary)]" title={r.partName}>
                        {resolvePartDisplayName(
                          { partId: r.partId, partCode: r.partCode, partName: r.partName },
                          partDisplayMode,
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--fiori-text-muted)] font-mono">
                        {r.partCode}
                        {r.carModel && r.carModel !== '—' ? ` · ${r.carModel}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="font-mono font-semibold text-[var(--fiori-text-primary)]">{r.stepCode}</div>
                      <div className="text-[11px] text-[var(--fiori-text-muted)]">
                        {r.stepName || PROCESS_LABELS[r.processType] || r.processType}
                      </div>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-medium text-[var(--fiori-text-primary)]">
                        {r.machineCode !== '—' ? `${r.machineCode} — ${r.machineName}` : '—'}
                      </div>
                      <div className="text-[11px] text-[var(--fiori-text-muted)]">
                        {r.hall}
                        {r.dieCode && r.dieCode !== '—' ? ` · قالب ${r.dieCode}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="text-[var(--fiori-text-primary)]">{r.operatorName}</div>
                      <div className="text-[11px] text-[var(--fiori-text-muted)]">{r.shiftName}</div>
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-[var(--fiori-positive)] whitespace-nowrap">
                      {formatNumber(r.goodQty)}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums whitespace-nowrap">
                      <span className={r.scrapQty > 0 ? 'font-bold text-[var(--fiori-negative)]' : 'text-[var(--fiori-text-muted)]'}>
                        {formatNumber(r.scrapQty)}
                      </span>
                      {r.scrapQty > 0 && (
                        <div className="text-[10px] text-[var(--fiori-negative)]">
                          {toPersianDigits(r.scrapRatePercent.toFixed(1))}٪
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums text-[var(--fiori-text-primary)] whitespace-nowrap">
                      {r.netWeightKg > 0 ? `${formatNumber(Math.round(r.netWeightKg * 10) / 10)} kg` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums whitespace-nowrap">
                      <div className="text-[var(--fiori-text-primary)]">
                        {r.runTimeMinutes > 0 ? `${formatNumber(r.runTimeMinutes)} د` : '—'}
                      </div>
                      {r.downtimeMinutes > 0 && (
                        <div className="text-[10px] text-[var(--fiori-critical)]">
                          توقف: {formatNumber(r.downtimeMinutes)} د
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 max-w-[220px] truncate text-[var(--fiori-text-secondary)]" title={r.notes || r.scrapReason || r.downtimeReason}>
                      {r.notes || r.scrapReason || r.downtimeReason || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : viewMode === 'BY_DAY' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-default)]">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">تاریخ (شمسی)</th>
                  <th className="py-2.5 px-3 font-semibold text-left">تعداد گزارش</th>
                  <th className="py-2.5 px-3 font-semibold text-left">تولید سالم</th>
                  <th className="py-2.5 px-3 font-semibold text-left">ضایعات</th>
                  <th className="py-2.5 px-3 font-semibold text-left">نرخ ضایعات</th>
                  <th className="py-2.5 px-3 font-semibold text-left">وزن خالص</th>
                  <th className="py-2.5 px-3 font-semibold text-left">کارکرد / توقف</th>
                  <th className="py-2.5 px-3 font-semibold text-left">دستگاه / MO</th>
                  <th className="py-2.5 px-3 font-semibold text-center">جزئیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                {groupedByDay.map(g => {
                  const tot = g.goodQty + g.scrapQty;
                  const pct = tot > 0 ? (g.scrapQty / tot) * 100 : 0;
                  const isOpen = expandedGroupKey === g.key;
                  return (
                    <React.Fragment key={g.key}>
                      <tr
                        onClick={() => setExpandedGroupKey(isOpen ? null : g.key)}
                        className="hover:bg-[var(--fiori-bg-hover)] cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 px-3 font-mono tabular-nums font-bold text-[var(--fiori-text-primary)]">
                          {toPersianDigits(g.jalaliDate)}
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono tabular-nums">{toPersianDigits(g.recordsCount)}</td>
                        <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-[var(--fiori-positive)]">
                          {formatNumber(g.goodQty)}
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono tabular-nums text-[var(--fiori-negative)]">
                          {formatNumber(g.scrapQty)}
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                          {toPersianDigits(pct.toFixed(2))}٪
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                          {formatNumber(Math.round(g.netWeightKg * 10) / 10)} kg
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                          {formatNumber(g.runMin)} د / {formatNumber(g.downtimeMin)} د
                        </td>
                        <td className="py-2.5 px-3 text-left text-[var(--fiori-text-secondary)]">
                          {toPersianDigits(g.machines.size)} دستگاه · {toPersianDigits(g.mos.size)} MO
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          {isOpen ? <ChevronUp className="w-4 h-4 inline" /> : <ChevronDown className="w-4 h-4 inline" />}
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-[var(--fiori-bg-subtle)]">
                          <td colSpan={9} className="p-3">
                            <div className="space-y-1.5">
                              {g.items.map(item => (
                                <div
                                  key={item.id}
                                  className="flex flex-wrap items-center justify-between gap-2 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] px-3 py-2 text-[11px]"
                                >
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-mono text-[var(--fiori-text-muted)]">{toPersianDigits(item.timeStr)}</span>
                                    <span className="font-mono font-semibold text-[var(--fiori-brand)]">{item.moNumber}</span>
                                    <span className="font-medium text-[var(--fiori-text-primary)]">
                                      {resolvePartDisplayName(
                                        { partId: item.partId, partCode: item.partCode, partName: item.partName },
                                        partDisplayMode,
                                      )}{' '}
                                      ({item.partCode})
                                    </span>
                                    <span className="text-[var(--fiori-text-secondary)]">· {item.stepCode} · {item.machineCode !== '—' ? `${item.machineCode} (${item.machineName})` : 'بدون دستگاه'}</span>
                                    <span className="text-[var(--fiori-text-muted)]">· {item.operatorName} ({item.shiftName})</span>
                                  </div>
                                  <div className="flex items-center gap-3 font-mono tabular-nums">
                                    <span className="font-bold text-[var(--fiori-positive)]">سالم: {formatNumber(item.goodQty)}</span>
                                    <span className="text-[var(--fiori-negative)]">ضایعات: {formatNumber(item.scrapQty)}</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : viewMode === 'BY_MACHINE' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-default)]">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">دستگاه / پرس</th>
                  <th className="py-2.5 px-3 font-semibold">سالن</th>
                  <th className="py-2.5 px-3 font-semibold text-left">تعداد گزارش</th>
                  <th className="py-2.5 px-3 font-semibold text-left">روزهای فعال</th>
                  <th className="py-2.5 px-3 font-semibold text-left">تولید سالم</th>
                  <th className="py-2.5 px-3 font-semibold w-40">سهم تولید</th>
                  <th className="py-2.5 px-3 font-semibold text-left">ضایعات (%)</th>
                  <th className="py-2.5 px-3 font-semibold text-left">وزن خالص</th>
                  <th className="py-2.5 px-3 font-semibold text-left">کارکرد / توقف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                {groupedByMachine.map(g => {
                  const tot = g.goodQty + g.scrapQty;
                  const pct = tot > 0 ? (g.scrapQty / tot) * 100 : 0;
                  const shareWidth = Math.max(4, Math.round((g.goodQty / maxMachineGood) * 100));
                  return (
                    <tr
                      key={g.key}
                      onClick={() => {
                        if (g.machineCode !== '—') {
                          setMachineFilter(g.machineCode);
                          setViewMode('DETAILED');
                        }
                      }}
                      className="hover:bg-[var(--fiori-bg-hover)] cursor-pointer transition-colors"
                      title="برای مشاهده ریز کارکردهای این دستگاه کلیک کنید"
                    >
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-[var(--fiori-text-primary)]">{g.machineName}</div>
                        <div className="text-[11px] font-mono text-[var(--fiori-text-muted)]">{g.machineCode} · {toPersianDigits(g.parts.size)} قطعه</div>
                      </td>
                      <td className="py-2.5 px-3 text-[var(--fiori-text-secondary)]">{g.hall}</td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums">{toPersianDigits(g.recordsCount)}</td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums">{toPersianDigits(g.days.size)} روز</td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-[var(--fiori-positive)]">
                        {formatNumber(g.goodQty)}
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="h-2 bg-[var(--fiori-bg-subtle)] rounded-sm overflow-hidden">
                          <div className="h-full bg-[var(--fiori-brand)]" style={{ width: `${shareWidth}%` }} />
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                        <span className={g.scrapQty > 0 ? 'text-[var(--fiori-negative)] font-semibold' : 'text-[var(--fiori-text-muted)]'}>
                          {formatNumber(g.scrapQty)} ({toPersianDigits(pct.toFixed(1))}٪)
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                        {formatNumber(Math.round(g.netWeightKg * 10) / 10)} kg
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                        {formatNumber(g.runMin)} د / {formatNumber(g.downtimeMin)} د
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : viewMode === 'BY_DAY_MACHINE' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-default)]">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">تاریخ</th>
                  <th className="py-2.5 px-3 font-semibold">دستگاه / سالن</th>
                  <th className="py-2.5 px-3 font-semibold">قطعات تولیدی</th>
                  <th className="py-2.5 px-3 font-semibold">دستورات ساخت</th>
                  <th className="py-2.5 px-3 font-semibold text-left">تولید سالم</th>
                  <th className="py-2.5 px-3 font-semibold text-left">ضایعات</th>
                  <th className="py-2.5 px-3 font-semibold text-left">وزن خالص</th>
                  <th className="py-2.5 px-3 font-semibold text-left">کارکرد / توقف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                {groupedByDayMachine.map(g => (
                  <tr key={g.key} className="hover:bg-[var(--fiori-bg-hover)] transition-colors">
                    <td className="py-2.5 px-3 font-mono tabular-nums font-bold whitespace-nowrap">
                      {toPersianDigits(g.jalaliDate)}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-[var(--fiori-text-primary)]">{g.machineCode} — {g.machineName}</div>
                      <div className="text-[11px] text-[var(--fiori-text-muted)]">{g.hall}</div>
                    </td>
                    <td className="py-2.5 px-3 text-[var(--fiori-text-primary)] max-w-[260px]">
                      {[...g.partsList].join(' ، ')}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--fiori-brand)]">
                      {[...g.mosList].join(' ، ')}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-[var(--fiori-positive)]">
                      {formatNumber(g.goodQty)}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums text-[var(--fiori-negative)]">
                      {formatNumber(g.scrapQty)}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                      {formatNumber(Math.round(g.netWeightKg * 10) / 10)} kg
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                      {formatNumber(g.runMin)} د / {formatNumber(g.downtimeMin)} د
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : viewMode === 'BY_PART_MO' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-default)]">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">آخرین ثبت</th>
                  <th className="py-2.5 px-3 font-semibold">دستور ساخت (MO)</th>
                  <th className="py-2.5 px-3 font-semibold">قطعه</th>
                  <th className="py-2.5 px-3 font-semibold">مراحل ثبت‌شده</th>
                  <th className="py-2.5 px-3 font-semibold text-left">تعداد گزارش</th>
                  <th className="py-2.5 px-3 font-semibold text-left">تولید سالم</th>
                  <th className="py-2.5 px-3 font-semibold text-left">ضایعات</th>
                  <th className="py-2.5 px-3 font-semibold text-left">وزن خالص</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                {groupedByPartMo.map(g => (
                  <tr
                    key={g.key}
                    onClick={() => {
                      setMoFilter(g.moNumber);
                      setViewMode('DETAILED');
                    }}
                    className="hover:bg-[var(--fiori-bg-hover)] cursor-pointer transition-colors"
                  >
                    <td className="py-2.5 px-3 font-mono tabular-nums">{toPersianDigits(g.lastJalaliDate)}</td>
                    <td className="py-2.5 px-3 font-mono font-semibold text-[var(--fiori-brand)]">{g.moNumber}</td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-[var(--fiori-text-primary)]" title={g.partName}>
                        {resolvePartDisplayName(
                          { partCode: g.partCode, partName: g.partName },
                          partDisplayMode,
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-[var(--fiori-text-muted)]">{g.partCode}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--fiori-text-secondary)]">
                      {[...g.steps].join(' ، ')}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums">{toPersianDigits(g.recordsCount)}</td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-[var(--fiori-positive)]">
                      {formatNumber(g.goodQty)}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums text-[var(--fiori-negative)]">
                      {formatNumber(g.scrapQty)}
                    </td>
                    <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                      {formatNumber(Math.round(g.netWeightKg * 10) / 10)} kg
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-default)]">
                <tr>
                  <th className="py-2.5 px-3 font-semibold">اپراتور</th>
                  <th className="py-2.5 px-3 font-semibold">شیفت</th>
                  <th className="py-2.5 px-3 font-semibold text-left">تعداد گزارش</th>
                  <th className="py-2.5 px-3 font-semibold text-left">روزهای کاری</th>
                  <th className="py-2.5 px-3 font-semibold text-left">تولید سالم</th>
                  <th className="py-2.5 px-3 font-semibold text-left">ضایعات (%)</th>
                  <th className="py-2.5 px-3 font-semibold text-left">وزن خالص</th>
                  <th className="py-2.5 px-3 font-semibold text-left">کارکرد / توقف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                {groupedByOperatorShift.map(g => {
                  const tot = g.goodQty + g.scrapQty;
                  const pct = tot > 0 ? (g.scrapQty / tot) * 100 : 0;
                  return (
                    <tr key={g.key} className="hover:bg-[var(--fiori-bg-hover)] transition-colors">
                      <td className="py-2.5 px-3 font-semibold text-[var(--fiori-text-primary)]">{g.operatorName}</td>
                      <td className="py-2.5 px-3 text-[var(--fiori-text-secondary)]">{g.shiftName}</td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums">{toPersianDigits(g.recordsCount)}</td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums">{toPersianDigits(g.days.size)} روز</td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums font-bold text-[var(--fiori-positive)]">
                        {formatNumber(g.goodQty)}
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums text-[var(--fiori-negative)]">
                        {formatNumber(g.scrapQty)} ({toPersianDigits(pct.toFixed(1))}٪)
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                        {formatNumber(Math.round(g.netWeightKg * 10) / 10)} kg
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums">
                        {formatNumber(g.runMin)} د / {formatNumber(g.downtimeMin)} د
                      </td>
                    </tr>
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
