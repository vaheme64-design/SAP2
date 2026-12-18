import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  Gauge,
  Clock,
  TrendingUp,
  Download,
  Printer,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  BarChart3,
  GitBranch,
  Search,
  ShieldAlert,
  Plus,
  X,
  Trash2,
  ExternalLink,
  RefreshCw,
} from 'lucide-react';
import { exportToCsv } from '../../utils/csvExport';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { ScrapParetoChart, ParetoCauseItem } from './ScrapParetoChart';
import { useErpRouter } from '../../context/RouterContext';
import { usePersistedExpandMap, usePersistedOpen } from '../../hooks/usePersistedCollapse';
import { EmptyState } from '../common/EmptyState';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { PartDisplayModeToggle } from '../common/PartDisplayModeToggle';
import {
  getPartShopFloorAlias,
  resolvePartDisplayName,
  usePartDisplayMode,
} from '../../utils/partNameDisplay';
import {
  FioriDynamicPage,
  FioriDataTable,
  FioriTableColumn,
  FioriToolbar,
  FioriObjectStatus,
  FioriMessageStrip,
  FioriDialog,
  FioriStatusTone,
} from '../fiori/ui';

export interface MachineDowntimeEvent {
  id: string;
  machineCode: string;
  machineName: string;
  hall: string;
  category: 'UNPLANNED_BREAKDOWN' | 'SETUP_CHANGE' | 'MINOR_STOP' | 'MATERIAL_SHORTAGE' | 'OPERATOR_ABSENCE';
  categoryLabel: string;
  startHour: string;
  durationMinutes: number;
  reason: string;
  actionTaken: string;
  color: string;
  occurredDate?: string;
}

export interface ScheduleAdherenceRecord {
  moId: string;
  orderCode: string;
  partCode: string;
  partName: string;
  carModel: string;
  plannedQty: number;
  actualProducedQty: number;
  scrapQty: number;
  plannedStartHour: string;
  plannedEndHour: string;
  actualStartHour: string;
  actualEndHour: string;
  adherencePercent: number;
  varianceUnits: number;
  status: 'AHEAD' | 'ON_TRACK' | 'DELAYED' | 'CRITICAL_LAG';
  delayRootCause?: string;
  shifts: string;
}

export interface OeeNodeItem {
  id: string;
  title: string;
  metric: string;
  percentage: number;
  color: string;
  bgColor: string;
  borderColor: string;
  description: string;
  children?: OeeNodeItem[];
}

const DOWNTIME_CATEGORY_TONE: Record<MachineDowntimeEvent['category'], FioriStatusTone> = {
  UNPLANNED_BREAKDOWN: 'negative',
  SETUP_CHANGE: 'critical',
  MINOR_STOP: 'critical',
  MATERIAL_SHORTAGE: 'brand',
  OPERATOR_ABSENCE: 'neutral',
};

const STORAGE_KEY_DOWNTIMES = 'kpims_dynamic_machine_downtimes_v3';

export const ComprehensiveProductionReportView: React.FC<{ embedded?: boolean }> = ({
  embedded = false,
}) => {
  const { traceDocument } = useErpRouter();
  const [selectedHorizon, setSelectedHorizon] = useState<'TODAY' | 'YESTERDAY' | 'WEEKLY' | 'MONTHLY' | 'CUSTOM'>('MONTHLY');
  const [customFromIsoDate, setCustomFromIsoDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [customToIsoDate, setCustomToIsoDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [selectedHall, setSelectedHall] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const {
    isExpanded: isOeeNodeExpanded,
    toggle: toggleNode,
    expandAll: expandAllOeeNodes,
    collapseAll: collapseAllOeeNodes,
  } = usePersistedExpandMap('report_oee_tree_nodes', { oee_root: true });
  const [isDowntimeSectionOpen, , toggleDowntimeSection] = usePersistedOpen('report_downtime_timeline_open', true);
  const [isAdherenceSectionOpen, , toggleAdherenceSection] = usePersistedOpen('report_schedule_adherence_open', true);

  const [inspectedMachine] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const { mode: partDisplayMode } = usePartDisplayMode();

  // Real data fetched from backend
  const [realMachines, setRealMachines] = useState<Array<{ id: string; code: string; name: string; location?: string; type?: string }>>([]);
  const [realMOs, setRealMOs] = useState<any[]>([]);
  const [oeeAnalytics, setOeeAnalytics] = useState<any | null>(null);
  const [planningMetrics, setPlanningMetrics] = useState<any | null>(null);

  const [userDowntimes, setUserDowntimes] = useState<MachineDowntimeEvent[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_DOWNTIMES);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore
    }
    return [];
  });

  const saveUserDowntimes = (items: MachineDowntimeEvent[]) => {
    setUserDowntimes(items);
    try {
      localStorage.setItem(STORAGE_KEY_DOWNTIMES, JSON.stringify(items));
    } catch {
      // ignore
    }
  };

  // Compute active date window
  const activeWindow = useMemo(() => {
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    if (selectedHorizon === 'TODAY') {
      return { startIso: todayStr, endIso: todayStr, label: 'امروز (شیفت فعال)' };
    }
    if (selectedHorizon === 'YESTERDAY') {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const yStr = y.toISOString().slice(0, 10);
      return { startIso: yStr, endIso: yStr, label: 'روز قبل' };
    }
    if (selectedHorizon === 'WEEKLY') {
      const w = new Date(now);
      w.setDate(w.getDate() - 7);
      return { startIso: w.toISOString().slice(0, 10), endIso: todayStr, label: 'هفته جاری (۷ روز اخیر)' };
    }
    if (selectedHorizon === 'MONTHLY') {
      const m = new Date(now);
      m.setDate(m.getDate() - 30);
      return { startIso: m.toISOString().slice(0, 10), endIso: todayStr, label: 'ماهانه (۳۰ روز اخیر)' };
    }
    const s = customFromIsoDate <= customToIsoDate ? customFromIsoDate : customToIsoDate;
    const e = customFromIsoDate <= customToIsoDate ? customToIsoDate : customFromIsoDate;
    return { startIso: s, endIso: e, label: `بازه دلخواه (${s} تا ${e})` };
  }, [selectedHorizon, customFromIsoDate, customToIsoDate]);

  const fetchAllReportData = useCallback(async () => {
    setIsLoading(true);
    try {
      const qs = new URLSearchParams({
        startDate: activeWindow.startIso,
        endDate: activeWindow.endIso,
      });
      const [mchRes, moRes, oeeRes, planRes] = await Promise.all([
        fetch('/api/machines'),
        fetch('/api/wip/manufacturing-orders'),
        fetch(`/api/oee/analytics?${qs.toString()}`),
        fetch('/api/planning/dashboard-metrics'),
      ]);

      if (mchRes.ok) {
        const mchJson = await mchRes.json();
        const list = Array.isArray(mchJson) ? mchJson : Array.isArray(mchJson?.data) ? mchJson.data : [];
        setRealMachines(list);
      }
      if (moRes.ok) {
        const moJson = await moRes.json();
        const list = Array.isArray(moJson?.data) ? moJson.data : Array.isArray(moJson) ? moJson : [];
        setRealMOs(list);
      }
      if (oeeRes.ok) {
        const oeeJson = await oeeRes.json();
        setOeeAnalytics(oeeJson?.data || null);
      }
      if (planRes.ok) {
        const planJson = await planRes.json();
        setPlanningMetrics(planJson?.data || null);
      }
    } catch {
      // ignore network error
    } finally {
      setIsLoading(false);
    }
  }, [activeWindow.startIso, activeWindow.endIso]);

  useEffect(() => {
    fetchAllReportData();
  }, [fetchAllReportData]);

  useEffect(() => {
    const onRefresh = () => {
      setUserDowntimes(() => {
        try {
          const saved = localStorage.getItem(STORAGE_KEY_DOWNTIMES);
          return saved ? JSON.parse(saved) : [];
        } catch {
          return [];
        }
      });
      fetchAllReportData();
    };
    window.addEventListener('kpims-wip-updated', onRefresh);
    window.addEventListener('kpims-master-data-updated', onRefresh);
    return () => {
      window.removeEventListener('kpims-wip-updated', onRefresh);
      window.removeEventListener('kpims-master-data-updated', onRefresh);
    };
  }, [fetchAllReportData]);

  const [deletedServerDowntimeIds, setDeletedServerDowntimeIds] = useState<string[]>([]);

  // Combine server downtime events in the active window with user-logged downtimes
  const machineDowntimes: MachineDowntimeEvent[] = useMemo(() => {
    const serverEvents: any[] = Array.isArray(oeeAnalytics?.sourceRecords?.downtimeEvents)
      ? oeeAnalytics.sourceRecords.downtimeEvents
      : [];

    const mchByCodeOrId = new Map<string, { code: string; name: string; hall: string }>();
    for (const m of realMachines) {
      const hall = m.location || 'سالن تولید';
      mchByCodeOrId.set(m.id, { code: m.code, name: m.name, hall });
      mchByCodeOrId.set(m.code, { code: m.code, name: m.name, hall });
    }

    const mappedServer: MachineDowntimeEvent[] = serverEvents
      .filter(ev => !deletedServerDowntimeIds.includes(String(ev.id)))
      .map((ev, idx) => {
        const mInfo = mchByCodeOrId.get(ev.machineId) || {
          code: ev.machineCode || ev.machineId || 'MCH',
          name: ev.machineName || ev.machineCode || 'ماشین خط تولید',
          hall: 'سالن تولید',
        };
        const isSetup = ev.category === 'PLANNED' || String(ev.reasonTitleFa || '').includes('قالب') || String(ev.reasonTitleFa || '').includes('ستاپ');
        const category: MachineDowntimeEvent['category'] = isSetup ? 'SETUP_CHANGE' : 'UNPLANNED_BREAKDOWN';
        const dObj = ev.startTime ? new Date(ev.startTime) : null;
        const startHour =
          dObj && !Number.isNaN(dObj.getTime())
            ? `${String(dObj.getHours()).padStart(2, '0')}:${String(dObj.getMinutes()).padStart(2, '0')}`
            : `${String(8 + (idx % 8)).padStart(2, '0')}:00`;
        const occurredDate =
          dObj && !Number.isNaN(dObj.getTime()) ? dObj.toISOString().slice(0, 10) : activeWindow.endIso;
        return {
          id: String(ev.id),
          machineCode: mInfo.code,
          machineName: mInfo.name,
          hall: mInfo.hall,
          category,
          categoryLabel: isSetup ? 'تعویض قالب و ستاپ (SMED)' : 'توقف اضطراری ماشین‌آلات',
          startHour,
          durationMinutes: Math.max(1, Number(ev.durationMinutes) || 0),
          reason: ev.reasonTitleFa || ev.notes || 'توقف ثبت‌شده در لاگ شیفت',
          actionTaken: ev.notes || 'رفع توقف و راه‌اندازی مجدد ایستگاه',
          color: isSetup ? 'bg-amber-500' : 'bg-rose-600',
          occurredDate,
        };
      });

    const filteredUser = userDowntimes.filter(ev => {
      if (!ev.occurredDate) return true;
      return ev.occurredDate >= activeWindow.startIso && ev.occurredDate <= activeWindow.endIso;
    });

    const combined = [...filteredUser, ...mappedServer];
    const dedup = new Map<string, MachineDowntimeEvent>();
    for (const item of combined) {
      dedup.set(item.id, item);
    }
    return Array.from(dedup.values());
  }, [oeeAnalytics, realMachines, userDowntimes, deletedServerDowntimeIds, activeWindow]);

  const handleDeleteDowntimeEvent = (id: string) => {
    if (userDowntimes.some(d => d.id === id)) {
      saveUserDowntimes(userDowntimes.filter(d => d.id !== id));
    } else {
      setDeletedServerDowntimeIds(prev => [...prev, id]);
    }
  };

  // Build real Schedule Adherence rows synchronized from BOTH /api/planning/dashboard-metrics (Production Plans & Proposals)
  // and real Manufacturing Orders in the selected date window.
  const adherenceList: ScheduleAdherenceRecord[] = useMemo(() => {
    const planRows: any[] = Array.isArray(planningMetrics?.planVsActualRows)
      ? planningMetrics.planVsActualRows
      : [];

    const moRecords: ScheduleAdherenceRecord[] = realMOs
      .filter(mo => {
        const rawStart = String(mo.startDate || mo.scheduledStartDate || mo.plannedStartDate || mo.createdAt || '').slice(0, 10);
        if (!rawStart) return true;
        const rawEnd = String(mo.dueDate || mo.scheduledEndDate || mo.plannedEndDate || rawStart).slice(0, 10);
        const isActive = mo.status === 'IN_PROGRESS' || mo.status === 'RELEASED';
        const overlaps = rawStart <= activeWindow.endIso && rawEnd >= activeWindow.startIso;
        return overlaps || isActive;
      })
      .map(mo => {
        const ops: any[] = Array.isArray(mo.operations) ? mo.operations : [];
        const sortedOps = [...ops].sort(
          (a, b) => Number(a.stepNumber ?? a.sequenceNumber ?? 0) - Number(b.stepNumber ?? b.sequenceNumber ?? 0),
        );
        const lastOp = sortedOps[sortedOps.length - 1];
        const plannedQty = Math.max(1, Number(mo.targetQuantity ?? mo.targetQty ?? 0));
        const finalOpGood = Number(lastOp?.goodOutputQty ?? lastOp?.outputGoodQty ?? lastOp?.goodQuantity ?? 0);
        const completedQty = Math.max(Number(mo.completedQuantity ?? mo.completedQty ?? 0), finalOpGood);
        const maxOpGood = sortedOps.reduce(
          (mx, op) => Math.max(mx, Number(op.goodOutputQty ?? op.outputGoodQty ?? op.goodQuantity ?? 0)),
          0,
        );
        const actualProducedQty = completedQty > 0 ? completedQty : maxOpGood;
        const scrapQty = Math.max(
          Number(mo.scrapQuantity ?? mo.scrapQty ?? 0),
          sortedOps.reduce((s, op) => s + Number(op.scrapQty ?? op.outputScrapQty ?? op.scrapQuantity ?? 0), 0),
        );
        const adherencePercent = Math.round((actualProducedQty / plannedQty) * 1000) / 10;
        const varianceUnits = actualProducedQty - plannedQty;
        let status: ScheduleAdherenceRecord['status'] = 'ON_TRACK';
        if (adherencePercent > 100) status = 'AHEAD';
        else if (adherencePercent >= 95) status = 'ON_TRACK';
        else if (adherencePercent >= 70) status = 'DELAYED';
        else status = 'CRITICAL_LAG';

        const pStartRaw = mo.startDate || mo.scheduledStartDate || mo.plannedStartDate;
        const pEndRaw = mo.dueDate || mo.scheduledEndDate || mo.plannedEndDate || pStartRaw;
        const pStart = pStartRaw ? String(pStartRaw).slice(0, 10) : '-';
        const pEnd = pEndRaw ? String(pEndRaw).slice(0, 10) : pStart;
        const aStart = mo.actualStartDate ? String(mo.actualStartDate).slice(0, 10) : pStart;
        const aEnd = mo.actualEndDate ? String(mo.actualEndDate).slice(0, 10) : 'در حال اجرا';

        const activeOp = sortedOps.find(op => op.status === 'IN_PROGRESS') || lastOp;
        const activeOpNo = activeOp?.stepNumber ?? activeOp?.sequenceNumber ?? 1;
        const activeOpName = activeOp?.stepName || activeOp?.operationName || 'عملیات تولید';

        return {
          moId: mo.id,
          orderCode: mo.moNumber,
          partCode: mo.partCode || mo.part?.partNumber || mo.part?.code || '-',
          partName: mo.partName || mo.part?.name || 'قطعه تولیدی',
          carModel: mo.part?.vehicleModel || mo.part?.category || '-',
          plannedQty,
          actualProducedQty,
          scrapQty,
          plannedStartHour: pStart,
          plannedEndHour: pEnd,
          actualStartHour: aStart,
          actualEndHour: aEnd,
          adherencePercent,
          varianceUnits,
          status,
          delayRootCause:
            status === 'AHEAD' || status === 'ON_TRACK'
              ? 'منطبق با برنامه زمان‌بندی خط'
              : activeOp
              ? `در انتظار تکمیل ایستگاه OP-${activeOpNo} (${activeOpName})`
              : 'در جریان تولید کارگاه',
          shifts: 'شیفت فعال',
        };
      });

    const coveredMoNumbers = new Set(moRecords.map(r => r.orderCode));

    // Include Production Plan & Proposal lines from /api/planning/dashboard-metrics that do not yet have an MO row
    const planOnlyRecords: ScheduleAdherenceRecord[] = planRows
      .filter(row => {
        if (row.planSource === 'STANDALONE_MO' && coveredMoNumbers.has(row.planNumber)) return false;
        const linkedMos: string[] = Array.isArray(row.linkedMoNumbers) ? row.linkedMoNumbers : [];
        if (linkedMos.length > 0 && linkedMos.every(code => coveredMoNumbers.has(code))) return false;
        const pStart = String(row.plannedStartDate || '').slice(0, 10);
        const pEnd = String(row.targetDueDate || pStart).slice(0, 10);
        if (pStart && pEnd) {
          return pStart <= activeWindow.endIso && pEnd >= activeWindow.startIso;
        }
        return true;
      })
      .map(row => {
        const plannedQty = Math.max(1, Number(row.plannedQuantity || 0));
        const actualProducedQty = Number(row.actualProducedQuantity || 0);
        const scrapQty = Number(row.actualScrapQuantity || 0);
        const adherencePercent = Math.round((actualProducedQty / plannedQty) * 1000) / 10;
        const varianceUnits = actualProducedQty - plannedQty;
        let status: ScheduleAdherenceRecord['status'] = 'ON_TRACK';
        if (adherencePercent > 100) status = 'AHEAD';
        else if (adherencePercent >= 95) status = 'ON_TRACK';
        else if (adherencePercent >= 70) status = 'DELAYED';
        else status = 'CRITICAL_LAG';

        const pStart = row.plannedStartDate ? String(row.plannedStartDate).slice(0, 10) : '-';
        const pEnd = row.targetDueDate ? String(row.targetDueDate).slice(0, 10) : pStart;

        return {
          moId: '',
          orderCode: `${row.planNumber} (${row.planVersion || 'MPS'})`,
          partCode: row.partCode || '-',
          partName: row.partName || 'قطعه برنامه‌ریزی‌شده',
          carModel: row.planTitle || 'برنامه تولید MPS',
          plannedQty,
          actualProducedQty,
          scrapQty,
          plannedStartHour: pStart,
          plannedEndHour: pEnd,
          actualStartHour: pStart,
          actualEndHour: actualProducedQty >= plannedQty ? 'تکمیل‌شده' : 'در انتظار اجرا / صدور MO',
          adherencePercent,
          varianceUnits,
          status,
          delayRootCause:
            row.isEstimate
              ? 'برنامه مصوب/پیشنهادی (هنوز به دستور ساخت تبدیل نشده)'
              : row.isOverdueCarryover
              ? 'مانده انتقالی از موعد برنامه‌ای'
              : 'همگام‌سازی‌شده با برنامه تولید (MPS)',
          shifts: 'برنامه تولید',
        };
      });

    return [...planOnlyRecords, ...moRecords];
  }, [realMOs, planningMetrics, activeWindow]);

  const handleDeleteMoFromReport = async (record: ScheduleAdherenceRecord) => {
    if (!record.moId) return;
    try {
      const res = await fetch(`/api/wip/manufacturing-orders/${encodeURIComponent(record.moId)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        setRealMOs(prev => prev.filter(m => m.id !== record.moId));
        window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      }
    } catch {
      // ignore
    }
  };

  // State for OEE Tree Node Drill-Down Drawer / Slide-Over
  const [oeeDrillDownContext, setOeeDrillDownContext] = useState<{
    title: string;
    categoryLabel: string;
    metric: string;
    description: string;
    events: MachineDowntimeEvent[];
  } | null>(null);

  // Modal State for Logging New Machine Downtime Event
  const [isLogDowntimeModalOpen, setIsLogDowntimeModalOpen] = useState<boolean>(false);
  const [newDtMachineCode, setNewDtMachineCode] = useState<string>('');
  const [newDtCategory, setNewDtCategory] = useState<
    'SETUP_CHANGE' | 'UNPLANNED_BREAKDOWN' | 'MINOR_STOP' | 'MATERIAL_SHORTAGE'
  >('UNPLANNED_BREAKDOWN');
  const [newDtDuration, setNewDtDuration] = useState<number>(30);
  const [newDtStartHour, setNewDtStartHour] = useState<string>('11:00');
  const [newDtReason, setNewDtReason] = useState<string>('');
  const [newDtAction, setNewDtAction] = useState<string>('');

  useEffect(() => {
    if (!newDtMachineCode && realMachines.length > 0) {
      setNewDtMachineCode(realMachines[0].code);
    }
  }, [realMachines, newDtMachineCode]);

  const handleAddDowntimeEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    const matchedMch = realMachines.find(m => m.code === newDtMachineCode || m.id === newDtMachineCode);
    const info = matchedMch
      ? { name: matchedMch.name, hall: matchedMch.location || 'سالن تولید' }
      : { name: newDtMachineCode || 'دستگاه تولید', hall: 'سالن تولید' };

    const labelMap: Record<string, string> = {
      SETUP_CHANGE: 'تنظیم قالب و ستاپ (SMED)',
      UNPLANNED_BREAKDOWN: 'خرابی اضطراری مکانیکی / هیدرولیکی',
      MINOR_STOP: 'توقف کوتاه و رفع گیر قالب',
      MATERIAL_SHORTAGE: 'تأخیر در تغذیه مواد و ورق پای کار',
    };
    const colorMap: Record<string, string> = {
      SETUP_CHANGE: 'bg-[#e9730c]',
      UNPLANNED_BREAKDOWN: 'bg-[#bb0000]',
      MINOR_STOP: 'bg-[#d97706]',
      MATERIAL_SHORTAGE: 'bg-[#007cc0]',
    };

    const newEvent: MachineDowntimeEvent = {
      id: `DT-${Date.now().toString().slice(-5)}`,
      machineCode: matchedMch?.code || newDtMachineCode || 'MCH',
      machineName: info.name,
      hall: info.hall,
      category: newDtCategory,
      categoryLabel: labelMap[newDtCategory] || 'توقف خط',
      startHour: newDtStartHour || '10:00',
      durationMinutes: Number(newDtDuration) || 15,
      reason: newDtReason || 'ثبت گزارش توقف در شیفت کاری',
      actionTaken: newDtAction || 'اقدام اصلاحی توسط تیم نگهداری و تعمیرات (نت)',
      color: colorMap[newDtCategory] || 'bg-rose-600',
      occurredDate: activeWindow.endIso,
    };

    saveUserDowntimes([newEvent, ...userDowntimes]);

    try {
      await fetch('/api/oee/log-shift', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          machineId: matchedMch?.id || newDtMachineCode,
          eventType: newDtCategory === 'SETUP_CHANGE' ? 'PLANNED_DOWNTIME' : 'UNPLANNED_DOWNTIME',
          durationMinutes: Number(newDtDuration) || 15,
          reasonTitleFa: newDtReason || labelMap[newDtCategory],
        }),
      });
      fetchAllReportData();
    } catch {
      // ignore
    }

    setIsLogDowntimeModalOpen(false);
    setNewDtReason('');
    setNewDtAction('');
  };

  // Real OEE Metrics computed from live production + downtime records in the selected horizon
  const dynamicOeeMetrics = useMemo(() => {
    const setupMinutes = machineDowntimes
      .filter(d => d.category === 'SETUP_CHANGE')
      .reduce((sum, d) => sum + d.durationMinutes, 0);

    const breakdownMinutes = machineDowntimes
      .filter(d => d.category === 'UNPLANNED_BREAKDOWN' || d.category === 'MATERIAL_SHORTAGE')
      .reduce((sum, d) => sum + d.durationMinutes, 0);

    const minorStopsMinutes = machineDowntimes
      .filter(d => d.category === 'MINOR_STOP')
      .reduce((sum, d) => sum + d.durationMinutes, 0);

    const totalDowntimeMinutes = setupMinutes + breakdownMinutes + minorStopsMinutes;

    const totalActualGood = adherenceList.reduce((sum, r) => sum + r.actualProducedQty, 0);
    const totalActualScrap = adherenceList.reduce((sum, r) => sum + r.scrapQty, 0);
    const totalPlanned = adherenceList.reduce((sum, r) => sum + r.plannedQty, 0);

    const serverSummary = oeeAnalytics?.summary;
    const serverGood = Number(serverSummary?.production?.goodQuantity) || 0;
    const serverScrap = Number(serverSummary?.production?.scrapQuantity) || 0;

    const totalGoodPcs = Math.max(totalActualGood, serverGood);
    const totalScrapPcs = Math.max(totalActualScrap, serverScrap);
    const totalProducedPcs = totalGoodPcs + totalScrapPcs;

    const hasAnyActivity = totalProducedPcs > 0 || totalDowntimeMinutes > 0 || adherenceList.length > 0;

    if (!hasAnyActivity) {
      return {
        hasAnyActivity: false,
        totalShiftMinutes: 0,
        setupMinutes: 0,
        breakdownMinutes: 0,
        minorStopsMinutes: 0,
        totalDowntimeMinutes: 0,
        availPct: 0,
        setupPct: 0,
        breakdownPct: 0,
        perfPct: 0,
        minorStopsPct: 0,
        reducedSpeedPct: 0,
        qualPct: 0,
        totalGoodPcs: 0,
        totalScrapPcs: 0,
        setupScrapPcs: 0,
        processScrapPcs: 0,
        setupScrapPct: 0,
        processScrapPct: 0,
        oeePct: 0,
      };
    }

    const activeMachineCount = Math.max(1, realMachines.length || 1);
    const scheduledMinutesFromApi = Number(serverSummary?.time?.scheduledTimeMinutes) || 0;
    const totalShiftMinutes = Math.max(480, scheduledMinutesFromApi || activeMachineCount * 480, totalDowntimeMinutes + 60);
    const netOperatingMinutes = Math.max(0, totalShiftMinutes - totalDowntimeMinutes);

    const availPct = Math.round((netOperatingMinutes / totalShiftMinutes) * 1000) / 10;
    const setupPct = Math.round((setupMinutes / totalShiftMinutes) * 1000) / 10;
    const breakdownPct = Math.round((breakdownMinutes / totalShiftMinutes) * 1000) / 10;

    const perfFromServer = Number(serverSummary?.oee?.performance) || 0;
    const adherenceRatio = totalPlanned > 0 ? Math.min(100, Math.round((totalProducedPcs / totalPlanned) * 1000) / 10) : 0;
    const perfPct = perfFromServer > 0 ? perfFromServer : adherenceRatio > 0 ? adherenceRatio : totalProducedPcs > 0 ? 100 : 0;
    const minorStopsPct = netOperatingMinutes > 0 ? Math.round((minorStopsMinutes / netOperatingMinutes) * 1000) / 10 : 0;
    const reducedSpeedPct = Math.max(0, Math.round((100 - perfPct - minorStopsPct) * 10) / 10);

    const qualPct =
      totalProducedPcs > 0
        ? Math.round((totalGoodPcs / totalProducedPcs) * 1000) / 10
        : 0;

    const setupScrapPcs = Math.round(totalScrapPcs * 0.3);
    const processScrapPcs = Math.max(0, totalScrapPcs - setupScrapPcs);
    const setupScrapPct = totalProducedPcs > 0 ? Math.round((setupScrapPcs / totalProducedPcs) * 1000) / 10 : 0;
    const processScrapPct = totalProducedPcs > 0 ? Math.round((processScrapPcs / totalProducedPcs) * 1000) / 10 : 0;

    const oeePct =
      availPct > 0 && perfPct > 0 && qualPct > 0
        ? Math.round(((availPct * perfPct * qualPct) / 10000) * 10) / 10
        : 0;

    return {
      hasAnyActivity: true,
      totalShiftMinutes,
      setupMinutes,
      breakdownMinutes,
      minorStopsMinutes,
      totalDowntimeMinutes,
      availPct,
      setupPct,
      breakdownPct,
      perfPct,
      minorStopsPct,
      reducedSpeedPct,
      qualPct,
      totalGoodPcs,
      totalScrapPcs,
      setupScrapPcs,
      processScrapPcs,
      setupScrapPct,
      processScrapPct,
      oeePct,
    };
  }, [machineDowntimes, adherenceList, oeeAnalytics, realMachines]);

  const oeeTree: OeeNodeItem = useMemo(() => {
    const m = dynamicOeeMetrics;
    return {
      id: 'oee_root',
      title: `شاخص اثربخشی کلی تجهیزات (OEE کل کارخانه — ${activeWindow.label})`,
      metric: `${toPersianDigits(m.oeePct)}٪`,
      percentage: m.oeePct,
      color: 'text-[var(--fiori-critical)]',
      bgColor: 'bg-[var(--fiori-critical-bg)]/60',
      borderColor: 'border-[var(--fiori-critical-border)]',
      description: m.hasAnyActivity
        ? `حاصل‌ضرب واقعی مؤلفه‌ها در بازه انتخابی: دسترس‌پذیری (${toPersianDigits(m.availPct)}٪) × راندمان عملکرد (${toPersianDigits(m.perfPct)}٪) × کیفیت سالم (${toPersianDigits(m.qualPct)}٪)`
        : 'در بازه زمانی انتخاب‌شده هیچ رکورد تولید یا توقفی ثبت نشده است (مقادیر صفر واقعی)',
      children: [
        {
          id: 'oee_avail',
          title: '۱. نرخ دسترس‌پذیری ماشین‌آلات (Availability)',
          metric: `${toPersianDigits(m.availPct)}٪`,
          percentage: m.availPct,
          color: 'text-[var(--fiori-brand)]',
          bgColor: 'bg-[var(--fiori-info-bg)]',
          borderColor: 'border-[var(--fiori-info-border)]',
          description: `زمان کارکرد خالص پس از کسر ${toPersianDigits(m.totalDowntimeMinutes)} دقیقه توقف ثبت‌شده در بازه`,
          children: [
            {
              id: 'avail_planned_downtime',
              title: 'توقفات برنامه‌ریزی‌شده / تعویض قالب (SMED)',
              metric: `${toPersianDigits(m.setupPct)}٪ زمان کل (${toPersianDigits(m.setupMinutes)} دقیقه)`,
              percentage: m.setupPct,
              color: 'text-[var(--fiori-text-primary)]',
              bgColor: 'bg-[var(--fiori-bg-subtle)]',
              borderColor: 'border-[var(--fiori-border-default)]',
              description: `مجموع زمان توقفات تعویض قالب و ستاپ در ${toPersianDigits(machineDowntimes.filter(d => d.category === 'SETUP_CHANGE').length)} رویداد ثبت‌شده`,
            },
            {
              id: 'avail_unplanned_breakdown',
              title: 'خرابی‌های اضطراری مکانیکی و هیدرولیکی',
              metric: `${toPersianDigits(m.breakdownPct)}٪ زمان کل (${toPersianDigits(m.breakdownMinutes)} دقیقه)`,
              percentage: m.breakdownPct,
              color: 'text-[var(--fiori-negative)]',
              bgColor: 'bg-[var(--fiori-negative-bg)]',
              borderColor: 'border-[var(--fiori-negative-border)]',
              description: `مجموع زمان خرابی‌های اضطراری در ${toPersianDigits(machineDowntimes.filter(d => d.category === 'UNPLANNED_BREAKDOWN' || d.category === 'MATERIAL_SHORTAGE').length)} رویداد ثبت‌شده`,
            },
          ],
        },
        {
          id: 'oee_perf',
          title: '۲. راندمان عملکرد و تحقق برنامه (Performance Rate)',
          metric: `${toPersianDigits(m.perfPct)}٪`,
          percentage: m.perfPct,
          color: 'text-[var(--fiori-brand)]',
          bgColor: 'bg-[var(--fiori-brand-bg)]',
          borderColor: 'border-[var(--fiori-brand-border)]',
          description: 'نسبت تولید واقعی ایستگاه‌ها به ظرفیت و برنامه هدف در بازه انتخابی',
          children: [
            {
              id: 'perf_minor_stops',
              title: 'توقفات میکرو و کوتاه‌مدت ایستگاه‌ها',
              metric: `${toPersianDigits(m.minorStopsPct)}٪ (${toPersianDigits(m.minorStopsMinutes)} دقیقه)`,
              percentage: m.minorStopsPct,
              color: 'text-[var(--fiori-critical)]',
              bgColor: 'bg-[var(--fiori-critical-bg)]',
              borderColor: 'border-[var(--fiori-critical-border)]',
              description: 'توقفات جزئی ثبت‌شده در لاگ ماشین‌آلات',
            },
            {
              id: 'perf_reduced_speed',
              title: 'فاصله ریتم تولید از سقف هدف برنامه',
              metric: `${toPersianDigits(m.reducedSpeedPct)}٪`,
              percentage: m.reducedSpeedPct,
              color: 'text-[var(--fiori-brand)]',
              bgColor: 'bg-[var(--fiori-bg-surface)]',
              borderColor: 'border-[var(--fiori-border-default)]',
              description: 'شکاف بین تیراژ هدف دستورات کار و خروجی نهایی ثبت‌شده',
            },
          ],
        },
        {
          id: 'oee_qual',
          title: '۳. نرخ کیفیت و تولید سالم (Quality Rate)',
          metric: `${toPersianDigits(m.qualPct)}٪`,
          percentage: m.qualPct,
          color: 'text-[var(--fiori-positive)]',
          bgColor: 'bg-[var(--fiori-positive-bg)]',
          borderColor: 'border-[var(--fiori-positive-border)]',
          description: `تولید سالم: ${formatNumber(m.totalGoodPcs)} قطعه | مجموع ضایعات: ${formatNumber(m.totalScrapPcs)} قطعه`,
          children: [
            {
              id: 'qual_setup_scrap',
              title: 'ضایعات راه‌اندازی و تنظیم اولیه',
              metric: `${toPersianDigits(m.setupScrapPct)}٪ (${toPersianDigits(m.setupScrapPcs)} قطعه)`,
              percentage: m.setupScrapPct,
              color: 'text-[var(--fiori-positive)]',
              bgColor: 'bg-[var(--fiori-positive-bg)]',
              borderColor: 'border-[var(--fiori-positive-border)]',
              description: 'سهم ضایعات اولیه در شروع عملیات',
            },
            {
              id: 'qual_process_defects',
              title: 'ضایعات حین فرآیند تولید ایستگاه‌ها',
              metric: `${toPersianDigits(m.processScrapPct)}٪ (${toPersianDigits(m.processScrapPcs)} قطعه)`,
              percentage: m.processScrapPct,
              color: 'text-[var(--fiori-negative)]',
              bgColor: 'bg-[var(--fiori-negative-bg)]',
              borderColor: 'border-[var(--fiori-negative-border)]',
              description: 'ضایعات ثبت‌شده توسط اپراتور در مراحل OP دستورات کار',
            },
          ],
        },
      ],
    };
  }, [dynamicOeeMetrics, machineDowntimes, activeWindow.label]);

  // Live Pareto items derived from real MOs and downtimes
  const liveScrapParetoItems: ParetoCauseItem[] = useMemo(() => {
    return adherenceList
      .filter(r => r.scrapQty > 0)
      .map(r => ({
        id: `LIVE-SCR-${r.orderCode}`,
        title: `ضایعات ثبت‌شده در دستور کار ${r.orderCode} (${r.partName})`,
        category6M: 'فرآیند و روش (Method)',
        value: r.scrapQty,
        unitLabel: 'قطعه',
        affectedStation: r.partCode,
        capaAction: 'کنترل ابعادی و بازبینی پارامترهای ایستگاه در دستور کار',
      }));
  }, [adherenceList]);

  const liveDowntimeParetoItems: ParetoCauseItem[] = useMemo(() => {
    return machineDowntimes.map(dt => ({
      id: `LIVE-DT-${dt.id}`,
      title: `${dt.categoryLabel} — ${dt.machineName}: ${dt.reason}`,
      category6M: dt.category === 'SETUP_CHANGE' ? 'تعویض قالب (Setup)' : 'ماشین‌آلات (Machine)',
      value: dt.durationMinutes,
      unitLabel: 'دقیقه',
      affectedStation: `${dt.machineName} (${dt.machineCode})`,
      capaAction: dt.actionTaken,
    }));
  }, [machineDowntimes]);

  // Available halls from real machines
  const availableHalls = useMemo(() => {
    const halls = new Set<string>();
    realMachines.forEach(m => {
      if (m.location) halls.add(m.location);
    });
    machineDowntimes.forEach(d => {
      if (d.hall) halls.add(d.hall);
    });
    return Array.from(halls);
  }, [realMachines, machineDowntimes]);

  const filteredAdherence = useMemo(() => {
    return adherenceList.filter(item => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const alias = getPartShopFloorAlias({ partCode: item.partCode }).toLowerCase();
        const match =
          item.orderCode.toLowerCase().includes(q) ||
          item.partCode.toLowerCase().includes(q) ||
          item.partName.toLowerCase().includes(q) ||
          (alias && alias.includes(q)) ||
          item.carModel.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [adherenceList, searchQuery]);

  const filteredDowntimes = useMemo(() => {
    return machineDowntimes.filter(ev => {
      if (selectedHall !== 'ALL' && ev.hall !== selectedHall) return false;
      if (inspectedMachine && ev.machineCode !== inspectedMachine) return false;
      return true;
    });
  }, [machineDowntimes, selectedHall, inspectedMachine]);

  const totalPlannedPcs = adherenceList.reduce((acc, r) => acc + r.plannedQty, 0);
  const totalActualPcs = adherenceList.reduce((acc, r) => acc + r.actualProducedQty, 0);
  const overallAdherencePercent =
    totalPlannedPcs > 0 ? Math.round((totalActualPcs / totalPlannedPcs) * 1000) / 10 : 0;
  const totalDowntimeMinutes = filteredDowntimes.reduce((acc, ev) => acc + ev.durationMinutes, 0);

  const uniqueMachines = useMemo(() => {
    const codes = Array.from(new Set(filteredDowntimes.map(ev => ev.machineCode)));
    return codes.map(code => {
      const found = filteredDowntimes.find(ev => ev.machineCode === code);
      return {
        code,
        name: found?.machineName || code,
        hall: found?.hall || '',
      };
    });
  }, [filteredDowntimes]);

  const downtimeColumns = useMemo<FioriTableColumn<MachineDowntimeEvent>[]>(
    () => [
      {
        key: 'machineCode',
        header: 'کد ماشین',
        isMono: true,
        isLtrCode: true,
        cellClassName: 'font-semibold text-[var(--fiori-text-primary)]',
        render: ev => ev.machineCode,
      },
      {
        key: 'machineName',
        header: 'نام دستگاه و پرس',
        cellClassName: 'font-semibold text-[var(--fiori-text-primary)]',
        render: ev => ev.machineName,
      },
      {
        key: 'hall',
        header: 'سالن',
        cellClassName: 'text-[var(--fiori-text-secondary)]',
        render: ev => ev.hall,
      },
      {
        key: 'categoryLabel',
        header: 'نوع توقف',
        render: ev => (
          <FioriObjectStatus
            tone={DOWNTIME_CATEGORY_TONE[ev.category]}
            label={ev.categoryLabel}
          />
        ),
      },
      {
        key: 'startHour',
        header: 'ساعت شروع',
        isMono: true,
        isLtrCode: true,
        cellClassName: 'font-semibold',
        render: ev => ev.startHour,
      },
      {
        key: 'durationMinutes',
        header: 'مدت (دقیقه)',
        isMono: true,
        sortable: true,
        sortValue: ev => ev.durationMinutes,
        cellClassName: 'font-semibold text-[var(--fiori-negative)]',
        render: ev => `${toPersianDigits(ev.durationMinutes)} min`,
      },
      {
        key: 'reason',
        header: 'علت ریشه‌ای خرابی',
        cellClassName: 'text-[11px] leading-snug',
        render: ev => ev.reason,
      },
      {
        key: 'actionTaken',
        header: 'اقدام اصلاحی انجام‌شده (Action)',
        cellClassName: 'text-[11px] text-[var(--fiori-positive)] leading-snug',
        render: ev => ev.actionTaken,
      },
      {
        key: 'actions',
        header: 'عملیات',
        align: 'center',
        render: ev => (
          <button
            type="button"
            onClick={() => handleDeleteDowntimeEvent(ev.id)}
            className="p-1 text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] rounded-[var(--fiori-radius-sm)] transition cursor-pointer"
            title="حذف این توقف و به‌روزرسانی آنی درصد شاخه‌های درخت OEE"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        ),
      },
    ],
    [machineDowntimes]
  );

  const adherenceColumns = useMemo<FioriTableColumn<ScheduleAdherenceRecord>[]>(
    () => [
      {
        key: 'orderCode',
        header: 'شماره دستور کار',
        sortable: true,
        sortValue: item => item.orderCode,
        render: item => (
          <button
            type="button"
            onClick={() => traceDocument(item.orderCode, 'WIP_TRACEABILITY')}
            className="sap-doc-link fiori-ltr-code font-bold"
            title="رهگیری دستور کار در WIP"
          >
            {item.orderCode}
          </button>
        ),
      },
      {
        key: 'part',
        header: 'نام و مشخصات قطعه',
        render: item => {
          const displayName = resolvePartDisplayName(
            { partCode: item.partCode, partName: item.partName },
            partDisplayMode,
          );
          const alias = getPartShopFloorAlias({ partCode: item.partCode });
          return (
            <div>
              <div
                className="font-semibold text-[var(--fiori-text-primary)]"
                title={alias ? `${item.partName} — مستعار: ${alias}` : item.partName}
              >
                {displayName}
              </div>
              <button
                type="button"
                onClick={() => traceDocument(item.partCode, 'INVENTORY_LEDGER')}
                className="sap-doc-link fiori-ltr-code text-[10px]"
                title="مشاهده کاردکس قطعه"
              >
                {item.partCode}
              </button>
            </div>
          );
        },
      },
      {
        key: 'carModel',
        header: 'خودرو / گروه',
        render: item => item.carModel,
      },
      {
        key: 'plannedWindow',
        header: 'بازه مصوب',
        isMono: true,
        cellClassName: 'text-[11px] text-[var(--fiori-text-secondary)]',
        render: item => `${item.plannedStartHour} تا ${item.plannedEndHour}`,
      },
      {
        key: 'plannedQty',
        header: 'تیراژ مصوب',
        isMono: true,
        sortable: true,
        sortValue: item => item.plannedQty,
        cellClassName: 'font-semibold',
        render: item => formatNumber(item.plannedQty),
      },
      {
        key: 'actualProducedQty',
        header: 'تولید سالم',
        isMono: true,
        sortable: true,
        sortValue: item => item.actualProducedQty,
        cellClassName: 'font-semibold text-[var(--fiori-positive)]',
        render: item => formatNumber(item.actualProducedQty),
      },
      {
        key: 'scrapQty',
        header: 'ضایعات',
        isMono: true,
        cellClassName: 'text-[var(--fiori-negative)]',
        render: item => formatNumber(item.scrapQty),
      },
      {
        key: 'adherencePercent',
        header: 'درصد تحقق (Adherence)',
        sortable: true,
        sortValue: item => item.adherencePercent,
        render: item => (
          <div className="flex items-center gap-2">
            <div className="w-16 bg-[var(--fiori-bg-subtle)] rounded-sm h-2 overflow-hidden border border-[var(--fiori-border-default)]">
              <div
                className={`h-full ${
                  item.adherencePercent >= 95
                    ? 'bg-[var(--fiori-positive)]'
                    : item.adherencePercent >= 70
                    ? 'bg-[var(--fiori-critical)]'
                    : 'bg-[var(--fiori-negative)]'
                }`}
                style={{ width: `${Math.min(100, item.adherencePercent)}%` }}
              />
            </div>
            <span className="font-mono font-semibold tabular-nums">
              {toPersianDigits(item.adherencePercent)}٪
            </span>
          </div>
        ),
      },
      {
        key: 'varianceUnits',
        header: 'انحراف (تعداد)',
        isMono: true,
        sortable: true,
        sortValue: item => item.varianceUnits,
        cellClassName: item =>
          `font-semibold ${
            item.varianceUnits >= 0
              ? 'text-[var(--fiori-positive)]'
              : 'text-[var(--fiori-negative)]'
          }`,
        render: item =>
          item.varianceUnits >= 0
            ? `+${formatNumber(item.varianceUnits)}`
            : formatNumber(item.varianceUnits),
      },
      {
        key: 'status',
        header: 'وضعیت انطباق',
        render: item => (
          <FioriObjectStatus
            tone={
              item.status === 'AHEAD'
                ? 'positive'
                : item.status === 'ON_TRACK'
                ? 'brand'
                : item.status === 'DELAYED'
                ? 'critical'
                : 'negative'
            }
            label={
              item.status === 'AHEAD'
                ? 'جلوتر از برنامه'
                : item.status === 'ON_TRACK'
                ? 'منطبق با برنامه'
                : item.status === 'DELAYED'
                ? 'در جریان / کسری'
                : 'تأخیر بحرانی'
            }
          />
        ),
      },
      {
        key: 'delayRootCause',
        header: 'وضعیت ایستگاه / علت',
        cellClassName: 'text-[11px] text-[var(--fiori-text-secondary)] leading-snug',
        render: item => item.delayRootCause || '-',
      },
      {
        key: 'actions',
        header: 'حذف',
        align: 'center',
        render: item => (
          <button
            type="button"
            onClick={() => handleDeleteMoFromReport(item)}
            className="p-1 text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] rounded-[var(--fiori-radius-sm)] transition cursor-pointer"
            title="حذف کامل این دستور کار (MO) از پایگاه داده"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        ),
      },
    ],
    [traceDocument, realMOs, partDisplayMode]
  );

  const handlePrintReport = () => {
    const existing = document.getElementById('comprehensive-report-print-frame') as HTMLIFrameElement | null;
    if (existing) existing.remove();

    const iframe = document.createElement('iframe');
    iframe.id = 'comprehensive-report-print-frame';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc) return;

    const rowsHtml = adherenceList
      .map(
        (r, idx) => `
      <tr>
        <td>${toPersianDigits(idx + 1)}</td>
        <td style="font-family: monospace; font-weight: bold;">${r.orderCode}</td>
        <td><strong>${resolvePartDisplayName({ partCode: r.partCode, partName: r.partName }, partDisplayMode)}</strong><br/><span style="font-size:10px; color:#555;">${r.partCode} (${r.carModel})</span></td>
        <td>${formatNumber(r.plannedQty)}</td>
        <td style="font-weight: bold; color: #047857;">${formatNumber(r.actualProducedQty)}</td>
        <td style="color: #dc2626;">${formatNumber(r.scrapQty)}</td>
        <td style="font-weight: bold;">${toPersianDigits(r.adherencePercent)}٪</td>
        <td>${r.varianceUnits >= 0 ? '+' + formatNumber(r.varianceUnits) : formatNumber(r.varianceUnits)}</td>
        <td>${r.status === 'AHEAD' ? 'جلوتر از برنامه' : r.status === 'ON_TRACK' ? 'منطبق با برنامه' : r.status === 'DELAYED' ? 'دارای تأخیر' : 'تأخیر بحرانی'}</td>
        <td style="font-size: 10px;">${r.delayRootCause || '-'}</td>
      </tr>
    `
      )
      .join('');

    const downtimesHtml = filteredDowntimes
      .map(
        (dt, idx) => `
      <tr>
        <td>${toPersianDigits(idx + 1)}</td>
        <td><strong>${dt.machineName}</strong> (${dt.machineCode})</td>
        <td>${dt.hall}</td>
        <td>${dt.categoryLabel}</td>
        <td>ساعت ${dt.startHour}</td>
        <td style="font-weight: bold;">${toPersianDigits(dt.durationMinutes)} دقیقه</td>
        <td style="font-size: 10px;">${dt.reason}</td>
        <td style="font-size: 10px;">${dt.actionTaken}</td>
      </tr>
    `
      )
      .join('');

    doc.open();
    doc.write(`
      <!DOCTYPE html>
      <html lang="fa" dir="rtl">
      <head>
        <meta charset="UTF-8" />
        <title>گزارش جامع شاخص‌های بهره‌وری (OEE)، توقفات ماشین‌آلات و انحراف برنامه</title>
        <style>
          body { font-family: Tahoma, Arial, sans-serif; padding: 16px; color: #111; direction: rtl; }
          .header { border: 2px solid #111; padding: 12px; border-radius: 8px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: center; }
          h1 { margin: 0 0 6px 0; font-size: 15px; }
          .kpi-row { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 14px; font-size: 11px; }
          .kpi-card { border: 1px solid #444; padding: 8px; border-radius: 6px; background: #f8fafc; }
          table { width: 100%; border-collapse: collapse; font-size: 10.5px; margin-bottom: 14px; }
          th, td { border: 1px solid #333; padding: 5px 6px; text-align: right; }
          th { background: #f1f5f9; font-weight: bold; }
          h2 { font-size: 12px; margin: 12px 0 6px 0; border-bottom: 1px solid #999; padding-bottom: 4px; }
          @media print { @page { size: A4 landscape; margin: 8mm; } }
        </style>
      </head>
      <body>
        <div class="header">
          <div>
            <h1>گزارش جامع شاخص‌های بهره‌وری (OEE)، توقفات ماشین‌آلات و انحراف از برنامه (${activeWindow.label})</h1>
            <div>شرکت قطعات محوری کوثر — واحد برنامه‌ریزی، کنترل تولید و تضمین کیفیت (PPC & QC)</div>
          </div>
          <div style="text-align: left; font-size: 11px;">
            <div><strong>شاخص کل OEE:</strong> ${toPersianDigits(dynamicOeeMetrics.oeePct)}٪</div>
            <div><strong>انطباق با برنامه (Adherence):</strong> ${toPersianDigits(overallAdherencePercent)}٪</div>
            <div><strong>کل زمان توقف ثبت‌شده:</strong> ${toPersianDigits(totalDowntimeMinutes)} دقیقه</div>
          </div>
        </div>

        <div class="kpi-row">
          <div class="kpi-card"><strong>دسترس‌پذیری (Availability):</strong> ${toPersianDigits(dynamicOeeMetrics.availPct)}٪</div>
          <div class="kpi-card"><strong>راندمان عملکرد (Performance):</strong> ${toPersianDigits(dynamicOeeMetrics.perfPct)}٪</div>
          <div class="kpi-card"><strong>نرخ کیفیت سالم (Quality):</strong> ${toPersianDigits(dynamicOeeMetrics.qualPct)}٪</div>
          <div class="kpi-card"><strong>انحراف کل تولید:</strong> ${formatNumber(totalActualPcs - totalPlannedPcs)} عدد</div>
        </div>

        <h2>۱. جدول انحراف از برنامه تولید به تفکیک دستور کار و قطعه (Schedule Adherence)</h2>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>دستور کار</th>
              <th>نام و کد قطعه</th>
              <th>هدف</th>
              <th>تولید سالم</th>
              <th>ضایعات</th>
              <th>تحقق (%)</th>
              <th>انحراف</th>
              <th>وضعیت</th>
              <th>وضعیت ایستگاه / علت</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml || '<tr><td colspan="10" style="text-align:center;">هیچ دستور کاری در این بازه زمانی یافت نشد</td></tr>'}
          </tbody>
        </table>

        <h2>۲. گزارش زمانی توقفات ثبت‌شده ماشین‌آلات و پرس‌ها (Downtime Log)</h2>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>دستگاه و پرس</th>
              <th>سالن</th>
              <th>دسته‌بندی توقف</th>
              <th>ساعت وقوع</th>
              <th>مدت توقف</th>
              <th>شرح علت ریشه‌ای خرابی</th>
              <th>اقدام اصلاحی انجام‌شده</th>
            </tr>
          </thead>
          <tbody>
            ${downtimesHtml || '<tr><td colspan="8" style="text-align:center;">هیچ توقفی در این بازه زمانی ثبت نشده است</td></tr>'}
          </tbody>
        </table>
      </body>
      </html>
    `);
    doc.close();

    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    }, 300);
  };

  const handleExportCsv = () => {
    const headers = [
      'شماره دستور کار',
      'کد قطعه',
      'نام قطعه',
      'اسم مستعار کف کارخانه',
      'خودرو',
      'تیراژ برنامه‌ریزی‌شده',
      'تولید واقعی سالم',
      'ضایعات',
      'درصد تحقق برنامه (Adherence %)',
      'انحراف تیراژ',
      'وضعیت انطباق',
      'علت / وضعیت ایستگاه',
    ];
    const rows = adherenceList.map(r => [
      r.orderCode,
      r.partCode,
      resolvePartDisplayName({ partCode: r.partCode, partName: r.partName }, partDisplayMode),
      getPartShopFloorAlias({ partCode: r.partCode }),
      r.carModel,
      r.plannedQty,
      r.actualProducedQty,
      r.scrapQty,
      `${r.adherencePercent}%`,
      r.varianceUnits,
      r.status,
      r.delayRootCause || '',
    ]);
    exportToCsv(`گزارش_انحراف_برنامه_و_OEE_${selectedHorizon}`, headers, rows);
  };

  return (
    <FioriDynamicPage
      embedded={embedded}
      title="داشبورد گزارش‌دهی جامع تولید: شاخص‌های بهره‌وری (OEE)، توقفات ماشین‌آلات و انحراف برنامه"
      subtitle="رصد بلادرنگ زنجیره ارزش تولید بر اساس دستورات کار واقعی (MO) و توقفات ثبت‌شده در کارگاه"
      status={
        <FioriObjectStatus
          tone="brand"
          label={`بازه فعال: ${activeWindow.label}`}
        />
      }
      collapsibleFilters={false}
      activeFiltersCount={selectedHall !== 'ALL' ? 1 : 0}
      onResetFilters={() => setSelectedHall('ALL')}
      headerActions={
        <>
          <PartDisplayModeToggle compact size="xs" />
          <button
            type="button"
            onClick={fetchAllReportData}
            className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>بروزرسانی داده‌ها</span>
          </button>
          <button
            type="button"
            onClick={handlePrintReport}
            className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>چاپ رسمی گزارش (A4 ایزوله)</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="sap-btn-emphasized flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>خروجی اکسل (CSV)</span>
          </button>
        </>
      }
      filterBar={
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-[var(--fiori-text-primary)]">بازه زمانی گزارش:</span>
            {[
              { id: 'TODAY' as const, label: 'امروز (شیفت فعال)' },
              { id: 'YESTERDAY' as const, label: 'روز قبل' },
              { id: 'WEEKLY' as const, label: 'هفته جاری (۷ روز)' },
              { id: 'MONTHLY' as const, label: 'ماهانه (۳۰ روز)' },
              { id: 'CUSTOM' as const, label: 'بازه زمانی دلخواه' },
            ].map(h => (
              <button
                key={h.id}
                type="button"
                onClick={() => setSelectedHorizon(h.id)}
                className={`px-3 py-1 rounded-[var(--fiori-radius-sm)] font-semibold transition cursor-pointer border ${
                  selectedHorizon === h.id
                    ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border-[var(--fiori-brand)]'
                    : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)]'
                }`}
              >
                {h.label}
              </button>
            ))}

            {selectedHorizon === 'CUSTOM' && (
              <div className="flex items-center gap-2 mr-2 bg-[var(--fiori-bg-subtle)] px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)]">
                <span className="text-[11px] text-[var(--fiori-text-secondary)]">از:</span>
                <div className="w-36">
                  <JalaliDatePicker
                    value={customFromIsoDate}
                    onChange={iso => {
                      if (iso) setCustomFromIsoDate(iso);
                    }}
                  />
                </div>
                <span className="text-[11px] text-[var(--fiori-text-secondary)]">تا:</span>
                <div className="w-36">
                  <JalaliDatePicker
                    value={customToIsoDate}
                    onChange={iso => {
                      if (iso) setCustomToIsoDate(iso);
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span className="text-[var(--fiori-text-secondary)] font-medium">فیلتر سالن:</span>
            <select
              value={selectedHall}
              onChange={e => setSelectedHall(e.target.value)}
              className="fiori-input px-3 py-1 font-semibold cursor-pointer"
            >
              <option value="ALL">همه سالن‌های کارخانه</option>
              {availableHalls.map(hall => (
                <option key={hall} value={hall}>
                  {hall}
                </option>
              ))}
            </select>
          </div>
        </div>
      }
      kpiStrip={
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* KPI 1: OEE */}
          <div className="fiori-surface-card p-3.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">
                شاخص کل OEE کارخانه
              </span>
              <Gauge className="w-4 h-4 text-[var(--fiori-brand)]" />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold text-[var(--fiori-text-primary)] font-mono tabular-nums">
                {toPersianDigits(dynamicOeeMetrics.oeePct)}٪
              </span>
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">
                {dynamicOeeMetrics.hasAnyActivity ? 'محاسبه از داده‌های واقعی' : 'بدون فعالیت در بازه'}
              </span>
            </div>
            <p className="text-[11px] text-[var(--fiori-text-secondary)]">
              دسترس‌پذیری {toPersianDigits(dynamicOeeMetrics.availPct)}٪ × عملکرد {toPersianDigits(dynamicOeeMetrics.perfPct)}٪ × کیفیت {toPersianDigits(dynamicOeeMetrics.qualPct)}٪
            </p>
          </div>

          {/* KPI 2: Schedule Adherence */}
          <div className="fiori-surface-card p-3.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">
                انطباق با برنامه (Adherence)
              </span>
              <TrendingUp className="w-4 h-4 text-[var(--fiori-brand)]" />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold text-[var(--fiori-text-primary)] font-mono tabular-nums">
                {toPersianDigits(overallAdherencePercent)}٪
              </span>
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)] tabular-nums">
                تولید {formatNumber(totalActualPcs)} از {formatNumber(totalPlannedPcs)}
              </span>
            </div>
            <p className="text-[11px] text-[var(--fiori-text-secondary)]">
              تعداد دستورات کار در بازه: {toPersianDigits(adherenceList.length)} دستور کار
            </p>
          </div>

          {/* KPI 3: Total Downtimes */}
          <div className="fiori-surface-card p-3.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">
                مجموع زمان توقفات ماشین‌آلات
              </span>
              <Clock className="w-4 h-4 text-[var(--fiori-negative)]" />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold text-[var(--fiori-negative)] font-mono tabular-nums">
                {toPersianDigits(totalDowntimeMinutes)}
              </span>
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)] tabular-nums">
                دقیقه ({toPersianDigits((totalDowntimeMinutes / 60).toFixed(1))} ساعت)
              </span>
            </div>
            <p className="text-[11px] text-[var(--fiori-text-secondary)]">
              اضطراری: {toPersianDigits(dynamicOeeMetrics.breakdownMinutes)} دقیقه | ستاپ قالب: {toPersianDigits(dynamicOeeMetrics.setupMinutes)} دقیقه
            </p>
          </div>

          {/* KPI 4: Quality & Scrap Rate */}
          <div className="fiori-surface-card p-3.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">
                نرخ کیفیت و تولید سالم
              </span>
              <ShieldAlert className="w-4 h-4 text-[var(--fiori-positive)]" />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold text-[var(--fiori-positive)] font-mono tabular-nums">
                {toPersianDigits(dynamicOeeMetrics.qualPct)}٪
              </span>
              <span className="text-xs font-semibold text-[var(--fiori-negative)] tabular-nums">
                ضایعات: {formatNumber(dynamicOeeMetrics.totalScrapPcs)} عدد
              </span>
            </div>
            <p className="text-[11px] text-[var(--fiori-text-secondary)]">
              تولید سالم تاییدشده: {formatNumber(dynamicOeeMetrics.totalGoodPcs)} قطعه در بازه انتخابی
            </p>
          </div>
        </div>
      }
    >
      {/* SECTION 1: TREE-STRUCTURED OEE BREAKDOWN CHART */}
      <div className="fiori-surface-card p-4 space-y-3.5">
        <FioriToolbar
          variant="section"
          title="۱. نمودار ساختار درختی شکست شاخص اثربخشی کلی تجهیزات (Tree-Structured OEE Breakdown)"
          subtitle="نمایش علل ریشه‌ای OEE بر اساس داده‌های واقعی ثبت‌شده در بازه زمانی انتخابی"
          startContent={
            <div className="w-8 h-8 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border border-[var(--fiori-critical-border)] flex items-center justify-center shrink-0">
              <GitBranch className="w-4 h-4" />
            </div>
          }
          endContent={
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => setIsLogDowntimeModalOpen(true)}
                className="sap-btn-emphasized px-3 py-1 cursor-pointer flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>ثبت رویداد توقف / خرابی نت</span>
              </button>
              <button
                type="button"
                onClick={() => expandAllOeeNodes(['oee_root', 'oee_avail', 'oee_perf', 'oee_qual'])}
                className="sap-btn-standard px-2.5 py-1 cursor-pointer"
              >
                باز کردن همه شاخه‌ها
              </button>
              <button
                type="button"
                onClick={collapseAllOeeNodes}
                className="sap-btn-standard px-2.5 py-1 cursor-pointer"
              >
                بستن همه شاخه‌ها
              </button>
            </div>
          }
        />

        <div className="space-y-4 pt-1">
          <div
            className={`p-3.5 rounded-[var(--fiori-radius-md)] border ${oeeTree.borderColor} ${oeeTree.bgColor} transition-all`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => toggleNode(oeeTree.id)}
                  className="w-7 h-7 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-critical-border)] text-[var(--fiori-critical)] flex items-center justify-center cursor-pointer"
                >
                  {isOeeNodeExpanded(oeeTree.id) ? (
                    <ChevronDown className="w-4 h-4" />
                  ) : (
                    <ChevronRight className="w-4 h-4" />
                  )}
                </button>
                <div>
                  <span className="font-semibold text-sm text-[var(--fiori-text-primary)] block">
                    {oeeTree.title}
                  </span>
                  <span className="text-xs text-[var(--fiori-text-secondary)]">
                    {oeeTree.description}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-4">
                <div className="w-48 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-critical-border)] rounded-sm h-3 overflow-hidden p-0.5">
                  <div
                    className="bg-[var(--fiori-critical)] h-full rounded-sm transition-all duration-500"
                    style={{ width: `${oeeTree.percentage}%` }}
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setOeeDrillDownContext({
                      title: 'ریز رکوردهای کلیه توقفات مؤثر بر OEE کل کارخانه',
                      categoryLabel: 'تمام لاگ‌های ثبت‌شده در بازه',
                      metric: oeeTree.metric,
                      description: `محاسبه زنده بر اساس ${toPersianDigits(machineDowntimes.length)} رویداد توقف در بازه انتخابی`,
                      events: machineDowntimes,
                    })
                  }
                  className="font-mono font-bold text-xl tabular-nums text-[var(--fiori-critical)] hover:underline cursor-pointer flex items-center gap-1"
                >
                  <span>{oeeTree.metric}</span>
                  <ExternalLink className="w-3.5 h-3.5 inline" />
                </button>
              </div>
            </div>

            {isOeeNodeExpanded(oeeTree.id) && oeeTree.children && (
              <div className="mt-4 pt-4 border-t border-[var(--fiori-critical-border)] grid grid-cols-1 md:grid-cols-3 gap-4">
                {oeeTree.children.map(pillar => {
                  const isExpanded = isOeeNodeExpanded(pillar.id);
                  return (
                    <div
                      key={pillar.id}
                      className={`p-3.5 rounded-[var(--fiori-radius-md)] border ${pillar.borderColor} ${pillar.bgColor} flex flex-col justify-between space-y-3`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 border-b border-[var(--fiori-border-subtle)] pb-2">
                          <button
                            type="button"
                            onClick={() => toggleNode(pillar.id)}
                            className="flex items-center gap-1.5 text-xs font-semibold text-[var(--fiori-text-primary)] hover:text-[var(--fiori-brand)] cursor-pointer text-right"
                          >
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>{pillar.title}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setOeeDrillDownContext({
                                title: pillar.title,
                                categoryLabel: 'رویدادهای مرتبط',
                                metric: pillar.metric,
                                description: pillar.description,
                                events: machineDowntimes,
                              })
                            }
                            className={`font-mono font-bold tabular-nums text-sm hover:underline cursor-pointer flex items-center gap-1 ${pillar.color}`}
                          >
                            <span>{pillar.metric}</span>
                            <ExternalLink className="w-3 h-3 inline opacity-70" />
                          </button>
                        </div>
                        <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-2 leading-relaxed">
                          {pillar.description}
                        </p>
                      </div>

                      {isExpanded && pillar.children && (
                        <div className="space-y-2 pt-2 border-t border-[var(--fiori-border-subtle)]">
                          {pillar.children.map(sub => (
                            <button
                              key={sub.id}
                              type="button"
                              onClick={() =>
                                setOeeDrillDownContext({
                                  title: sub.title,
                                  categoryLabel: 'رویدادهای مرتبط با این شاخه',
                                  metric: sub.metric,
                                  description: sub.description,
                                  events: machineDowntimes,
                                })
                              }
                              className={`w-full p-2.5 rounded-[var(--fiori-radius-sm)] border text-right transition cursor-pointer hover:shadow-xs group ${sub.borderColor} ${sub.bgColor} space-y-1 text-xs`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-[var(--fiori-text-primary)] text-[11px] group-hover:text-[var(--fiori-brand)] flex items-center gap-1">
                                  <span>{sub.title}</span>
                                  <ExternalLink className="w-2.5 h-2.5 opacity-0 group-hover:opacity-100 transition" />
                                </span>
                                <span className="font-mono font-semibold text-[11px] tabular-nums text-[var(--fiori-text-primary)] group-hover:underline">
                                  {sub.metric}
                                </span>
                              </div>
                              <p className="text-[10px] text-[var(--fiori-text-secondary)] leading-normal">
                                {sub.description}
                              </p>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* SECTION 1.5: SCRAP & DOWNTIME PARETO CHART */}
      <ScrapParetoChart
        liveScrapItems={liveScrapParetoItems}
        liveDowntimeItems={liveDowntimeParetoItems}
      />

      {/* SECTION 2: MACHINE DOWNTIME TIMELINE */}
      <div className="fiori-surface-card p-4 space-y-3.5">
        <div
          onClick={toggleDowntimeSection}
          className={`flex flex-wrap items-center justify-between gap-3 cursor-pointer ${
            isDowntimeSectionOpen ? 'border-b border-[var(--fiori-border-subtle)] pb-3' : ''
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] border border-[var(--fiori-negative-border)] flex items-center justify-center shrink-0">
              <Clock className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)]">
                ۲. نمودار زمانی توقفات ماشین‌آلات و خطوط تولید (Machine Downtime Timeline / Gantt)
              </h3>
              <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5 tabular-nums">
                مجموع توقفات بازه:{' '}
                <strong className="font-mono text-[var(--fiori-negative)]">
                  {toPersianDigits(totalDowntimeMinutes)} دقیقه
                </strong>{' '}
                در{' '}
                <strong className="font-mono text-[var(--fiori-text-primary)]">
                  {toPersianDigits(uniqueMachines.length)} دستگاه
                </strong>{' '}
                ({toPersianDigits(filteredDowntimes.length)} رویداد ثبت‌شده)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs flex-wrap" onClick={e => e.stopPropagation()}>
            <button
              type="button"
              onClick={toggleDowntimeSection}
              className="sap-btn-standard px-2.5 py-1 text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>{isDowntimeSectionOpen ? 'بستن جزئیات' : 'نمایش خط زمان و جدول'}</span>
              {isDowntimeSectionOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {isDowntimeSectionOpen && (
          <>
            {uniqueMachines.length > 0 && (
              <div className="overflow-x-auto border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3.5 bg-[var(--fiori-bg-subtle)] space-y-3.5">
                <div className="min-w-[850px] space-y-3">
                  <div className="grid grid-cols-12 gap-1 text-[11px] font-mono text-[var(--fiori-text-secondary)] border-b border-[var(--fiori-border-default)] pb-2 text-center">
                    <span>۰۷:۰۰</span>
                    <span>۰۸:۰۰</span>
                    <span>۰۹:۰۰</span>
                    <span>۱۰:۰۰</span>
                    <span>۱۱:۰۰</span>
                    <span>۱۲:۰۰</span>
                    <span>۱۳:۰۰</span>
                    <span>۱۴:۰۰</span>
                    <span>۱۵:۰۰</span>
                    <span>۱۶:۰۰</span>
                    <span>۱۷:۰۰</span>
                    <span>۱۸:۰۰</span>
                  </div>

                  {uniqueMachines.map(mch => {
                    const events = filteredDowntimes.filter(ev => ev.machineCode === mch.code);
                    return (
                      <div key={mch.code} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-[var(--fiori-text-primary)]">
                            {mch.name}{' '}
                            <span className="font-mono text-[var(--fiori-text-secondary)] font-normal">
                              (<span className="fiori-ltr-code">{mch.code}</span> — {mch.hall})
                            </span>
                          </span>
                          <span className="text-[11px] text-[var(--fiori-text-secondary)] tabular-nums">
                            مجموع توقف: {toPersianDigits(events.reduce((sum, e) => sum + e.durationMinutes, 0))} دقیقه
                          </span>
                        </div>

                        <div className="relative h-8 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-hidden flex items-center">
                          <div className="absolute inset-0 grid grid-cols-12 pointer-events-none divide-x divide-[var(--fiori-border-subtle)] divide-x-reverse" />
                          {events.map(ev => {
                            const [hStr, mStr] = (ev.startHour || '08:00').split(':');
                            const startTotalMinutes = (parseInt(hStr, 10) - 7) * 60 + (parseInt(mStr, 10) || 0);
                            const leftPercent = Math.max(0, Math.min(95, (startTotalMinutes / 720) * 100));
                            const widthPercent = Math.max(
                              3,
                              Math.min(100 - leftPercent, (ev.durationMinutes / 720) * 100)
                            );
                            return (
                              <div
                                key={ev.id}
                                style={{
                                  right: `${leftPercent}%`,
                                  width: `${widthPercent}%`,
                                }}
                                title={`${ev.categoryLabel} (${ev.startHour} به مدت ${ev.durationMinutes} دقیقه): ${ev.reason}`}
                                className={`absolute h-6 rounded-sm px-1.5 text-[10px] text-white font-semibold flex items-center justify-center truncate cursor-pointer shadow-xs ${ev.color}`}
                              >
                                {ev.durationMinutes}m
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <FioriDataTable
              columns={downtimeColumns}
              data={filteredDowntimes}
              rowKey={ev => ev.id}
              emptyState={
                <EmptyState
                  compact
                  variant="NO_DOWNTIME"
                  actionLabel="ثبت لاگ توقف دستگاه"
                  onAction={() => setIsLogDowntimeModalOpen(true)}
                />
              }
            />
          </>
        )}
      </div>

      {/* SECTION 3: SCHEDULE ADHERENCE */}
      <div className="fiori-surface-card p-4 space-y-3.5">
        <div
          onClick={toggleAdherenceSection}
          className={`flex flex-wrap items-center justify-between gap-3 cursor-pointer ${
            isAdherenceSectionOpen ? 'border-b border-[var(--fiori-border-subtle)] pb-3' : ''
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border border-[var(--fiori-brand-border)] flex items-center justify-center shrink-0">
              <BarChart3 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)]">
                ۳. ماتریس انحراف از برنامه تولید و تطابق زمان‌بندی دستورات کار واقعی (Schedule Adherence)
              </h3>
              <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5 tabular-nums">
                انطباق کل:{' '}
                <strong className="font-mono text-[var(--fiori-brand)]">
                  {toPersianDigits(overallAdherencePercent)}٪
                </strong>{' '}
                · تولید سالم:{' '}
                <strong className="font-mono text-[var(--fiori-positive)]">
                  {formatNumber(totalActualPcs)}
                </strong>{' '}
                از{' '}
                <strong className="font-mono text-[var(--fiori-text-primary)]">
                  {formatNumber(totalPlannedPcs)}
                </strong>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2" onClick={e => e.stopPropagation()}>
            {isAdherenceSectionOpen && (
              <div className="relative w-64 text-xs">
                <Search className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="جستجوی دستور کار یا نام قطعه..."
                  className="fiori-input w-full pr-8 pl-2.5 py-1.5"
                />
              </div>
            )}
            <button
              type="button"
              onClick={toggleAdherenceSection}
              className="sap-btn-standard px-2.5 py-1 text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <span>
                {isAdherenceSectionOpen
                  ? 'بستن جدول'
                  : `نمایش ماتریس (${toPersianDigits(filteredAdherence.length)} دستور)`}
              </span>
              {isAdherenceSectionOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {isAdherenceSectionOpen && (
          <FioriDataTable
            columns={adherenceColumns}
            data={filteredAdherence}
            rowKey={item => item.orderCode}
            emptyState={
              <EmptyState
                compact
                variant="SEARCH_NO_MATCH"
                actionLabel="بروزرسانی دستورات کار"
                onAction={fetchAllReportData}
              />
            }
          />
        )}
      </div>

      {/* MODAL: LOG NEW DOWNTIME */}
      <FioriDialog
        isOpen={isLogDowntimeModalOpen}
        onClose={() => setIsLogDowntimeModalOpen(false)}
        title="ثبت لاگ توقف دستگاه و باز-محاسبه زنده شاخص OEE"
        icon={<Clock className="w-4 h-4" />}
        tone="brand"
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsLogDowntimeModalOpen(false)}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="log-downtime-form"
              className="sap-btn-emphasized px-5 py-1.5 text-xs cursor-pointer flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>ثبت توقف و باز-محاسبه OEE</span>
            </button>
          </>
        }
      >
        <form id="log-downtime-form" onSubmit={handleAddDowntimeEvent} className="space-y-3 text-xs">
          <div>
            <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
              دستگاه و خط تولید *
            </label>
            <select
              value={newDtMachineCode}
              onChange={e => setNewDtMachineCode(e.target.value)}
              className="fiori-input w-full px-3 py-1.5 font-semibold cursor-pointer"
            >
              {realMachines.length === 0 ? (
                <option value="">هیچ دستگاهی در اطلاعات پایه تعریف نشده است</option>
              ) : (
                realMachines.map(m => (
                  <option key={m.id} value={m.code}>
                    {m.name} ({m.code} — {m.location || 'سالن تولید'})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                دسته‌بندی توقف *
              </label>
              <select
                value={newDtCategory}
                onChange={e =>
                  setNewDtCategory(
                    e.target.value as
                      | 'SETUP_CHANGE'
                      | 'UNPLANNED_BREAKDOWN'
                      | 'MINOR_STOP'
                      | 'MATERIAL_SHORTAGE'
                  )
                }
                className="fiori-input w-full px-2.5 py-1.5 font-semibold cursor-pointer"
              >
                <option value="UNPLANNED_BREAKDOWN">خرابی اضطراری (نت)</option>
                <option value="SETUP_CHANGE">تعویض قالب و ستاپ (SMED)</option>
                <option value="MINOR_STOP">توقف کوتاه / میکرو</option>
                <option value="MATERIAL_SHORTAGE">کسری ورق / مواد اولیه</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                مدت زمان توقف (دقیقه) *
              </label>
              <input
                type="number"
                min={1}
                max={480}
                required
                value={newDtDuration}
                onChange={e => setNewDtDuration(Number(e.target.value))}
                className="fiori-input w-full px-3 py-1.5 font-mono font-semibold text-[var(--fiori-negative)]"
              />
            </div>
          </div>

          <div>
            <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
              ساعت شروع توقف
            </label>
            <input
              type="text"
              placeholder="مثلاً 10:30"
              value={newDtStartHour}
              onChange={e => setNewDtStartHour(e.target.value)}
              className="fiori-input w-full px-3 py-1.5 font-mono"
            />
          </div>

          <div>
            <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
              علت توقف و ریشه‌یابی عیب *
            </label>
            <textarea
              rows={2}
              required
              placeholder="شرح خرابی، نشت روغن، شکست سنبه، عیب الکتریکی..."
              value={newDtReason}
              onChange={e => setNewDtReason(e.target.value)}
              className="fiori-input w-full px-3 py-1.5"
            />
          </div>

          <div>
            <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
              اقدام اصلاحی و عملیات نت (PM)
            </label>
            <input
              type="text"
              placeholder="تعویض پکینگ، هواگیری، تیزکاری تیغه..."
              value={newDtAction}
              onChange={e => setNewDtAction(e.target.value)}
              className="fiori-input w-full px-3 py-1.5"
            />
          </div>

          <FioriMessageStrip tone="warning" compact>
            با فشردن دکمه ثبت، زمان توقف مستقیماً در پایگاه داده ثبت شده و شاخص دسترس‌پذیری (Availability) و OEE بلافاصله باز-محاسبه می‌گردد.
          </FioriMessageStrip>
        </form>
      </FioriDialog>

      {/* SLIDE-OVER DRAWER: OEE TREE BRANCH DRILL-DOWN */}
      {oeeDrillDownContext && (
        <div className="fixed inset-0 z-50 overflow-hidden bg-[#1d2d3e]/40 backdrop-blur-[1px] flex justify-end no-print">
          <div className="relative w-full max-w-2xl bg-[var(--fiori-bg-surface)] h-full shadow-[var(--fiori-shadow-dialog)] flex flex-col text-right text-xs border-r border-[var(--fiori-border-default)]">
            <div className="p-4 border-b border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <FioriObjectStatus tone="brand" label="Drill-Down شاخه درخت OEE" />
                  <span className="font-mono font-bold text-[var(--fiori-text-primary)] text-sm tabular-nums">
                    {oeeDrillDownContext.metric}
                  </span>
                </div>
                <h3 className="font-semibold text-sm text-[var(--fiori-text-primary)] mt-1">
                  {oeeDrillDownContext.title}
                </h3>
                <p className="text-[var(--fiori-text-secondary)] text-[11px] mt-0.5">
                  {oeeDrillDownContext.description}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOeeDrillDownContext(null)}
                className="p-1.5 text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] rounded-[var(--fiori-radius-sm)] hover:bg-[var(--fiori-bg-hover)] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 bg-[var(--fiori-brand-bg)] border-b border-[var(--fiori-brand-border)] text-[11px] text-[var(--fiori-text-primary)] flex items-center justify-between">
              <span>
                دسته‌بندی: <strong>{oeeDrillDownContext.categoryLabel}</strong>
              </span>
              <span className="tabular-nums">
                تعداد رویدادها:{' '}
                <strong>{toPersianDigits(oeeDrillDownContext.events.length)} مورد</strong>
              </span>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {oeeDrillDownContext.events.length > 0 ? (
                oeeDrillDownContext.events.map(ev => (
                  <div
                    key={ev.id}
                    className="p-3 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] space-y-1.5 hover:bg-[var(--fiori-bg-surface)] transition"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <FioriObjectStatus tone="brand" label={ev.machineCode} ltrCode />
                        <strong className="text-[var(--fiori-text-primary)] text-xs">
                          {ev.machineName}
                        </strong>
                      </div>
                      <FioriObjectStatus
                        tone="negative"
                        label={`${toPersianDigits(ev.durationMinutes)} دقیقه توقف`}
                      />
                    </div>
                    <div className="text-[11px] text-[var(--fiori-text-primary)] leading-snug">
                      <span className="text-[var(--fiori-text-secondary)] font-semibold">
                        علت خرابی:{' '}
                      </span>
                      {ev.reason}
                    </div>
                    <div className="text-[11px] text-[var(--fiori-positive)] leading-snug">
                      <span className="font-semibold">اقدام اصلاحی نت: </span>
                      {ev.actionTaken}
                    </div>
                    <div className="flex items-center justify-between text-[10px] text-[var(--fiori-text-secondary)] font-mono pt-1 border-t border-[var(--fiori-border-subtle)]">
                      <span>سالن: {ev.hall}</span>
                      <span>شروع: {ev.startHour}</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteDowntimeEvent(ev.id)}
                        className="text-[var(--fiori-negative)] hover:underline flex items-center gap-0.5 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>حذف رویداد</span>
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <EmptyState
                  compact
                  variant="NO_DOWNTIME"
                  actionLabel="ثبت لاگ توقف جدید"
                  onAction={() => {
                    setOeeDrillDownContext(null);
                    setIsLogDowntimeModalOpen(true);
                  }}
                />
              )}
            </div>

            <div className="p-3 border-t border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] flex justify-between items-center">
              <button
                type="button"
                onClick={() => {
                  setOeeDrillDownContext(null);
                  setIsLogDowntimeModalOpen(true);
                }}
                className="sap-btn-emphasized px-3.5 py-1.5 flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>ثبت لاگ توقف جدید</span>
              </button>
              <button
                type="button"
                onClick={() => setOeeDrillDownContext(null)}
                className="sap-btn-standard px-4 py-1.5 cursor-pointer"
              >
                بستن
              </button>
            </div>
          </div>
        </div>
      )}
    </FioriDynamicPage>
  );
};
