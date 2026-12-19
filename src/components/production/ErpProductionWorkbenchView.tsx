import React, { useState, useEffect, useMemo } from 'react';
import {
  readPersistedProductionWorkbenchState,
  savePersistedProductionWorkbenchState,
} from '../../utils/workbenchSessionStorage';
import { isoDateMatchesRange } from '../../utils/productionOrderSort';
import {
  ACTIVITY_RESTORE_FILTERS_EVENT,
  updateActivityFilters,
} from '../../utils/activityTrackBridge';
import { WipStageBalanceRecoveryStrip } from '../wip/WipStageBalanceRecoveryStrip';
import {
  CompleteOperationModal,
  type CompleteOperationTarget,
} from '../wip/CompleteOperationModal';
import { ClearFiltersButton } from '../common/ClearFiltersButton';
import {
  Factory,
  Layers,
  Calendar,
  Flag,
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  Play,
  RefreshCw,
  Wrench,
  Boxes,
  ListTree,
  Clock,
  TrendingUp,
  RotateCcw,
  Plus,
  FileCheck2,
  Search,
  Printer,
  Download,
  Filter,
  Activity,
  Gauge,
  ShieldAlert,
  PackageCheck,
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  GitBranch,
  Edit3,
  Settings,
  X,
  ExternalLink,
  FileText,
  Users,
  Cpu,
  Pause,
  FastForward,
  Info,
  BookOpen,
  Hammer,
  Trash2,
  PackagePlus,
} from 'lucide-react';
import { Part, Routing, DetailedStockBalance, Machine, OperationDefinition } from '../../types/inventory';
import { ManufacturingOrder } from '../../types/productionWip';
import { AdvancedBomDefinition } from '../../types/bomAndParallelFlow';
import { formatNumber, toPersianDigits, exportToCsv } from '../../utils/formatters';
import { SearchableSelect } from '../common/SearchableSelect';
import { ComprehensiveProductionReportView } from '../reports/ComprehensiveProductionReportView';
import { ProductionLogReportView } from '../reports/ProductionLogReportView';
import { ProductionWorkflowDocumentationView } from '../planning/ProductionWorkflowDocumentationView';
import { ManufacturingOrderTimelineModal } from './ManufacturingOrderTimelineModal';
import { MaterialRequirementProjectionView } from './MaterialRequirementProjectionView';
import { EmptyState } from '../common/EmptyState';
import { MetricTooltip } from '../common/MetricTooltip';
import { formatToJalali, getDynamicWorkDays, getCurrentJalaliDate, getJalaliMonthDays, getTodayWorkDayIndex } from '../../utils/jalali';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { useErpRouter } from '../../context/RouterContext';
import { useEnterpriseUx } from '../../context/EnterpriseUxContext';
import { PreMoWipInspectionModal } from '../workflow/PreMoWipInspectionModal';
import { HighwayPartScenario } from '../workflow/FactoryHighwayWorkbench';
import { AuditConfirmationModal } from '../common/AuditConfirmationModal';
import { FioriMessageStrip, FioriToolbar } from '../fiori/ui';
import { useAuditAction } from '../../hooks/useAuditAction';
import { DynamicSelect } from '../common/DynamicSelect';
import { D3MaterialFlowDiagram } from './D3MaterialFlowDiagram';
import { MachineOverlapAlertWidget } from '../planning/MachineOverlapAlertWidget';
import { ManufacturingOrdersManagementView } from './ManufacturingOrdersManagementView';
import { MoQuickTrackerWidget } from './MoQuickTrackerWidget';
import { MoRelationalGuideModal } from './MoRelationalGuideModal';
import { CreateMoModal } from '../wip/CreateMoModal';
import { ShopFloorExecutionView } from './ShopFloorExecutionView';
import { UnifiedMaterialLoadModal } from './UnifiedMaterialLoadModal';
import { CoilCuttingProgramView } from './CoilCuttingProgramView';
import { EngineeringReadinessView } from './EngineeringReadinessView';
import { ProductionFloorGanttView } from './ProductionFloorGanttView';
import { CoilTraceabilityScrapView } from './CoilTraceabilityScrapView';
import { OperatorKioskAndShiftView } from './OperatorKioskAndShiftView';
import { FactoryOperationsControlView } from './FactoryOperationsControlView';
import { getActiveFactoryUser } from '../../utils/userDirectoryStorage';
import { usePersistedExpandMap } from '../../hooks/usePersistedCollapse';

export interface ScheduledOpStep {
  opId: string;
  opNo: number; // e.g. 10, 20, 30, 40, 50
  opCode: string; // e.g. OP10, OP20
  opTitle: string; // e.g. برش رول، بلنک‌زنی، خم، پانچ، پرس‌جوش، جوش CO2
  stationHall: string; // e.g. سالن برش، سالن پرس سنگین، سالن جوش و مونتاژ
  machineCode: string;
  machineName: string;
  dieCode: string;
  standardRatePerHour: number;
  scheduledDayIndex: number; // Derived from scheduledDate for compatibility with legacy weekly charts
  scheduledDate?: string; // Real ISO calendar date YYYY-MM-DD (Single Source of Truth)
  scheduledEndDate?: string; // Real ISO end date YYYY-MM-DD
  isCarryover?: boolean; // True when uncompleted work carries over from an earlier calendar date
  carryoverDays?: number;
  shiftName: 'شیفت صبح' | 'شیفت عصر' | 'شیفت شب';
  basePlannedQty: number;
  carriedOverQty: number; // Rolled forward from previous day
  effectiveTargetQty: number; // basePlannedQty + carriedOverQty
  completedGoodQty: number;
  scrapQty: number;
  wipBufferBeforeOp: number; // Available input WIP at this OP
  wipBufferAfterOp: number; // Output sitting after this OP waiting for next OP
  isFinalOp: boolean;
  warehouseReceiptDocNumber?: string; // Populated when final OP is received into warehouse
  status: 'PLANNED' | 'IN_PROGRESS' | 'ROLLED_FORWARD' | 'COMPLETED' | 'ON_HOLD';
  holdReasonCode?: string;
  holdReasonText?: string;
  holdTimestamp?: string;
  rollForwardHistory?: Array<{
    fromShift: string;
    toShift: string;
    fromDay: number;
    toDay: number;
    fromDate?: string;
    toDate?: string;
    quantity: number;
    reason: string;
    timestamp: string;
  }>;
}

export interface MultiPartScheduleItem {
  id: string;
  orderCode: string;
  partId: string;
  partCode: string;
  partName: string;
  carModel: string;
  partType: 'SUB_ASSEMBLY' | 'FINISHED_PRODUCT' | 'SHARED_MOLD_PAIR';
  parentProductCode?: string;
  rawMaterialCode: string;
  rawMaterialName: string;
  unitWeightKg: number;
  weeklyTargetQty: number;
  rawMaterialIssuedKg: number;
  warehouseReceivedQty: number;
  status?: 'ACTIVE' | 'CANCELLED';
  cancelReason?: string;
  sourceType?: 'REAL_MO' | 'LOCAL_DRAFT';
  moId?: string;
  planId?: string | null;
  planNumber?: string | null;
  planSource?: 'MPS_PLAN' | 'STANDALONE_MO';
  startDate?: string;
  dueDate?: string;
  ops: ScheduledOpStep[];
}

export type ProductionWorkbenchSubTab =
  | 'SHOP_FLOOR_EXECUTION'
  | 'OPERATOR_KIOSK'
  | 'FACTORY_OPS_CONTROL'
  | 'PRODUCTION_FLOOR_GANTT'
  | 'COIL_TRACEABILITY_SCRAP'
  | 'MANUFACTURING_ORDERS_LIST'
  | 'COIL_CUTTING_PROGRAM'
  | 'ENGINEERING_READINESS'
  | 'MULTI_PART_SCHEDULER'
  | 'DAILY_DISPATCH_SHEET'
  | 'LIVE_WIP_OP_TRACKER'
  | 'PRODUCTION_LOG_REPORT'
  | 'KPI_OEE_REPORTS'
  | 'MATERIAL_REQUIREMENT_PROJECTION'
  | 'TREE_TIMELINE_REPORT'
  | 'SAP_PP_WORKFLOW';

interface ErpProductionWorkbenchViewProps {
  parts: Part[];
  routings: Routing[];
  machines?: Machine[];
  balances?: DetailedStockBalance[];
  initialModuleTab?: ProductionWorkbenchSubTab;
  onModuleTabChange?: (tab: ProductionWorkbenchSubTab) => void;
  onOpenVouchers?: () => void;
  onRefreshData?: () => void;
  initialMoId?: string | null;
  onMoSelect?: (moId: string | null) => void;
}

const STORAGE_KEY_MULTI_OP_APS = 'kpims_aps_ecu_schedule_v4';
const STORAGE_KEY_MO_SCHEDULE_OVERRIDES = 'kpims_mo_schedule_overrides_v1';

interface MoOpScheduleOverride {
  scheduledDayIndex?: number;
  scheduledDate?: string;
  shiftName?: 'شیفت صبح' | 'شیفت عصر' | 'شیفت شب';
}

function isLegacyPhantomScheduleItem(item: MultiPartScheduleItem): boolean {
  if (!item) return true;
  const id = String(item.id || '');
  const orderCode = String(item.orderCode || '');
  const partCode = String(item.partCode || '');
  if (
    id.startsWith('MPS-ECU-') ||
    id.startsWith('MPS-ITEM-') ||
    orderCode.startsWith('MO-ECU-') ||
    orderCode.startsWith('MO-WIP-ECU-') ||
    orderCode.startsWith('MO-SAPCO-ASY-ECU-') ||
    orderCode.startsWith('MO-1404-') ||
    !item.moId
  ) {
    return true;
  }
  if (/^MPS-ITEM-\d{1,4}$/.test(id) && partCode && orderCode === `MO-${partCode}`) {
    return true;
  }
  return false;
}

function inferCanonicalStationHall(
  machineLocation?: string,
  processType?: string,
  stepCode?: string,
  stepName?: string,
  warehouseLocation?: string,
): string {
  const loc = String(machineLocation || '').trim();
  if (loc.includes('برش')) return 'سالن برش';
  if (loc.includes('جوش') || loc.includes('مونتاژ')) return 'سالن جوشکاری';
  if (loc.includes('رنگ') || loc.includes('آبکاری')) return 'سالن رنگ';
  if (loc.includes('پرس')) return 'سالن پرس';

  const proc = String(processType || '').toUpperCase();
  const combined = `${stepCode || ''} ${stepName || ''} ${warehouseLocation || ''}`.toUpperCase();
  if (proc === 'SHEARING' || /برش|گیوتین|کلاف|SHEAR|SLIT|LOC-RAW/.test(combined)) {
    return 'سالن برش';
  }
  if (
    proc === 'SPOT_WELD' ||
    proc === 'CO2_WELD' ||
    proc === 'ASSEMBLY' ||
    /جوش|مونتاژ|WELD|ASSY|LOC-WIP-WELD/.test(combined)
  ) {
    return 'سالن جوشکاری';
  }
  if (proc === 'PAINT' || /رنگ|آبکاری|PAINT|COAT|LOC-WIP-PAINT/.test(combined)) {
    return 'سالن رنگ';
  }
  return 'سالن پرس';
}

function mapRealMoToScheduleItem(
  mo: ManufacturingOrder,
  parts: Part[],
  machines: Machine[],
  overrides: Record<string, MoOpScheduleOverride>,
  todayIdx: number
): MultiPartScheduleItem {
  const matchedPart = parts.find(
    p => p.id === mo.partId || String(p.code || '').trim().toUpperCase() === String(mo.partCode || '').trim().toUpperCase()
  );
  const unitWeightKg = matchedPart?.weightPerUnitKg || 0;
  const sortedOps = [...(mo.operations || [])].sort((a, b) => Number(a.stepNumber) - Number(b.stepNumber));
  const baseTarget = Number(mo.targetQuantity || 0);

  const ops: ScheduledOpStep[] = sortedOps.map((op, idx) => {
    const isFinal = idx === sortedOps.length - 1;
    const stepPlannedTarget = Number(op.plannedQty || baseTarget);
    const machineObj = machines.find(
      m => m.id === op.machineId || m.code === op.machineId || (op.machineCode && m.code === op.machineCode)
    );
    const overrideKey = `${mo.id}::${op.stepNumber}`;
    const ov = overrides[overrideKey];
    const rawOpStatus = String(op.status || '').toUpperCase();
    const goodQty = Number(op.goodOutputQty || 0);
    const waitingQty = Number(op.waitingInputQty || 0);
    const inProgressQty = Number(op.inProgressQty || 0);
    const readyQty = Number(op.readyForTransferQty || 0);
    const nextOp = idx < sortedOps.length - 1 ? sortedOps[idx + 1] : null;
    const nextGoodQty = nextOp ? Number(nextOp.goodOutputQty || 0) : goodQty;
    const nextStationWaiting = nextOp
      ? Number(nextOp.waitingInputQty || 0) + Number(nextOp.inProgressQty || 0)
      : 0;

    const isEffectivelyCompleted =
      rawOpStatus === 'COMPLETED' ||
      (stepPlannedTarget > 0 && goodQty >= stepPlannedTarget && waitingQty + inProgressQty === 0);

    const mappedStatus: ScheduledOpStep['status'] = isEffectivelyCompleted
      ? 'COMPLETED'
      : rawOpStatus === 'ON_HOLD' || rawOpStatus === 'PAUSED'
        ? 'ON_HOLD'
        : rawOpStatus === 'IN_PROGRESS' || inProgressQty > 0 || goodQty > 0
          ? 'IN_PROGRESS'
          : 'PLANNED';

    const resolvedShiftName: 'شیفت صبح' | 'شیفت عصر' | 'شیفت شب' =
      ov?.shiftName ||
      (op.shiftName?.includes('عصر')
        ? 'شیفت عصر'
        : op.shiftName?.includes('شب')
          ? 'شیفت شب'
          : 'شیفت صبح');

    // Real DB station WIP (Single Source of Truth with /api/wip/operations/production and Shop Floor)
    const stationInputWip = Math.max(0, waitingQty + inProgressQty);

    const stationOutputWip =
      readyQty > 0
        ? readyQty
        : isFinal
          ? goodQty
          : Math.max(nextStationWaiting, Math.max(0, goodQty - nextGoodQty));

    const todayDateKey = new Date().toISOString().slice(0, 10);
    const dbStartIso = (op.startDate || op.assignedDate || mo.startDate || todayDateKey).slice(0, 10);
    const resolvedScheduledDate = ov?.scheduledDate || dbStartIso;
    const resolvedEndDate = (op.endDate || mo.dueDate || resolvedScheduledDate).slice(0, 10);
    const derivedDayIndex = (() => {
      const parsed = new Date(`${resolvedScheduledDate}T12:00:00`);
      return Number.isNaN(parsed.getTime()) ? (ov?.scheduledDayIndex ?? todayIdx) : getTodayWorkDayIndex(parsed);
    })();
    const remainingQty = Math.max(0, stepPlannedTarget - goodQty);
    const isCarryover =
      !isEffectivelyCompleted && remainingQty > 0 && resolvedScheduledDate < todayDateKey;
    const carryoverDays = isCarryover
      ? Math.max(
          1,
          Math.floor(
            (new Date(`${todayDateKey}T00:00:00Z`).getTime() -
              new Date(`${resolvedScheduledDate}T00:00:00Z`).getTime()) /
              86400_000,
          ),
        )
      : 0;

    return {
      opId: op.id || `MO-OP-${mo.id}-${op.stepNumber}`,
      opNo: Number(op.stepNumber || (idx + 1) * 10),
      opCode: op.stepCode || `OP${op.stepNumber || (idx + 1) * 10}`,
      opTitle: op.stepName || `مرحله ${op.stepNumber}`,
      stationHall: inferCanonicalStationHall(
        machineObj?.location,
        op.processType,
        op.stepCode,
        op.stepName,
        op.warehouseLocation,
      ),
      machineCode: op.machineCode || machineObj?.code || op.machineId || '—',
      machineName: op.machineName || machineObj?.name || 'ایستگاه کاری',
      dieCode: op.dieMoldName || op.dieMoldId || '—',
      standardRatePerHour:
        Number(op.standardCycleTimeSec || 0) > 0
          ? Math.round(3600 / Number(op.standardCycleTimeSec))
          : 0,
      scheduledDayIndex: derivedDayIndex,
      scheduledDate: resolvedScheduledDate,
      scheduledEndDate: resolvedEndDate,
      isCarryover,
      carryoverDays,
      shiftName: resolvedShiftName,
      basePlannedQty: stepPlannedTarget,
      carriedOverQty: isCarryover ? remainingQty : 0,
      effectiveTargetQty: stepPlannedTarget,
      completedGoodQty: goodQty,
      scrapQty: Number(op.scrapQty || 0),
      wipBufferBeforeOp: stationInputWip,
      wipBufferAfterOp: stationOutputWip,
      isFinalOp: isFinal,
      status: mappedStatus,
    };
  });

  const realIssuedKg = Number(mo.totalIssuedMaterialKg || 0);
  const computedIssuedKg =
    realIssuedKg > 0
      ? Math.round(realIssuedKg * 100) / 100
      : unitWeightKg > 0 && Number(mo.initialInputQuantity || 0) > 0
        ? Math.round(Number(mo.initialInputQuantity || 0) * unitWeightKg * 100) / 100
        : 0;

  return {
    id: `REAL-MO-${mo.id}`,
    moId: mo.id,
    sourceType: 'REAL_MO',
    planId: mo.planId || null,
    planNumber: mo.planNumber || null,
    planSource: mo.planSource || (mo.planId ? 'MPS_PLAN' : 'STANDALONE_MO'),
    startDate: mo.startDate,
    dueDate: mo.dueDate,
    orderCode: mo.moNumber,
    partId: mo.partId,
    partCode: mo.partCode,
    partName: mo.partName,
    carModel: matchedPart?.carModel || 'عمومی',
    partType: matchedPart?.category === 'FINISHED_GOOD' ? 'FINISHED_PRODUCT' : 'SUB_ASSEMBLY',
    parentProductCode: mo.parentMoNumber,
    rawMaterialCode: mo.issuedMaterialCode || '—',
    rawMaterialName:
      mo.issuedMaterialName ||
      (computedIssuedKg > 0 ? 'کلاف / ورق تحویلی به خط تولید' : 'بر اساس BOM و حواله انبار'),
    unitWeightKg,
    weeklyTargetQty: baseTarget,
    rawMaterialIssuedKg: computedIssuedKg,
    warehouseReceivedQty: Number(mo.completedQuantity || 0),
    status: mo.status === 'CANCELLED' ? 'CANCELLED' : 'ACTIVE',
    ops,
  };
}

export const WORK_DAYS = getDynamicWorkDays();

/**
 * فرمول محاسباتی استاندارد موجودی نیمه‌ساخته بین‌ایستگاهی (Enterprise Inter-OP WIP):
 * برای دستورات ساخت واقعی (REAL_MO)، موجودی واقعی پای ایستگاه از دیتابیس (waitingInputQty + inProgressQty) خوانده می‌شود.
 */
export function calculateOpInputWip(item: MultiPartScheduleItem, opIdx: number): number {
  const currentOp = item.ops[opIdx];
  if (item.sourceType === 'REAL_MO' && currentOp && Number.isFinite(currentOp.wipBufferBeforeOp)) {
    return Math.max(0, currentOp.wipBufferBeforeOp);
  }
  if (opIdx === 0) {
    return Math.max(0, item.weeklyTargetQty - (item.ops[0]?.completedGoodQty || 0));
  }
  const prevOp = item.ops[opIdx - 1];
  return Math.max(0, (prevOp?.completedGoodQty || 0) - (currentOp?.completedGoodQty || 0));
}

// برنامه تولید یکپارچه فقط برای خانواده قطعه «براکت ضدسرقت رایانه موتور (ECU)» و زیرفرآیندهای آن
export function buildInitial20PartsSchedule(): MultiPartScheduleItem[] {
  const todayIdx = getTodayWorkDayIndex();
  const nextDayIdx = todayIdx < 7 ? todayIdx + 1 : 1;

  const templates: Array<{
    partId: string;
    code: string;
    name: string;
    car: string;
    type: 'SUB_ASSEMBLY' | 'FINISHED_PRODUCT' | 'SHARED_MOLD_PAIR';
    parent?: string;
    rawCode: string;
    rawName: string;
    weightKg: number;
    target: number;
    opsConfig: Array<{
      opNo: number;
      title: string;
      hall: string;
      machineCode: string;
      machineName: string;
      dieCode: string;
      rate: number;
      day: number;
      shift: 'شیفت صبح' | 'شیفت عصر' | 'شیفت شب';
      done: number;
      scrap: number;
      wipAfter: number;
    }>;
  }> = [
    {
      partId: 'PRT-WIP-ECU-MAIN',
      code: 'WIP-ECU-MAIN-BRK',
      name: 'صفحه براکت اصلی ضدسرقت رایانه موتور',
      car: 'پژو ۲۰۶ / ۲۰۷',
      type: 'SUB_ASSEMBLY',
      parent: 'SAPCO-ASY-ECU-BRK-01',
      rawCode: 'RM-COIL-DC01A-2.0-1140',
      rawName: 'رول ورق روغنی DC01A ضخامت 2.0 عرض 1140 میلیمتر',
      weightKg: 0.95,
      target: 1500,
      opsConfig: [
        { opNo: 10, title: 'برش رول و نواربری ورق DC01A ضخامت ۲', hall: 'سالن بلنکینگ و برش', machineCode: 'SLT-1250-01', machineName: 'خط رول‌بازکن و برش کویل ۱۲۵۰ میلیمتر', dieCode: 'DIE-ECU-BLK-01', rate: 600, day: todayIdx, shift: 'شیفت صبح', done: 1500, scrap: 8, wipAfter: 300 },
        { opNo: 20, title: 'پرس بلنک‌زنی صفحه اصلی براکت ضدسرقت', hall: 'سالن پرس متوسط', machineCode: 'PRS-250-01', machineName: 'پرس مکانیکی کلاچ پنوماتیک ۲۵۰ تن', dieCode: 'DIE-ECU-BLK-01', rate: 350, day: todayIdx, shift: 'شیفت صبح', done: 1200, scrap: 12, wipAfter: 350 },
        { opNo: 30, title: 'پرس خم لبه استاندارد صفحه اصلی', hall: 'سالن پرس متوسط', machineCode: 'PRS-250-01', machineName: 'پرس مکانیکی کلاچ پنوماتیک ۲۵۰ تن', dieCode: 'DIE-ECU-BND-02', rate: 300, day: todayIdx, shift: 'شیفت عصر', done: 850, scrap: 5, wipAfter: 150 },
        { opNo: 40, title: 'پانچ اول و پانچ دوم سوراخ‌کاری شبکه', hall: 'سالن پرس متوسط', machineCode: 'PRS-250-01', machineName: 'پرس مکانیکی کلاچ پنوماتیک ۲۵۰ تن', dieCode: 'DIE-ECU-PNC-03', rate: 300, day: todayIdx, shift: 'شیفت عصر', done: 700, scrap: 3, wipAfter: 100 },
        { opNo: 50, title: 'پرس‌جوش ۱۵ عدد مهره جوشی M6 روی صفحه اصلی', hall: 'سالن جوش و مونتاژ', machineCode: 'WLD-SPOT-01', machineName: 'دستگاه پرس‌جوش نقطه‌ای مقاومتی ۱۰۰KVA', dieCode: 'JIG-ECU-NUT15', rate: 180, day: nextDayIdx, shift: 'شیفت صبح', done: 600, scrap: 2, wipAfter: 600 },
      ],
    },
    {
      partId: 'PRT-WIP-ECU-COMP',
      code: 'WIP-ECU-COMP-BRK',
      name: 'قطعه مکمل براکت ضدسرقت رایانه موتور',
      car: 'پژو ۲۰۶ / ۲۰۷',
      type: 'SUB_ASSEMBLY',
      parent: 'SAPCO-ASY-ECU-BRK-01',
      rawCode: 'RM-COIL-DC01A-2.0-1140',
      rawName: 'رول ورق روغنی DC01A ضخامت 2.0 عرض 1140 میلیمتر',
      weightKg: 0.45,
      target: 1500,
      opsConfig: [
        { opNo: 10, title: 'برش ورق از رول DC01A ضخامت ۲', hall: 'سالن بلنکینگ و برش', machineCode: 'SLT-1250-01', machineName: 'خط رول‌بازکن و برش کویل ۱۲۵۰ میلیمتر', dieCode: 'DIE-CMP-BLK-01', rate: 700, day: todayIdx, shift: 'شیفت صبح', done: 1500, scrap: 5, wipAfter: 400 },
        { opNo: 20, title: 'پرس بلنک‌زنی قطعه مکمل براکت', hall: 'سالن پرس متوسط', machineCode: 'PRS-250-01', machineName: 'پرس مکانیکی کلاچ پنوماتیک ۲۵۰ تن', dieCode: 'DIE-CMP-BLK-01', rate: 400, day: todayIdx, shift: 'شیفت صبح', done: 1100, scrap: 6, wipAfter: 200 },
        { opNo: 30, title: 'خم و پانچ یکپارچه قطعه مکمل', hall: 'سالن پرس متوسط', machineCode: 'PRS-250-01', machineName: 'پرس مکانیکی کلاچ پنوماتیک ۲۵۰ تن', dieCode: 'DIE-CMP-BP-02', rate: 350, day: todayIdx, shift: 'شیفت عصر', done: 900, scrap: 4, wipAfter: 200 },
        { opNo: 40, title: 'پرس‌جوش ۲ عدد پیچ پایه 6*20 روی مکمل', hall: 'سالن جوش و مونتاژ', machineCode: 'WLD-SPOT-01', machineName: 'دستگاه پرس‌جوش نقطه‌ای مقاومتی ۱۰۰KVA', dieCode: 'JIG-CMP-BLT2', rate: 280, day: nextDayIdx, shift: 'شیفت صبح', done: 700, scrap: 1, wipAfter: 700 },
      ],
    },
    {
      partId: 'PRT-FGD-ECU-BRK',
      code: 'SAPCO-ASY-ECU-BRK-01',
      name: 'مجموعه براکت ضدسرقت رایانه موتور با پوشش رنگ کاتافورز ED',
      car: 'پژو ۲۰۶ / ۲۰۷',
      type: 'FINISHED_PRODUCT',
      rawCode: 'WIP-ECU-MAIN-BRK + WIP-ECU-COMP-BRK',
      rawName: 'صفحه براکت اصلی + قطعه مکمل جوشی',
      weightKg: 1.48,
      target: 1500,
      opsConfig: [
        { opNo: 10, title: 'مونتاژ و جوش CO2 اتصال صفحه اصلی و قطعه مکمل', hall: 'سالن جوش و مونتاژ', machineCode: 'WLD-SPOT-01', machineName: 'کابین جوش CO2 و مونتاژ ۱', dieCode: 'JIG-ECU-CO2-ASY', rate: 160, day: todayIdx, shift: 'شیفت عصر', done: 600, scrap: 3, wipAfter: 100 },
        { opNo: 20, title: 'پوشش رنگ کاتافورز (ED) و بسته‌بندی نهایی پالت ساپکو', hall: 'سالن جوش و مونتاژ', machineCode: 'WLD-SPOT-01', machineName: 'خط رنگ کاتافورز ED و بسته‌بندی', dieCode: 'JIG-ECU-CO2-ASY', rate: 300, day: nextDayIdx, shift: 'شیفت عصر', done: 500, scrap: 0, wipAfter: 500 },
      ],
    },
  ];

  return templates.map((tpl, idx) => {
    const opsCount = tpl.opsConfig.length;
    const ops: ScheduledOpStep[] = tpl.opsConfig.map((oc, oIdx) => {
      const prevOpDone = oIdx === 0 ? tpl.target : tpl.opsConfig[oIdx - 1].done;
      const wipBefore = Math.max(0, prevOpDone - oc.done);
      const isFinal = oIdx === opsCount - 1;
      const status: ScheduledOpStep['status'] =
        oc.done >= tpl.target
          ? 'COMPLETED'
          : oc.done > 0
          ? 'IN_PROGRESS'
          : 'PLANNED';

      return {
        opId: `OP-${idx + 1}-${oc.opNo}`,
        opNo: oc.opNo,
        opCode: `OP${oc.opNo}`,
        opTitle: oc.title,
        stationHall: oc.hall,
        machineCode: oc.machineCode,
        machineName: oc.machineName,
        dieCode: oc.dieCode,
        standardRatePerHour: oc.rate,
        scheduledDayIndex: oc.day,
        shiftName: oc.shift,
        basePlannedQty: tpl.target,
        carriedOverQty: 0,
        effectiveTargetQty: tpl.target,
        completedGoodQty: oc.done,
        scrapQty: oc.scrap,
        wipBufferBeforeOp: wipBefore,
        wipBufferAfterOp: oc.wipAfter,
        isFinalOp: isFinal,
        warehouseReceiptDocNumber:
          isFinal && oc.done > 0 ? `DOC-REC-ECU-${101 + idx}` : undefined,
        status,
      };
    });

    const finalOp = ops[ops.length - 1];

    return {
      id: `MPS-ITEM-${idx + 1}`,
      orderCode: idx === 0 ? 'MO-ECU-MAIN-01' : idx === 1 ? 'MO-ECU-COMP-01' : 'MO-ECU-ASY-01',
      partId: tpl.partId,
      partCode: tpl.code,
      partName: tpl.name,
      carModel: tpl.car,
      partType: tpl.type,
      parentProductCode: tpl.parent,
      rawMaterialCode: tpl.rawCode,
      rawMaterialName: tpl.rawName,
      unitWeightKg: tpl.weightKg,
      weeklyTargetQty: tpl.target,
      rawMaterialIssuedKg: Math.round(tpl.target * tpl.weightKg),
      warehouseReceivedQty: finalOp ? finalOp.completedGoodQty : 0,
      ops,
    };
  });
}

export const ErpProductionWorkbenchView: React.FC<ErpProductionWorkbenchViewProps> = ({
  parts,
  routings = [],
  machines = [],
  balances = [],
  initialModuleTab = 'MULTI_PART_SCHEDULER',
  onModuleTabChange,
  onOpenVouchers,
  onRefreshData,
  initialMoId = null,
  onMoSelect,
}) => {
  // Major Operational Sub-Modules
  const router = useErpRouter();
  const auditAction = useAuditAction();
  const { requestConfirm } = useEnterpriseUx();
  const [liveBoms, setLiveBoms] = useState<AdvancedBomDefinition[]>([]);
  const [liveStdOperations, setLiveStdOperations] = useState<OperationDefinition[]>([]);
  const [customNewOps, setCustomNewOps] = useState<
    Array<{
      opNo: number;
      code: string;
      name: string;
      hall: string;
      machineCode: string;
      machineName: string;
      ratePerHour: number;
      dayIndex: number;
      startDate?: string;
      endDate?: string;
      enabled: boolean;
    }>
  >([]);
  const [isVisualMoGuideOpen, setIsVisualMoGuideOpen] = useState(false);
  const [hideCompletedOrders, setHideCompletedOrders] = useState(false);
  const {
    isExpanded: isSchedExpanded,
    toggle: toggleSchedExpanded,
    expandAll: expandAllSched,
    collapseAll: collapseAllSched,
    expandedCount: schedExpandedCount,
  } = usePersistedExpandMap('erp_workbench_sched_cards', {});
  const {
    isExpanded: isWipCardExpanded,
    toggle: toggleWipCardExpanded,
    expandAll: expandAllWipCards,
    collapseAll: collapseAllWipCards,
    expandedCount: wipExpandedCount,
  } = usePersistedExpandMap('erp_workbench_wip_cards', {});

  useEffect(() => {
    const loadDynamicConfigs = async () => {
      try {
        const [bomRes, opRes] = await Promise.all([fetch('/api/production/boms'), fetch('/api/operations')]);
        const [bomJson, opJson] = await Promise.all([bomRes.json(), opRes.json()]);
        if (bomJson.success && Array.isArray(bomJson.data)) {
          setLiveBoms(bomJson.data);
        }
        if (opJson.success && Array.isArray(opJson.data)) {
          const opsList: OperationDefinition[] = opJson.data;
          setLiveStdOperations(opsList);
          setCustomNewOps(prev =>
            prev.length > 0
              ? prev
              : opsList.slice(0, 6).map((op, idx) => ({
                  opNo: (idx + 1) * 10,
                  code: op.code || `OP${(idx + 1) * 10}`,
                  name: op.name,
                  hall: 'سالن تولید',
                  machineCode: machines[0]?.code || 'PRS-250T-01',
                  machineName: machines[0]?.name || 'ماشین اختصاصی',
                  ratePerHour: op.cycleTimeSec > 0 ? Math.round(3600 / op.cycleTimeSec) : 350,
                  dayIndex: Math.min(5, idx + 1),
                  startDate: new Date().toISOString().slice(0, 10),
                  endDate: new Date(Date.now() + Math.min(5, idx + 1) * 86400000).toISOString().slice(0, 10),
                  enabled: idx < 3,
                })),
          );
        }
      } catch {
        // fallback cleanly
      }
    };
    loadDynamicConfigs();
    window.addEventListener('kpims-master-data-updated', loadDynamicConfigs);
    return () => window.removeEventListener('kpims-master-data-updated', loadDynamicConfigs);
  }, []);

  const resolveBomSubComponents = (partId?: string, partCode?: string) => {
    const codeUpper = String(partCode || '').trim().toUpperCase();
    const matchedBom = liveBoms.find(
      b =>
        b.assemblyPartId === partId ||
        String(b.assemblyPartCode || '').trim().toUpperCase() === codeUpper,
    );
    if (!matchedBom || !matchedBom.components?.length) return [];
    return matchedBom.components
      .filter(c => c.subMoRequired || c.componentType === 'WIP_SUB_PART' || c.componentType === 'RAW_SHEET')
      .map(c => ({
        name: c.componentPartName,
        qtyPerParent: c.quantityPerAssembly || 1,
        unit: c.unit === 'PCS' ? 'عدد' : c.unit,
        stage: `مرحله ${c.stageJoinedStepNumber || 30}`,
      }));
  };
  const [activeModuleTab, setActiveModuleTab] = useState<ProductionWorkbenchSubTab>(() => {
    if (router.route.tab === 'production' && router.route.productionModuleTab) {
      return router.route.productionModuleTab;
    }
    return initialModuleTab;
  });

  useEffect(() => {
    if (router.route.tab === 'production' && router.route.productionModuleTab) {
      if (router.route.productionModuleTab !== activeModuleTab) {
        setActiveModuleTab(router.route.productionModuleTab);
      }
    }
  }, [router.route.tab, router.route.productionModuleTab]);

  useEffect(() => {
    if (initialModuleTab && !router.route.productionModuleTab) {
      setActiveModuleTab(initialModuleTab);
    }
  }, [initialModuleTab]);

  const handleSelectModuleTab = (tab: ProductionWorkbenchSubTab) => {
    setActiveModuleTab(tab);
    router.setProductionSubTab(tab);
    if (onModuleTabChange) onModuleTabChange(tab);
  };

  // Real Manufacturing Orders loaded from /api/wip/manufacturing-orders (Single Source of Truth)
  const [realMoOrders, setRealMoOrders] = useState<ManufacturingOrder[]>([]);
  const [moScheduleOverrides, setMoScheduleOverrides] = useState<Record<string, MoOpScheduleOverride>>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY_MO_SCHEDULE_OVERRIDES);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {
      // ignore
    }
    return {};
  });

  const fetchRealManufacturingOrders = React.useCallback(async () => {
    try {
      const res = await fetch('/api/wip/manufacturing-orders');
      const json = await res.json();
      if (res.ok && json?.success && Array.isArray(json.data)) {
        setRealMoOrders(json.data);
      }
    } catch {
      // keep existing realMoOrders on transient error
    }
  }, []);

  useEffect(() => {
    fetchRealManufacturingOrders();
    const handleSync = () => {
      fetchRealManufacturingOrders();
    };
    window.addEventListener('kpims-master-data-updated', handleSync);
    window.addEventListener('kpims-wip-updated', handleSync);
    return () => {
      window.removeEventListener('kpims-master-data-updated', handleSync);
      window.removeEventListener('kpims-wip-updated', handleSync);
    };
  }, [fetchRealManufacturingOrders]);

  useEffect(() => {
    void fetchRealManufacturingOrders();
  }, [activeModuleTab, fetchRealManufacturingOrders]);

  const handleUnifiedRefresh = React.useCallback(() => {
    void fetchRealManufacturingOrders();
    onRefreshData?.();
  }, [fetchRealManufacturingOrders, onRefreshData]);

  // User-created local draft schedules only — NEVER seed fake ECU demo schedules or auto-fabricate from routings
  const [localDraftItems, setLocalDraftItems] = useState<MultiPartScheduleItem[]>(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY_MULTI_OP_APS);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const cleaned = parsed
            .filter((item: MultiPartScheduleItem) => !isLegacyPhantomScheduleItem(item))
            .map((item: MultiPartScheduleItem) => ({
              ...item,
              sourceType: 'LOCAL_DRAFT' as const,
            }));
          if (cleaned.length !== parsed.length) {
            window.localStorage.setItem(STORAGE_KEY_MULTI_OP_APS, JSON.stringify(cleaned));
          }
          return cleaned;
        }
      }
    } catch {
      // ignore
    }
    return [];
  });

  // Update metadata of existing local draft schedules if part info changes in Master Data (without inventing new items)
  useEffect(() => {
    if (!parts || parts.length === 0) return;
    setLocalDraftItems(prev => {
      if (prev.length === 0) return prev;
      let changed = false;
      const partsById = new Map(parts.map(p => [p.id, p]));
      const partsByCode = new Map(parts.map(p => [String(p.code || '').trim().toUpperCase(), p]));

      const updated = prev.map(item => {
        const matchedPart =
          partsById.get(item.partId) || partsByCode.get(String(item.partCode || '').trim().toUpperCase());
        if (!matchedPart) return item;
        if (
          item.partName !== matchedPart.name ||
          item.partCode !== matchedPart.code ||
          (matchedPart.carModel && item.carModel !== matchedPart.carModel) ||
          (matchedPart.weightPerUnitKg && item.unitWeightKg !== matchedPart.weightPerUnitKg)
        ) {
          changed = true;
          return {
            ...item,
            partId: matchedPart.id,
            partName: matchedPart.name,
            partCode: matchedPart.code,
            carModel: matchedPart.carModel || item.carModel,
            unitWeightKg: matchedPart.weightPerUnitKg || item.unitWeightKg,
          };
        }
        return item;
      });

      if (changed) {
        try {
          window.localStorage.setItem(STORAGE_KEY_MULTI_OP_APS, JSON.stringify(updated));
        } catch {
          // ignore
        }
      }
      return changed ? updated : prev;
    });
  }, [parts]);

  // Unified Schedule Items: Real PostgreSQL/WIP Manufacturing Orders FIRST, followed by any user-created local drafts
  const scheduleItems = useMemo<MultiPartScheduleItem[]>(() => {
    const todayIdx = getTodayWorkDayIndex();
    const mappedRealMos = realMoOrders.map(mo =>
      mapRealMoToScheduleItem(mo, parts, machines, moScheduleOverrides, todayIdx)
    );
    const realMoCodes = new Set(mappedRealMos.map(m => String(m.orderCode || '').trim().toUpperCase()));
    const dedupedDrafts = localDraftItems.filter(
      d => !realMoCodes.has(String(d.orderCode || '').trim().toUpperCase())
    );
    return [...mappedRealMos, ...dedupedDrafts];
  }, [realMoOrders, parts, machines, moScheduleOverrides, localDraftItems]);

  // Filters & Search for Scalability (when data is large)
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedCarFilter, setSelectedCarFilter] = useState<string>('ALL');
  const [selectedHallFilter, setSelectedHallFilter] = useState<string>('ALL');
  const [selectedStatusScope, setSelectedStatusScope] = useState<'ALL' | 'ACTIVE' | 'IN_PROGRESS' | 'PLANNED' | 'COMPLETED'>('ALL');
  const [filterOpBySelectedDate, setFilterOpBySelectedDate] = useState<boolean>(false);
  const persistedWb = useMemo(() => readPersistedProductionWorkbenchState(), []);
  const [selectedCalendarDate, setSelectedCalendarDate] = useState<string>(
    () => persistedWb?.selectedCalendarDate || new Date().toISOString().slice(0, 10),
  );
  const [includeCarryoverInDaily, setIncludeCarryoverInDaily] = useState<boolean>(
    () => persistedWb?.includeCarryoverInDaily ?? true,
  );
  const [selectedDayFilter, setSelectedDayFilter] = useState<number>(() => {
    const initialIso = persistedWb?.selectedCalendarDate;
    if (initialIso) {
      const parsed = new Date(`${initialIso}T12:00:00`);
      if (!Number.isNaN(parsed.getTime())) return getTodayWorkDayIndex(parsed);
    }
    return getTodayWorkDayIndex();
  }); // Synced with selectedCalendarDate
  const [selectedShiftFilter, setSelectedShiftFilter] = useState<string>(
    () => persistedWb?.selectedShiftFilter || 'ALL',
  );
  const [currentPage, setCurrentPage] = useState<number>(1);
  const pageSize = 10;

  useEffect(() => {
    savePersistedProductionWorkbenchState({
      selectedCalendarDate,
      selectedShiftFilter,
      includeCarryoverInDaily,
    });
  }, [selectedCalendarDate, selectedShiftFilter, includeCarryoverInDaily]);

  // Sync OP / PP workbench filters to active Activity Track entry
  useEffect(() => {
    const hasCustom =
      Boolean(searchQuery.trim()) ||
      selectedCarFilter !== 'ALL' ||
      selectedHallFilter !== 'ALL' ||
      selectedStatusScope !== 'ALL' ||
      filterOpBySelectedDate ||
      hideCompletedOrders ||
      selectedShiftFilter !== 'ALL';
    if (!hasCustom) return;
    updateActivityFilters('production_workbench', {
      searchQuery,
      selectedCarFilter,
      selectedHallFilter,
      selectedStatusScope,
      filterOpBySelectedDate,
      selectedCalendarDate,
      hideCompletedOrders,
      selectedShiftFilter,
    });
  }, [
    searchQuery,
    selectedCarFilter,
    selectedHallFilter,
    selectedStatusScope,
    filterOpBySelectedDate,
    selectedCalendarDate,
    hideCompletedOrders,
    selectedShiftFilter,
  ]);

  // Restore exact OP / PP filters when jumping back/forward via Activity Track
  useEffect(() => {
    const handleRestore = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.filterScope !== 'production_workbench' || !detail?.filtersSnapshot) return;
      const f = detail.filtersSnapshot;
      if (typeof f.searchQuery === 'string') setSearchQuery(f.searchQuery);
      if (f.selectedCarFilter !== undefined) setSelectedCarFilter(f.selectedCarFilter);
      if (f.selectedHallFilter !== undefined) setSelectedHallFilter(f.selectedHallFilter);
      if (f.selectedStatusScope !== undefined) setSelectedStatusScope(f.selectedStatusScope);
      if (typeof f.filterOpBySelectedDate === 'boolean') setFilterOpBySelectedDate(f.filterOpBySelectedDate);
      if (typeof f.selectedCalendarDate === 'string') setSelectedCalendarDate(f.selectedCalendarDate);
      if (typeof f.hideCompletedOrders === 'boolean') setHideCompletedOrders(f.hideCompletedOrders);
      if (f.selectedShiftFilter !== undefined) setSelectedShiftFilter(f.selectedShiftFilter);
    };
    window.addEventListener(ACTIVITY_RESTORE_FILTERS_EVENT, handleRestore);
    return () => window.removeEventListener(ACTIVITY_RESTORE_FILTERS_EVENT, handleRestore);
  }, []);

  const handleSelectCalendarDate = (isoDate: string) => {
    const clean = (isoDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    setSelectedCalendarDate(clean);
    const parsed = new Date(`${clean}T12:00:00`);
    if (!Number.isNaN(parsed.getTime())) {
      setSelectedDayFilter(getTodayWorkDayIndex(parsed));
    }
  };

  // Modal / Drawer State for Logging OP Production, Roll-Forward & Warehouse Auto-Receipt
  const [activeLogContext, setActiveLogContext] = useState<{
    partItem: MultiPartScheduleItem;
    opStep: ScheduledOpStep;
  } | null>(null);
  const [logGoodInput, setLogGoodInput] = useState<string>('');
  const [logShiftGoodInput, setLogShiftGoodInput] = useState<string>('0');
  const [logInputMode, setLogInputMode] = useState<'SHIFT_PRODUCTION' | 'CUMULATIVE_TOTAL'>('SHIFT_PRODUCTION');
  const [logScrapInput, setLogScrapInput] = useState<string>('0');
  const [logRunTimeMinutes, setLogRunTimeMinutes] = useState<string>('60');
  const [logDowntimeMinutes, setLogDowntimeMinutes] = useState<string>('0');
  const [logOperatorName, setLogOperatorName] = useState<string>('');
  const [workbenchOperators, setWorkbenchOperators] = useState<Array<{ id: string; fullName: string; personnelCode?: string; active?: boolean }>>([]);
  const [logMachineCode, setLogMachineCode] = useState<string>('');
  const [logShiftName, setLogShiftName] = useState<string>('شیفت صبح');
  const [logProductionDate, setLogProductionDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [logIdempotencyKey, setLogIdempotencyKey] = useState<string>('');
  const [rollForwardToDay, setRollForwardToDay] = useState<number>(2);
  const [isPostingReceipt, setIsPostingReceipt] = useState<boolean>(false);
  const [loadMatModalContext, setLoadMatModalContext] = useState<{
    partItem: MultiPartScheduleItem;
    opStep?: ScheduledOpStep;
  } | null>(null);
  const [completeOpTarget, setCompleteOpTarget] = useState<CompleteOperationTarget | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/operators')
      .then(r => r.json())
      .then(json => {
        if (active && json.success && Array.isArray(json.data)) {
          setWorkbenchOperators(json.data.filter((o: any) => o.active !== false));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Slide-Over Drawer State for Interactive Drill-Down Across All Reports & OEE Metrics
  const [drillDownContext, setDrillDownContext] = useState<{
    title: string;
    metricLabel: string;
    metricValue: string | number;
    description: string;
    filterBadge?: string;
    records: Array<{
      orderCode: string;
      partName: string;
      partCode: string;
      carModel: string;
      opCode: string;
      opTitle: string;
      machineName: string;
      machineCode: string;
      stationHall: string;
      dieCode: string;
      shiftName: string;
      dayName: string;
      targetQty: number;
      completedGoodQty: number;
      wipQty: number;
      scrapQty: number;
      status: string;
      receiptDocNumber?: string;
      isFinalOp?: boolean;
    }>;
  } | null>(null);
  const [drillDownSearch, setDrillDownSearch] = useState<string>('');

  // Manufacturing Order Visual Timeline Modal
  const [activeTimelineOrder, setActiveTimelineOrder] = useState<MultiPartScheduleItem | null>(null);
  const [isTimelineModalOpen, setIsTimelineModalOpen] = useState<boolean>(false);

  useEffect(() => {
    if (initialMoId) {
      const match = scheduleItems.find(s => s.orderCode === initialMoId || s.id === initialMoId);
      if (match) {
        setActiveTimelineOrder(match);
        setIsTimelineModalOpen(true);
      }
    }
  }, [initialMoId, scheduleItems]);

  // Modal for Roll-Forward remaining quota to next shift/day
  const [rollForwardModalContext, setRollForwardModalContext] = useState<{
    partItem: MultiPartScheduleItem;
    op: ScheduledOpStep;
    remainingQty: number;
  } | null>(null);
  const [rfTargetDay, setRfTargetDay] = useState<number>(2);
  const [rfTargetDate, setRfTargetDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [rfTargetShift, setRfTargetShift] = useState<'شیفت صبح' | 'شیفت عصر' | 'شیفت شب'>('شیفت عصر');
  const [rfQuantity, setRfQuantity] = useState<number>(0);
  const [rfReason, setRfReason] = useState<string>('پایان ساعت کار شیفت و تکمیل نشدن تیراژ');
  const [rfNotes, setRfNotes] = useState<string>('');

  const handleOpenRollForwardModal = (partItem: MultiPartScheduleItem, op: ScheduledOpStep) => {
    const remaining = Math.max(0, op.effectiveTargetQty - op.completedGoodQty);
    setRollForwardModalContext({ partItem, op, remainingQty: remaining });
    setRfQuantity(remaining);
    const baseDateStr = op.scheduledDate || new Date().toISOString().slice(0, 10);
    const nextDt = new Date(`${baseDateStr}T12:00:00`);
    nextDt.setDate(nextDt.getDate() + 1);
    const nextIso = Number.isNaN(nextDt.getTime())
      ? new Date(Date.now() + 86400_000).toISOString().slice(0, 10)
      : nextDt.toISOString().slice(0, 10);
    setRfTargetDate(nextIso);
    setRfTargetDay(getTodayWorkDayIndex(new Date(`${nextIso}T12:00:00`)));
    setRfTargetShift(op.shiftName === 'شیفت صبح' ? 'شیفت عصر' : 'شیفت صبح');
    setRfReason('پایان ساعت کار شیفت و تکمیل نشدن تیراژ');
    setRfNotes('');
  };

  const handleExecuteRollForward = async () => {
    if (!rollForwardModalContext) return;
    const { partItem, op, remainingQty } = rollForwardModalContext;
    const qtyToRoll = Math.min(remainingQty, Math.max(1, rfQuantity));
    const targetIso = rfTargetDate || new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
    const targetDayIdx = getTodayWorkDayIndex(new Date(`${targetIso}T12:00:00`));

    if (partItem.sourceType === 'REAL_MO' && op.opId && !op.opId.startsWith('MO-OP-')) {
      try {
        await fetch(`/api/wip/operations/${encodeURIComponent(op.opId)}/schedule`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            startDate: targetIso,
            shiftName: rfTargetShift,
            notes: `${rfReason} ${rfNotes ? `(${rfNotes})` : ''}`,
          }),
        });
      } catch {
        // continue with optimistic state update
      }
    }

    const nextSchedule = scheduleItems.map(item => {
      if (item.id !== partItem.id) return item;
      return {
        ...item,
        ops: item.ops.map(o => {
          if (o.opId !== op.opId) return o;
          const hist = {
            fromShift: o.shiftName,
            toShift: rfTargetShift,
            fromDay: o.scheduledDayIndex,
            toDay: targetDayIdx,
            fromDate: o.scheduledDate,
            toDate: targetIso,
            quantity: qtyToRoll,
            reason: `${rfReason} ${rfNotes ? `(${rfNotes})` : ''}`,
            timestamp: new Date().toISOString(),
          };
          return {
            ...o,
            carriedOverQty: (o.carriedOverQty || 0) + qtyToRoll,
            scheduledDayIndex: targetDayIdx,
            scheduledDate: targetIso,
            shiftName: rfTargetShift,
            status: 'ROLLED_FORWARD' as const,
            rollForwardHistory: [...(o.rollForwardHistory || []), hist],
          };
        }),
      };
    });

    saveSchedule(nextSchedule);
    if (partItem.sourceType === 'REAL_MO') {
      void fetchRealManufacturingOrders();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
    }
    setRollForwardModalContext(null);
    setToastNotice({
      type: 'success',
      title: `مانده تیراژ (${formatNumber(qtyToRoll)} عدد) به تاریخ ${formatToJalali(targetIso)} منتقل شد`,
      detail: `انتقال به تاریخ ${formatToJalali(targetIso)} (${rfTargetShift}) در پایگاه داده ثبت و در کارگاه همگام‌سازی گردید.`,
    });
  };

  // Modal for Mandatory Pause / Hold of a Work Order Operation (Dynamic MasterItem)
  const [holdModalContext, setHoldModalContext] = useState<{
    partItem: MultiPartScheduleItem;
    op: ScheduledOpStep;
  } | null>(null);
  const [holdReasonCode, setHoldReasonCode] = useState<string>('DIE_BREAKDOWN');
  const [holdReasonText, setHoldReasonText] = useState<string>('شکستگی یا گیر سنبه و ماتریس قالب (نیاز به قالب‌سازی)');
  const [holdDescription, setHoldDescription] = useState<string>('');
  const [holdEstimatedMinutes, setHoldEstimatedMinutes] = useState<number>(30);

  const handleOpenHoldModal = (partItem: MultiPartScheduleItem, op: ScheduledOpStep) => {
    setHoldModalContext({ partItem, op });
    setHoldReasonCode('DIE_BREAKDOWN');
    setHoldReasonText('شکستگی یا گیر سنبه و ماتریس قالب (نیاز به قالب‌سازی)');
    setHoldDescription('');
    setHoldEstimatedMinutes(30);
  };

  const handleConfirmHold = () => {
    if (!holdModalContext) return;
    const { partItem, op } = holdModalContext;
    const reasonLabel = holdReasonText || holdReasonCode;

    // 1. Update schedule step status to ON_HOLD
    const nextSchedule = scheduleItems.map(item => {
      if (item.id !== partItem.id) return item;
      return {
        ...item,
        ops: item.ops.map(o => {
          if (o.opId !== op.opId) return o;
          return {
            ...o,
            status: 'ON_HOLD' as const,
            holdReasonCode,
            holdReasonText: `${reasonLabel}${holdDescription ? ` - ${holdDescription}` : ''}`,
            holdTimestamp: new Date().toISOString(),
          };
        }),
      };
    });

    saveSchedule(nextSchedule);

    // 2. Automatically log a real downtime event into kpims_dynamic_machine_downtimes_v2
    try {
      const rawDt = localStorage.getItem('kpims_dynamic_machine_downtimes_v2');
      const curDt = rawDt ? JSON.parse(rawDt) : [];
      const now = new Date();
      const newDtEntry = {
        id: `DT-${Date.now()}`,
        machineCode: op.machineCode,
        category: 'UNPLANNED_BREAKDOWN' as any,
        durationMinutes: holdEstimatedMinutes || 30,
        startHour: `${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`,
        reason: `${op.opCode} (${partItem.partName}): ${reasonLabel}${holdDescription ? ` | ${holdDescription}` : ''}`,
        correctiveAction: 'دستور کار فریز گردید تا عیب فنی رفع شود.',
        loggedAt: now.toISOString(),
      };
      localStorage.setItem('kpims_dynamic_machine_downtimes_v2', JSON.stringify([newDtEntry, ...curDt]));
    } catch {
      // ignore
    }

    setHoldModalContext(null);
    setToastNotice({
      type: 'warning',
      title: `دستور کار مرحله ${op.opCode} روی «${op.machineName}» متوقف موقت (Hold) شد`,
      detail: `علت ثبت‌شده: «${reasonLabel}». زمان توقف در شاخص OEE و گزارش توقفات ثبت گردید.`,
    });
  };

  const handleResumeOrder = (partItem: MultiPartScheduleItem, op: ScheduledOpStep) => {
    auditAction.requestAuditAction({
      title: 'راه‌اندازی مجدد خط و لغو توقف (Resume)',
      actionSummary: `رفع توقف موقت روی دستگاه «${op.machineName}» برای قطعه «${partItem.partName}» (مرحله ${op.opCode} - دستور ${partItem.orderCode}) و تغییر وضعیت به در جریان (IN_PROGRESS)`,
      entityName: 'ScheduledOpStep',
      entityId: `${partItem.orderCode}-${op.opCode}`,
      actionType: 'RESUME_OPERATION',
      confirmButtonText: 'تایید راه‌اندازی و ثبت ممیزی',
      onConfirm: async (reason: string) => {
        const nextSchedule = scheduleItems.map(item => {
          if (item.id !== partItem.id) return item;
          return {
            ...item,
            ops: item.ops.map(o => {
              if (o.opId !== op.opId) return o;
              return {
                ...o,
                status: 'IN_PROGRESS' as const,
                holdTimestamp: undefined,
              };
            }),
          };
        });
        saveSchedule(nextSchedule);
        setToastNotice({
          type: 'success',
          title: `تولید روی دستگاه «${op.machineName}» مجدداً راه‌اندازی شد`,
          detail: `وضعیت دستور کار مرحله ${op.opCode} به «در جریان» بازگردانده شد. دلیل ممیزی: «${reason}».`,
        });
      },
    });
  };

  const handleChangeOpStatusAudit = (
    partItem: MultiPartScheduleItem,
    op: ScheduledOpStep,
    targetStatus: ScheduledOpStep['status']
  ) => {
    const statusLabels: Record<ScheduledOpStep['status'], string> = {
      PLANNED: 'برنامه‌ریزی‌شده',
      IN_PROGRESS: 'در جریان تولید',
      ON_HOLD: 'توقف موقت',
      COMPLETED: 'تکمیل‌شده',
      ROLLED_FORWARD: 'انتقال به شیفت بعد',
    };

    auditAction.requestAuditAction({
      title: `تغییر وضعیت مرحله ${op.opCode} قطعه ${partItem.partName}`,
      actionSummary: `تغییر وضعیت عملیات مرحله ${op.opCode} روی «${op.machineName}» از «${statusLabels[op.status]}» به «${statusLabels[targetStatus]}» برای دستور ساخت ${partItem.orderCode}`,
      entityName: 'ScheduledOpStep',
      entityId: `${partItem.orderCode}-${op.opCode}`,
      actionType: 'STATUS_CHANGE',
      isDestructive: targetStatus === 'ON_HOLD',
      confirmButtonText: 'تایید تغییر وضعیت و ثبت در ممیزی',
      onConfirm: async (reason: string) => {
        const nextSchedule = scheduleItems.map(item => {
          if (item.id !== partItem.id) return item;
          return {
            ...item,
            ops: item.ops.map(o => {
              if (o.opId !== op.opId) return o;
              return {
                ...o,
                status: targetStatus,
                holdTimestamp: targetStatus === 'ON_HOLD' ? new Date().toISOString() : undefined,
              };
            }),
          };
        });
        saveSchedule(nextSchedule);
        setToastNotice({
          type: 'info',
          title: `وضعیت مرحله ${op.opCode} به ${statusLabels[targetStatus]} تغییر یافت`,
          detail: `تغییر وضعیت در زمان‌بندی اعمال شد. دلیل ثبت‌شده در ممیزی: «${reason}».`,
        });
      },
    });
  };

  // Unified raw operational records across all parts and operations for live drill-down
  const allRawRecords = useMemo(() => {
    const list: Array<{
      orderCode: string;
      partName: string;
      partCode: string;
      carModel: string;
      opCode: string;
      opTitle: string;
      machineName: string;
      machineCode: string;
      stationHall: string;
      dieCode: string;
      shiftName: string;
      dayName: string;
      scheduledDate: string;
      scheduledEndDate: string;
      targetQty: number;
      completedGoodQty: number;
      wipQty: number;
      scrapQty: number;
      status: string;
      receiptDocNumber?: string;
      isFinalOp?: boolean;
      isCarryover?: boolean;
    }> = [];

    const todayIso = new Date().toISOString().slice(0, 10);
    scheduleItems.forEach(item => {
      item.ops.forEach((op, oIdx) => {
        const dayObj = WORK_DAYS.find(d => d.index === op.scheduledDayIndex);
        const computedWip =
          item.sourceType === 'REAL_MO'
            ? Math.max(0, op.wipBufferBeforeOp)
            : oIdx === 0
            ? Math.max(0, item.weeklyTargetQty - op.completedGoodQty)
            : Math.max(0, item.ops[oIdx - 1].completedGoodQty - op.completedGoodQty);
        const opDate = (op.scheduledDate || item.startDate || todayIso).slice(0, 10);
        const opEndDate = (op.scheduledEndDate || item.dueDate || opDate).slice(0, 10);

        list.push({
          orderCode: item.orderCode,
          partName: item.partName,
          partCode: item.partCode,
          carModel: item.carModel,
          opCode: op.opCode,
          opTitle: op.opTitle,
          machineName: op.machineName,
          machineCode: op.machineCode,
          stationHall: op.stationHall,
          dieCode: op.dieCode,
          shiftName: op.shiftName,
          dayName: dayObj ? dayObj.shortName : `روز ${op.scheduledDayIndex}`,
          scheduledDate: opDate,
          scheduledEndDate: opEndDate,
          targetQty: op.effectiveTargetQty,
          completedGoodQty: op.completedGoodQty,
          wipQty: computedWip,
          scrapQty: op.scrapQty,
          status: op.status,
          receiptDocNumber: op.warehouseReceiptDocNumber,
          isFinalOp: op.isFinalOp,
          isCarryover: op.isCarryover || op.carriedOverQty > 0,
        });
      });
    });

    return list;
  }, [scheduleItems]);

  // Modal for Adding a New Part with Custom Multi-OP Staggered Schedule
  const [isAddPartModalOpen, setIsAddPartModalOpen] = useState<boolean>(false);
  const [newPartCode, setNewPartCode] = useState<string>('');
  const [newPartTargetQty, setNewPartTargetQty] = useState<number>(1000);
  const [newPartOp1Day, setNewPartOp1Day] = useState<number>(1);
  const [newPartOp2Day, setNewPartOp2Day] = useState<number>(1);
  const [newPartOp3Day, setNewPartOp3Day] = useState<number>(2);
  const [newPartOp4Day, setNewPartOp4Day] = useState<number>(2);
  const [customStepDays, setCustomStepDays] = useState<Record<number, number>>({});
  const [customStepRanges, setCustomStepRanges] = useState<Record<number, { startDate: string; endDate: string }>>({});

  // Pre-flight WIP inspection modal state for Multi-OP schedule (Tree View)
  const [inspectingPreflightOrder, setInspectingPreflightOrder] = useState<HighwayPartScenario | null>(null);
  const [pendingNewItem, setPendingNewItem] = useState<MultiPartScheduleItem | null>(null);
  const [pendingRealMoDraft, setPendingRealMoDraft] = useState<{
    partId: string;
    partCode: string;
    partName: string;
    routingId: string;
    targetQuantity: number;
    stepDayMap: Record<number, number>;
  } | null>(null);
  const [isIssuingNewMo, setIsIssuingNewMo] = useState<boolean>(false);

  // Sync create-mo and wip-check modal state with URL router
  useEffect(() => {
    if (router.route.modal === 'create-mo') {
      setIsAddPartModalOpen(true);
      if (router.route.modalPartId) {
        setNewPartCode(router.route.modalPartId);
      }
    } else if (router.route.modal === 'wip-check') {
      if (!inspectingPreflightOrder) {
        const targetMo =
          scheduleItems.find(
            s =>
              s.orderCode === router.route.modalOrderId ||
              s.partCode === router.route.modalPartId ||
              s.partId === router.route.modalPartId
          ) || scheduleItems[0];
        if (targetMo) {
          const scenario: HighwayPartScenario = {
            id: targetMo.id,
            orderCode: targetMo.orderCode,
            productionBatchCode: `BCH-${targetMo.orderCode.replace('MO-', '')}`,
            partId: targetMo.partId,
            partCode: targetMo.partCode,
            partName: targetMo.partName,
            carModel: targetMo.carModel,
            customerName: 'ساپکو',
            orderQty: targetMo.weeklyTargetQty,
            unitWeightKg: targetMo.unitWeightKg,
            scrapAllowancePct: 2,
            rawMaterialCode: targetMo.rawMaterialCode,
            rawMaterialName: targetMo.rawMaterialName,
            warehouseAvailableKg: 1200,
            bomSubComponents: resolveBomSubComponents(targetMo.partId, targetMo.partCode),
            operations: targetMo.ops.map(o => ({
              stepCode: o.opCode,
              stepName: o.opTitle,
              hall: o.stationHall,
              machineName: o.machineName,
              dieName: o.dieCode,
              cycleTimeSec: o.standardRatePerHour > 0 ? Math.round(3600 / o.standardRatePerHour) : 25,
              completedGood: o.completedGoodQty,
              scrapQty: o.scrapQty,
              isFinal: o.isFinalOp,
            })),
            notes: 'ارزیابی موازنه WIP و قطعات پیش‌ساخته قبل از صدور نهایی دستور کار',
          };
          setInspectingPreflightOrder(scenario);
        }
      }
    } else {
      if (isAddPartModalOpen && router.route.modal === null) {
        setIsAddPartModalOpen(false);
      }
      if (inspectingPreflightOrder && router.route.modal === null) {
        setInspectingPreflightOrder(null);
      }
    }
  }, [router.route.modal, router.route.modalOrderId, router.route.modalPartId, scheduleItems]);

  // Dynamic lookup of user's defined routing for the currently selected part
  const selectedPartRouting = useMemo(() => {
    if (!newPartCode) return null;
    const foundPart = parts.find(p => p.code === newPartCode || p.id === newPartCode);
    return routings.find(
      r =>
        (foundPart && (r.partId === foundPart.id || r.partCode === foundPart.code)) ||
        r.partCode === newPartCode ||
        (foundPart && r.partName === foundPart.name)
    );
  }, [newPartCode, parts, routings]);

  // Modal for Editing an Existing Scheduled Part (ویرایش برنامه تولید قطعه بر اساس استاندارد ERPNext / Odoo)
  const [editingPlanItem, setEditingPlanItem] = useState<MultiPartScheduleItem | null>(null);
  const [editPartTargetQty, setEditPartTargetQty] = useState<number>(1000);
  const [editPartOrderCode, setEditPartOrderCode] = useState<string>('');

  // Permanent Delete Handler for Both Real MOs (with automatic rollback) and Local Draft Schedule Items
  const handleDeleteScheduleItem = (item: MultiPartScheduleItem) => {
    if (item.sourceType === 'REAL_MO' && item.moId) {
      requestConfirm({
        title: `تأیید حذف دستور ساخت واقعی «${item.orderCode}»`,
        message: `آیا از حذف کامل دستور ساخت «${item.orderCode}» برای قطعه «${item.partName} (${item.partCode})» و بازگشت خودکار موجودی مواد مصرفی به انبار اطمینان دارید؟`,
        confirmLabel: 'تأیید حذف دستور ساخت و بازگشت موجودی',
        variant: 'danger',
        onConfirm: async () => {
          try {
            const res = await fetch(`/api/wip/manufacturing-orders/${encodeURIComponent(item.moId!)}`, {
              method: 'DELETE',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                cascadeSubMos: true,
                reason: `حذف مستقیم دستور ساخت ${item.orderCode} از میز کار تولید و WIP`,
                userId: 'USR-PROD-MGR',
                userName: 'مدیر تولید و برنامه‌ریزی',
              }),
            });
            const json = await res.json();
            if (!res.ok || !json.success) {
              setToastNotice({
                type: 'warning',
                title: `خطا در حذف دستور ساخت ${item.orderCode}`,
                detail: json.error || 'حذف دستور ساخت انجام نشد.',
              });
              return;
            }
            await fetchRealManufacturingOrders();
            onRefreshData?.();
            window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
            window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
            setToastNotice({
              type: 'success',
              title: `دستور ساخت «${item.orderCode}» (${item.partName}) با موفقیت حذف شد`,
              detail: 'کلیه مراحل، سوابق WIP و حواله‌های مواد این دستور ساخت با بازگشت به انبار پاکسازی گردید.',
            });
          } catch (err: any) {
            setToastNotice({
              type: 'warning',
              title: 'خطای ارتباط با سرور',
              detail: err?.message || 'حذف دستور ساخت با خطا مواجه شد.',
            });
          }
        },
      });
      return;
    }

    requestConfirm({
      title: 'حذف دائمی ردیف زمان‌بندی',
      message: `آیا از حذف کامل ردیف «${item.partName}» (${item.orderCode}) از برنامه و فهرست موجودی پای خط اطمینان دارید؟`,
      confirmLabel: 'حذف کامل',
      variant: 'danger',
      onConfirm: async () => {
        const nextDrafts = localDraftItems.filter(d => d.id !== item.id && d.orderCode !== item.orderCode);
        setLocalDraftItems(nextDrafts);
        try {
          window.localStorage.setItem(STORAGE_KEY_MULTI_OP_APS, JSON.stringify(nextDrafts));
        } catch {
          // ignore
        }
        setToastNotice({
          type: 'success',
          title: `ردیف زمان‌بندی «${item.partName}» (${item.orderCode}) با موفقیت حذف شد`,
          detail: 'این ردیف به‌طور کامل از برنامه و حافظه محلی پاک گردید.',
        });
      },
    });
  };

  // Reverse / Cancel Scheduled MO Handler (ابطال دستور کار با حفظ کامل سابقه و ممیزی)
  const handleReverseScheduleItem = (itemId: string, partName: string) => {
    const targetItem = scheduleItems.find(item => item.id === itemId);
    const orderCode = targetItem?.orderCode || itemId;

    auditAction.requestAuditAction({
      title: 'ابطال دستور کار و صدور سند معکوس (Reverse MO)',
      actionSummary: `ابطال برنامه تولید قطعه «${partName}» با شماره دستور ${orderCode} و آزادسازی ظرفیت ماشین‌آلات در حالت سابقه غیرقابل حذف`,
      entityName: 'ManufacturingOrder',
      entityId: orderCode,
      actionType: 'CANCEL_ORDER',
      isDestructive: true,
      confirmButtonText: 'ثبت ابطال دستور کار (Reversal)',
      onConfirm: async (reason: string) => {
        const next = scheduleItems.map(item =>
          item.id === itemId
            ? { ...item, status: 'CANCELLED' as const, cancelReason: reason }
            : item
        );
        saveSchedule(next);
        setToastNotice({
          type: 'info',
          title: `دستور کار قطعه «${partName}» (${orderCode}) ابطال شد`,
          detail: `سابقه دستور کار به صورت غیرقابل حذف با وضعیت CANCELLED نگهداری شد. دلیل ممیزی: «${reason}».`,
        });
      },
    });
  };

  // Open Edit Scheduled Item Modal
  const handleOpenEditScheduleItem = (item: MultiPartScheduleItem) => {
    setEditingPlanItem(item);
    setEditPartTargetQty(item.weeklyTargetQty);
    setEditPartOrderCode(item.orderCode);
  };

  // Save Edit Scheduled Item Handler
  const handleSaveEditScheduleItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPlanItem) return;

    const next = scheduleItems.map(item => {
      if (item.id !== editingPlanItem.id) return item;

      // Scale operations target if changed
      const updatedOps = item.ops.map(op => ({
        ...op,
        basePlannedQty: editPartTargetQty,
        effectiveTargetQty: editPartTargetQty + op.carriedOverQty,
      }));

      return {
        ...item,
        orderCode: editPartOrderCode.trim() || item.orderCode,
        weeklyTargetQty: editPartTargetQty,
        rawMaterialIssuedKg: Math.round(editPartTargetQty * item.unitWeightKg),
        ops: updatedOps,
      };
    });

    saveSchedule(next);
    setEditingPlanItem(null);
    setToastNotice({
      type: 'success',
      title: `برنامه تولید «${editingPlanItem.partName}» بروزرسانی شد`,
      detail: `تیراژ هدف به ${formatNumber(editPartTargetQty)} عدد و شماره دستور کار به ${editPartOrderCode} تغییر یافت.`,
    });
  };

  // Reporting Time Horizon State (Daily / Weekly / Monthly / Custom Range with Real ISO Dates)
  const [reportHorizon, setReportHorizon] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY' | 'CUSTOM'>('MONTHLY');
  const [customFromIsoDate, setCustomFromIsoDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [customToIsoDate, setCustomToIsoDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const customFromDate = useMemo(() => formatToJalali(customFromIsoDate), [customFromIsoDate]);
  const customToDate = useMemo(() => formatToJalali(customToIsoDate), [customToIsoDate]);

  // Toast Feedback Banner
  const [toastNotice, setToastNotice] = useState<{
    type: 'success' | 'info' | 'warning';
    title: string;
    detail: string;
  } | null>(null);

  const saveSchedule = (next: MultiPartScheduleItem[]) => {
    const nextOverrides: Record<string, MoOpScheduleOverride> = { ...moScheduleOverrides };
    let overridesChanged = false;

    const nextDrafts: MultiPartScheduleItem[] = [];
    for (const item of next) {
      if (item.sourceType === 'REAL_MO' && item.moId) {
        for (const op of item.ops) {
          const key = `${item.moId}::${op.opNo}`;
          const prev = nextOverrides[key];
          if (
            !prev ||
            prev.scheduledDayIndex !== op.scheduledDayIndex ||
            prev.shiftName !== op.shiftName
          ) {
            nextOverrides[key] = {
              scheduledDayIndex: op.scheduledDayIndex,
              shiftName: op.shiftName,
            };
            overridesChanged = true;
          }
        }
      } else {
        nextDrafts.push({ ...item, sourceType: 'LOCAL_DRAFT' });
      }
    }

    if (overridesChanged) {
      setMoScheduleOverrides(nextOverrides);
      try {
        window.localStorage.setItem(STORAGE_KEY_MO_SCHEDULE_OVERRIDES, JSON.stringify(nextOverrides));
      } catch {
        // ignore
      }
    }

    setLocalDraftItems(nextDrafts);
    try {
      window.localStorage.setItem(STORAGE_KEY_MULTI_OP_APS, JSON.stringify(nextDrafts));
    } catch {
      // ignore
    }
  };

  const isScheduleItemCompleted = React.useCallback((item: MultiPartScheduleItem) => {
    if (item.status === 'CANCELLED') return true;
    if (item.ops.length > 0 && item.ops.every(op => op.status === 'COMPLETED')) return true;
    if (item.weeklyTargetQty > 0 && item.warehouseReceivedQty >= item.weeklyTargetQty) return true;
    return false;
  }, []);

  const getScheduleItemPriority = React.useCallback(
    (item: MultiPartScheduleItem) => {
      if (item.status === 'CANCELLED') return 3;
      if (isScheduleItemCompleted(item)) return 2;
      const hasActiveWork = item.ops.some(
        op =>
          op.status === 'IN_PROGRESS' ||
          op.status === 'ON_HOLD' ||
          op.status === 'ROLLED_FORWARD' ||
          op.completedGoodQty > 0,
      );
      return hasActiveWork ? 0 : 1;
    },
    [isScheduleItemCompleted],
  );

  const baseFilteredParts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scheduleItems.filter(item => {
      if (selectedCarFilter !== 'ALL' && item.carModel !== selectedCarFilter) return false;
      if (
        selectedHallFilter !== 'ALL' &&
        !item.ops.some(op => op.stationHall === selectedHallFilter)
      ) {
        return false;
      }
      if (q) {
        const matchPart =
          item.partName.toLowerCase().includes(q) ||
          item.partCode.toLowerCase().includes(q) ||
          item.orderCode.toLowerCase().includes(q) ||
          item.rawMaterialCode.toLowerCase().includes(q);
        const matchOp = item.ops.some(
          op =>
            op.opTitle.toLowerCase().includes(q) ||
            op.machineCode.toLowerCase().includes(q),
        );
        if (!matchPart && !matchOp) return false;
      }
      return true;
    });
  }, [scheduleItems, searchQuery, selectedCarFilter, selectedHallFilter]);

  const completedScheduleCount = useMemo(
    () => baseFilteredParts.filter(item => isScheduleItemCompleted(item)).length,
    [baseFilteredParts, isScheduleItemCompleted],
  );

  // Filtered & status-prioritized Parts List for Tab 1 & Tab 3 (Active -> Planned -> Completed, newest first within each group)
  const filteredParts = useMemo(() => {
    return baseFilteredParts
      .filter(item => {
        const isDone = isScheduleItemCompleted(item);
        const priority = getScheduleItemPriority(item);
        if (hideCompletedOrders && isDone && selectedStatusScope !== 'COMPLETED') return false;
        if (selectedStatusScope === 'ACTIVE' && (isDone || item.status === 'CANCELLED')) return false;
        if (selectedStatusScope === 'IN_PROGRESS' && priority !== 0) return false;
        if (selectedStatusScope === 'PLANNED' && priority !== 1) return false;
        if (selectedStatusScope === 'COMPLETED' && !isDone) return false;
        if (filterOpBySelectedDate && selectedCalendarDate) {
          const anyOpOnDate = item.ops.some(op =>
            isoDateMatchesRange(selectedCalendarDate, op.scheduledDate || item.startDate, op.scheduledEndDate || op.scheduledDate || item.dueDate),
          );
          const moRangeMatch = isoDateMatchesRange(selectedCalendarDate, item.startDate, item.dueDate);
          if (!anyOpOnDate && !moRangeMatch) return false;
        }
        return true;
      })
      .slice()
      .sort((a, b) => {
        const pa = getScheduleItemPriority(a);
        const pb = getScheduleItemPriority(b);
        if (pa !== pb) return pa - pb;
        const dateCmp = String(b.startDate || '').localeCompare(String(a.startDate || ''));
        if (dateCmp !== 0) return dateCmp;
        return String(b.orderCode || '').localeCompare(String(a.orderCode || ''), undefined, {
          numeric: true,
        });
      });
  }, [
    baseFilteredParts,
    hideCompletedOrders,
    selectedStatusScope,
    filterOpBySelectedDate,
    selectedCalendarDate,
    isScheduleItemCompleted,
    getScheduleItemPriority,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredParts.length / pageSize));
  const paginatedParts = filteredParts.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize
  );

  // Flattened Daily Dispatch Operations for Tab 2 (Real Calendar Date + Automatic Carryover of Incomplete Ops)
  const dailyScheduledOperations = useMemo(() => {
    const list: Array<{
      partItem: MultiPartScheduleItem;
      op: ScheduledOpStep;
      prevOpCode: string;
      isCarryoverOnDate: boolean;
    }> = [];

    scheduleItems.forEach(item => {
      if (selectedCarFilter !== 'ALL' && item.carModel !== selectedCarFilter) return;
      item.ops.forEach((op, idx) => {
        const opDate = (op.scheduledDate || selectedCalendarDate).slice(0, 10);
        const opEndDate = (op.scheduledEndDate || opDate).slice(0, 10);
        const remaining = Math.max(0, op.effectiveTargetQty - op.completedGoodQty);
        const isCompleted = op.status === 'COMPLETED' || remaining === 0;
        const isScheduledForDate = opDate === selectedCalendarDate || (opDate <= selectedCalendarDate && opEndDate >= selectedCalendarDate);
        const isCarryoverOnDate = !isCompleted && opDate < selectedCalendarDate;

        if (hideCompletedOrders && isCompleted) return;
        if (!isScheduledForDate && !(includeCarryoverInDaily && isCarryoverOnDate)) return;
        if (selectedHallFilter !== 'ALL' && op.stationHall !== selectedHallFilter) return;
        if (selectedShiftFilter !== 'ALL' && op.shiftName !== selectedShiftFilter) return;
        if (searchQuery.trim()) {
          const q = searchQuery.trim().toLowerCase();
          if (
            !item.partName.toLowerCase().includes(q) &&
            !item.partCode.toLowerCase().includes(q) &&
            !op.opTitle.toLowerCase().includes(q) &&
            !op.machineCode.toLowerCase().includes(q)
          ) {
            return;
          }
        }
        list.push({
          partItem: item,
          op,
          prevOpCode: idx === 0 ? `انبار ورق (${item.rawMaterialCode})` : item.ops[idx - 1].opCode,
          isCarryoverOnDate,
        });
      });
    });

    const opPriority: Record<ScheduledOpStep['status'], number> = {
      IN_PROGRESS: 0,
      ON_HOLD: 1,
      ROLLED_FORWARD: 2,
      PLANNED: 3,
      COMPLETED: 4,
    };

    return list.sort((a, b) => {
      const aDone =
        a.op.status === 'COMPLETED' ||
        Math.max(0, a.op.effectiveTargetQty - a.op.completedGoodQty) === 0;
      const bDone =
        b.op.status === 'COMPLETED' ||
        Math.max(0, b.op.effectiveTargetQty - b.op.completedGoodQty) === 0;
      const pa = aDone ? 4 : opPriority[a.op.status] ?? 3;
      const pb = bDone ? 4 : opPriority[b.op.status] ?? 3;
      if (pa !== pb) return pa - pb;
      const orderCmp = String(b.partItem.orderCode || '').localeCompare(
        String(a.partItem.orderCode || ''),
        undefined,
        { numeric: true },
      );
      if (orderCmp !== 0) return orderCmp;
      return (a.op.opNo || 0) - (b.op.opNo || 0);
    });
  }, [
    scheduleItems,
    selectedCalendarDate,
    includeCarryoverInDaily,
    selectedCarFilter,
    selectedHallFilter,
    selectedShiftFilter,
    searchQuery,
    hideCompletedOrders,
  ]);

  // Persist real calendar execution date directly into PostgreSQL + sync all production views
  const handleChangeOpScheduledDate = async (
    partItem: MultiPartScheduleItem,
    op: ScheduledOpStep,
    newIsoDate: string,
  ) => {
    const cleanIso = (newIsoDate || '').slice(0, 10);
    if (!cleanIso) return;
    const derivedDayIdx = getTodayWorkDayIndex(new Date(`${cleanIso}T12:00:00`));

    if (partItem.sourceType === 'REAL_MO' && partItem.moId) {
      const overrideKey = `${partItem.moId}::${op.opNo}`;
      setMoScheduleOverrides(prev => {
        const next = {
          ...prev,
          [overrideKey]: { ...prev[overrideKey], scheduledDate: cleanIso, scheduledDayIndex: derivedDayIdx },
        };
        try {
          window.localStorage.setItem(STORAGE_KEY_MO_SCHEDULE_OVERRIDES, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });

      if (op.opId && !op.opId.startsWith('MO-OP-')) {
        try {
          const res = await fetch(`/api/wip/operations/${encodeURIComponent(op.opId)}/schedule`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ startDate: cleanIso, shiftName: op.shiftName }),
          });
          if (res.ok) {
            void fetchRealManufacturingOrders();
            window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
            setToastNotice({
              type: 'success',
              title: `تاریخ اجرای ${op.opCode} به ${formatToJalali(cleanIso)} تغییر یافت`,
              detail: 'تاریخ جدید در پایگاه داده ثبت شد و در کنسول کارگاه، مدیریت MO و برگه کار روزانه همگام گردید.',
            });
          }
        } catch {
          // keep local override on transient error
        }
      }
      return;
    }

    const updated = scheduleItems.map(item => {
      if (item.id !== partItem.id) return item;
      return {
        ...item,
        ops: item.ops.map(o =>
          o.opId === op.opId
            ? { ...o, scheduledDate: cleanIso, scheduledDayIndex: derivedDayIdx }
            : o,
        ),
      };
    });
    saveSchedule(updated);
  };

  // Legacy wrapper kept for backward compatibility
  const handleChangeOpScheduledDay = (partItemId: string, opId: string, newDayIdx: number) => {
    const dayObj = WORK_DAYS.find(d => d.index === newDayIdx);
    const partItem = scheduleItems.find(i => i.id === partItemId);
    const op = partItem?.ops.find(o => o.opId === opId);
    if (partItem && op && dayObj?.isoDate) {
      void handleChangeOpScheduledDate(partItem, op, dayObj.isoDate);
    }
  };

  // Issue Raw Material from Warehouse to Line OP10 (`POST /api/inventory/documents`)
  const handleIssueRawMaterialToLine = (item: MultiPartScheduleItem) => {
    const requiredKg = Math.round(item.weeklyTargetQty * item.unitWeightKg);
    requestConfirm({
      title: `تایید حواله ورق از انبار به ایستگاه OP10`,
      message: `آیا از صدور و قطعی‌سازی سند خروج ${formatNumber(requiredKg)} کیلوگرم ماده «${item.rawMaterialName}» برای دستور کار ${item.orderCode} (${item.partName}) اطمینان دارید؟`,
      confirmLabel: 'تایید و صدور حواله مواد',
      variant: 'warning',
      onConfirm: async () => {
        try {
          const res = await fetch('/api/inventory/documents', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              documentType: 'ISSUE_RAW_MATERIAL',
              warehouseId: 'WH-RAW',
              warehouseName: 'انبار مرکزی رول و ورق ساپکو',
              targetWarehouseId: 'WH-WIP-STAMP',
              targetWarehouseName: 'انبار پای کار سالن پرس (WIP)',
              referenceType: 'MANUFACTURING_ORDER',
              referenceNumber: item.orderCode,
              autoPost: true,
              auditNote: `حواله تغذیه ورق جهت دستور ساخت ${item.orderCode} (${item.partName})`,
              lines: [
                {
                  partId: item.partId,
                  partCode: item.rawMaterialCode,
                  partName: item.rawMaterialName,
                  quantity: requiredKg,
                  unit: 'KG',
                  quantityKg: requiredKg,
                  lotNumber: 'COIL-DC01A-101',
                  locationCode: 'LOC-RAW-A1',
                },
              ],
            }),
          });
          const data = await res.json();
          if (!res.ok || !data.success) {
            throw new Error(data.error || 'خطا در ثبت حواله انبار');
          }
          setToastNotice({
            type: 'success',
            title: `حواله ورق از انبار به ایستگاه OP10 برای «${item.partName}» صادر شد`,
            detail: data.data?.documentNumber
              ? `شماره سند حواله انبار: ${data.data.documentNumber} به مقدار ${formatNumber(requiredKg)} کیلوگرم`
              : `مقدار ${formatNumber(requiredKg)} کیلوگرم ورق ${item.rawMaterialCode} در پای خط شارژ گردید.`,
          });
          if (onRefreshData) onRefreshData();
        } catch (err: any) {
          setToastNotice({
            type: 'warning',
            title: 'خطا در صدور حواله مواد',
            detail: err?.message || 'بررسی موجودی انبار یا ارتباط با سرور با خطا مواجه شد.',
          });
        }
      },
    });
  };

  // Open Modal to Record OP Production, Calculate WIP & Auto-Receive into Warehouse if Final OP
  const handleOpenOpExecutionModal = (item: MultiPartScheduleItem, op: ScheduledOpStep) => {
    const opIdx = item.ops.findIndex(o => o.opId === op.opId);
    const prevOp = opIdx > 0 ? item.ops[opIdx - 1] : null;

    // CRITICAL PRECEDENCE CHECK: Operation cannot start if predecessor has produced 0 output
    if (prevOp && prevOp.completedGoodQty === 0) {
      setToastNotice({
        type: 'warning',
        title: `قفل تقدم و تأخر فرآیند (Precedence Lock): مرحله ${op.opCode} قفل است!`,
        detail: `شما نمی‌توانید عملیات «${op.opTitle}» (${op.opCode}) را شروع کنید، زیرا مرحله قبلی آن («${prevOp.opTitle}» - ${prevOp.opCode}) هنوز هیچ خروجی سالمی ثبت نکرده است. تولید یک فرآیند متوالی وابسته است؛ ابتدا باید قطعات در مرحله قبل تولید شوند.`,
      });
      return;
    }

    setActiveLogContext({ partItem: item, opStep: op });
    const currentRem = Math.max(0, op.effectiveTargetQty - op.completedGoodQty);
    const availableWip = calculateOpInputWip(item, opIdx);
    const defaultShiftGood =
      item.sourceType === 'REAL_MO'
        ? Math.max(0, Math.min(currentRem, availableWip))
        : currentRem;
    // Explicit sync with DB station WIP & planned target:
    setLogGoodInput(String(op.completedGoodQty || 0));
    setLogShiftGoodInput(String(defaultShiftGood));
    setLogInputMode('SHIFT_PRODUCTION');
    setLogScrapInput(String(op.scrapQty || 0));
    setLogRunTimeMinutes('60');
    setLogDowntimeMinutes('0');
    setLogOperatorName('');
    setLogMachineCode(op.machineCode && op.machineCode !== '—' ? op.machineCode : (machines[0]?.code || ''));
    setLogShiftName(op.shiftName || 'شیفت صبح');
    setLogProductionDate(selectedCalendarDate || new Date().toISOString().slice(0, 10));
    setLogIdempotencyKey('');
    setRollForwardToDay(Math.min(6, op.scheduledDayIndex + 1));
  };

  // Submit OP Production, Recalculate Inter-OP WIP Buffers, Roll Forward Remaining Qty, and Auto-Post Warehouse Receipt on Final OP!
  const handleConfirmOpExecution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLogContext) return;
    setIsPostingReceipt(true);

    const { partItem, opStep } = activeLogContext;
    const shiftQty = Math.max(0, Number(logShiftGoodInput) || 0);
    const goodQty = logInputMode === 'SHIFT_PRODUCTION'
      ? Math.max(0, opStep.completedGoodQty + shiftQty)
      : Math.max(0, Number(logGoodInput) || 0);
    const scrapQty = Math.max(0, Number(logScrapInput) || 0);
    const remainingQty = Math.max(0, opStep.effectiveTargetQty - goodQty);

    // Enforce Precedence Upper Bound
    const opIdx = partItem.ops.findIndex(o => o.opId === opStep.opId);
    const prevOp = opIdx > 0 ? partItem.ops[opIdx - 1] : null;
    if (prevOp && goodQty > prevOp.completedGoodQty) {
      setToastNotice({
        type: 'warning',
        title: `خطای تقدم و تأخر (سقف مجاز ورودی):`,
        detail: `تعداد تولید ثبت‌شده (${formatNumber(goodQty)} عدد) نمی‌تواند از مجموع قطعات تولیدشده در مرحله قبلی (${formatNumber(prevOp.completedGoodQty)} عدد در ${prevOp.opCode}) بیشتر باشد!`,
      });
      setIsPostingReceipt(false);
      return;
    }

    // For REAL_MO items, persist directly to PostgreSQL via /api/wip/operations/production
    // so Tab 0 (Shop Floor), Tab 1 (OP Schedule), and Tab 2 (Daily Dispatch Sheet) share the single source of truth!
    if (partItem.sourceType === 'REAL_MO' && partItem.moId) {
      const deltaGoodQty =
        logInputMode === 'SHIFT_PRODUCTION'
          ? shiftQty
          : Math.max(0, goodQty - opStep.completedGoodQty);
      const deltaScrapQty = Math.max(0, scrapQty - opStep.scrapQty);

      if (deltaGoodQty > 0 || deltaScrapQty > 0) {
        try {
          const selectedMachineCode =
            (logMachineCode && logMachineCode !== '—' ? logMachineCode : '') ||
            (opStep.machineCode && opStep.machineCode !== '—' ? opStep.machineCode : '');
          const selectedShiftTitle = logShiftName || opStep.shiftName || 'شیفت صبح';
          let resolvedMachineId = selectedMachineCode;
          let resolvedShiftId = '';
          let resolvedCreatedByUserId = '';
          let resolvedRelationalMoId = partItem.moId;
          let resolvedOperatorName = 'اپراتور تولید (میز کار PP)';
          try {
            const ctxRes = await fetch(
              `/api/wip/production-posting-context?wipMoId=${encodeURIComponent(partItem.moId)}`
            );
            const ctxJson = await ctxRes.json();
            if (ctxRes.ok && ctxJson?.success && ctxJson.data) {
              const ctxMachines: any[] = Array.isArray(ctxJson.data.machines) ? ctxJson.data.machines : [];
              const ctxShifts: any[] = Array.isArray(ctxJson.data.shifts) ? ctxJson.data.shifts : [];
              const ctxUsers: any[] = Array.isArray(ctxJson.data.users) ? ctxJson.data.users : [];
              const ctxOrders: any[] = Array.isArray(ctxJson.data.manufacturingOrders)
                ? ctxJson.data.manufacturingOrders
                : [];

              const matchedOrder =
                ctxOrders.find(m => m.id === partItem.moId || m.moNumber === partItem.orderCode) ||
                ctxOrders[0];
              if (matchedOrder?.id) {
                resolvedRelationalMoId = matchedOrder.id;
              } else if (ctxJson.data.identityLink?.manufacturingOrderId) {
                resolvedRelationalMoId = ctxJson.data.identityLink.manufacturingOrderId;
              }

              const matchedOpInOrder = matchedOrder?.operations?.find(
                (row: any) => row.id === opStep.opId || row.stepNumber === opStep.opNo
              );

              const matchedMachine =
                ctxMachines.find(
                  m =>
                    m.id === selectedMachineCode ||
                    m.code === selectedMachineCode ||
                    m.name === opStep.machineName
                ) ||
                ctxMachines.find(m => m.id === matchedOpInOrder?.plannedMachineId) ||
                ctxMachines[0];
              if (matchedMachine?.id) resolvedMachineId = matchedMachine.id;

              const normalizedShiftKey = selectedShiftTitle.replace('شیفت', '').trim();
              const matchedShift =
                ctxShifts.find(
                  s =>
                    String(s.name || '').includes(selectedShiftTitle) ||
                    (normalizedShiftKey && String(s.name || '').includes(normalizedShiftKey))
                ) || ctxShifts[0];
              if (matchedShift?.id) resolvedShiftId = matchedShift.id;

              const matchedUser = ctxUsers[0];
              if (matchedUser?.id) {
                resolvedCreatedByUserId = matchedUser.id;
                if (matchedUser.fullName) resolvedOperatorName = matchedUser.fullName;
              }
            }
          } catch {
            // fallback handled below
          }

          if (!resolvedShiftId) {
            setToastNotice({
              type: 'warning',
              title: `خطا در دریافت اطلاعات شیفت برای مرحله ${opStep.opCode}`,
              detail: 'شیفت فعالی در پایگاه داده برای ثبت تولید یافت نشد. لطفاً اتصال پایگاه داده یا تعریف شیفت‌ها را بررسی کنید.',
            });
            setIsPostingReceipt(false);
            return;
          }

          const submissionIdempotencyKey =
            logIdempotencyKey && logIdempotencyKey.length >= 8
              ? logIdempotencyKey
              : typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
                ? `PP-OP-${crypto.randomUUID()}`
                : `PP-OP-${partItem.moId.slice(0, 8)}-${opStep.opNo}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          setLogIdempotencyKey(submissionIdempotencyKey);

          const prodRes = await fetch('/api/wip/operations/production', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              moId: partItem.moId,
              operationId: opStep.opId,
              relationalManufacturingOrderId: resolvedRelationalMoId,
              relationalMachineId: resolvedMachineId || undefined,
              machineId: resolvedMachineId || undefined,
              shiftId: resolvedShiftId,
              createdByUserId: resolvedCreatedByUserId || undefined,
              idempotencyKey: submissionIdempotencyKey,
              goodQty: deltaGoodQty,
              scrapQty: deltaScrapQty,
              reworkQty: 0,
              rejectedQty: 0,
              runTimeMinutes: logRunTimeMinutes.trim() !== '' ? Math.max(0, Number(logRunTimeMinutes) || 0) : undefined,
              downtimeMinutes: logDowntimeMinutes.trim() !== '' ? Math.max(0, Number(logDowntimeMinutes) || 0) : undefined,
              operatorName: logOperatorName.trim() || resolvedOperatorName || undefined,
              reportDate: logProductionDate ? `${logProductionDate}T12:00:00.000Z` : undefined,
              scrapReason: deltaScrapQty > 0 ? 'ضایعات ثبت‌شده در برنامه مراحل تولید / برگه کار روزانه' : undefined,
              notes: `ثبت عملکرد مرحله ${opStep.opCode} از میز کار برنامه‌ریزی و کنترل تولید`,
            }),
          });
          const prodJson = await prodRes.json();
          if (!prodRes.ok || !prodJson?.success) {
            setToastNotice({
              type: 'warning',
              title: `خطا در ثبت تولید مرحله ${opStep.opCode} در پایگاه داده`,
              detail:
                prodJson?.error ||
                'امکان ثبت تولید در پایگاه داده وجود نداشت. لطفاً شارژ مواد اولیه در ایستگاه را بررسی کنید.',
            });
            setIsPostingReceipt(false);
            return;
          }
          setLogIdempotencyKey('');
        } catch (err: any) {
          setToastNotice({
            type: 'warning',
            title: 'خطای شبکه در ثبت عملکرد تولید',
            detail: err?.message || 'ارتباط با سرور برقرار نشد.',
          });
          setIsPostingReceipt(false);
          return;
        }
      }

      if (remainingQty > 0) {
        const nextOverrides: Record<string, MoOpScheduleOverride> = {
          ...moScheduleOverrides,
          [`${partItem.moId}::${opStep.opNo}`]: {
            scheduledDayIndex: rollForwardToDay,
            shiftName: opStep.shiftName,
          },
        };
        setMoScheduleOverrides(nextOverrides);
        try {
          window.localStorage.setItem(STORAGE_KEY_MO_SCHEDULE_OVERRIDES, JSON.stringify(nextOverrides));
        } catch {
          // ignore
        }
      }

      await fetchRealManufacturingOrders();
      setIsPostingReceipt(false);
      setActiveLogContext(null);
      onRefreshData?.();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));

      setToastNotice({
        type: 'success',
        title: `عملکرد مرحله ${opStep.opCode} (${opStep.opTitle}) در پایگاه داده و اجرای کارگاه ثبت شد`,
        detail: `تولید سالم تجمیعی: ${formatNumber(goodQty)} عدد${
          remainingQty > 0
            ? ` | مانده (${formatNumber(remainingQty)} عدد) به روز ${
                WORK_DAYS.find(d => d.index === rollForwardToDay)?.shortName || 'بعد'
              } منتقل شد.`
            : ' | مرحله تکمیل و به ایستگاه بعدی منتقل شد.'
        }`,
      });
      return;
    }

    // Local draft schedule simulator updates planning progress only
    const nextSchedule = scheduleItems.map(item => {
      if (item.id !== partItem.id) return item;

      const updatedOps = item.ops.map(op => {
        if (op.opId !== opStep.opId) return op;
        return {
          ...op,
          completedGoodQty: goodQty,
          scrapQty,
          carriedOverQty: remainingQty,
          scheduledDayIndex: remainingQty > 0 ? rollForwardToDay : op.scheduledDayIndex,
          status:
            remainingQty === 0
              ? ('COMPLETED' as const)
              : ('ROLLED_FORWARD' as const),
        };
      });

      const recalculatedOps = updatedOps.map((op, idx) => {
        const prevCompleted = idx === 0 ? item.weeklyTargetQty : updatedOps[idx - 1].completedGoodQty;
        const nextCompleted =
          idx < updatedOps.length - 1 ? updatedOps[idx + 1].completedGoodQty : op.completedGoodQty;
        return {
          ...op,
          wipBufferBeforeOp: Math.max(0, prevCompleted - op.completedGoodQty),
          wipBufferAfterOp: op.isFinalOp
            ? op.completedGoodQty
            : Math.max(0, op.completedGoodQty - nextCompleted),
        };
      });

      const finalOpObj = recalculatedOps[recalculatedOps.length - 1];

      return {
        ...item,
        warehouseReceivedQty: finalOpObj ? finalOpObj.completedGoodQty : item.warehouseReceivedQty,
        ops: recalculatedOps,
      };
    });

    saveSchedule(nextSchedule);
    setIsPostingReceipt(false);
    setActiveLogContext(null);
    if (onRefreshData) onRefreshData();

    setToastNotice({
      type: 'info',
      title: `برنامه هفتگی ${opStep.opCode} (${opStep.opTitle}) به‌روزرسانی شد`,
      detail: `پیشرفت برنامه‌ریزی‌شده: ${formatNumber(goodQty)} عدد سالم${
        remainingQty > 0
          ? ` | مانده (${formatNumber(remainingQty)} عدد) به روز ${
              WORK_DAYS.find(d => d.index === rollForwardToDay)?.shortName || 'بعد'
            } منتقل شد.`
          : '.'
      }`,
    });
  };

  // Persist a real Manufacturing Order into PostgreSQL via /api/wip/manufacturing-orders
  // so it immediately appears in Shop Floor (Tab 0), MO Management, OP Schedule (Tab 1), and syncs to Cloud/VPS.
  const persistRealManufacturingOrder = async (payload: {
    partId: string;
    partCode: string;
    partName: string;
    routingId: string;
    targetQuantity: number;
    stepDayMap?: Record<number, number>;
    notes?: string;
  }): Promise<boolean> => {
    setIsIssuingNewMo(true);
    try {
      const res = await fetch('/api/wip/manufacturing-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          partId: payload.partId,
          partCode: payload.partCode,
          routingId: payload.routingId,
          targetQuantity: payload.targetQuantity,
          initialInputQuantity: 0,
          notes: payload.notes || 'صادرشده از میز کار و دستورات تولید (PP)',
          createdBy: 'میز کار و دستورات تولید (PP)',
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success || !json?.data) {
        setToastNotice({
          type: 'warning',
          title: 'خطا در صدور دستور کار رسمی در پایگاه داده',
          detail:
            json?.error ||
            'دستور کار در پایگاه داده ثبت نشد. لطفاً فعال بودن قطعه و مسیر تولید (Routing) را بررسی کنید.',
        });
        return false;
      }

      const createdMo: ManufacturingOrder = json.data;

      // Save user-selected OP day schedule overrides keyed by real MO id & stepNumber
      if (payload.stepDayMap && Array.isArray(createdMo.operations) && createdMo.operations.length > 0) {
        const nextOverrides: Record<string, MoOpScheduleOverride> = { ...moScheduleOverrides };
        createdMo.operations.forEach((op, idx) => {
          const dayIdx = payload.stepDayMap?.[idx];
          if (dayIdx) {
            nextOverrides[`${createdMo.id}::${op.stepNumber}`] = {
              scheduledDayIndex: dayIdx,
              shiftName: idx % 2 === 0 ? 'شیفت صبح' : 'شیفت عصر',
            };
          }
        });
        setMoScheduleOverrides(nextOverrides);
        try {
          window.localStorage.setItem(STORAGE_KEY_MO_SCHEDULE_OVERRIDES, JSON.stringify(nextOverrides));
        } catch {
          // ignore localStorage quota errors
        }
      }

      await fetchRealManufacturingOrders();
      if (onRefreshData) onRefreshData();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated', { detail: { type: 'MO_CREATED', mo: createdMo } }));
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated', { detail: { type: 'MO_CREATED', mo: createdMo } }));

      setToastNotice({
        type: 'success',
        title: `دستور ساخت رسمی ${createdMo.moNumber} برای «${payload.partName}» با موفقیت صادر شد`,
        detail: `تیراژ هدف: ${formatNumber(payload.targetQuantity)} عدد (${createdMo.operations?.length || 0} مرحله) — بلافاصله در اجرای کارگاه (Shop Floor)، مدیریت MO و برنامه مراحل تولید (OP) فعال شد.`,
      });
      return true;
    } catch (err) {
      setToastNotice({
        type: 'warning',
        title: 'خطای ارتباط با سرور هنگام صدور دستور کار',
        detail: err instanceof Error ? err.message : 'ارتباط با سرور برقرار نشد.',
      });
      return false;
    } finally {
      setIsIssuingNewMo(false);
    }
  };

  const handleUnifiedWorkbenchCreateMo = async (
    payload: any,
  ): Promise<{ success: boolean; error?: string; data?: any }> => {
    setIsIssuingNewMo(true);
    try {
      const res = await fetch('/api/wip/manufacturing-orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          createdBy: 'میز کار و دستورات تولید (PP)',
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success || !json?.data) {
        return {
          success: false,
          error:
            json?.error ||
            'دستور کار در پایگاه داده ثبت نشد. لطفاً فعال بودن قطعه و مسیر تولید (Routing) را بررسی کنید.',
        };
      }

      const createdMo: ManufacturingOrder = json.data;
      await fetchRealManufacturingOrders();
      if (onRefreshData) onRefreshData();
      window.dispatchEvent(new CustomEvent('kpims-wip-updated', { detail: { type: 'MO_CREATED', mo: createdMo } }));
      window.dispatchEvent(new CustomEvent('kpims-master-data-updated', { detail: { type: 'MO_CREATED', mo: createdMo } }));

      setToastNotice({
        type: 'success',
        title: `دستور ساخت رسمی ${createdMo.moNumber} با موفقیت صادر شد`,
        detail: `تیراژ هدف: ${formatNumber(payload.targetQuantity || createdMo.targetQuantity)} عدد (${createdMo.operations?.length || 0} مرحله) — بلافاصله در اجرای کارگاه (Shop Floor)، مدیریت MO و برنامه مراحل تولید (OP) فعال شد.`,
      });
      setIsAddPartModalOpen(false);
      router.closeModal();
      return { success: true, data: createdMo };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'خطا در ارتباط با سرور هنگام صدور دستور کار',
      };
    } finally {
      setIsIssuingNewMo(false);
    }
  };

  // Add a New Part with Staggered Multi-OP Schedule — creates a real PostgreSQL MO (Single Source of Truth)
  const handleAddNewScheduledPart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isIssuingNewMo) return;

    const foundPart = parts.find(p => p.code === newPartCode || p.id === newPartCode);
    if (!foundPart) {
      setToastNotice({
        type: 'warning',
        title: 'لطفاً یک قطعه معتبر انتخاب کنید',
        detail: 'برای صدور دستور ساخت رسمی که در کارگاه (Shop Floor) و دیتابیس ثبت شود، انتخاب قطعه ثبت‌شده الزامی است.',
      });
      return;
    }

    const code = foundPart.code;
    const name = foundPart.name;
    const targetQty = Math.max(1, Number(newPartTargetQty) || 0);

    const matchingRouting =
      selectedPartRouting ||
      routings.find(
        r =>
          r.partId === foundPart.id ||
          r.partCode === foundPart.code ||
          r.partName === foundPart.name
      );

    if (!matchingRouting || !matchingRouting.operations || matchingRouting.operations.length === 0) {
      setToastNotice({
        type: 'warning',
        title: `مسیر تولید (Routing) برای قطعه «${name}» تعریف نشده است`,
        detail:
          'برای صدور دستور ساخت واقعی که در «اجرای کارگاه (Shop Floor)» و پایگاه داده سرور ثبت شود، ابتدا از دکمه «تعریف مسیر تولید اختصاصی در Routings» مسیر عملیات این قطعه را ثبت کنید.',
      });
      return;
    }

    const stepDayMap: Record<number, number> = {};
    const ops: ScheduledOpStep[] = matchingRouting.operations.map((op, idx) => {
      const isFinal = idx === matchingRouting.operations.length - 1;
      const assignedDay = customStepDays[idx] || (idx < 2 ? 1 : idx < 4 ? 2 : 3);
      stepDayMap[idx] = assignedDay;
      const ratePerHour =
        op.standardCycleTimeSec > 0 ? Math.round(3600 / op.standardCycleTimeSec) : 350;
      const hallName =
        op.processType === 'SHEARING'
          ? 'سالن برش'
          : op.processType === 'SPOT_WELD' || op.processType === 'CO2_WELD' || op.processType === 'ASSEMBLY'
          ? 'سالن جوشکاری'
          : op.processType === 'PAINT'
          ? 'سالن رنگ'
          : 'سالن پرس';

      const stepRange = customStepRanges[idx];
      return {
        opId: `OP-${Date.now()}-${op.stepNumber || (idx + 1) * 10}`,
        opNo: op.stepNumber || (idx + 1) * 10,
        opCode: op.stepCode || `OP${op.stepNumber || (idx + 1) * 10}`,
        opTitle: `${op.stepName}${
          op.isSharedOperation && op.sharedPartName ? ` (قالب مشترک با ${op.sharedPartName})` : ''
        }`,
        stationHall: hallName,
        machineCode: op.machineId || 'PRS-250T-01',
        machineName: op.machineName || 'پرس ۲۵۰ تن',
        dieCode: op.dieMoldName || op.dieMoldId || 'قالب اختصاصی قطعه',
        standardRatePerHour: ratePerHour,
        scheduledDayIndex: assignedDay,
        scheduledDate: stepRange?.startDate || new Date().toISOString().slice(0, 10),
        scheduledEndDate: stepRange?.endDate || new Date(Date.now() + Math.min(6, idx + 1) * 86400000).toISOString().slice(0, 10),
        shiftName: idx % 2 === 0 ? 'شیفت صبح' : 'شیفت عصر',
        basePlannedQty: targetQty,
        carriedOverQty: 0,
        effectiveTargetQty: targetQty,
        completedGoodQty: 0,
        scrapQty: 0,
        wipBufferBeforeOp: idx === 0 ? targetQty : 0,
        wipBufferAfterOp: 0,
        isFinalOp: isFinal,
        status: 'PLANNED',
      };
    });

    const isMultiLevelAssembly =
      code.includes('ECU') ||
      code.includes('ASY') ||
      name.includes('مجموعه') ||
      name.includes('براکت') ||
      Boolean(
        matchingRouting.operations.some(
          o => o.processType === 'ASSEMBLY' || o.processType === 'SPOT_WELD' || o.processType === 'CO2_WELD'
        )
      );

    if (isMultiLevelAssembly) {
      const previewOrderCode = `MO-PREVIEW-${Date.now().toString().slice(-4)}`;
      const previewItem: MultiPartScheduleItem = {
        id: `MPS-PREVIEW-${Date.now()}`,
        orderCode: previewOrderCode,
        partId: foundPart.id,
        partCode: code,
        partName: name,
        carModel: foundPart.carModel || 'عمومی',
        partType: 'FINISHED_PRODUCT',
        rawMaterialCode: '—',
        rawMaterialName: 'بر اساس BOM و حواله انبار',
        unitWeightKg: foundPart.weightPerUnitKg || 1.2,
        weeklyTargetQty: targetQty,
        rawMaterialIssuedKg: Math.round(targetQty * (foundPart.weightPerUnitKg || 1.2)),
        warehouseReceivedQty: 0,
        ops,
      };

      const preflightScenario: HighwayPartScenario = {
        id: previewItem.id,
        orderCode: previewOrderCode,
        productionBatchCode: `BCH-${previewOrderCode.replace('MO-', '')}`,
        partId: previewItem.partId,
        partCode: previewItem.partCode,
        partName: previewItem.partName,
        carModel: previewItem.carModel,
        customerName: 'ساپکو',
        orderQty: targetQty,
        unitWeightKg: previewItem.unitWeightKg,
        scrapAllowancePct: 2,
        rawMaterialCode: previewItem.rawMaterialCode,
        rawMaterialName: previewItem.rawMaterialName,
        warehouseAvailableKg: 1200,
        bomSubComponents: resolveBomSubComponents(previewItem.partId, previewItem.partCode),
        operations: ops.map(o => ({
          stepCode: o.opCode,
          stepName: o.opTitle,
          hall: o.stationHall,
          machineName: o.machineName,
          dieName: o.dieCode,
          cycleTimeSec: o.standardRatePerHour > 0 ? Math.round(3600 / o.standardRatePerHour) : 25,
          completedGood: o.completedGoodQty,
          scrapQty: o.scrapQty,
          isFinal: o.isFinalOp,
        })),
        notes: 'ارزیابی موازنه WIP و قطعات پیش‌ساخته قبل از صدور نهایی دستور کار',
      };

      setPendingNewItem(previewItem);
      setPendingRealMoDraft({
        partId: foundPart.id,
        partCode: code,
        partName: name,
        routingId: matchingRouting.id,
        targetQuantity: targetQty,
        stepDayMap,
      });
      setInspectingPreflightOrder(preflightScenario);
      setIsAddPartModalOpen(false);
      router.openWipCheckModal(previewOrderCode, previewItem.partId);
      return;
    }

    const ok = await persistRealManufacturingOrder({
      partId: foundPart.id,
      partCode: code,
      partName: name,
      routingId: matchingRouting.id,
      targetQuantity: targetQty,
      stepDayMap,
    });
    if (ok) {
      setIsAddPartModalOpen(false);
      router.closeModal();
    }
  };

  // Action: Issue Sub-MO ONLY after operator confirmation, persisted directly to PostgreSQL
  const handleIssueSubMo = (subMoData: {
    parentMoId: string;
    parentOrderCode: string;
    componentPartId: string;
    componentPartCode: string;
    componentPartName: string;
    requiredQty: number;
    subRoutingId?: string;
  }) => {
    const compCodeUpper = String(subMoData.componentPartCode || '').trim().toUpperCase();
    const matchedPart = parts.find(
      p => p.id === subMoData.componentPartId || p.code.trim().toUpperCase() === compCodeUpper,
    );
    const liveRouting =
      (subMoData.subRoutingId ? routings.find(r => r.id === subMoData.subRoutingId) : undefined) ||
      routings.find(
        r =>
          r.partId === subMoData.componentPartId ||
          String(r.partCode || '').trim().toUpperCase() === compCodeUpper ||
          (matchedPart && r.partId === matchedPart.id),
      );

    if (!liveRouting || !liveRouting.operations || liveRouting.operations.length === 0) {
      setToastNotice({
        type: 'warning',
        title: `مسیر تولید (Routing) برای زیرقطعه «${subMoData.componentPartName}» تعریف نشده است`,
        detail: 'برای جلوگیری از عملیات فرضی، ابتدا در بخش «اطلاعات پایه > مسیرهای تولید (Routings)» ایستگاه‌های این قطعه را تعریف نمایید.',
      });
      return;
    }

    requestConfirm({
      title: 'تایید صدور دستور ساخت فرعی (Sub-MO)',
      message: `آیا از صدور دستور ساخت فرعی برای «${subMoData.componentPartName} (${subMoData.componentPartCode})» به تیراژ ${formatNumber(subMoData.requiredQty)} عدد مطابق مسیر تولید مصوب «${liveRouting.version}» (${liveRouting.operations.length} ایستگاه) اطمینان دارید؟`,
      confirmLabel: 'تایید و صدور Sub-MO',
      variant: 'info',
      onConfirm: async () => {
        try {
          const isRealParentMo = !String(subMoData.parentMoId || '').startsWith('MPS-');
          const res = await fetch('/api/wip/manufacturing-orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              partId: matchedPart?.id || subMoData.componentPartId,
              partCode: matchedPart?.code || subMoData.componentPartCode,
              routingId: liveRouting.id,
              targetQuantity: subMoData.requiredQty,
              initialInputQuantity: 0,
              ...(isRealParentMo ? { parentMoId: subMoData.parentMoId, parentMoNumber: subMoData.parentOrderCode } : {}),
              notes: `دستور کار فرعی منشعب از دستور کار اصلی ${subMoData.parentOrderCode}`,
              createdBy: 'میز کار زمان‌بندی تولید',
            }),
          });
          const data = await res.json();
          if (!res.ok || !data?.success || !data?.data?.moNumber) {
            setToastNotice({
              type: 'warning',
              title: 'خطا در صدور دستور کار فرعی (Sub-MO)',
              detail: data?.error || 'ثبت دستور کار فرعی در پایگاه داده انجام نشد.',
            });
            return;
          }

          await fetchRealManufacturingOrders();
          if (onRefreshData) onRefreshData();
          window.dispatchEvent(new CustomEvent('kpims-wip-updated', { detail: { type: 'SUB_MO_CREATED', mo: data.data } }));
          window.dispatchEvent(new CustomEvent('kpims-master-data-updated', { detail: { type: 'SUB_MO_CREATED', mo: data.data } }));

          setToastNotice({
            type: 'success',
            title: `دستور کار فرعی واقعی ${data.data.moNumber} بر اساس مسیر «${liveRouting.version}» صادر شد`,
            detail: `تولید «${matchedPart?.name || subMoData.componentPartName}» به تیراژ ${formatNumber(subMoData.requiredQty)} عدد با ${liveRouting.operations.length} مرحله واقعی ثبت و در اجرای کارگاه فعال گردید.`,
          });
        } catch (err) {
          setToastNotice({
            type: 'warning',
            title: 'خطای ارتباط با سرور هنگام صدور Sub-MO',
            detail: err instanceof Error ? err.message : 'ارتباط با سرور برقرار نشد.',
          });
        }
      },
    });
  };

  // Final confirmation to commit main scheduled MO into PostgreSQL after pre-flight checks
  const handleConfirmIssueOrder = async () => {
    if (pendingRealMoDraft) {
      const ok = await persistRealManufacturingOrder(pendingRealMoDraft);
      if (!ok) return;
      setPendingRealMoDraft(null);
      setPendingNewItem(null);
    } else if (pendingNewItem) {
      setPendingNewItem(null);
    }
    setInspectingPreflightOrder(null);
    router.closeModal();
  };

  // Helper to print isolated HTML content cleanly inside an iframe without window.open
  const printIsolatedHtml = (htmlContent: string) => {
    const existingFrame = document.getElementById('kpims-isolated-print-frame') as HTMLIFrameElement | null;
    if (existingFrame) {
      existingFrame.remove();
    }
    const iframe = document.createElement('iframe');
    iframe.id = 'kpims-isolated-print-frame';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc) return;
    doc.open();
    doc.write(htmlContent);
    doc.close();

    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    }, 300);
  };

  // Isolated Official Print Function for Daily Shop-Floor Dispatch Sheet (Tab 2)
  const handlePrintDailyDispatchSheet = () => {
    const formattedJalaliDate = formatToJalali(selectedCalendarDate);

    const rowsHtml = dailyScheduledOperations
      .map(
        (entry, idx) => `
        <tr>
          <td>${toPersianDigits(idx + 1)}</td>
          <td style="font-family: monospace; font-weight: bold;">${entry.partItem.orderCode}${entry.isCarryoverOnDate ? '<br/><span style="color:#b45309;font-size:10px;">[انتقالی از ' + formatToJalali(entry.op.scheduledDate) + ']</span>' : ''}</td>
          <td><strong>${entry.partItem.partName}</strong><br/><span style="font-size:10px; color:#555;">${entry.partItem.partCode} (${entry.partItem.carModel})</span></td>
          <td><strong>${entry.op.opCode}</strong> — ${entry.op.opTitle}${entry.op.isFinalOp ? ' <strong>[مرحله آخر -> رسید انبار]</strong>' : ''}</td>
          <td>${entry.op.stationHall}<br/><strong>${entry.op.machineName}</strong> (${entry.op.machineCode})</td>
          <td style="font-family: monospace;">${entry.op.dieCode}</td>
          <td>${entry.op.shiftName}</td>
          <td>${entry.prevOpCode}</td>
          <td style="font-weight: bold;">${formatNumber(entry.op.effectiveTargetQty)}</td>
          <td>${entry.op.completedGoodQty > 0 ? formatNumber(entry.op.completedGoodQty) : '..........'}</td>
          <td>${entry.op.scrapQty > 0 ? formatNumber(entry.op.scrapQty) : '.....'}</td>
          <td></td>
        </tr>
      `
      )
      .join('');

    printIsolatedHtml(`
      <!DOCTYPE html>
      <html lang="fa" dir="rtl">
      <head>
        <meta charset="UTF-8" />
        <title>برگه برنامه روزانه خط تولید — ${formattedJalaliDate}</title>
        <style>
          body { font-family: Tahoma, Arial, sans-serif; padding: 16px; color: #111; direction: rtl; }
          .header { border: 2px solid #111; padding: 12px; border-radius: 8px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: center; }
          h1 { margin: 0 0 6px 0; font-size: 16px; }
          table { width: 100%; border-collapse: collapse; font-size: 11px; }
          th, td { border: 1px solid #333; padding: 6px; text-align: right; }
          th { background: #f1f5f9; font-weight: bold; }
          .sigs { margin-top: 24px; display: grid; grid-template-columns: repeat(4, 1fr); gap: 14px; text-align: center; font-size: 11px; }
          .sig-box { border: 1px solid #555; padding: 12px 8px 32px 8px; border-radius: 6px; }
          @media print { @page { size: A4 landscape; margin: 10mm; } }
        </style>
      </head>
      <body>
        <div class="header">
          <div>
            <h1>فرم رسمی برنامه روزانه ایستگاه‌ها و خطوط تولید (Daily Shop-Floor Dispatch Sheet)</h1>
            <div>شرکت قطعات محوری کوثر — واحد برنامه‌ریزی و کنترل تولید (PPC & MES)</div>
          </div>
          <div style="text-align: left; font-size: 12px;">
            <div><strong>تاریخ اجرا:</strong> ${formattedJalaliDate}</div>
            <div><strong>سالن:</strong> ${selectedHallFilter === 'ALL' ? 'کلیه سالن‌های تولیدی' : selectedHallFilter}</div>
            <div><strong>تعداد مراحل کاری امروز (با انتقالی):</strong> ${toPersianDigits(dailyScheduledOperations.length)} عملیات (OP)</div>
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th>ردیف</th>
              <th>شماره دستور کار</th>
              <th>نام و کد قطعه</th>
              <th>مرحله عملیات (OP)</th>
              <th>سالن و کد دستگاه / پرس</th>
              <th>کد قالب / فیکسچر</th>
              <th>شیفت</th>
              <th>تغذیه از مرحله</th>
              <th>تیراژ هدف روز</th>
              <th>تولید واقعی</th>
              <th>ضایعات</th>
              <th>امضاء اپراتور / QC</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
        <div class="sigs">
          <div class="sig-box"><strong>کارشناس برنامه‌ریزی تولید (PPC)</strong></div>
          <div class="sig-box"><strong>سرپرست سالن تولید / پرسکاری</strong></div>
          <div class="sig-box"><strong>مسئول کنترل کیفیت خط (QC)</strong></div>
          <div class="sig-box"><strong>رئیس انبار (تحویل ورق / رسید محصول)</strong></div>
        </div>
      </body>
      </html>
    `);
  };

  // Active ISO Date Window for Tab 4 Analytics (Daily / Weekly / Monthly / Custom Range)
  const activeHorizonWindow = useMemo(() => {
    const baseIso = (selectedCalendarDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const shiftIsoDays = (iso: string, deltaDays: number) => {
      const dt = new Date(`${iso}T12:00:00Z`);
      if (Number.isNaN(dt.getTime())) return iso;
      dt.setUTCDate(dt.getUTCDate() + deltaDays);
      return dt.toISOString().slice(0, 10);
    };

    if (reportHorizon === 'DAILY') {
      return {
        startDateIso: baseIso,
        endDateIso: baseIso,
        label: `روزانه (${formatToJalali(baseIso)})`,
      };
    }
    if (reportHorizon === 'WEEKLY') {
      const start = shiftIsoDays(baseIso, -6);
      return {
        startDateIso: start,
        endDateIso: baseIso,
        label: `هفتگی (${formatToJalali(start)} تا ${formatToJalali(baseIso)})`,
      };
    }
    if (reportHorizon === 'MONTHLY') {
      const start = shiftIsoDays(baseIso, -29);
      return {
        startDateIso: start,
        endDateIso: baseIso,
        label: `ماهانه (${formatToJalali(start)} تا ${formatToJalali(baseIso)})`,
      };
    }
    const cleanFrom = (customFromIsoDate || baseIso).slice(0, 10);
    const cleanTo = (customToIsoDate || baseIso).slice(0, 10);
    const startDateIso = cleanFrom <= cleanTo ? cleanFrom : cleanTo;
    const endDateIso = cleanTo >= cleanFrom ? cleanTo : cleanFrom;
    return {
      startDateIso,
      endDateIso,
      label: `بازه دلخواه (${formatToJalali(startDateIso)} تا ${formatToJalali(endDateIso)})`,
    };
  }, [reportHorizon, selectedCalendarDate, customFromIsoDate, customToIsoDate]);

  const [liveOeeAnalytics, setLiveOeeAnalytics] = useState<any | null>(null);
  const [oeeLoading, setOeeLoading] = useState<boolean>(false);

  const fetchLiveOeeForWindow = React.useCallback(async () => {
    setOeeLoading(true);
    try {
      const params = new URLSearchParams({
        startDate: activeHorizonWindow.startDateIso,
        endDate: activeHorizonWindow.endDateIso,
      });
      const res = await fetch(`/api/oee/analytics?${params.toString()}`);
      const json = await res.json();
      if (res.ok && json?.success && json.data) {
        setLiveOeeAnalytics(json.data);
      }
    } catch {
      // keep existing liveOeeAnalytics on transient error
    } finally {
      setOeeLoading(false);
    }
  }, [activeHorizonWindow.startDateIso, activeHorizonWindow.endDateIso]);

  useEffect(() => {
    void fetchLiveOeeForWindow();
    const onSync = () => {
      void fetchLiveOeeForWindow();
    };
    window.addEventListener('kpims-wip-updated', onSync);
    window.addEventListener('kpims-master-data-updated', onSync);
    return () => {
      window.removeEventListener('kpims-wip-updated', onSync);
      window.removeEventListener('kpims-master-data-updated', onSync);
    };
  }, [fetchLiveOeeForWindow]);

  // Date-window filtered records & parts for Tab 4
  const horizonFilteredRecords = useMemo(() => {
    const { startDateIso, endDateIso } = activeHorizonWindow;
    const reportMoNumbersInWindow = new Set<string>(
      (liveOeeAnalytics?.sourceRecords?.productionReports || [])
        .map((r: any) => String(r.moNumber || '').trim())
        .filter(Boolean)
    );

    const matched = allRawRecords.filter(rec => {
      const sDate = (rec.scheduledDate || startDateIso).slice(0, 10);
      const eDate = (rec.scheduledEndDate || sDate).slice(0, 10);
      const overlapsWindow = sDate <= endDateIso && eDate >= startDateIso;
      return overlapsWindow || reportMoNumbersInWindow.has(rec.orderCode);
    });

    // Also include any production report from PostgreSQL in this date window whose MO/OP isn't already represented
    const existingKeys = new Set(matched.map(r => `${r.orderCode}::${r.opCode}`));
    (liveOeeAnalytics?.sourceRecords?.productionReports || []).forEach((rep: any) => {
      const key = `${rep.moNumber || 'MO'}::${rep.stepCode || `OP${rep.stepNumber || 10}`}`;
      if (!existingKeys.has(key)) {
        existingKeys.add(key);
        matched.push({
          orderCode: rep.moNumber || rep.reportNumber || '—',
          partName: rep.partName || 'قطعه تولیدی',
          partCode: rep.partCode || '—',
          carModel: 'عمومی',
          opCode: rep.stepCode || `OP${rep.stepNumber || 10}`,
          opTitle: rep.stepName || 'عملیات ثبت‌شده',
          machineName: rep.machineName || 'ماشین تولیدی',
          machineCode: rep.machineCode || rep.machineId || '—',
          stationHall: rep.hallLocation || 'سالن تولید',
          dieCode: '—',
          shiftName: rep.shiftName || 'شیفت صبح',
          dayName: formatToJalali(rep.dateKey || rep.reportDate),
          scheduledDate: (rep.dateKey || startDateIso).slice(0, 10),
          scheduledEndDate: (rep.dateKey || endDateIso).slice(0, 10),
          targetQty: Number(rep.goodQty || 0) + Number(rep.scrapQty || 0),
          completedGoodQty: Number(rep.goodQty || 0),
          wipQty: 0,
          scrapQty: Number(rep.scrapQty || 0),
          status: 'COMPLETED',
          isFinalOp: false,
          isCarryover: false,
        });
      }
    });

    return matched;
  }, [allRawRecords, activeHorizonWindow, liveOeeAnalytics]);

  const horizonFilteredParts = useMemo(() => {
    const activeOrders = new Set(horizonFilteredRecords.map(r => r.orderCode));
    return filteredParts.filter(item => activeOrders.has(item.orderCode));
  }, [filteredParts, horizonFilteredRecords]);

  // Global Aggregated KPIs (100% Real Data Filtered by Active Horizon Window)
  const kpiSummary = useMemo(() => {
    let totalOpsCount = 0;
    let completedOpsCount = 0;
    let rolledForwardOpsCount = 0;
    let totalPlannedOpPcs = 0;
    let totalGoodOpPcs = 0;
    let totalScrapOpPcs = 0;
    let totalWipInLinePcs = 0;
    let totalFinishedWarehousePcs = 0;

    horizonFilteredParts.forEach(item => {
      totalFinishedWarehousePcs += item.warehouseReceivedQty;
    });

    horizonFilteredRecords.forEach(rec => {
      totalOpsCount++;
      if (rec.status === 'COMPLETED' || (rec.targetQty > 0 && rec.completedGoodQty >= rec.targetQty)) {
        completedOpsCount++;
      }
      if (rec.status === 'ROLLED_FORWARD' || rec.isCarryover) {
        rolledForwardOpsCount++;
      }
      totalPlannedOpPcs += Number(rec.targetQty || 0);
      totalGoodOpPcs += Number(rec.completedGoodQty || 0);
      totalScrapOpPcs += Number(rec.scrapQty || 0);
      if (!rec.isFinalOp) {
        totalWipInLinePcs += Number(rec.wipQty || 0);
      }
    });

    const oeeSum = liveOeeAnalytics?.summary;
    const reportsInWindow = liveOeeAnalytics?.sourceRecords?.productionReports || [];
    const reportGoodSum = reportsInWindow.reduce((s: number, r: any) => s + Number(r.goodQty || 0), 0);
    const reportScrapSum = reportsInWindow.reduce((s: number, r: any) => s + Number(r.scrapQty || 0), 0);

    const effectiveGoodPcs = Math.max(totalGoodOpPcs, reportGoodSum);
    const effectiveScrapPcs = Math.max(totalScrapOpPcs, reportScrapSum);
    const attainmentPct =
      totalPlannedOpPcs > 0
        ? Math.min(100, Math.round((effectiveGoodPcs / totalPlannedOpPcs) * 100))
        : 0;

    const qualityPct =
      typeof oeeSum?.qualityPercent === 'number'
        ? Number(oeeSum.qualityPercent.toFixed(1))
        : effectiveGoodPcs + effectiveScrapPcs > 0
        ? Number(((effectiveGoodPcs / (effectiveGoodPcs + effectiveScrapPcs)) * 100).toFixed(1))
        : 0;

    const availabilityPct =
      typeof oeeSum?.availabilityPercent === 'number'
        ? Number(oeeSum.availabilityPercent.toFixed(1))
        : effectiveGoodPcs > 0
        ? 100
        : 0;

    const performancePct =
      typeof oeeSum?.performancePercent === 'number'
        ? Number(oeeSum.performancePercent.toFixed(1))
        : attainmentPct;

    const oeePct =
      typeof oeeSum?.oeePercent === 'number'
        ? Number(oeeSum.oeePercent.toFixed(1))
        : Number(
            ((availabilityPct / 100) * (performancePct / 100) * (qualityPct / 100) * 100).toFixed(1)
          );

    // Real Earned Hours vs Clocked Hours
    const idealRunMin = Number(oeeSum?.time?.idealRunTimeMinutes || 0);
    const operatingMin = Number(oeeSum?.time?.operatingTimeMinutes || 0);
    const earnedHours = Number((idealRunMin / 60).toFixed(1));
    const clockedHours = Number(
      ((operatingMin > 0 ? operatingMin : idealRunMin) / 60).toFixed(1)
    );
    const laborEfficiencyPct =
      clockedHours > 0
        ? Math.min(100, Number(((earnedHours / clockedHours) * 100).toFixed(1)))
        : effectiveGoodPcs > 0
        ? attainmentPct
        : 0;

    const activeMachineCodesInWindow = new Set(
      horizonFilteredRecords
        .map(r => r.machineCode)
        .filter(c => c && c !== '—')
    );
    const totalAvailableMachines = Math.max(1, machines.length || activeMachineCodesInWindow.size || 1);
    const machineUtilizationPct =
      activeMachineCodesInWindow.size > 0
        ? Math.min(
            100,
            Number(((activeMachineCodesInWindow.size / totalAvailableMachines) * 100).toFixed(1))
          )
        : 0;

    const unplannedDowntimeMin = Number(
      oeeSum?.time?.unplannedDowntimeMinutes ||
        liveOeeAnalytics?.downtimeSummary?.unplannedMinutes ||
        0
    );
    const unplannedDowntimeHours = Number((unplannedDowntimeMin / 60).toFixed(1));
    const mtbfHours =
      typeof oeeSum?.mtbfMinutes === 'number' && oeeSum.mtbfMinutes > 0
        ? Math.round(oeeSum.mtbfMinutes / 60)
        : 0;
    const mttrMinutes =
      typeof oeeSum?.mttrMinutes === 'number' && oeeSum.mttrMinutes > 0
        ? Math.round(oeeSum.mttrMinutes)
        : 0;
    const pmCompliancePct =
      unplannedDowntimeMin === 0 && (totalOpsCount > 0 || reportsInWindow.length > 0) ? 100 : 0;

    return {
      totalPartsScheduled: horizonFilteredParts.length,
      totalOpsCount,
      completedOpsCount,
      rolledForwardOpsCount,
      scaledPlannedPcs: totalPlannedOpPcs,
      scaledGoodPcs: effectiveGoodPcs,
      scaledScrapPcs: effectiveScrapPcs,
      totalWipInLinePcs,
      scaledWarehouseReceiptsPcs: totalFinishedWarehousePcs,
      attainmentPct,
      availabilityPct,
      performancePct,
      qualityPct,
      oeePct,
      earnedHours,
      clockedHours,
      laborEfficiencyPct,
      machineUtilizationPct,
      pmCompliancePct,
      mtbfHours,
      mttrMinutes,
      unplannedDowntimeHours,
    };
  }, [horizonFilteredParts, horizonFilteredRecords, liveOeeAnalytics, machines.length]);

  // Real Machine OEE Breakdown Rows (Synchronized with horizonFilteredRecords & PostgreSQL OEE Analytics)
  const realMachineOeeRows = useMemo(() => {
    const rowsByCode = new Map<
      string,
      {
        code: string;
        name: string;
        hall: string;
        shift: string;
        a: number;
        p: number;
        q: number;
        oee: number;
        hasActivity: boolean;
        records: typeof horizonFilteredRecords;
      }
    >();

    // 1. Seed from machines active in horizonFilteredRecords (so every scheduled/executed machine has matching drill-down records!)
    horizonFilteredRecords.forEach(rec => {
      const code = String(rec.machineCode || '').trim();
      if (!code || code === '—') return;
      const existing = rowsByCode.get(code);
      if (existing) {
        existing.records.push(rec);
      } else {
        rowsByCode.set(code, {
          code,
          name: rec.machineName || code,
          hall: rec.stationHall || 'سالن تولید',
          shift: rec.shiftName || 'شیفت صبح',
          a: 0,
          p: 0,
          q: 0,
          oee: 0,
          hasActivity: false,
          records: [rec],
        });
      }
    });

    // 2. Overlay real relational OEE calculations from /api/oee/analytics
    const apiMachines: any[] = Array.isArray(liveOeeAnalytics?.machines)
      ? liveOeeAnalytics.machines
      : [];

    apiMachines.forEach(am => {
      const code = String(am.machineCode || am.machineId || '').trim();
      if (!code) return;
      const matchingRecords = horizonFilteredRecords.filter(
        r =>
          r.machineCode === code ||
          r.machineCode === am.machineId ||
          r.machineName === am.machineName
      );
      const hasReportsOrOps =
        Number(am.reportsCount || 0) > 0 ||
        Number(am.downtimeEventsCount || 0) > 0 ||
        matchingRecords.length > 0;

      if (!hasReportsOrOps && !rowsByCode.has(code)) return;

      const totalPlanned = matchingRecords.reduce((s, r) => s + Number(r.targetQty || 0), 0) || Number(am.plannedQty || 0);
      const totalGood = Math.max(
        matchingRecords.reduce((s, r) => s + Number(r.completedGoodQty || 0), 0),
        Number(am.goodQty || 0)
      );
      const totalScrap = Math.max(
        matchingRecords.reduce((s, r) => s + Number(r.scrapQty || 0), 0),
        Number(am.scrapQty || 0)
      );

      const a =
        typeof am.availabilityPercent === 'number'
          ? Number(am.availabilityPercent.toFixed(1))
          : totalGood > 0
          ? 100
          : 0;
      const p =
        typeof am.performancePercent === 'number'
          ? Number(am.performancePercent.toFixed(1))
          : totalPlanned > 0
          ? Math.min(100, Number(((totalGood / totalPlanned) * 100).toFixed(1)))
          : 0;
      const q =
        typeof am.qualityPercent === 'number'
          ? Number(am.qualityPercent.toFixed(1))
          : totalGood + totalScrap > 0
          ? Number(((totalGood / (totalGood + totalScrap)) * 100).toFixed(1))
          : 0;
      const oee =
        typeof am.oeePercent === 'number'
          ? Number(am.oeePercent.toFixed(1))
          : Number(((a / 100) * (p / 100) * (q / 100) * 100).toFixed(1));

      rowsByCode.set(code, {
        code,
        name: am.machineName || rowsByCode.get(code)?.name || code,
        hall: am.hallLocation || rowsByCode.get(code)?.hall || 'سالن تولید',
        shift: matchingRecords[0]?.shiftName || 'شیفت صبح',
        a,
        p,
        q,
        oee,
        hasActivity: totalGood > 0 || Number(am.reportsCount || 0) > 0 || matchingRecords.length > 0,
        records: matchingRecords,
      });
    });

    // Compute fallback A/P/Q/OEE for any machine in rowsByCode that wasn't in apiMachines
    for (const row of rowsByCode.values()) {
      if (!row.hasActivity && row.records.length > 0) {
        const totalPlanned = row.records.reduce((s, r) => s + Number(r.targetQty || 0), 0);
        const totalGood = row.records.reduce((s, r) => s + Number(r.completedGoodQty || 0), 0);
        const totalScrap = row.records.reduce((s, r) => s + Number(r.scrapQty || 0), 0);
        row.a = totalGood > 0 ? 100 : 0;
        row.p = totalPlanned > 0 ? Math.min(100, Number(((totalGood / totalPlanned) * 100).toFixed(1))) : 0;
        row.q = totalGood + totalScrap > 0 ? Number(((totalGood / (totalGood + totalScrap)) * 100).toFixed(1)) : 0;
        row.oee = Number(((row.a / 100) * (row.p / 100) * (row.q / 100) * 100).toFixed(1));
        row.hasActivity = true;
      }
    }

    return Array.from(rowsByCode.values()).sort((x, y) => y.oee - x.oee || y.records.length - x.records.length);
  }, [horizonFilteredRecords, liveOeeAnalytics]);

  const uniqueCars = useMemo(
    () => Array.from(new Set(scheduleItems.map(i => i.carModel))),
    [scheduleItems]
  );

  const uniqueHalls = ['سالن برش', 'سالن پرس', 'سالن پرس سنگین', 'سالن جوشکاری', 'سالن رنگ', 'سالن کیفیت'];

  const handleSyncWithMo = React.useCallback(() => {
    requestConfirm({
      title: 'پاکسازی پیش‌نویس‌های محلی و همگام‌سازی با MO',
      message:
        'آیا مطمئن هستید؟ تمامی پیش‌نویس‌های محلی بدون دستور ساخت (MO) از ماتریس پاک می‌شوند و برنامه صرفاً با دستورات ساخت واقعی (MO) همگام‌سازی می‌گردد.',
      confirmLabel: 'پاکسازی و همگام‌سازی با MO',
      variant: 'warning',
      onConfirm: async () => {
        setLocalDraftItems([]);
        try {
          window.localStorage.setItem(STORAGE_KEY_MULTI_OP_APS, JSON.stringify([]));
        } catch {
          // ignore
        }
        await fetchRealManufacturingOrders();
        setToastNotice({
          type: 'success',
          title: 'ماتریس با دستورات ساخت واقعی (MO) همگام‌سازی شد',
          detail: 'تمامی پیش‌نویس‌های محلی پاکسازی شدند و صرفاً دستورات ساخت واقعی نمایش داده می‌شوند.',
        });
      },
    });
  }, [fetchRealManufacturingOrders, requestConfirm]);

  const showCompactActionFilterBar =
    activeModuleTab !== 'SHOP_FLOOR_EXECUTION' &&
    activeModuleTab !== 'OPERATOR_KIOSK' &&
    activeModuleTab !== 'FACTORY_OPS_CONTROL' &&
    activeModuleTab !== 'PRODUCTION_FLOOR_GANTT' &&
    activeModuleTab !== 'COIL_TRACEABILITY_SCRAP' &&
    activeModuleTab !== 'MANUFACTURING_ORDERS_LIST' &&
    activeModuleTab !== 'COIL_CUTTING_PROGRAM' &&
    activeModuleTab !== 'ENGINEERING_READINESS';

  return (
    <div className="space-y-3 text-right font-sans" dir="rtl">
      {/* Compact Utility Strip for Shop Floor (single slim row, zero bulky header) */}
      {activeModuleTab === 'SHOP_FLOOR_EXECUTION' && (
        <div className="flex items-center justify-end gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setIsVisualMoGuideOpen(true)}
            className="px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)] hover:bg-[var(--fiori-bg-selected)] text-[var(--fiori-brand)] text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            title="راهنمای تصویری گام‌به‌گام ثبت دستور ساخت (MO) و شارژ OP10"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>راهنمای MO / OP10</span>
          </button>
          <button
            type="button"
            onClick={handleSyncWithMo}
            className="sap-btn-standard flex items-center gap-1.5 px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
            title="همگام‌سازی مجدد دستورات ساخت واقعی از سرور"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>همگام‌سازی با MO</span>
          </button>
          <button
            type="button"
            onClick={() => router.openCreateMoModal()}
            className="sap-btn-emphasized flex items-center gap-1.5 px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>دستور کار جدید</span>
          </button>
        </div>
      )}

      {/* Unified Compact Filter + 3-Action Toolbar for Schedule/Analytics PP Sub-Tabs */}
      {showCompactActionFilterBar && (
        <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] p-2.5 space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2 text-xs items-center">
            <div className="lg:col-span-3 relative">
              <Search className="w-3.5 h-3.5 text-[var(--fiori-text-secondary)] absolute right-2.5 top-2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder="جستجوی قطعه، کد، MO، OP یا دستگاه..."
                className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] pr-8 pl-2.5 py-1.5 text-[var(--fiori-text-primary)] focus:outline-none focus:border-[var(--fiori-border-focus)]"
              />
            </div>

            <div className="lg:col-span-2">
              <select
                value={selectedStatusScope}
                onChange={e => {
                  setSelectedStatusScope(e.target.value as any);
                  setCurrentPage(1);
                }}
                className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1.5 text-[var(--fiori-text-primary)] font-medium focus:outline-none focus:border-[var(--fiori-border-focus)] cursor-pointer"
                title="فیلتر وضعیت تولید"
              >
                <option value="ALL">همه وضعیت‌ها</option>
                <option value="ACTIVE">فقط فعال</option>
                <option value="IN_PROGRESS">حین تولید</option>
                <option value="PLANNED">برنامه‌ریزی‌شده</option>
                <option value="COMPLETED">تکمیل‌شده ({toPersianDigits(completedScheduleCount)})</option>
              </select>
            </div>

            <div className="lg:col-span-2">
              <select
                value={selectedCarFilter}
                onChange={e => {
                  setSelectedCarFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1.5 text-[var(--fiori-text-primary)] font-medium focus:outline-none focus:border-[var(--fiori-border-focus)] cursor-pointer"
              >
                <option value="ALL">همه خودروها ({toPersianDigits(uniqueCars.length)})</option>
                {uniqueCars.map(car => (
                  <option key={car} value={car}>
                    {car}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-2">
              <select
                value={selectedHallFilter}
                onChange={e => {
                  setSelectedHallFilter(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full bg-white border border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] px-2 py-1.5 text-[var(--fiori-text-primary)] font-medium focus:outline-none focus:border-[var(--fiori-border-focus)] cursor-pointer"
              >
                <option value="ALL">همه سالن‌ها</option>
                {uniqueHalls.map(h => (
                  <option key={h} value={h}>
                    {h}
                  </option>
                ))}
              </select>
            </div>

            <div className="lg:col-span-3 flex items-center gap-1.5">
              <JalaliDatePicker
                value={selectedCalendarDate}
                onChange={(_jalali, iso) => handleSelectCalendarDate(iso)}
                placeholder="تاریخ اجرا..."
                className="flex-1 min-w-0"
              />
              {activeModuleTab === 'MULTI_PART_SCHEDULER' && (
                <label
                  className="inline-flex items-center gap-1 px-2 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-input)] bg-white text-[11px] font-medium text-[var(--fiori-text-primary)] cursor-pointer select-none whitespace-nowrap shrink-0"
                  title="نمایش صرفاً برنامه‌های دارای مرحله در تاریخ انتخاب‌شده"
                >
                  <input
                    type="checkbox"
                    checked={filterOpBySelectedDate}
                    onChange={e => {
                      setFilterOpBySelectedDate(e.target.checked);
                      setCurrentPage(1);
                    }}
                    className="accent-[var(--fiori-brand)] w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>فقط این تاریخ</span>
                </label>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[var(--fiori-border-subtle)] flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                دسترسی سریع عملیات تولید و دستورات ساخت (MO)
              </span>
              <ClearFiltersButton
                size="xs"
                visible={
                  Boolean(searchQuery.trim()) ||
                  selectedStatusScope !== 'ALL' ||
                  selectedCarFilter !== 'ALL' ||
                  selectedHallFilter !== 'ALL' ||
                  filterOpBySelectedDate
                }
                onClick={() => {
                  setSearchQuery('');
                  setSelectedStatusScope('ALL');
                  setSelectedCarFilter('ALL');
                  setSelectedHallFilter('ALL');
                  setFilterOpBySelectedDate(false);
                  setCurrentPage(1);
                }}
              />
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setIsVisualMoGuideOpen(true)}
                className="px-2.5 py-1 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-brand-border)] bg-[var(--fiori-brand-bg)] hover:bg-[var(--fiori-bg-selected)] text-[var(--fiori-brand)] text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                title="راهنمای تصویری گام‌به‌گام ثبت دستور ساخت (MO) و رفع خطای متناظر پیدا نشد"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>راهنمای MO / OP10</span>
              </button>
              <button
                type="button"
                onClick={handleSyncWithMo}
                className="sap-btn-standard flex items-center gap-1.5 px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
                title="حذف پیش‌نویس‌های محلی و بارگذاری مجدد دستورات ساخت واقعی از سرور"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>همگام‌سازی با MO</span>
              </button>
              <button
                type="button"
                onClick={() => router.openCreateMoModal()}
                className="sap-btn-emphasized flex items-center gap-1.5 px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>دستور کار جدید</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Toast Notification */}
      {toastNotice && (
        <FioriMessageStrip
          tone={toastNotice.type === 'warning' ? 'warning' : 'success'}
          title={toastNotice.title}
          onClose={() => setToastNotice(null)}
        >
          {toastNotice.detail}
        </FioriMessageStrip>
      )}

      {/* ==================================================================== */}
      {/* TAB -1: SHOP-FLOOR EXECUTION & CONTROL (KPIMS P3)                    */}
      {/* ==================================================================== */}
      {activeModuleTab === 'SHOP_FLOOR_EXECUTION' && (
        <ShopFloorExecutionView onGlobalRefresh={handleUnifiedRefresh} />
      )}

      {/* ==================================================================== */}
      {/* TAB -0.75: OPERATOR TOUCH KIOSK, DIE PM STROKE COUNTER & SCORECARD   */}
      {/* ==================================================================== */}
      {activeModuleTab === 'OPERATOR_KIOSK' && (
        <OperatorKioskAndShiftView onRefreshData={handleUnifiedRefresh} />
      )}

      {/* ==================================================================== */}
      {/* TAB -0.6: SUBCONTRACTING, NCR QUARANTINE, OFFCUTS & MORNING BRIEF   */}
      {/* ==================================================================== */}
      {activeModuleTab === 'FACTORY_OPS_CONTROL' && (
        <FactoryOperationsControlView parts={parts} onRefreshData={handleUnifiedRefresh} />
      )}

      {/* ==================================================================== */}
      {/* TAB -0.5: VISUAL PRODUCTION FLOOR WIP GANTT CHART & BOTTLENECKS      */}
      {/* ==================================================================== */}
      {activeModuleTab === 'PRODUCTION_FLOOR_GANTT' && (
        <ProductionFloorGanttView
          machines={machines}
          onRefreshData={handleUnifiedRefresh}
          onSelectMo={mo => onMoSelect?.(mo.id)}
        />
      )}

      {/* ==================================================================== */}
      {/* TAB -0.25: COIL-TO-PART TRACEABILITY & SCRAP WEIGHT LOSS DASHBOARD   */}
      {/* ==================================================================== */}
      {activeModuleTab === 'COIL_TRACEABILITY_SCRAP' && (
        <CoilTraceabilityScrapView onRefreshData={handleUnifiedRefresh} />
      )}

      {/* ==================================================================== */}
      {/* TAB 0: DEDICATED MANUFACTURING ORDERS (MO) MANAGEMENT & GUIDE        */}
      {/* ==================================================================== */}
      {activeModuleTab === 'MANUFACTURING_ORDERS_LIST' && (
        <ManufacturingOrdersManagementView
          parts={parts}
          routings={routings}
          onRefreshData={handleUnifiedRefresh}
          onSyncWithMo={handleSyncWithMo}
        />
      )}

      {/* ==================================================================== */}
      {/* TAB 0.5: COIL CUTTING PROGRAM (برنامه برشکاری ورق رول FR-023)       */}
      {/* ==================================================================== */}
      {activeModuleTab === 'COIL_CUTTING_PROGRAM' && (
        <CoilCuttingProgramView
          parts={parts}
          routings={routings}
          onRefreshData={handleUnifiedRefresh}
        />
      )}

      {/* ==================================================================== */}
      {/* TAB 0.6: ENGINEERING READINESS (پایش مسیر تولید و BOM + شروع تولید) */}
      {/* ==================================================================== */}
      {activeModuleTab === 'ENGINEERING_READINESS' && (
        <EngineeringReadinessView onRefreshData={handleUnifiedRefresh} />
      )}

      {/* ==================================================================== */}
      {/* TAB 1: MULTI-PART & STAGGERED MULTI-OP SCHEDULER MATRIX              */}
      {/* ==================================================================== */}
      {activeModuleTab === 'MULTI_PART_SCHEDULER' && (
        <div className="space-y-3">
          <MoQuickTrackerWidget
            parts={parts}
            routings={routings}
            onRefreshData={handleUnifiedRefresh}
            onOpenFullMoList={() => handleSelectModuleTab('MANUFACTURING_ORDERS_LIST')}
          />

          <MachineOverlapAlertWidget compact />

          {paginatedParts.length === 0 ? (
            <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-8 text-center">
              <EmptyState
                variant={searchQuery || selectedCarFilter !== 'ALL' || selectedHallFilter !== 'ALL' || selectedStatusScope !== 'ALL' || filterOpBySelectedDate ? 'FILTER_NO_MATCH' : 'NO_DATA'}
                title={
                  searchQuery
                    ? `قطعه‌ای با عبارت «${searchQuery}» یافت نشد`
                    : selectedStatusScope !== 'ALL' || filterOpBySelectedDate
                    ? 'برنامه‌ای مطابق فیلتر وضعیت یا تاریخ انتخاب‌شده یافت نشد'
                    : 'هیچ دستور ساخت فعال (MO) یا برنامه‌ای در ماتریس زمان‌بندی ثبت نشده است'
                }
                description={
                  searchQuery || selectedStatusScope !== 'ALL' || filterOpBySelectedDate
                    ? undefined
                    : 'این بخش به‌صورت مستقیم از «مدیریت دستورات ساخت (MO)» تغذیه می‌شود. برای شروع تولید واقعی، ابتدا یک دستور ساخت رسمی صادر کنید.'
                }
                actionLabel={
                  searchQuery || selectedCarFilter !== 'ALL' || selectedHallFilter !== 'ALL' || selectedStatusScope !== 'ALL' || filterOpBySelectedDate
                    ? 'پاک‌کردن فیلترها'
                    : 'رفتن به مدیریت دستورات ساخت (MO)'
                }
                onAction={() => {
                  if (searchQuery || selectedCarFilter !== 'ALL' || selectedHallFilter !== 'ALL' || selectedStatusScope !== 'ALL' || filterOpBySelectedDate) {
                    setSearchQuery('');
                    setSelectedCarFilter('ALL');
                    setSelectedHallFilter('ALL');
                    setSelectedStatusScope('ALL');
                    setFilterOpBySelectedDate(false);
                    setHideCompletedOrders(false);
                  } else {
                    handleSelectModuleTab('MANUFACTURING_ORDERS_LIST');
                  }
                }}
                compact
              />
            </div>
          ) : (
            <div className="space-y-3">
              <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] overflow-hidden">
                <FioriToolbar
                  variant="table"
                  title={`برنامه‌های صفحه جاری: ${toPersianDigits(paginatedParts.length)} · بازشده: ${toPersianDigits(
                    schedExpandedCount(paginatedParts.map(p => p.id))
                  )}`}
                  startContent={<Calendar className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />}
                  endContent={
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--fiori-text-secondary)] cursor-pointer select-none px-2 py-1 rounded border border-[var(--fiori-border-subtle)] bg-white hover:bg-[var(--fiori-bg-hover)] whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={hideCompletedOrders}
                          onChange={e => {
                            setHideCompletedOrders(e.target.checked);
                            setCurrentPage(1);
                          }}
                          className="accent-[var(--fiori-brand)] w-3.5 h-3.5 cursor-pointer"
                        />
                        <span>
                          مخفی‌سازی تکمیل‌شده‌ها ({toPersianDigits(completedScheduleCount)})
                        </span>
                      </label>
                      <button
                        type="button"
                        onClick={() => expandAllSched(paginatedParts.map(p => p.id))}
                        className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
                      >
                        باز کردن همه
                      </button>
                      <button
                        type="button"
                        onClick={collapseAllSched}
                        className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
                      >
                        بستن همه
                      </button>
                    </div>
                  }
                />
              </div>

              {paginatedParts.map(item => {
                const finalOpReceiptDoc = item.ops[item.ops.length - 1]?.warehouseReceiptDocNumber;
                const isCardOpen = isSchedExpanded(item.id);
                const isItemDone = isScheduleItemCompleted(item);
                const activeOp =
                  item.ops.find(o => o.status === 'IN_PROGRESS') ||
                  item.ops.find(o => o.status === 'ON_HOLD') ||
                  item.ops.find(o => o.status !== 'COMPLETED');
                const completedOpsCount = item.ops.filter(o => o.status === 'COMPLETED').length;
                const progressPct =
                  item.weeklyTargetQty > 0
                    ? Math.min(100, Math.round((item.warehouseReceivedQty / item.weeklyTargetQty) * 100))
                    : 0;
                return (
                  <div
                    key={item.id}
                    className={`sap-card overflow-hidden ${isItemDone ? 'opacity-75' : ''}`}
                  >
                    {/* SAP Object Header Bar */}
                    <div
                      onClick={() => toggleSchedExpanded(item.id)}
                      className={`px-3.5 py-2.5 bg-[#f7f7f7] flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs cursor-pointer hover:bg-[#eff6fc] transition-colors ${
                        isCardOpen ? 'border-b border-[#d9d9d9]' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        {isCardOpen ? (
                          <ChevronDown className="w-4 h-4 text-[#007cc0] shrink-0" />
                        ) : (
                          <ChevronLeft className="w-4 h-4 text-[#666666] shrink-0" />
                        )}
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            setActiveTimelineOrder(item);
                            setIsTimelineModalOpen(true);
                          }}
                          className="font-mono font-semibold text-xs bg-[#e5f3fa] hover:bg-[#d2eaf7] text-[#007cc0] border border-[#b3ddf2] px-2 py-0.5 rounded cursor-pointer transition flex items-center gap-1 whitespace-nowrap"
                          title="مشاهده تایم‌لاین و شناسنامه دستور ساخت"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          <span>{item.orderCode}</span>
                        </button>
                        {item.sourceType === 'REAL_MO' ? (
                          <span className="px-1.5 py-0.5 rounded bg-[#ebf7ef] text-[#107e3e] border border-[#a9dfbf] text-[10px] font-semibold whitespace-nowrap">
                            {item.planNumber ? `MPS: ${item.planNumber}` : 'MO مستقل'}
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded bg-[#fff4e5] text-[#b45309] border border-[#f5cba7] text-[10px] font-semibold whitespace-nowrap">
                            پیش‌نویس محلی (بدون MO)
                          </span>
                        )}
                        {item.startDate && (
                          <span className="font-mono text-[11px] text-[#555555] bg-white border border-[#d9d9d9] rounded px-1.5 py-0.5 tabular-nums whitespace-nowrap">
                            {formatToJalali(item.startDate)}
                            {item.dueDate ? ` تا ${formatToJalali(item.dueDate)}` : ''}
                          </span>
                        )}
                        <span className="font-semibold text-[#333333] text-sm">{item.partName}</span>
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            router.traceDocument(item.partCode, 'INVENTORY_LEDGER');
                          }}
                          className="sap-doc-link font-mono cursor-pointer"
                        >
                          {item.partCode}
                        </button>
                        <span className="text-[#d9d9d9]">·</span>
                        <span className="text-[#666666]">{item.carModel}</span>
                        {activeOp && (
                          <>
                            <span className="text-[#d9d9d9]">·</span>
                            <span className="text-[#007cc0] font-medium">
                              مرحله جاری: <strong className="font-mono">{activeOp.opCode}</strong> ({toPersianDigits(completedOpsCount)}/{toPersianDigits(item.ops.length)})
                            </span>
                          </>
                        )}
                        {item.parentProductCode && (
                          <>
                            <span className="text-[#d9d9d9]">·</span>
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                router.traceDocument(item.parentProductCode!, 'INVENTORY_LEDGER');
                              }}
                              className="sap-doc-link font-mono text-[11px] cursor-pointer"
                            >
                              زیرمجموعه: {item.parentProductCode}
                            </button>
                          </>
                        )}
                      </div>

                      <div
                        className="flex items-center justify-between lg:justify-end gap-3 flex-wrap"
                        onClick={e => e.stopPropagation()}
                      >
                        {/* Key Metrics Inline */}
                        <div className="flex items-center gap-2.5 font-mono tabular-nums text-xs">
                          <span className="text-[#666666]">
                            هدف: <strong className="text-[#333333]">{formatNumber(item.weeklyTargetQty)}</strong>
                          </span>
                          <span className="text-[#d9d9d9]">·</span>
                          <span className="text-[#666666]">
                            ورق: <strong className="text-[#333333]">{formatNumber(item.rawMaterialIssuedKg)}</strong> kg
                          </span>
                          <span className="text-[#d9d9d9]">·</span>
                          <span className="text-[#107e3e] flex items-center gap-1">
                            <span>رسید: <strong>{formatNumber(item.warehouseReceivedQty)}</strong> ({toPersianDigits(progressPct)}٪)</span>
                            {finalOpReceiptDoc && (
                              <button
                                type="button"
                                onClick={() => router.traceDocument(finalOpReceiptDoc, 'INVENTORY_LEDGER')}
                                className="sap-doc-link font-mono cursor-pointer"
                              >
                                ({finalOpReceiptDoc})
                              </button>
                            )}
                          </span>
                        </div>

                        {/* Compact SAP Action Controls */}
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => toggleSchedExpanded(item.id)}
                            className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
                          >
                            {isCardOpen ? 'بستن مراحل' : 'مشاهده مراحل'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (item.sourceType === 'REAL_MO' && item.moId) {
                                setLoadMatModalContext({ partItem: item, opStep: item.ops[0] });
                              } else {
                                handleIssueRawMaterialToLine(item);
                              }
                            }}
                            className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap inline-flex items-center gap-1"
                          >
                            <PackagePlus className="w-3 h-3 text-[#007cc0]" />
                            <span>{item.sourceType === 'REAL_MO' ? 'حواله مواد (۲۶۱)' : 'حواله ورق به OP10'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveTimelineOrder(item);
                              setIsTimelineModalOpen(true);
                            }}
                            className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
                          >
                            تایم‌لاین
                          </button>
                          {item.sourceType === 'REAL_MO' ? (
                            <button
                              type="button"
                              onClick={() => handleSelectModuleTab('MANUFACTURING_ORDERS_LIST')}
                              className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
                              title="مدیریت، ویرایش یا حذف این دستور ساخت در تب مدیریت دستورات ساخت (MO)"
                            >
                              مدیریت در MO
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => handleOpenEditScheduleItem(item)}
                                className="p-1.5 bg-[#ffffff] hover:bg-[#e5f3fa] text-[#007cc0] border border-[#bfbfbf] rounded transition cursor-pointer"
                                title="ویرایش پیش‌نویس زمان‌بندی"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              {item.status === 'CANCELLED' ? (
                                <span className="px-2 py-0.5 rounded bg-[#ffecec] text-[#bb0000] border border-[#f5b7b1] text-[11px] font-semibold">
                                  ابطال شده ({item.cancelReason || 'Reversed'})
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleReverseScheduleItem(item.id, item.partName)}
                                  className="p-1.5 bg-[#ffffff] hover:bg-[#fff4e5] text-[#666666] hover:text-[#b45309] border border-[#bfbfbf] rounded transition cursor-pointer"
                                  title="ابطال موقت (Reversal)"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDeleteScheduleItem(item)}
                                className="p-1.5 bg-[#ffffff] hover:bg-[#ffecec] text-[#666666] hover:text-[#bb0000] border border-[#bfbfbf] rounded transition cursor-pointer"
                                title="حذف کامل پیش‌نویس زمان‌بندی از ماتریس"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Full-Width SAP ALV Operations Table */}
                    {isCardOpen && (
                    <div className="overflow-x-auto">
                      <table className="sap-table-compact w-full text-right text-xs">
                        <thead className="bg-[#ffffff] border-b border-[#d9d9d9] text-[#333333] font-semibold">
                          <tr>
                            <th className="w-24">کد مرحله</th>
                            <th>شرح عملیات</th>
                            <th>ایستگاه کاری / دستگاه</th>
                            <th className="w-44">تاریخ اجرا و انتقالی</th>
                            <th className="w-32">وضعیت</th>
                            <th className="w-40">بافر ورودی (پای خط)</th>
                            <th className="w-32">تولید سالم / هدف</th>
                            <th className="w-28">موجودی خروجی</th>
                            <th className="w-40 text-left">ثبت کارکرد</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#e8e8e8] tabular-nums">
                          {item.ops.map((op, oIdx) => {
                            const opIsoDate = (op.scheduledDate || selectedCalendarDate).slice(0, 10);
                            const isScheduledForSelectedDay = opIsoDate === selectedCalendarDate;
                            const prevOp = oIdx > 0 ? item.ops[oIdx - 1] : null;
                            const isLocked = prevOp !== null && prevOp.completedGoodQty === 0;
                            const inputWip = calculateOpInputWip(item, oIdx);
                            const isWipSufficient = inputWip >= op.effectiveTargetQty;
                            const isWipEmpty = inputWip === 0;
                            const remainingForOp = Math.max(0, op.effectiveTargetQty - op.completedGoodQty);

                            return (
                              <tr
                                key={op.opId}
                                className={`transition-colors ${
                                  isLocked
                                    ? 'bg-[#f7f7f7] text-[#666666]'
                                    : op.isCarryover
                                    ? 'bg-[#fff7ed]/70 hover:bg-[#e5f3fa]'
                                    : isScheduledForSelectedDay
                                    ? 'bg-[#fff4e5]/40 hover:bg-[#e5f3fa]'
                                    : 'hover:bg-[#e5f3fa]'
                                }`}
                              >
                                <td className="whitespace-nowrap">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-mono font-semibold text-[#333333]">
                                      {op.opCode}
                                    </span>
                                    {op.isFinalOp && (
                                      <span className="text-[10px] text-[#107e3e] font-semibold">
                                        · نهایی
                                      </span>
                                    )}
                                  </div>
                                </td>

                                <td className="font-medium text-[#333333]">
                                  {op.opTitle}
                                </td>

                                <td className="text-[#666666] whitespace-nowrap">
                                  <span>{op.machineName}</span>
                                  <span className="font-mono text-[11px] text-[#666666] mr-1">
                                    ({op.machineCode})
                                  </span>
                                </td>

                                <td className="whitespace-nowrap">
                                  <div className="flex flex-col gap-1 min-w-[145px]">
                                    <JalaliDatePicker
                                      value={opIsoDate}
                                      onChange={(_jalali, iso) => {
                                        void handleChangeOpScheduledDate(item, op, iso);
                                      }}
                                      placeholder="انتخاب تاریخ..."
                                    />
                                    {op.isCarryover && remainingForOp > 0 && (
                                      <span className="text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 whitespace-nowrap">
                                        انتقالی ({toPersianDigits(op.carryoverDays || 1)} روز) · مانده {formatNumber(remainingForOp)}
                                      </span>
                                    )}
                                  </div>
                                </td>

                                <td className="whitespace-nowrap">
                                  <select
                                    value={op.status}
                                    onChange={e =>
                                      handleChangeOpStatusAudit(
                                        item,
                                        op,
                                        e.target.value as ScheduledOpStep['status']
                                      )
                                    }
                                    className={`text-xs font-semibold px-2 py-0.5 rounded border cursor-pointer focus:outline-none ${
                                      op.status === 'COMPLETED'
                                        ? 'bg-[#ebf5ec] text-[#107e3e] border-[#b7dfbf]'
                                        : op.status === 'IN_PROGRESS'
                                        ? 'bg-[#e5f3fa] text-[#007cc0] border-[#b3ddf2]'
                                        : op.status === 'ON_HOLD'
                                        ? 'bg-[#ffecec] text-[#bb0000] border-[#f5b7b1]'
                                        : 'bg-[#ffffff] text-[#333333] border-[#bfbfbf]'
                                    }`}
                                  >
                                    <option value="PLANNED">برنامه‌ریزی‌شده</option>
                                    <option value="IN_PROGRESS">در جریان</option>
                                    <option value="ON_HOLD">توقف موقت</option>
                                    <option value="COMPLETED">تکمیل‌شده</option>
                                  </select>
                                </td>

                                <td className="whitespace-nowrap font-mono">
                                  <span
                                    className={`font-bold ${
                                      isWipEmpty
                                        ? 'text-[#bb0000]'
                                        : isWipSufficient
                                        ? 'text-[#107e3e]'
                                        : 'text-[#333333]'
                                    }`}
                                  >
                                    {formatNumber(inputWip)} عدد
                                  </span>
                                  <span className="font-sans text-[10px] text-[#666666] mr-1.5">
                                    ·{' '}
                                    {isWipEmpty
                                      ? item.sourceType === 'REAL_MO' && oIdx === 0
                                        ? 'نیازمند حواله ۲۶۱'
                                        : 'بدون بافر'
                                      : isWipSufficient
                                      ? 'کافی'
                                      : 'تغذیه جزئی'}
                                  </span>
                                </td>

                                <td className="whitespace-nowrap font-mono">
                                  <strong
                                    className={
                                      op.completedGoodQty >= op.effectiveTargetQty
                                        ? 'text-[#107e3e]'
                                        : 'text-[#333333]'
                                    }
                                  >
                                    {formatNumber(op.completedGoodQty)}
                                  </strong>
                                  <span className="text-[#666666] mx-1">/</span>
                                  <span className="text-[#666666]">
                                    {formatNumber(op.effectiveTargetQty)}
                                  </span>
                                </td>

                                <td className="whitespace-nowrap font-mono font-bold text-[#333333]">
                                  {formatNumber(op.wipBufferAfterOp)} عدد
                                </td>

                                <td className="whitespace-nowrap text-left">
                                  <div className="inline-flex items-center gap-1">
                                    {item.sourceType === 'REAL_MO' &&
                                      item.moId &&
                                      isWipEmpty &&
                                      !isLocked &&
                                      op.status !== 'COMPLETED' && (
                                        <button
                                          type="button"
                                          onClick={() => setLoadMatModalContext({ partItem: item, opStep: op })}
                                          className="px-2 py-1 rounded text-[11px] font-semibold bg-[#e5f3fa] hover:bg-[#d2eaf7] text-[#0057b8] border border-[#b3ddf2] inline-flex items-center gap-1 cursor-pointer"
                                          title="بارگذاری مواد اولیه (حواله ۲۶۱) برای شارژ موجودی قابل پردازش این ایستگاه"
                                        >
                                          <PackagePlus className="w-3 h-3" />
                                          <span>بارگذاری مواد</span>
                                        </button>
                                      )}
                                    <button
                                      type="button"
                                      onClick={() => handleOpenOpExecutionModal(item, op)}
                                      className={`px-2.5 py-1 rounded font-medium text-[11px] transition cursor-pointer ${
                                        isLocked
                                          ? 'bg-[#f5f5f5] hover:bg-[#e8e8e8] text-[#666666] border border-[#d9d9d9]'
                                          : 'sap-btn-standard'
                                      }`}
                                    >
                                      {isLocked
                                        ? `قفل (${prevOp?.opCode})`
                                        : op.isFinalOp
                                        ? 'ثبت تولید + رسید انبار'
                                        : 'ثبت کارکرد مرحله'}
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
                );
              })}

              {/* Pagination Footer */}
              {totalPages > 1 && (
                <div className="p-2.5 sap-card flex items-center justify-between text-xs">
                  <span className="text-[#666666]">
                    صفحه {toPersianDigits(currentPage)} از {toPersianDigits(totalPages)} (کل قطعات:{' '}
                    {toPersianDigits(filteredParts.length)})
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={currentPage <= 1}
                      onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                      className="sap-btn-standard px-2.5 py-1 disabled:opacity-40 cursor-pointer flex items-center gap-1"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                      <span>قبلی</span>
                    </button>
                    <button
                      type="button"
                      disabled={currentPage >= totalPages}
                      onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                      className="sap-btn-standard px-2.5 py-1 disabled:opacity-40 cursor-pointer flex items-center gap-1"
                    >
                      <span>بعدی</span>
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 2: DAILY SHOP-FLOOR DISPATCH SHEET (PRINTABLE FOR LINE)          */}
      {/* ==================================================================== */}
      {activeModuleTab === 'DAILY_DISPATCH_SHEET' && (
        <div className="sap-card p-4 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e8e8e8] pb-3">
            <div>
              <h3 className="text-sm font-semibold text-[#333333] flex items-center gap-2">
                <Printer className="w-4 h-4 text-[#007cc0]" />
                <span>
                  برنامه روزانه ایستگاه‌ها و خطوط تولید جهت تحویل به سرپرستان سالن — تاریخ{' '}
                  {formatToJalali(selectedCalendarDate)}
                </span>
              </h3>
              <p className="text-xs text-[#666666] mt-0.5">
                مراحل برنامه‌ریزی‌شده در این تاریخ به‌همراه کارهای نیمه‌تمام و مانده انتقالی از روزهای قبل (همگام با کنسول کارگاه و MO)
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4b5563] cursor-pointer select-none px-2.5 py-1.5 rounded border border-[#bfbfbf] bg-white hover:bg-[#f5f6f7] whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={hideCompletedOrders}
                  onChange={e => setHideCompletedOrders(e.target.checked)}
                  className="accent-[#007cc0] w-3.5 h-3.5 cursor-pointer"
                />
                <span>مخفی‌سازی تکمیل‌شده‌ها</span>
              </label>

              <select
                value={selectedShiftFilter}
                onChange={e => setSelectedShiftFilter(e.target.value)}
                className="bg-[#ffffff] border border-[#bfbfbf] rounded px-2.5 py-1.5 text-xs font-semibold text-[#333333] focus:border-[#007cc0] focus:outline-none"
              >
                <option value="ALL">همه شیفت‌ها (صبح و عصر)</option>
                <option value="شیفت صبح">فقط شیفت صبح</option>
                <option value="شیفت عصر">فقط شیفت عصر</option>
              </select>

              <button
                type="button"
                onClick={handlePrintDailyDispatchSheet}
                className="sap-btn-emphasized flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>چاپ رسمی برگه برنامه روزانه خط (A4 ایزوله)</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const headers = [
                    'تاریخ اجرا',
                    'وضعیت انتقالی',
                    'شماره دستور کار',
                    'کد قطعه',
                    'نام قطعه',
                    'کد مرحله (OP)',
                    'شرح عملیات',
                    'سالن',
                    'کد دستگاه',
                    'کد قالب',
                    'شیفت',
                    'تیراژ هدف روز',
                    'تولید ثبت‌شده',
                    'ضایعات',
                  ];
                  const rows = dailyScheduledOperations.map(r => [
                    formatToJalali(r.op.scheduledDate || selectedCalendarDate),
                    r.isCarryoverOnDate ? 'انتقالی از روزهای قبل' : 'برنامه روز جاری',
                    r.partItem.orderCode,
                    r.partItem.partCode,
                    r.partItem.partName,
                    r.op.opCode,
                    r.op.opTitle,
                    r.op.stationHall,
                    r.op.machineCode,
                    r.op.dieCode,
                    r.op.shiftName,
                    r.op.effectiveTargetQty,
                    r.op.completedGoodQty,
                    r.op.scrapQty,
                  ]);
                  exportToCsv(`برنامه_روزانه_خط_تولید_${selectedCalendarDate}`, headers, rows);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-[#107e3e] hover:bg-[#0d6832] text-[#ffffff] rounded text-xs font-medium cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>خروجی اکسل برنامه خط</span>
              </button>
            </div>
          </div>

          {/* Real Jalali Date Navigation + Automatic Carryover Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              {[
                { label: 'دیروز', offset: -1 },
                { label: 'امروز', offset: 0 },
                { label: 'فردا', offset: 1 },
              ].map(btn => {
                const d = new Date();
                d.setDate(d.getDate() + btn.offset);
                const iso = d.toISOString().slice(0, 10);
                const isActive = selectedCalendarDate === iso;
                return (
                  <button
                    key={btn.label}
                    type="button"
                    onClick={() => handleSelectCalendarDate(iso)}
                    className={`px-3 py-1 rounded text-xs font-medium border transition cursor-pointer ${
                      isActive
                        ? 'bg-[#007cc0] text-[#ffffff] border-[#007cc0]'
                        : 'bg-[#f7f7f7] text-[#333333] border-[#d9d9d9] hover:bg-[#e5f3fa] hover:text-[#007cc0]'
                    }`}
                  >
                    {btn.label} ({formatToJalali(iso)})
                  </button>
                );
              })}
              <div className="w-44">
                <JalaliDatePicker
                  value={selectedCalendarDate}
                  onChange={(_jalali, iso) => handleSelectCalendarDate(iso)}
                  placeholder="انتخاب تاریخ..."
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-1.5 text-xs font-medium text-[#333333] cursor-pointer select-none bg-[#fff7ed] border border-[#fed7aa] rounded px-2.5 py-1">
              <input
                type="checkbox"
                checked={includeCarryoverInDaily}
                onChange={e => setIncludeCarryoverInDaily(e.target.checked)}
                className="accent-[#007cc0] cursor-pointer"
              />
              <span>نمایش خودکار کارهای ناتمام و انتقالی از تاریخ‌های قبل</span>
            </label>
          </div>

          <div className="overflow-x-auto border border-[#d9d9d9] rounded">
            <table className="sap-table-compact w-full text-right text-xs">
              <thead className="bg-[#ffffff] border-b border-[#d9d9d9] text-[#333333]">
                <tr>
                  <th>#</th>
                  <th>
                    <span className="inline-flex items-center">
                      <span>دستور کار</span>
                      <MetricTooltip metric="MO" />
                    </span>
                  </th>
                  <th>
                    <span className="inline-flex items-center">
                      <span>قطعه و پروژه</span>
                      <MetricTooltip metric="BOM" />
                    </span>
                  </th>
                  <th>مرحله (OP)</th>
                  <th>سالن و دستگاه / پرس</th>
                  <th>
                    <span className="inline-flex items-center">
                      <span>کد قالب</span>
                      <MetricTooltip metric="SMED" />
                    </span>
                  </th>
                  <th>شیفت</th>
                  <th>
                    <span className="inline-flex items-center">
                      <span>تغذیه ورودی</span>
                      <MetricTooltip metric="WIP" />
                    </span>
                  </th>
                  <th className="font-semibold text-[#333333]">هدف امروز (با انتقالی)</th>
                  <th className="text-[#107e3e]">تولید سالم</th>
                  <th className="text-[#e9730c]">مانده مرحله</th>
                  <th className="text-center">وضعیت خط</th>
                  <th className="text-left">عملیات و اکشن‌ها</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#e8e8e8] tabular-nums">
                {dailyScheduledOperations.length === 0 ? (
                  <tr>
                    <td colSpan={13} className="py-8 px-4 text-center">
                      <EmptyState
                        variant="NO_SCHEDULE"
                        title={`هیچ برنامه فعالی برای تاریخ ${formatToJalali(selectedCalendarDate)} (${selectedShiftFilter === 'ALL' ? 'همه شیفت‌ها' : selectedShiftFilter}) یافت نشد`}
                        actionLabel="بازگشت به ماتریس برنامه‌ریزی"
                        onAction={() => handleSelectModuleTab('MULTI_PART_SCHEDULER')}
                        secondaryActionLabel="نمایش امروز با کارهای انتقالی"
                        onSecondaryAction={() => {
                          setSelectedShiftFilter('ALL');
                          setIncludeCarryoverInDaily(true);
                          handleSelectCalendarDate(new Date().toISOString().slice(0, 10));
                          setSearchQuery('');
                        }}
                        compact
                      />
                    </td>
                  </tr>
                ) : (
                  dailyScheduledOperations.map((entry, idx) => {
                    const rem = Math.max(0, entry.op.effectiveTargetQty - entry.op.completedGoodQty);
                    const isHold = entry.op.status === 'ON_HOLD';
                    const isRolled = entry.op.status === 'ROLLED_FORWARD';

                    return (
                      <tr
                        key={entry.op.opId}
                        className={`hover:bg-[#e5f3fa]/50 ${
                          isHold
                            ? 'bg-[#fff4e5]/60'
                            : entry.isCarryoverOnDate
                            ? 'bg-[#fffbeb]/70'
                            : ''
                        }`}
                      >
                        <td className="font-mono text-[#666666]">
                          {toPersianDigits(idx + 1)}
                        </td>
                        <td className="font-mono font-semibold text-[#333333]">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveTimelineOrder(entry.partItem);
                              setIsTimelineModalOpen(true);
                              if (onMoSelect) onMoSelect(entry.partItem.orderCode);
                            }}
                            className="sap-doc-link cursor-pointer inline-flex items-center gap-1"
                            title="مشاهده شناسنامه و تایم‌لاین دستور ساخت"
                          >
                            <Clock className="w-3 h-3 text-[#007cc0]" />
                            <span>{entry.partItem.orderCode}</span>
                          </button>
                          {entry.isCarryoverOnDate && (
                            <div className="mt-0.5">
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#fff4e5] text-[#b45309] border border-[#f5cba7] text-[10px] font-semibold">
                                انتقالی از {formatToJalali(entry.op.scheduledDate || selectedCalendarDate)}
                              </span>
                            </div>
                          )}
                        </td>
                        <td>
                          <div className="font-semibold text-[#333333]">{entry.partItem.partName}</div>
                          <div className="text-[10px] text-[#666666] font-mono flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => router.traceDocument(entry.partItem.partCode, 'INVENTORY_LEDGER')}
                              className="sap-doc-link cursor-pointer"
                            >
                              {entry.partItem.partCode}
                            </button>
                            <span>• {entry.partItem.carModel}</span>
                          </div>
                        </td>
                        <td>
                          <span className="font-mono font-semibold px-1.5 py-0.5 rounded bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2] text-[10px] ml-1.5">
                            {entry.op.opCode}
                          </span>
                          <span className="font-semibold text-[#333333]">{entry.op.opTitle}</span>
                          {entry.op.isFinalOp && (
                            <span className="mr-1.5 text-[10px] bg-[#ebf5ec] text-[#107e3e] border border-[#b7dfbf] px-1.5 py-0.5 rounded font-semibold">
                              مرحله آخر (رسید انبار)
                            </span>
                          )}
                        </td>
                        <td>
                          <div className="font-semibold text-[#333333]">{entry.op.machineName}</div>
                          <div className="text-[10px] text-[#666666]">
                            {entry.op.stationHall} • <span className="font-mono">{entry.op.machineCode}</span>
                          </div>
                        </td>
                        <td className="font-mono text-[#333333]">{entry.op.dieCode}</td>
                        <td>{entry.op.shiftName}</td>
                        <td className="font-mono text-[11px] text-[#666666]">
                          {entry.prevOpCode}
                        </td>
                        <td className="font-mono font-bold text-[#333333]">
                          {formatNumber(entry.op.effectiveTargetQty)}
                        </td>
                        <td className="font-mono font-bold text-[#107e3e]">
                          {formatNumber(entry.op.completedGoodQty)}
                        </td>
                        <td className="font-mono font-bold text-[#e9730c]">
                          {formatNumber(rem)}
                        </td>
                        {/* Status Column */}
                        <td className="text-center">
                          {isHold ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#ffecec] text-[#bb0000] text-[10px] font-semibold border border-[#f5b7b1]" title={entry.op.holdReasonText}>
                              <Pause className="w-2.5 h-2.5 text-[#bb0000]" />
                              <span>متوقف موقت</span>
                            </span>
                          ) : isRolled ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#e5f3fa] text-[#007cc0] text-[10px] font-semibold border border-[#b3ddf2]">
                              <FastForward className="w-2.5 h-2.5 text-[#007cc0]" />
                              <span>انتقال به بعد</span>
                            </span>
                          ) : rem === 0 ? (
                            <span className="px-2 py-0.5 rounded bg-[#ebf5ec] text-[#107e3e] border border-[#b7dfbf] text-[10px] font-semibold">
                              تکمیل شیفت
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-[#f5f5f5] text-[#333333] border border-[#d9d9d9] text-[10px] font-medium">
                              در جریان
                            </span>
                          )}
                        </td>
                        {/* Actions Column */}
                        <td>
                          {isHold ? (
                            <button
                              type="button"
                              onClick={() => handleResumeOrder(entry.partItem, entry.op)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#107e3e] hover:bg-[#0d6832] text-[#ffffff] rounded text-[10px] font-semibold cursor-pointer transition"
                              title="رفع علت توقف و ادامه کار دستگاه"
                            >
                              <Play className="w-3 h-3 fill-current" />
                              <span>ادامه کار</span>
                            </button>
                          ) : (
                            (() => {
                              const opIdx = entry.partItem.ops.findIndex(o => o.opId === entry.op.opId);
                              const prevOp = opIdx > 0 ? entry.partItem.ops[opIdx - 1] : null;
                              const isLocked = prevOp !== null && prevOp.completedGoodQty === 0;
                              const dispatchInputWip = calculateOpInputWip(entry.partItem, opIdx);

                              return (
                                <div className="flex items-center gap-1 flex-wrap">
                                  {entry.partItem.sourceType === 'REAL_MO' &&
                                    entry.partItem.moId &&
                                    dispatchInputWip <= 0 &&
                                    !isLocked &&
                                    entry.op.status !== 'COMPLETED' && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setLoadMatModalContext({ partItem: entry.partItem, opStep: entry.op })
                                        }
                                        className="px-2 py-1 rounded text-[10px] font-semibold bg-[#e5f3fa] hover:bg-[#d2eaf7] text-[#0057b8] border border-[#b3ddf2] inline-flex items-center gap-1 cursor-pointer"
                                        title="موجودی پای این ایستگاه ۰ است — بارگذاری مواد (حواله ۲۶۱)"
                                      >
                                        <PackagePlus className="w-3 h-3" />
                                        <span>حواله ۲۶۱</span>
                                      </button>
                                    )}
                                  {/* 1. ثبت کارکرد */}
                                  <button
                                    type="button"
                                    onClick={() => handleOpenOpExecutionModal(entry.partItem, entry.op)}
                                    className={`px-2 py-1 rounded text-[10px] font-medium cursor-pointer transition ${
                                      isLocked
                                        ? 'bg-[#f5f5f5] hover:bg-[#e8e8e8] text-[#666666] border border-[#d9d9d9]'
                                        : 'sap-btn-emphasized'
                                    }`}
                                  >
                                    {isLocked ? `قفل (${prevOp?.opCode})` : 'ثبت کارکرد'}
                                  </button>

                                  {/* 2. توقف موقت (Pause / Hold) */}
                                  <button
                                    type="button"
                                    onClick={() => handleOpenHoldModal(entry.partItem, entry.op)}
                                    className="p-1 rounded bg-[#fff4e5] hover:bg-[#e9730c] text-[#e9730c] hover:text-[#ffffff] border border-[#f5cba7] cursor-pointer transition"
                                    title="توقف موقت کار (Pause/Hold) با ثبت الزامی علت خرابی یا ستاپ"
                                  >
                                    <Pause className="w-3 h-3" />
                                  </button>

                                  {/* 3. انتقال مانده به شیفت بعد (Roll-Forward) */}
                                  {rem > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => handleOpenRollForwardModal(entry.partItem, entry.op)}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#e5f3fa] hover:bg-[#007cc0] text-[#007cc0] hover:text-[#ffffff] border border-[#b3ddf2] text-[10px] font-semibold cursor-pointer transition"
                                      title="انتقال مانده تیراژ به شیفت بعد (Roll-Forward)"
                                    >
                                      <FastForward className="w-3 h-3" />
                                      <span>انتقال مانده</span>
                                    </button>
                                  )}
                                </div>
                              );
                            })()
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 3: LIVE WIP PER OP TRACKER & AUTO WAREHOUSE RECEIPT              */}
      {/* ==================================================================== */}
      {activeModuleTab === 'LIVE_WIP_OP_TRACKER' && (
        <div className="space-y-3">
          <MoQuickTrackerWidget
            parts={parts}
            routings={routings}
            onRefreshData={handleUnifiedRefresh}
            defaultCollapsed={false}
            onOpenFullMoList={() => handleSelectModuleTab('MANUFACTURING_ORDERS_LIST')}
          />
          <D3MaterialFlowDiagram
            onRefreshData={handleUnifiedRefresh}
            onOpenCreateMo={() => setIsAddPartModalOpen(true)}
          />
          <div className="sap-card p-4 space-y-3.5">
            <div className="border-b border-[#e8e8e8] pb-2.5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-[#333333] flex items-center gap-2">
                  <ArrowRightLeft className="w-4 h-4 text-[#007cc0]" />
                  <span>
                    رهگیر لحظه‌ای موجودی بین‌مرحله‌ای قطعات در خط (WIP per OP) و رسید خودکار انبار در مرحله آخر
                  </span>
                </h3>
                <p className="text-xs text-[#666666] mt-0.5">
                  متصل به دستورات ساخت واقعی (MO) در اجرای کارگاه، برنامه مراحل (OP) و برگه کار روزانه شیفت — با قابلیت ثبت کارکرد یا حذف مستقیم هر دستور کار.
                </p>
              </div>
              <div className="flex items-center gap-1.5 text-xs flex-wrap">
                <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#4b5563] cursor-pointer select-none px-2 py-1 rounded border border-[#d1d5db] bg-white hover:bg-[#f5f6f7] whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={hideCompletedOrders}
                    onChange={e => setHideCompletedOrders(e.target.checked)}
                    className="accent-[#007cc0] w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>
                    مخفی‌سازی تکمیل‌شده‌ها ({toPersianDigits(completedScheduleCount)})
                  </span>
                </label>
                <span className="text-[#666666] font-mono tabular-nums ml-1">
                  ({toPersianDigits(wipExpandedCount(filteredParts.map(p => p.id)))}/{toPersianDigits(filteredParts.length)})
                </span>
                <button
                  type="button"
                  onClick={() => expandAllWipCards(filteredParts.map(p => p.id))}
                  className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
                >
                  باز کردن همه
                </button>
                <button
                  type="button"
                  onClick={collapseAllWipCards}
                  className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer whitespace-nowrap"
                >
                  بستن همه
                </button>
              </div>
            </div>

          <div className="space-y-3">
            {filteredParts.length === 0 ? (
              <div className="p-6 text-center bg-[#f9fafb] border border-dashed border-[#d9d9d9] rounded text-xs text-[#666666]">
                در حال حاضر هیچ قطعه یا دستور ساختی در جریان خط تولید وجود ندارد.
              </div>
            ) : (
              filteredParts.map(item => {
                const isWipOpen = isWipCardExpanded(item.id);
                const isWipDone = isScheduleItemCompleted(item);
                const totalLineWip = item.ops.reduce((s, o) => s + (o.wipBufferAfterOp || 0), 0);
                const activeWipOp = item.ops.find(o => o.wipBufferAfterOp > 0) || item.ops.find(o => o.status !== 'COMPLETED');
                return (
                <div
                  key={item.id}
                  className={`p-3.5 rounded border border-[#d9d9d9] bg-[#f7f7f7] space-y-2.5 ${
                    isWipDone ? 'opacity-75' : ''
                  }`}
                >
                  <div
                    onClick={() => toggleWipCardExpanded(item.id)}
                    className={`flex flex-wrap items-center justify-between gap-2 text-xs cursor-pointer ${
                      isWipOpen ? 'border-b border-[#e8e8e8] pb-2' : ''
                    }`}
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                        {isWipOpen ? (
                          <ChevronDown className="w-4 h-4 text-[#007cc0] shrink-0" />
                        ) : (
                          <ChevronLeft className="w-4 h-4 text-[#666666] shrink-0" />
                        )}
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            setActiveTimelineOrder(item);
                            setIsTimelineModalOpen(true);
                          }}
                          className="font-mono font-semibold bg-[#e5f3fa] hover:bg-[#d2eaf7] text-[#007cc0] px-2 py-0.5 rounded cursor-pointer transition flex items-center gap-1 border border-[#b3ddf2]"
                          title="مشاهده تایم‌لاین این دستور کار"
                        >
                          <Clock className="w-3 h-3" />
                          <span>{item.orderCode}</span>
                        </button>
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            router.traceDocument(item.partCode, 'INVENTORY_LEDGER');
                          }}
                          className="sap-doc-link font-mono bg-[#ffffff] border border-[#d9d9d9] px-2 py-0.5 rounded text-[11px] cursor-pointer"
                        >
                          {item.partCode}
                        </button>
                        <strong className="text-[#333333] text-sm">{item.partName}</strong>
                        <span className="text-[#666666]">({item.carModel})</span>
                        {activeWipOp && (
                          <span className="text-[11px] text-[#007cc0] font-medium">
                            · ایستگاه فعال: <strong className="font-mono">{activeWipOp.opCode}</strong>
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-3 font-mono tabular-nums flex-wrap">
                        <span className="text-[#666666]">
                          هدف: <strong className="text-[#333333]">{formatNumber(item.weeklyTargetQty)}</strong>
                        </span>
                        <span className="text-[#007cc0]">
                          WIP در خط: <strong>{formatNumber(totalLineWip)}</strong>
                        </span>
                        <span className="text-[#107e3e] font-semibold">
                          رسید انبار: {formatNumber(item.warehouseReceivedQty)}
                        </span>
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            handleDeleteScheduleItem(item);
                          }}
                          className="px-2 py-0.5 rounded bg-[#fde8e8] hover:bg-[#fbd0d0] border border-[#f5b8b8] text-[#bb0000] text-[11px] font-sans font-bold inline-flex items-center gap-1 cursor-pointer"
                          title="حذف این دستور ساخت / ردیف از سیستم و بازگشت موجودی به انبار"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>حذف</span>
                        </button>
                      </div>
                    </div>

                    {/* Chain from Raw Warehouse -> OPs -> Finished Warehouse */}
                    {isWipOpen && (
                    <div className="grid grid-cols-1 md:grid-cols-6 gap-2 items-stretch text-xs">
                      {item.ops.map(op => (
                        <div
                          key={op.opId}
                          className={`p-2.5 rounded border flex flex-col justify-between ${
                            op.isFinalOp
                              ? 'bg-[#ebf5ec]/70 border-[#b7dfbf]'
                              : 'bg-[#ffffff] border-[#d9d9d9]'
                          }`}
                        >
                          <div>
                            <div className="flex items-center justify-between">
                              <span className="font-mono font-semibold text-[#007cc0]">{op.opCode}</span>
                              <span className="text-[10px] text-[#666666] font-mono">
                                {formatToJalali(op.scheduledDate)}
                              </span>
                            </div>
                            <div className="font-semibold text-[#333333] text-[11px] mt-1">{op.opTitle}</div>
                            <div className="text-[10px] text-[#666666] mt-0.5 truncate" title={op.machineName}>
                              {op.machineName} ({op.machineCode})
                            </div>
                          </div>

                          <div className="mt-2 pt-2 border-t border-[#e8e8e8] space-y-1 font-mono text-[11px] tabular-nums">
                            <div className="flex justify-between">
                              <span className="font-sans text-[#666666]">در صف ورودی:</span>
                              <strong className="text-[#333333]">
                                {formatNumber(op.wipBufferBeforeOp)} عدد
                              </strong>
                            </div>
                            <div className="flex justify-between">
                              <span className="font-sans text-[#666666]">تولید سالم:</span>
                              <strong className="text-[#107e3e]">
                                {formatNumber(op.completedGoodQty)} عدد
                              </strong>
                            </div>
                            <div className="flex justify-between bg-[#e5f3fa] px-1.5 py-0.5 rounded text-[#007cc0]">
                              <span className="font-sans font-semibold">
                                {op.isFinalOp ? 'رسید به انبار:' : 'موجودی پای خط:'}
                              </span>
                              <strong className="font-semibold">
                                {formatNumber(op.wipBufferAfterOp)} عدد
                              </strong>
                            </div>
                            <div className="flex items-center gap-1 mt-1">
                              {item.sourceType === 'REAL_MO' &&
                                item.moId &&
                                op.wipBufferBeforeOp <= 0 &&
                                op.status !== 'COMPLETED' && (
                                  <button
                                    type="button"
                                    onClick={() => setLoadMatModalContext({ partItem: item, opStep: op })}
                                    className="py-1 px-2 rounded bg-[#e5f3fa] hover:bg-[#d2eaf7] text-[#0057b8] border border-[#b3ddf2] text-[10px] font-sans font-semibold cursor-pointer inline-flex items-center gap-1 shrink-0"
                                    title="شارژ موجودی ایستگاه (حواله ۲۶۱)"
                                  >
                                    <PackagePlus className="w-3 h-3" />
                                    <span>مواد</span>
                                  </button>
                                )}
                              <button
                                type="button"
                                onClick={() => handleOpenOpExecutionModal(item, op)}
                                className="flex-1 py-1 sap-btn-emphasized text-[10px] font-sans cursor-pointer"
                              >
                                {op.isFinalOp ? 'ثبت تولید + رسید انبار' : 'ثبت کارکرد این OP'}
                              </button>
                            </div>
                            {item.sourceType === 'REAL_MO' &&
                              item.moId &&
                              op.status !== 'COMPLETED' && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCompleteOpTarget({
                                      operationId: op.opId,
                                      moId: item.moId!,
                                      moNumber: item.orderCode,
                                      partCode: item.partCode,
                                      partName: item.partName,
                                      stepNumber: op.opNo,
                                      stepCode: op.opCode,
                                      stepName: op.opTitle,
                                      isFinalOp: op.isFinalOp,
                                      plannedQty: item.weeklyTargetQty,
                                      goodOutputQty: op.completedGoodQty,
                                      scrapQty: op.scrapQty || 0,
                                      waitingInputQty: op.wipBufferBeforeOp,
                                      inProgressQty: 0,
                                      readyForTransferQty: 0,
                                    })
                                  }
                                  className={`w-full mt-1 py-1 px-2 rounded text-[10px] font-sans font-semibold cursor-pointer inline-flex items-center justify-center gap-1 border ${
                                    op.isFinalOp
                                      ? 'bg-[#ebf5ec] hover:bg-[#d9eedc] text-[#107e3e] border-[#9fd4a8]'
                                      : 'bg-white hover:bg-[#f2f6fa] text-[#0057b8] border-[#b3ddf2]'
                                  }`}
                                  title={
                                    op.isFinalOp
                                      ? 'پایان مرحله آخر، بستن تمامی مراحل این دستور ساخت و رسید به انبار'
                                      : `پایان عملیات مرحله ${op.opTitle}`
                                  }
                                >
                                  <Flag className="w-3 h-3" />
                                  <span>{op.isFinalOp ? 'پایان مرحله آخر و رسید انبار' : 'پایان عملیات'}</span>
                                </button>
                              )}
                          </div>
                        </div>
                      ))}

                    {/* Final Warehouse Destination Card */}
                    <div className="p-2.5 rounded border border-dashed border-[#107e3e] bg-[#ebf5ec]/50 flex flex-col justify-between">
                      <div>
                        <span className="text-[10px] font-semibold text-[#107e3e] block">
                          مقصد نهایی پس از آخرین OP
                        </span>
                        <strong className="text-xs text-[#333333] block mt-0.5">
                          انبار محصولات نهایی (WH-FINISHED)
                        </strong>
                      </div>
                      <div className="mt-2 pt-2 border-t border-[#b7dfbf]">
                        <div className="text-[11px] text-[#107e3e]">
                          تحویل‌شده به انبار:{' '}
                          <strong className="font-mono text-sm tabular-nums">
                            {formatNumber(item.warehouseReceivedQty)} عدد
                          </strong>
                        </div>
                        {item.ops[item.ops.length - 1]?.warehouseReceiptDocNumber && (
                          <div className="text-[10px] font-mono text-[#107e3e] mt-0.5 flex items-center gap-1">
                            <span>سند:</span>
                            <button
                              type="button"
                              onClick={() =>
                                router.traceDocument(
                                  item.ops[item.ops.length - 1].warehouseReceiptDocNumber!,
                                  'INVENTORY_LEDGER'
                                )
                              }
                              className="sap-doc-link cursor-pointer"
                            >
                              {item.ops[item.ops.length - 1].warehouseReceiptDocNumber}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                  )}
                </div>
                );
              })
            )}
          </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* DEDICATED PRODUCTION LOG REPORT (DAY / MACHINE / PART / OPERATOR)    */}
      {/* ==================================================================== */}
      {activeModuleTab === 'PRODUCTION_LOG_REPORT' && (
        <ProductionLogReportView embedded />
      )}

      {/* ==================================================================== */}
      {/* TAB 4: MULTI-HORIZON ANALYTICS (DAILY/WEEKLY/MONTHLY, OEE, PM, KPI)  */}
      {/* ==================================================================== */}
      {activeModuleTab === 'KPI_OEE_REPORTS' && (
        <div className="space-y-4">
          {/* Horizon Selector Bar */}
          <div className="sap-card p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-semibold text-[#333333] ml-1">بازه زمانی گزارش تحلیلی:</span>
              {[
                { id: 'DAILY' as const, label: 'گزارش روزانه (Daily)' },
                { id: 'WEEKLY' as const, label: 'گزارش هفتگی (Weekly)' },
                { id: 'MONTHLY' as const, label: 'گزارش ماهانه (Monthly)' },
                { id: 'CUSTOM' as const, label: 'بازه زمانی دلخواه (Custom Range)' },
              ].map(h => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => setReportHorizon(h.id)}
                  className={`px-3 py-1.5 rounded font-medium transition cursor-pointer border ${
                    reportHorizon === h.id
                      ? 'bg-[#007cc0] text-[#ffffff] border-[#007cc0]'
                      : 'bg-[#f7f7f7] text-[#333333] border-[#d9d9d9] hover:bg-[#e5f3fa] hover:text-[#007cc0]'
                  }`}
                >
                  {h.label}
                </button>
              ))}
              <span className="px-2.5 py-1 rounded bg-[#e5f3fa] border border-[#b3ddf2] text-[#007cc0] font-semibold">
                بازه فعال: {activeHorizonWindow.label}
              </span>
            </div>

            {reportHorizon === 'CUSTOM' && (
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold text-[#333333]">از تاریخ:</span>
                <div className="w-36">
                  <JalaliDatePicker value={customFromIsoDate} onChange={setCustomFromIsoDate} />
                </div>
                <span className="font-semibold text-[#333333]">تا تاریخ:</span>
                <div className="w-36">
                  <JalaliDatePicker value={customToIsoDate} onChange={setCustomToIsoDate} />
                </div>
              </div>
            )}
          </div>

          {/* 4 Industrial KPI Groups */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Group 1: Planning KPIs */}
            <div className="sap-card p-3.5 space-y-2.5">
              <div className="flex items-center justify-between border-b border-[#e8e8e8] pb-2">
                <span className="text-xs font-semibold text-[#333333]">۱. شاخص‌های برنامه‌ریزی تولید</span>
                <Calendar className="w-4 h-4 text-[#007cc0]" />
              </div>
              <div className="space-y-1 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `ریز رکوردهای تحقق برنامه و مراحل پایانی (${activeHorizonWindow.label})`,
                      metricLabel: 'درصد تحقق برنامه',
                      metricValue: `${toPersianDigits(kpiSummary.attainmentPct)}٪`,
                      description: 'مراحل آخر (Final OPs) و میزان تحقق تحویل قطعات به انبار محصول نهایی در برابر تیراژ مصوب در بازه انتخابی',
                      filterBadge: 'تحقق برنامه',
                      records: horizonFilteredRecords.filter(r => r.isFinalOp),
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#e5f3fa] transition cursor-pointer group"
                >
                  <span className="text-[#666666] group-hover:text-[#007cc0] flex items-center gap-1">
                    <span>درصد تحقق برنامه (Attainment):</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono text-[#107e3e] text-sm tabular-nums group-hover:underline">
                    {toPersianDigits(kpiSummary.attainmentPct)}٪
                  </strong>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const seenOrders = new Set<string>();
                    const distinctOrderRecords = horizonFilteredRecords.filter(r => {
                      if (seenOrders.has(r.orderCode)) return false;
                      seenOrders.add(r.orderCode);
                      return true;
                    });
                    setDrillDownContext({
                      title: `فهرست دستورات ساخت و قطعات فعال در بازه (${activeHorizonWindow.label})`,
                      metricLabel: 'تعداد قطعات فعال',
                      metricValue: `${toPersianDigits(kpiSummary.totalPartsScheduled)} قطعه`,
                      description: 'فهرست یکتای دستورات ساخت و قطعات فعال در بازه زمانی انتخاب‌شده',
                      filterBadge: 'قطعات فعال',
                      records: distinctOrderRecords,
                    });
                  }}
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#e5f3fa] transition cursor-pointer group"
                >
                  <span className="text-[#666666] group-hover:text-[#007cc0] flex items-center gap-1">
                    <span>تعداد قطعات فعال در برنامه:</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono text-[#333333] tabular-nums group-hover:underline">
                    {toPersianDigits(kpiSummary.totalPartsScheduled)} قطعه
                  </strong>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `ریز رکوردهای کل مراحل کاری برنامه‌ریزی‌شده (${activeHorizonWindow.label})`,
                      metricLabel: 'کل مراحل کاری',
                      metricValue: `${toPersianDigits(kpiSummary.totalOpsCount)} مرحله`,
                      description: 'لیست کامل مراحل برش، پرس، خم، پانچ، جوشکاری و مونتاژ قطعات در بازه زمانی انتخابی',
                      filterBadge: 'مراحل OP',
                      records: horizonFilteredRecords,
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#e5f3fa] transition cursor-pointer group"
                >
                  <span className="text-[#666666] group-hover:text-[#007cc0] flex items-center gap-1">
                    <span>کل مراحل کاری (OPs):</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono text-[#333333] tabular-nums group-hover:underline">
                    {toPersianDigits(kpiSummary.totalOpsCount)} مرحله
                  </strong>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `مراحل دارای انتقال مانده به روز بعد (${activeHorizonWindow.label})`,
                      metricLabel: 'مراحل انتقالی',
                      metricValue: `${toPersianDigits(kpiSummary.rolledForwardOpsCount)} مرحله`,
                      description: 'مراحلی که در تاریخ برنامه‌ریزی‌شده تکمیل نشده و مانده آن‌ها به شیفت یا روز بعد منتقل شده است',
                      filterBadge: 'مانده انتقالی',
                      records: horizonFilteredRecords.filter(r => r.status === 'ROLLED_FORWARD' || r.isCarryover),
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#fff4e5] transition cursor-pointer group text-[#e9730c]"
                >
                  <span className="flex items-center gap-1">
                    <span>مراحل دارای انتقال به روز بعد:</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono tabular-nums group-hover:underline">
                    {toPersianDigits(kpiSummary.rolledForwardOpsCount)} مرحله
                  </strong>
                </button>
              </div>
            </div>

            {/* Group 2: Production & Warehouse Flow KPIs */}
            <div className="sap-card p-3.5 space-y-2.5">
              <div className="flex items-center justify-between border-b border-[#e8e8e8] pb-2">
                <span className="text-xs font-semibold text-[#333333]">۲. شاخص‌های تولید، WIP و انبار</span>
                <PackageCheck className="w-4 h-4 text-[#107e3e]" />
              </div>
              <div className="space-y-1 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `ریز رکوردهای عملیات دارای تولید سالم (${activeHorizonWindow.label})`,
                      metricLabel: 'تولید سالم',
                      metricValue: `${formatNumber(kpiSummary.scaledGoodPcs)} ضرب`,
                      description: 'مجموع ضرب و قطعات سالم ثبت‌شده در ایستگاه‌های کاری در بازه زمانی انتخابی',
                      filterBadge: 'تولید سالم',
                      records: horizonFilteredRecords.filter(r => r.completedGoodQty > 0),
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#e5f3fa] transition cursor-pointer group"
                >
                  <span className="text-[#666666] group-hover:text-[#007cc0] flex items-center gap-1">
                    <span>کل عملیات تولید سالم (OPs):</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono text-[#333333] text-sm tabular-nums group-hover:underline">
                    {formatNumber(kpiSummary.scaledGoodPcs)} ضرب
                  </strong>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `ریز رکوردهای رسید محصول نهایی به انبار (${activeHorizonWindow.label})`,
                      metricLabel: 'رسید انبار محصول نهایی',
                      metricValue: `${formatNumber(kpiSummary.scaledWarehouseReceiptsPcs)} عدد`,
                      description: 'محصولات تکمیل‌شده در مرحله آخر مسیر تولید که وارد انبار محصول نهایی شده‌اند',
                      filterBadge: 'رسید انبار',
                      records: horizonFilteredRecords.filter(r => r.isFinalOp && r.completedGoodQty > 0),
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#ebf5ec] transition cursor-pointer group text-[#107e3e]"
                >
                  <span className="flex items-center gap-1">
                    <span>محصول نهایی رسیدشده به انبار:</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono tabular-nums group-hover:underline">
                    {formatNumber(kpiSummary.scaledWarehouseReceiptsPcs)} عدد
                  </strong>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `ریز رکوردهای موجودی نیمه‌ساخته بین‌ایستگاهی (WIP) (${activeHorizonWindow.label})`,
                      metricLabel: 'موجودی پای خط (WIP)',
                      metricValue: `${formatNumber(kpiSummary.totalWipInLinePcs)} عدد`,
                      description: 'قطعاتی که در انتظار پردازش یا انتقال در ایستگاه‌های کاری هستند',
                      filterBadge: 'موجودی WIP',
                      records: horizonFilteredRecords.filter(r => r.wipQty > 0),
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#e5f3fa] transition cursor-pointer group text-[#007cc0]"
                >
                  <span className="flex items-center gap-1">
                    <span>موجودی نیمه‌ساخته در خط (WIP):</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono tabular-nums group-hover:underline">
                    {formatNumber(kpiSummary.totalWipInLinePcs)} عدد
                  </strong>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `ریز رکوردهای ضایعات تولیدی ثبت‌شده (${activeHorizonWindow.label})`,
                      metricLabel: 'ضایعات ثبت‌شده',
                      metricValue: `${formatNumber(kpiSummary.scaledScrapPcs)} عدد`,
                      description: 'قطعات نامنطبق و ضایعات ثبت‌شده به تفکیک ایستگاه، قطعه و دستگاه در بازه انتخابی',
                      filterBadge: 'ضایعات',
                      records: horizonFilteredRecords.filter(r => r.scrapQty > 0),
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#ffecec] transition cursor-pointer group text-[#bb0000]"
                >
                  <span className="flex items-center gap-1">
                    <span>ضایعات ثبت‌شده دوره:</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono tabular-nums group-hover:underline">
                    {formatNumber(kpiSummary.scaledScrapPcs)} عدد
                  </strong>
                </button>
              </div>
            </div>

            {/* Group 3: OEE, Efficiency & Productivity */}
            <div className="sap-card p-3.5 space-y-2.5">
              <div className="flex items-center justify-between border-b border-[#e8e8e8] pb-2">
                <span className="text-xs font-semibold text-[#333333]">
                  ۳. شاخص OEE، بهره‌وری و کارایی
                </span>
                <Gauge className="w-4 h-4 text-[#e9730c]" />
              </div>
              <div className="space-y-1 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `ریز رکوردهای شاخص اثربخشی کلی تجهیزات (OEE — ${activeHorizonWindow.label})`,
                      metricLabel: 'OEE کل کارخانه',
                      metricValue: `${toPersianDigits(kpiSummary.oeePct)}٪`,
                      description: 'محاسبه واقعی دسترس‌پذیری، عملکرد و کیفیت از روی گزارش‌های تولید و عملیات در بازه انتخابی',
                      filterBadge: 'OEE کارخانه',
                      records: horizonFilteredRecords,
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#fff4e5] transition cursor-pointer group"
                >
                  <span className="text-[#666666] group-hover:text-[#e9730c] flex items-center gap-1">
                    <span>شاخص کل اثربخشی (OEE):</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono text-[#e9730c] text-sm tabular-nums group-hover:underline">
                    {toPersianDigits(kpiSummary.oeePct)}٪
                  </strong>
                </button>

                <div className="flex justify-between px-1.5 py-1 text-[#666666]">
                  <span>دسترس‌پذیری × عملکرد × کیفیت:</span>
                  <span className="font-mono text-[11px] text-[#333333] tabular-nums">
                    {toPersianDigits(kpiSummary.availabilityPct)}٪ ×{' '}
                    {toPersianDigits(kpiSummary.performancePct)}٪ ×{' '}
                    {toPersianDigits(kpiSummary.qualityPct)}٪
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `ریز رکوردهای کارایی و راندمان نیروی انسانی (${activeHorizonWindow.label})`,
                      metricLabel: 'کارایی نیروی انسانی',
                      metricValue: `${toPersianDigits(kpiSummary.laborEfficiencyPct)}٪`,
                      description: 'مقایسه ساعات استاندارد تولید سالم با ساعات کارکرد واقعی ثبت‌شده اپراتورها در بازه انتخابی',
                      filterBadge: 'راندمان انسانی',
                      records: horizonFilteredRecords.filter(r => r.completedGoodQty > 0),
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#e5f3fa] transition cursor-pointer group"
                >
                  <span className="text-[#666666] group-hover:text-[#007cc0] flex items-center gap-1">
                    <span>کارایی نیروی انسانی (Efficiency):</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono text-[#333333] tabular-nums group-hover:underline">
                    {toPersianDigits(kpiSummary.laborEfficiencyPct)}٪
                  </strong>
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `ریز بارگذاری و بهره‌وری ماشین‌آلات فعال (${activeHorizonWindow.label})`,
                      metricLabel: 'بهره‌وری ظرفیت ماشین‌ها',
                      metricValue: `${toPersianDigits(kpiSummary.machineUtilizationPct)}٪`,
                      description: 'عملیات و ماشین‌آلات دارای تخصیص و کارکرد فعال در بازه زمانی انتخابی',
                      filterBadge: 'ظرفیت ماشین‌ها',
                      records: horizonFilteredRecords.filter(r => r.machineCode && r.machineCode !== '—'),
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#e5f3fa] transition cursor-pointer group"
                >
                  <span className="text-[#666666] group-hover:text-[#007cc0] flex items-center gap-1">
                    <span>بهره‌وری ظرفیت ماشین‌آلات:</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono text-[#333333] tabular-nums group-hover:underline">
                    {toPersianDigits(kpiSummary.machineUtilizationPct)}٪
                  </strong>
                </button>
              </div>
            </div>

            {/* Group 4: PM (Preventive Maintenance) & Machine Reliability */}
            <div className="sap-card p-3.5 space-y-2.5">
              <div className="flex items-center justify-between border-b border-[#e8e8e8] pb-2">
                <span className="text-xs font-semibold text-[#333333]">
                  ۴. شاخص‌های نت پیشگیرانه (PM) و ماشین‌آلات
                </span>
                <Wrench className="w-4 h-4 text-[#007cc0]" />
              </div>
              <div className="space-y-1 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `وضعیت آماده به کاری ایستگاه‌ها و نت پیشگیرانه (${activeHorizonWindow.label})`,
                      metricLabel: 'آماده‌به‌کاری خط (PM)',
                      metricValue: `${toPersianDigits(kpiSummary.pmCompliancePct)}٪`,
                      description: 'ایستگاه‌ها و مراحل بدون توقف اضطراری در بازه زمانی انتخابی',
                      filterBadge: 'نت پیشگیرانه',
                      records: horizonFilteredRecords.filter(r => r.status !== 'ON_HOLD'),
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#ebf5ec] transition cursor-pointer group"
                >
                  <span className="text-[#666666] group-hover:text-[#107e3e] flex items-center gap-1">
                    <span>تحقق برنامه نت پیشگیرانه (PM):</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono text-[#107e3e] text-sm tabular-nums group-hover:underline">
                    {toPersianDigits(kpiSummary.pmCompliancePct)}٪
                  </strong>
                </button>

                <div className="flex justify-between px-1.5 py-1 text-[#666666]">
                  <span>میانگین زمان بین خرابی (MTBF):</span>
                  <strong className="font-mono text-[#333333] tabular-nums">
                    {toPersianDigits(kpiSummary.mtbfHours)} ساعت
                  </strong>
                </div>

                <div className="flex justify-between px-1.5 py-1 text-[#666666]">
                  <span>میانگین زمان تعمیر (MTTR):</span>
                  <strong className="font-mono text-[#333333] tabular-nums">
                    {toPersianDigits(kpiSummary.mttrMinutes)} دقیقه
                  </strong>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setDrillDownContext({
                      title: `ریز رکوردهای توقفات اضطراری و مراحل متوقف (${activeHorizonWindow.label})`,
                      metricLabel: 'توقفات اضطراری',
                      metricValue: `${toPersianDigits(kpiSummary.unplannedDowntimeHours)} ساعت`,
                      description: 'مراحل دارای توقف موقت (Hold) یا خرابی ثبت‌شده در بازه زمانی انتخابی',
                      filterBadge: 'توقفات اضطراری',
                      records: horizonFilteredRecords.filter(r => r.status === 'ON_HOLD'),
                    })
                  }
                  className="w-full flex justify-between items-center text-right p-1.5 rounded hover:bg-[#ffecec] transition cursor-pointer group text-[#bb0000]"
                >
                  <span className="flex items-center gap-1">
                    <span>توقفات اضطراری دوره:</span>
                    <ExternalLink className="w-3 h-3 opacity-0 group-hover:opacity-100 transition" />
                  </span>
                  <strong className="font-mono tabular-nums group-hover:underline">
                    {toPersianDigits(kpiSummary.unplannedDowntimeHours)} ساعت
                  </strong>
                </button>
              </div>
            </div>
          </div>

          {/* ==================================================================== */}
          {/* ENTERPRISE OEE BREAKDOWN BY REAL USER MACHINES & LABOR EFFICIENCY    */}
          {/* ==================================================================== */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5">
            {/* 1. OEE Per Real Machine in Active Date Window */}
            <div className="lg:col-span-2 sap-card p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e8e8e8] pb-2.5">
                <div className="flex items-center gap-2">
                  <Gauge className="w-4 h-4 text-[#007cc0]" />
                  <h4 className="font-semibold text-xs text-[#333333]">
                    شاخص OEE به تفکیک ماشین‌آلات فعال کارخانه ({activeHorizonWindow.label})
                  </h4>
                </div>
                <span className="text-[10px] bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2] px-2 py-0.5 rounded font-mono font-semibold">
                  {oeeLoading ? 'در حال بروزرسانی...' : `${toPersianDigits(realMachineOeeRows.length)} ماشین دارای عملیات`}
                </span>
              </div>

              {realMachineOeeRows.length === 0 ? (
                <div className="p-6 text-center bg-[#f9fafb] border border-dashed border-[#d9d9d9] rounded text-xs text-[#666666]">
                  در بازه زمانی انتخابی ({activeHorizonWindow.label}) هنوز کارکرد یا عملیات فعالی روی ماشین‌آلات ثبت نشده است.
                </div>
              ) : (
                <div className="overflow-x-auto border border-[#d9d9d9] rounded">
                  <table className="sap-table-compact w-full text-right text-xs">
                    <thead className="bg-[#ffffff] text-[#333333] font-semibold border-b border-[#d9d9d9]">
                      <tr>
                        <th>ماشین و کد واقعی</th>
                        <th>سالن / ایستگاه</th>
                        <th>شیفت</th>
                        <th>دسترس‌پذیری (A)</th>
                        <th>عملکرد (P)</th>
                        <th>کیفیت (Q)</th>
                        <th>OEE ماشین</th>
                        <th className="text-center">سوابق عملیات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#e8e8e8] text-[11px] tabular-nums">
                      {realMachineOeeRows.map(m => (
                        <tr key={m.code} className="hover:bg-[#e5f3fa]/50 transition">
                          <td>
                            <strong className="text-[#333333] block">{m.name}</strong>
                            <span className="font-mono text-[10px] text-[#666666]">{m.code}</span>
                          </td>
                          <td className="text-[#666666]">{m.hall}</td>
                          <td>
                            <span className="px-1.5 py-0.5 rounded text-[10px] bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2] font-semibold">
                              {m.shift}
                            </span>
                          </td>
                          <td className="font-mono font-bold text-[#007cc0]">{toPersianDigits(m.a)}٪</td>
                          <td className="font-mono font-bold text-[#333333]">{toPersianDigits(m.p)}٪</td>
                          <td className="font-mono font-bold text-[#107e3e]">{toPersianDigits(m.q)}٪</td>
                          <td className="font-mono font-bold">
                            <span
                              className={`px-2 py-0.5 rounded text-[11px] border ${
                                m.oee >= 75
                                  ? 'bg-[#ebf5ec] text-[#107e3e] border-[#b7dfbf]'
                                  : 'bg-[#fff4e5] text-[#e9730c] border-[#f5cba7]'
                              }`}
                            >
                              {toPersianDigits(m.oee)}٪
                            </span>
                          </td>
                          <td className="text-center">
                            <button
                              type="button"
                              onClick={() =>
                                setDrillDownContext({
                                  title: `ریز رکوردهای تولید و عملیات ماشین «${m.name}» (${m.code})`,
                                  metricLabel: `OEE ماشین ${m.code}`,
                                  metricValue: `${toPersianDigits(m.oee)}٪`,
                                  description: `دسترس‌پذیری: ${toPersianDigits(m.a)}٪ • عملکرد: ${toPersianDigits(m.p)}٪ • کیفیت: ${toPersianDigits(m.q)}٪ در ${m.hall} (${activeHorizonWindow.label})`,
                                  filterBadge: m.code,
                                  records: m.records,
                                })
                              }
                              className="sap-btn-standard px-2 py-0.5 text-[10px] cursor-pointer"
                            >
                              مشاهده سوابق ({toPersianDigits(m.records.length)})
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* 2. Differentiated Human Labor Efficiency */}
            <div className="sap-card p-3.5 space-y-3 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between border-b border-[#e8e8e8] pb-2.5">
                  <div className="flex items-center gap-2">
                    <Users className="w-4 h-4 text-[#107e3e]" />
                    <h4 className="font-semibold text-xs text-[#333333]">
                      راندمان نیروی انسانی (Labor Efficiency)
                    </h4>
                  </div>
                  <span className="text-[10px] bg-[#ebf5ec] text-[#107e3e] border border-[#b7dfbf] px-2 py-0.5 rounded font-semibold">
                    تفکیک‌شده از OEE ماشین
                  </span>
                </div>

                <div className="mt-3 space-y-2.5 text-xs">
                  <p className="text-[#666666] text-[11px] leading-relaxed">
                    در استانداردهای ERP سازمانی (SAP / D365)، شاخص راندمان نیروی انسانی بر مبنای نسبت «ساعت کار استاندارد حاصل از تولید سالم (Earned Hours)» به «کل ساعت کارکرد ثبت‌شده اپراتورها (Clocked Hours)» در بازه انتخابی محاسبه می‌شود:
                  </p>

                  <div className="p-2.5 bg-[#f7f7f7] border border-[#d9d9d9] rounded space-y-1.5 font-mono text-[11px] tabular-nums">
                    <div className="flex justify-between">
                      <span className="text-[#666666] font-sans">ساعت استاندارد کسب‌شده (Earned):</span>
                      <strong className="text-[#333333]">{toPersianDigits(kpiSummary.earnedHours)} ساعت</strong>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[#666666] font-sans">ساعت واقعی کارکرد اپراتورها (Clocked):</span>
                      <strong className="text-[#333333]">{toPersianDigits(kpiSummary.clockedHours)} ساعت</strong>
                    </div>
                    <div className="flex justify-between border-t border-[#e8e8e8] pt-1 text-[#107e3e] font-bold">
                      <span className="font-sans">راندمان نیروی انسانی (Efficiency):</span>
                      <span className="text-sm">{toPersianDigits(kpiSummary.laborEfficiencyPct)}٪</span>
                    </div>
                  </div>

                  <div className="p-2.5 rounded bg-[#e5f3fa] border border-[#b3ddf2] text-[10px] text-[#333333] space-y-1">
                    <strong className="block font-semibold text-[#007cc0]">اصل تفکیک نقص مکانیکی از عملکرد انسانی:</strong>
                    <span>
                      توقفات ناشی از شکستگی سنبه، نشت روغن یا عیب مدار هیدرولیک فقط در دسترس‌پذیری ماشین (Machine OEE) محاسبه شده و از سوابق کارایی اپراتورها کسر نمی‌گردد.
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  setDrillDownContext({
                    title: `ریز رکوردهای کارایی و ثبت کارکرد اپراتورها (${activeHorizonWindow.label})`,
                    metricLabel: 'کارایی نیروی انسانی',
                    metricValue: `${toPersianDigits(kpiSummary.laborEfficiencyPct)}٪`,
                    description: 'مقایسه نفر-ساعت استاندارد تولید سالم با ساعات کاری ثبت‌شده در بازه زمانی انتخابی',
                    filterBadge: 'راندمان انسانی',
                    records: horizonFilteredRecords.filter(r => r.completedGoodQty > 0),
                  })
                }
                className="sap-btn-emphasized w-full mt-2 py-2 text-xs flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>بررسی ریز رکوردهای کارایی نیروی انسانی</span>
              </button>
            </div>
          </div>

          {/* Detailed Multi-Horizon Breakdown Table + Print & Excel Export */}
          <div className="sap-card p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e8e8e8] pb-3">
              <div>
                <h4 className="font-semibold text-sm text-[#333333]">
                  جدول جامع عملکرد برنامه‌ریزی، تولید، موجودی مراحل (WIP)، رسید انبار، OEE و نت (PM) به تفکیک قطعه و خط
                </h4>
                <p className="text-xs text-[#666666] mt-0.5">
                  مقیاس گزارش فعال:{' '}
                  <strong className="text-[#333333]">
                    {activeHorizonWindow.label}
                  </strong>
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const horizonTitle = `گزارش ${activeHorizonWindow.label}`;

                    const rowsHtml = horizonFilteredParts
                      .map((item, idx) => {
                        const wipPcs = item.ops.reduce(
                          (acc, o) => acc + (o.isFinalOp ? 0 : o.wipBufferAfterOp),
                          0
                        );
                        const scrapPcs = item.ops.reduce((acc, o) => acc + o.scrapQty, 0);
                        const attainment = Math.min(
                          100,
                          Math.round(
                            (item.warehouseReceivedQty / Math.max(1, item.weeklyTargetQty)) * 100
                          )
                        );
                        return `
                          <tr>
                            <td>${toPersianDigits(idx + 1)}</td>
                            <td style="font-family: monospace; font-weight: bold;">${item.orderCode}</td>
                            <td><strong>${item.partName}</strong><br/><span style="font-size:10px;color:#555;">${item.partCode} (${item.carModel})</span></td>
                            <td>${toPersianDigits(item.ops.length)} مرحله</td>
                            <td>${formatNumber(item.weeklyTargetQty)}</td>
                            <td>${formatNumber(wipPcs)}</td>
                            <td style="font-weight: bold; color: #047857;">${formatNumber(item.warehouseReceivedQty)}</td>
                            <td>${formatNumber(scrapPcs)}</td>
                            <td style="font-weight: bold;">${toPersianDigits(attainment)}٪</td>
                            <td>${toPersianDigits(kpiSummary.oeePct)}٪</td>
                            <td>تایید PM (${toPersianDigits(kpiSummary.pmCompliancePct)}٪)</td>
                          </tr>
                        `;
                      })
                      .join('');

                    printIsolatedHtml(`
                      <!DOCTYPE html>
                      <html lang="fa" dir="rtl">
                      <head>
                        <meta charset="UTF-8" />
                        <title>${horizonTitle} — برنامه‌ریزی، تولید، OEE و PM</title>
                        <style>
                          body { font-family: Tahoma, Arial, sans-serif; padding: 16px; color: #111; direction: rtl; }
                          .header { border: 2px solid #111; padding: 12px; border-radius: 8px; margin-bottom: 14px; display: flex; justify-content: space-between; align-items: center; }
                          .kpi-bar { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 14px; font-size: 11px; }
                          .kpi-card { border: 1px solid #444; padding: 8px; border-radius: 6px; background: #f8fafc; }
                          table { width: 100%; border-collapse: collapse; font-size: 11px; }
                          th, td { border: 1px solid #333; padding: 6px; text-align: right; }
                          th { background: #f1f5f9; font-weight: bold; }
                          @media print { @page { size: A4 landscape; margin: 10mm; } }
                        </style>
                      </head>
                      <body>
                        <div class="header">
                          <div>
                            <h1 style="margin:0 0 6px 0;font-size:16px;">گزارش رسمی شاخص‌های برنامه‌ریزی تولید، بهره‌وری، OEE و نت پیشگیرانه (PM)</h1>
                            <div>شرکت قطعات محوری کوثر — افق گزارش: <strong>${horizonTitle}</strong></div>
                          </div>
                          <div style="text-align:left;font-size:12px;">
                            <div><strong>OEE کل کارخانه:</strong> ${toPersianDigits(kpiSummary.oeePct)}٪</div>
                            <div><strong>تحقق برنامه تولید:</strong> ${toPersianDigits(kpiSummary.attainmentPct)}٪</div>
                            <div><strong>انطباق نت (PM):</strong> ${toPersianDigits(kpiSummary.pmCompliancePct)}٪</div>
                          </div>
                        </div>
                        <div class="kpi-bar">
                          <div class="kpi-card"><strong>کل ضرب عملیات سالم:</strong> ${formatNumber(kpiSummary.scaledGoodPcs)}</div>
                          <div class="kpi-card"><strong>رسید قطعی انبار محصول:</strong> ${formatNumber(kpiSummary.scaledWarehouseReceiptsPcs)} عدد</div>
                          <div class="kpi-card"><strong>موجودی نیمه‌ساخته خط (WIP):</strong> ${formatNumber(kpiSummary.totalWipInLinePcs)} عدد</div>
                          <div class="kpi-card"><strong>MTBF / MTTR ماشین‌آلات:</strong> ${toPersianDigits(kpiSummary.mtbfHours)} ساعت / ${toPersianDigits(kpiSummary.mttrMinutes)} دقیقه</div>
                        </div>
                        <table>
                          <thead>
                            <tr>
                              <th>ردیف</th>
                              <th>دستور کار</th>
                              <th>قطعه و خودرو</th>
                              <th>تعداد OP</th>
                              <th>تیراژ برنامه</th>
                              <th>موجودی در خط (WIP)</th>
                              <th>رسید انبار محصول</th>
                              <th>ضایعات</th>
                              <th>تحقق برنامه</th>
                              <th>شاخص OEE</th>
                              <th>وضعیت PM خط</th>
                            </tr>
                          </thead>
                          <tbody>${rowsHtml}</tbody>
                        </table>
                      </body>
                      </html>
                    `);
                  }}
                  className="sap-btn-emphasized flex items-center gap-1.5 px-3.5 py-2 text-xs"
                >
                  <Printer className="w-4 h-4" />
                  <span>چاپ رسمی گزارش مدیریتی دوره (A4 ایزوله)</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const headers = [
                      'شماره دستور کار',
                      'کد قطعه',
                      'نام قطعه',
                      'خودرو',
                      'تعداد مراحل (OP)',
                      'تیراژ برنامه',
                      'موجودی بین مراحل (WIP)',
                      'رسید انبار محصول نهایی',
                      'ضایعات کل',
                      'درصد تحقق برنامه',
                      'شاخص OEE (%)',
                      'کارایی پرسنل (%)',
                      'تحقق PM (%)',
                    ];
                    const rows = horizonFilteredParts.map(item => {
                      const wipPcs = item.ops.reduce(
                        (acc, o) => acc + (o.isFinalOp ? 0 : o.wipBufferAfterOp),
                        0
                      );
                      const scrapPcs = item.ops.reduce((acc, o) => acc + o.scrapQty, 0);
                      const attainment = Math.min(
                        100,
                        Math.round(
                          (item.warehouseReceivedQty / Math.max(1, item.weeklyTargetQty)) * 100
                        )
                      );
                      return [
                        item.orderCode,
                        item.partCode,
                        item.partName,
                        item.carModel,
                        item.ops.length,
                        item.weeklyTargetQty,
                        wipPcs,
                        item.warehouseReceivedQty,
                        scrapPcs,
                        attainment,
                        kpiSummary.oeePct,
                        kpiSummary.laborEfficiencyPct,
                        kpiSummary.pmCompliancePct,
                      ];
                    });
                    exportToCsv(`گزارش_جامع_تولید_OEE_PM_${reportHorizon}`, headers, rows);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-[#107e3e] hover:bg-[#0d6832] text-[#ffffff] rounded text-xs font-semibold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>خروجی اکسل شاخص‌ها (CSV)</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto border border-[#d9d9d9] rounded">
              <table className="sap-table-compact w-full text-right text-xs">
                <thead className="bg-[#ffffff] border-b border-[#d9d9d9] text-[#333333]">
                  <tr>
                    <th>دستور کار</th>
                    <th>نام و کد قطعه</th>
                    <th>تعداد مراحل (OP)</th>
                    <th>تیراژ برنامه</th>
                    <th className="text-[#007cc0]">موجودی پای خط (WIP)</th>
                    <th className="text-[#107e3e]">رسید انبار محصول</th>
                    <th className="text-[#bb0000]">ضایعات</th>
                    <th>درصد تحقق</th>
                    <th>OEE خط</th>
                    <th>عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e8e8e8] tabular-nums">
                  {horizonFilteredParts.map(item => {
                    const wipPcs = item.ops.reduce(
                      (acc, o) => acc + (o.isFinalOp ? 0 : o.wipBufferAfterOp),
                      0
                    );
                    const scrapPcs = item.ops.reduce((acc, o) => acc + o.scrapQty, 0);
                    const attainment = Math.min(
                      100,
                      Math.round(
                        (item.warehouseReceivedQty / Math.max(1, item.weeklyTargetQty)) * 100
                      )
                    );
                    return (
                      <tr key={item.id} className="hover:bg-[#e5f3fa]/50">
                        <td className="font-mono font-semibold text-[#333333]">
                          <button
                            type="button"
                            onClick={() =>
                              setDrillDownContext({
                                title: `ریز رکوردهای مراحل دستور ساخت ${item.orderCode} (${item.partName})`,
                                metricLabel: `دستور ${item.orderCode}`,
                                metricValue: `${formatNumber(item.weeklyTargetQty)} عدد`,
                                description: `بررسی مراحل و وضعیت تولید قطعه ${item.partName} برای خودرو ${item.carModel}`,
                                filterBadge: item.orderCode,
                                records: horizonFilteredRecords.filter(r => r.orderCode === item.orderCode),
                              })
                            }
                            className="sap-doc-link cursor-pointer"
                          >
                            {item.orderCode}
                          </button>
                        </td>
                        <td>
                          <div className="font-semibold text-[#333333]">{item.partName}</div>
                          <div className="text-[10px] text-[#666666] font-mono flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => router.traceDocument(item.partCode, 'INVENTORY_LEDGER')}
                              className="sap-doc-link cursor-pointer"
                            >
                              {item.partCode}
                            </button>
                            <span>• {item.carModel}</span>
                          </div>
                        </td>
                        <td className="font-mono">
                          {toPersianDigits(item.ops.length)} مرحله (OP10 تا{' '}
                          {item.ops[item.ops.length - 1]?.opCode})
                        </td>
                        <td className="font-mono font-semibold text-[#333333]">
                          {formatNumber(item.weeklyTargetQty)}
                        </td>
                        <td className="font-mono font-semibold text-[#007cc0]">
                          <button
                            type="button"
                            onClick={() =>
                              setDrillDownContext({
                                title: `موجودی نیمه‌ساخته (WIP) در خط برای ${item.partName}`,
                                metricLabel: `WIP ${item.partCode}`,
                                metricValue: `${formatNumber(wipPcs)} عدد`,
                                description: `مراحل دارای موجودی بین‌ایستگاهی برای قطعه ${item.partName}`,
                                filterBadge: 'WIP قطعه',
                                records: allRawRecords.filter(r => r.orderCode === item.orderCode && r.wipQty > 0),
                              })
                            }
                            className="hover:underline cursor-pointer"
                          >
                            {formatNumber(wipPcs)} عدد
                          </button>
                        </td>
                        <td className="font-mono font-semibold text-[#107e3e]">
                          <button
                            type="button"
                            onClick={() =>
                              setDrillDownContext({
                                title: `رسیدهای انبار محصول نهایی برای ${item.partName}`,
                                metricLabel: `رسید انبار ${item.orderCode}`,
                                metricValue: `${formatNumber(item.warehouseReceivedQty)} عدد`,
                                description: `اسناد رسید قطعی انبار صادرشده از تکمیل مرحله آخر این قطعه`,
                                filterBadge: 'رسید انبار',
                                records: allRawRecords.filter(r => r.orderCode === item.orderCode && r.isFinalOp),
                              })
                            }
                            className="hover:underline cursor-pointer"
                          >
                            {formatNumber(item.warehouseReceivedQty)} عدد
                          </button>
                        </td>
                        <td className="font-mono text-[#bb0000]">
                          <button
                            type="button"
                            onClick={() =>
                              setDrillDownContext({
                                title: `ضایعات ثبت‌شده برای قطعه ${item.partName}`,
                                metricLabel: `ضایعات ${item.partCode}`,
                                metricValue: `${formatNumber(scrapPcs)} عدد`,
                                description: `مراحل و ایستگاه‌های ثبت‌کننده ضایعات برای دستور ساخت ${item.orderCode}`,
                                filterBadge: 'ضایعات قطعه',
                                records: allRawRecords.filter(r => r.orderCode === item.orderCode && r.scrapQty > 0),
                              })
                            }
                            className="hover:underline cursor-pointer font-semibold"
                          >
                            {formatNumber(scrapPcs)}
                          </button>
                        </td>
                        <td className="font-mono font-semibold">
                          <button
                            type="button"
                            onClick={() =>
                              setDrillDownContext({
                                title: `تحقق برنامه دستور ساخت ${item.orderCode} (${item.partName})`,
                                metricLabel: `تحقق ${item.orderCode}`,
                                metricValue: `${toPersianDigits(attainment)}٪`,
                                description: `مقایسه تیراژ تحویل به انبار (${formatNumber(item.warehouseReceivedQty)}) با تیراژ هدف (${formatNumber(item.weeklyTargetQty)}) در مرحله نهایی`,
                                filterBadge: 'تحقق برنامه',
                                records: allRawRecords.filter(r => r.orderCode === item.orderCode && r.isFinalOp),
                              })
                            }
                            className="hover:underline cursor-pointer"
                            title="مشاهده ریز رکوردهای تحقق برنامه"
                          >
                            <span
                              className={`px-2 py-0.5 rounded border ${
                                attainment >= 80
                                  ? 'bg-[#ebf5ec] text-[#107e3e] border-[#b7dfbf]'
                                  : 'bg-[#fff4e5] text-[#e9730c] border-[#f5cba7]'
                              }`}
                            >
                              {toPersianDigits(attainment)}٪
                            </span>
                          </button>
                        </td>
                        <td className="font-mono font-semibold text-[#333333]">
                          <button
                            type="button"
                            onClick={() =>
                              setDrillDownContext({
                                title: `ریز رکوردهای OEE و عملیات ماشین‌آلات قطعه ${item.partName} (${item.orderCode})`,
                                metricLabel: `OEE خط ${item.orderCode}`,
                                metricValue: `${toPersianDigits(kpiSummary.oeePct)}٪`,
                                description: `مراحل فرآیند، ماشین‌های فعال (${item.ops.map(o => o.machineCode).join('، ')}) و نرخ‌های تولید این دستور کار`,
                                filterBadge: 'OEE خط',
                                records: allRawRecords.filter(r => r.orderCode === item.orderCode),
                              })
                            }
                            className="hover:text-[#007cc0] hover:underline cursor-pointer"
                            title="مشاهده ریز رکوردهای OEE ماشین‌آلات"
                          >
                            {toPersianDigits(kpiSummary.oeePct)}٪
                          </button>
                        </td>
                        <td>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setDrillDownContext({
                                  title: `سوابق PM، نت پیشگیرانه و کارایی اپراتورها برای مراحل ${item.orderCode}`,
                                  metricLabel: `کارایی و PM ${item.partCode}`,
                                  metricValue: `PM: ${toPersianDigits(kpiSummary.pmCompliancePct)}٪`,
                                  description: `چک‌لیست‌های نگهداری پیشگیرانه قالب‌ها و راندمان نفر-ساعت کارکرد خط تولید`,
                                  filterBadge: 'PM و کارایی',
                                  records: horizonFilteredRecords.filter(r => r.orderCode === item.orderCode),
                                })
                              }
                              className="text-[11px] bg-[#e5f3fa] hover:bg-[#d2eaf7] text-[#007cc0] border border-[#b3ddf2] px-2 py-0.5 rounded font-semibold transition cursor-pointer"
                              title="مشاهده سوابق نت پیشگیرانه و کارایی پرسنل"
                            >
                              PM: {toPersianDigits(kpiSummary.pmCompliancePct)}٪ | کارایی:{' '}
                              {toPersianDigits(kpiSummary.laborEfficiencyPct)}٪
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteScheduleItem(item)}
                              className="p-1 text-[#666666] hover:text-[#bb0000] hover:bg-[#ffecec] rounded border border-transparent hover:border-[#f5b7b1] transition cursor-pointer"
                              title="حذف این دستور کار از سیستم"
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
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* TAB 5: MATERIAL REQUIREMENT PROJECTION & COIL SHORTAGE FORECAST      */}
      {/* ==================================================================== */}
      {activeModuleTab === 'MATERIAL_REQUIREMENT_PROJECTION' && (
        <MaterialRequirementProjectionView
          scheduleItems={scheduleItems}
          onOpenOrderTimeline={order => {
            setActiveTimelineOrder(order);
            setIsTimelineModalOpen(true);
          }}
        />
      )}

      {/* ==================================================================== */}
      {/* TAB 6: TREE-STRUCTURED OEE & MACHINE DOWNTIME TIMELINE & ADHERENCE   */}
      {/* ==================================================================== */}
      {activeModuleTab === 'TREE_TIMELINE_REPORT' && (
        <ComprehensiveProductionReportView />
      )}

      {/* ==================================================================== */}
      {/* TAB 7: SAP PP-ALIGNED TECHNICAL WORKFLOW SPECIFICATION & DIAGRAM     */}
      {/* ==================================================================== */}
      {activeModuleTab === 'SAP_PP_WORKFLOW' && (
        <ProductionWorkflowDocumentationView />
      )}

      {/* ==================================================================== */}
      {/* SLIDE-OVER DRAWER: INTERACTIVE RAW DRILL-DOWN ACROSS ALL REPORTS/OEE */}
      {/* ==================================================================== */}
      {drillDownContext && (
        <div className="fixed inset-0 z-50 overflow-hidden bg-[#333333]/40 flex justify-end">
          <div className="relative w-full max-w-4xl bg-[#ffffff] border-r border-[#d9d9d9] h-full shadow-2xl flex flex-col text-right text-xs">
            {/* Drawer Header */}
            <div className="p-4 border-b border-[#d9d9d9] bg-[#f7f7f7] flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2] text-[10px] font-semibold">
                    Drill-Down رکوردهای خام ERP
                  </span>
                  {drillDownContext.filterBadge && (
                    <span className="px-2 py-0.5 rounded bg-[#fff4e5] text-[#e9730c] border border-[#f5cba7] text-[10px] font-semibold">
                      {drillDownContext.filterBadge}
                    </span>
                  )}
                </div>
                <h3 className="font-semibold text-base text-[#333333] mt-1">
                  {drillDownContext.title}
                </h3>
                <p className="text-[#666666] text-xs mt-0.5">
                  {drillDownContext.description} • شاخص انتخابی:{' '}
                  <strong className="text-[#333333]">{drillDownContext.metricLabel} = {drillDownContext.metricValue}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrillDownContext(null)}
                className="p-1.5 hover:bg-[#e8e8e8] rounded text-[#666666] hover:text-[#333333] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Filter & Export Toolbar */}
            <div className="p-3 bg-[#ffffff] border-b border-[#e8e8e8] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-1 max-w-sm">
                <Search className="w-4 h-4 text-[#666666]" />
                <input
                  type="text"
                  placeholder="جستجو در دستور ساخت، نام قطعه، ماشین، مرحله..."
                  value={drillDownSearch}
                  onChange={e => setDrillDownSearch(e.target.value)}
                  className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded px-2.5 py-1 text-xs text-[#333333] focus:outline-none focus:border-[#007cc0]"
                />
              </div>

              <div className="flex items-center gap-2 text-[#666666] text-xs">
                <span>تعداد رکوردهای استخراج‌شده:</span>
                <strong className="font-mono text-[#333333] text-sm tabular-nums">
                  {toPersianDigits(
                    drillDownContext.records.filter(r => {
                      if (!drillDownSearch.trim()) return true;
                      const q = drillDownSearch.toLowerCase();
                      return (
                        r.orderCode.toLowerCase().includes(q) ||
                        r.partName.toLowerCase().includes(q) ||
                        r.machineName.toLowerCase().includes(q) ||
                        r.opCode.toLowerCase().includes(q) ||
                        r.opTitle.toLowerCase().includes(q)
                      );
                    }).length
                  )}{' '}
                  ردیف
                </strong>
                <button
                  type="button"
                  onClick={() => {
                    const filtered = drillDownContext.records.filter(r => {
                      if (!drillDownSearch.trim()) return true;
                      const q = drillDownSearch.toLowerCase();
                      return (
                        r.orderCode.toLowerCase().includes(q) ||
                        r.partName.toLowerCase().includes(q) ||
                        r.machineName.toLowerCase().includes(q) ||
                        r.opCode.toLowerCase().includes(q) ||
                        r.opTitle.toLowerCase().includes(q)
                      );
                    });
                    const headers = [
                      'دستور ساخت (MO)',
                      'نام قطعه',
                      'کد قطعه',
                      'مدل خودرو',
                      'کد مرحله',
                      'عنوان مرحله',
                      'دستگاه',
                      'سالن',
                      'قالب',
                      'شیفت',
                      'روز',
                      'تیراژ هدف',
                      'تولید سالم',
                      'WIP ورودی',
                      'ضایعات',
                      'وضعیت',
                    ];
                    const rows = filtered.map(r => [
                      r.orderCode,
                      r.partName,
                      r.partCode,
                      r.carModel,
                      r.opCode,
                      r.opTitle,
                      r.machineName,
                      r.stationHall,
                      r.dieCode,
                      r.shiftName,
                      r.dayName,
                      r.targetQty,
                      r.completedGoodQty,
                      r.wipQty,
                      r.scrapQty,
                      r.status,
                    ]);
                    exportToCsv(`DrillDown_${drillDownContext.metricLabel}`, headers, rows);
                  }}
                  className="flex items-center gap-1 px-3 py-1 bg-[#107e3e] hover:bg-[#0d6832] text-[#ffffff] rounded text-xs font-semibold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>اکسل (CSV)</span>
                </button>
              </div>
            </div>

            {/* Scrollable Raw Records Table */}
            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              <div className="border border-[#d9d9d9] rounded overflow-hidden">
                <table className="sap-table-compact w-full text-right text-xs">
                  <thead className="bg-[#ffffff] text-[#333333] font-semibold border-b border-[#d9d9d9]">
                    <tr>
                      <th>دستور ساخت</th>
                      <th>قطعه و خودرو</th>
                      <th>مرحله (OP)</th>
                      <th>ماشین و سالن</th>
                      <th>قالب</th>
                      <th>شیفت / روز</th>
                      <th>هدف</th>
                      <th className="text-[#107e3e]">تولید سالم</th>
                      <th className="text-[#007cc0]">WIP ورودی</th>
                      <th className="text-[#bb0000]">ضایعات</th>
                      <th>وضعیت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e8e8e8] font-mono text-[11px] tabular-nums">
                    {drillDownContext.records
                      .filter(r => {
                        if (!drillDownSearch.trim()) return true;
                        const q = drillDownSearch.toLowerCase();
                        return (
                          r.orderCode.toLowerCase().includes(q) ||
                          r.partName.toLowerCase().includes(q) ||
                          r.machineName.toLowerCase().includes(q) ||
                          r.opCode.toLowerCase().includes(q) ||
                          r.opTitle.toLowerCase().includes(q)
                        );
                      })
                      .map((r, rIdx) => (
                        <tr key={rIdx} className="hover:bg-[#e5f3fa]/50 transition">
                          <td className="font-semibold text-[#333333]">
                            <button
                              type="button"
                              onClick={() => {
                                setDrillDownContext(null);
                                router.traceDocument(r.orderCode, 'WIP_TRACEABILITY');
                              }}
                              className="sap-doc-link cursor-pointer"
                            >
                              {r.orderCode}
                            </button>
                          </td>
                          <td className="font-sans">
                            <span className="font-semibold text-[#333333] block truncate max-w-[130px]">{r.partName}</span>
                            <button
                              type="button"
                              onClick={() => {
                                setDrillDownContext(null);
                                router.traceDocument(r.partCode, 'INVENTORY_LEDGER');
                              }}
                              className="sap-doc-link text-[10px] font-mono cursor-pointer"
                            >
                              {r.partCode}
                            </button>{' '}
                            <span className="text-[10px] text-[#666666] font-mono">({r.carModel})</span>
                          </td>
                          <td>
                            <span className="font-semibold text-[#007cc0]">{r.opCode}</span>
                            <span className="font-sans text-[10px] text-[#666666] block">{r.opTitle}</span>
                          </td>
                          <td className="font-sans">
                            <span className="font-semibold text-[#333333] block">{r.machineName}</span>
                            <span className="text-[10px] text-[#666666]">{r.stationHall}</span>
                          </td>
                          <td className="text-[#666666]">{r.dieCode}</td>
                          <td className="font-sans">
                            <span>{r.shiftName}</span>
                            <span className="block text-[10px] text-[#666666]">{r.dayName}</span>
                          </td>
                          <td className="font-semibold text-[#333333]">{formatNumber(r.targetQty)}</td>
                          <td className="font-semibold text-[#107e3e]">{formatNumber(r.completedGoodQty)}</td>
                          <td className="font-semibold text-[#007cc0]">{formatNumber(r.wipQty)}</td>
                          <td className="font-semibold text-[#bb0000]">{formatNumber(r.scrapQty)}</td>
                          <td className="font-sans">
                            <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
                              r.status === 'COMPLETED'
                                ? 'bg-[#ebf5ec] text-[#107e3e] border-[#b7dfbf]'
                                : r.status === 'ROLLED_FORWARD'
                                ? 'bg-[#fff4e5] text-[#e9730c] border-[#f5cba7]'
                                : r.status === 'IN_PROGRESS'
                                ? 'bg-[#e5f3fa] text-[#007cc0] border-[#b3ddf2]'
                                : 'bg-[#f5f5f5] text-[#666666] border-[#d9d9d9]'
                            }`}>
                              {r.status === 'COMPLETED' ? 'تکمیل‌شده' : r.status === 'ROLLED_FORWARD' ? 'انتقال‌یافته' : r.status === 'IN_PROGRESS' ? 'در جریان' : 'برنامه‌ریزی'}
                            </span>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Drawer Footer */}
            <div className="p-3 bg-[#f7f7f7] border-t border-[#d9d9d9] flex justify-between items-center">
              <span className="text-[#666666] text-[11px]">
                پایان رهگیری رکوردهای ERP • داده‌های زنده منطبق با خطوط تولید و کارگاه
              </span>
              <button
                type="button"
                onClick={() => setDrillDownContext(null)}
                className="sap-btn-emphasized px-4 py-1.5 cursor-pointer"
              >
                بستن کشو
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 1: LOG OP PRODUCTION, ROLL FORWARD & AUTO WAREHOUSE RECEIPT    */}
      {/* ==================================================================== */}
      {activeLogContext && (
        <div className="fixed inset-0 z-50 bg-[#333333]/40 flex items-center justify-center p-4">
          <div className="bg-[#ffffff] border border-[#d9d9d9] rounded-sm max-w-lg w-full p-5 shadow-md space-y-3.5 text-right text-xs">
            <div className="border-b border-[#e8e8e8] pb-3 flex items-center justify-between">
              <div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => router.traceDocument(activeLogContext.partItem.orderCode, 'WIP_TRACEABILITY')}
                    className="sap-doc-link text-[10px] font-mono font-semibold px-2 py-0.5 rounded-sm bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2]"
                    title="رهگیری دستور ساخت در جریان ساخت (WIP)"
                  >
                    {activeLogContext.partItem.orderCode}
                  </button>
                  <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-sm bg-[#f5f5f5] text-[#333333] border border-[#d9d9d9]">
                    {activeLogContext.opStep.opCode}
                  </span>
                </div>
                <h4 className="font-semibold text-sm text-[#333333] mt-1.5">
                  ثبت کارکرد مرحله «{activeLogContext.opStep.opTitle}» —{' '}
                  {activeLogContext.partItem.partName}
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setActiveLogContext(null)}
                className="p-1 hover:bg-[#f0f0f0] rounded-sm text-[#666666] hover:text-[#333333] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {activeLogContext.opStep.isFinalOp && (
              <div className="p-2.5 rounded-sm bg-[#ebf5ec] border border-[#b7dfbf] text-[#107e3e] flex items-start gap-2">
                <PackageCheck className="w-4 h-4 text-[#107e3e] shrink-0 mt-0.5" />
                <div>
                  <strong className="block font-bold">
                    این عملیات «مرحله آخر (Final OP)» مسیر تولید قطعه است!
                  </strong>
                  <span className="text-[#333333]">
                    به محض ثبت تولید سالم در این مرحله، سیستم به صورت خودکار سند رسمی «رسید محصول نهایی در انبار (`RECEIPT_FINISHED_GOODS`)» را صادر و موجودی انبار را افزایش می‌دهد.
                  </span>
                </div>
              </div>
            )}

            {(() => {
              const partItem = activeLogContext.partItem;
              const opStep = activeLogContext.opStep;
              const opIdx = partItem.ops.findIndex(o => o.opId === opStep.opId);
              const prevOp = opIdx > 0 ? partItem.ops[opIdx - 1] : null;
              const availableWip = calculateOpInputWip(partItem, opIdx);
              const currentRemInTable = Math.max(0, opStep.effectiveTargetQty - opStep.completedGoodQty);

              const shiftQtyNum = Number(logShiftGoodInput) || 0;
              const computedTotalGood = logInputMode === 'SHIFT_PRODUCTION'
                ? opStep.completedGoodQty + shiftQtyNum
                : Number(logGoodInput) || 0;
              const newRemaining = Math.max(0, opStep.effectiveTargetQty - computedTotalGood);

              return (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-2.5 rounded-sm bg-[#e5f3fa] border border-[#b3ddf2] text-center">
                    <div>
                      <span className="text-[#666666] block text-[10px]">۱. مقدار برنامه (هدف)</span>
                      <strong className="font-mono text-[#333333] font-bold text-xs tabular-nums">
                        {formatNumber(opStep.effectiveTargetQty)} عدد
                      </strong>
                    </div>
                    <div>
                      <span className="text-[#107e3e] block text-[10px] font-bold">۲. تولید سالم قبلی</span>
                      <strong className="font-mono text-[#107e3e] font-bold text-xs tabular-nums">
                        {formatNumber(opStep.completedGoodQty)} عدد
                      </strong>
                    </div>
                    <div>
                      <span className="text-[#e9730c] block text-[10px] font-bold">۳. مانده تا برنامه</span>
                      <strong className="font-mono text-[#e9730c] font-bold text-xs tabular-nums">
                        {formatNumber(currentRemInTable)} عدد
                      </strong>
                    </div>
                    <div>
                      <span className="text-[#007cc0] block text-[10px] font-bold">۴. موجودی پای ایستگاه</span>
                      <strong
                        className={`font-mono font-bold text-xs tabular-nums ${
                          availableWip > 0 ? 'text-[#007cc0]' : 'text-[#bb0000]'
                        }`}
                      >
                        {formatNumber(availableWip)} عدد
                      </strong>
                    </div>
                  </div>

                  {partItem.sourceType === 'REAL_MO' && availableWip <= 0 && (
                    <WipStageBalanceRecoveryStrip
                      moId={partItem.moId}
                      operationId={opStep.opId}
                      title="موجودی قابل پردازش پای این ایستگاه در پایگاه داده ۰ عدد است"
                      fallbackMessage={
                        opIdx === 0
                          ? `برای ثبت کارکرد در مرحله اول (${opStep.opCode})، ابتدا باید از فرم حواله ۲۶۱ موجودی ورق/مواد اولیه به این ایستگاه بارگذاری شود (ورودی اصلی خط).`
                          : `صف ورودی و پای دستگاه ${opStep.opCode} در پایگاه داده خالی است؛ ابتدا تولید و انتقال مرحله قبل (${prevOp?.opCode || 'قبلی'}) یا بارگذاری مواد را تکمیل کنید.`
                      }
                      onOpenMaterialLoad={
                        partItem.moId
                          ? () => {
                              setActiveLogContext(null);
                              setLoadMatModalContext({ partItem, opStep });
                            }
                          : undefined
                      }
                      onReconciled={async qty => {
                        if (qty > 0) {
                          setActiveLogContext(prev => {
                            if (!prev) return prev;
                            const updatedOps = prev.partItem.ops.map((o, idx) =>
                              idx === opIdx
                                ? { ...o, wipBufferBeforeOp: (o.wipBufferBeforeOp || 0) + qty }
                                : o,
                            );
                            return {
                              ...prev,
                              partItem: {
                                ...prev.partItem,
                                ops: updatedOps,
                              },
                              opStep: {
                                ...prev.opStep,
                                wipBufferBeforeOp: (prev.opStep.wipBufferBeforeOp || 0) + qty,
                              },
                            };
                          });
                        }
                        await fetchRealManufacturingOrders();
                        onRefreshData?.();
                        window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
                      }}
                    />
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-[#f7f7f7] p-2.5 rounded-sm border border-[#d9d9d9]">
                    <div>
                      <label className="text-[#333333] font-bold block text-[11px] mb-1">
                        ماشین / پرس مجری عملیات ({opStep.dieCode}):
                      </label>
                      <select
                        value={logMachineCode}
                        onChange={e => setLogMachineCode(e.target.value)}
                        className="w-full px-2 py-1.5 bg-white border border-[#bfbfbf] rounded-sm text-xs font-bold text-[#333333] focus:outline-none focus:border-[#007cc0]"
                      >
                        {opStep.machineCode &&
                          opStep.machineCode !== '—' &&
                          !machines.some(m => m.code === opStep.machineCode || m.id === opStep.machineCode) && (
                            <option value={opStep.machineCode}>
                              {opStep.machineCode} — {opStep.machineName}
                            </option>
                          )}
                        {machines.map(m => (
                          <option key={m.id} value={m.code}>
                            {m.code} — {m.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-[#333333] font-bold block text-[11px] mb-1">
                        شیفت کاری ({opStep.stationHall}):
                      </label>
                      <select
                        value={logShiftName}
                        onChange={e => setLogShiftName(e.target.value)}
                        className="w-full px-2 py-1.5 bg-white border border-[#bfbfbf] rounded-sm text-xs font-bold text-[#333333] focus:outline-none focus:border-[#007cc0]"
                      >
                        <option value="شیفت صبح">شیفت صبح</option>
                        <option value="شیفت عصر">شیفت عصر</option>
                        <option value="شیفت شب">شیفت شب</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex rounded-sm bg-[#f5f5f5] p-0.5 border border-[#d9d9d9]">
                    <button
                      type="button"
                      onClick={() => setLogInputMode('SHIFT_PRODUCTION')}
                      className={`flex-1 py-1.5 rounded-sm text-xs font-bold transition cursor-pointer ${
                        logInputMode === 'SHIFT_PRODUCTION'
                          ? 'bg-[#ffffff] text-[#007cc0] border border-[#b3ddf2]'
                          : 'text-[#666666] hover:text-[#333333]'
                      }`}
                    >
                      ثبت تولید این شیفت (تولید سالم امروز)
                    </button>
                    <button
                      type="button"
                      onClick={() => setLogInputMode('CUMULATIVE_TOTAL')}
                      className={`flex-1 py-1.5 rounded-sm text-xs font-bold transition cursor-pointer ${
                        logInputMode === 'CUMULATIVE_TOTAL'
                          ? 'bg-[#ffffff] text-[#007cc0] border border-[#b3ddf2]'
                          : 'text-[#666666] hover:text-[#333333]'
                      }`}
                    >
                      ویرایش مستقیم مجموع کل تولید سالم
                    </button>
                  </div>

                  <form onSubmit={handleConfirmOpExecution} className="space-y-3">
                    {logInputMode === 'SHIFT_PRODUCTION' ? (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <label className="block font-bold text-[#333333]">
                            تعداد تولید سالم جدید در این شیفت کاری *
                          </label>
                          <div className="flex gap-1">
                            <button
                              type="button"
                              onClick={() => setLogShiftGoodInput(String(currentRemInTable))}
                              className="sap-btn-standard px-2 py-0.5 text-[10px]"
                              title="تکمیل کل مانده سهمیه"
                            >
                              تکمیل کل مانده ({formatNumber(currentRemInTable)})
                            </button>
                            {availableWip > 0 && (
                              <button
                                type="button"
                                onClick={() => setLogShiftGoodInput(String(Math.min(currentRemInTable, availableWip)))}
                                className="px-2 py-0.5 rounded-sm text-[10px] bg-[#e5f3fa] hover:bg-[#d0e9f7] text-[#007cc0] border border-[#b3ddf2] cursor-pointer font-sans font-bold"
                                title="تولید به اندازه کل بافر ورودی موجود"
                              >
                                مصرف بافر ({formatNumber(Math.min(currentRemInTable, availableWip))})
                              </button>
                            )}
                          </div>
                        </div>
                        <input
                          type="number"
                          min={0}
                          required
                          value={logShiftGoodInput}
                          onChange={e => setLogShiftGoodInput(e.target.value)}
                          className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-3 py-1.5 font-mono font-bold text-sm text-[#107e3e] focus:outline-none focus:border-[#007cc0]"
                        />
                        <div className="flex items-center justify-between text-[11px] text-[#666666] px-1 pt-0.5">
                          <span>
                            تولید سالم قبلی: <strong className="tabular-nums">{formatNumber(opStep.completedGoodQty)}</strong>
                          </span>
                          <span className="text-[#107e3e] font-bold tabular-nums">
                            مجموع پس از ثبت: {formatNumber(computedTotalGood)} عدد
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <label className="block font-bold text-[#333333]">
                            مجموع نهایی تولید سالم این مرحله (سینک با ستون تولید سالم جدول) *
                          </label>
                          <button
                            type="button"
                            onClick={() => setLogGoodInput(String(opStep.effectiveTargetQty))}
                            className="sap-btn-standard px-2 py-0.5 text-[10px]"
                          >
                            رسیدن به هدف ۱۰۰٪ ({formatNumber(opStep.effectiveTargetQty)})
                          </button>
                        </div>
                        <input
                          type="number"
                          min={0}
                          required
                          value={logGoodInput}
                          onChange={e => setLogGoodInput(e.target.value)}
                          className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-3 py-1.5 font-mono font-bold text-sm text-[#107e3e] focus:outline-none focus:border-[#007cc0]"
                        />
                      </div>
                    )}

                    <div className="p-2.5 rounded-sm bg-[#f7f9fb] border border-[#d9d9d9] grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-center">
                      <JalaliDatePicker
                        label="تاریخ انجام واقعی تولید (امکان ثبت تاریخ گذشته/معوق)"
                        value={logProductionDate}
                        onChange={(_jalali, iso) => {
                          if (iso) setLogProductionDate(iso);
                        }}
                        required
                      />
                      <div className="text-[11px] text-[#556b82] leading-relaxed">
                        اگر گزارش تولید با تأخیر ثبت می‌شود، تاریخ واقعی انجام تولید را انتخاب کنید تا در شاخص‌های OEE و گزارش بازه زمانی، به همان روز واقعی اختصاص یابد.
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="block font-bold text-[#333333] mb-1">مدت کارکرد واقعی (دقیقه)</label>
                        <input
                          type="number"
                          min={0}
                          value={logRunTimeMinutes}
                          onChange={e => setLogRunTimeMinutes(e.target.value)}
                          placeholder="مثلاً ۶۰"
                          className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-2.5 py-1.5 font-mono font-bold text-sm text-[#007cc0] focus:outline-none focus:border-[#007cc0]"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-[#333333] mb-1">توقف حین کار (دقیقه)</label>
                        <input
                          type="number"
                          min={0}
                          value={logDowntimeMinutes}
                          onChange={e => setLogDowntimeMinutes(e.target.value)}
                          placeholder="0"
                          className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-2.5 py-1.5 font-mono font-bold text-sm text-[#e9730c] focus:outline-none focus:border-[#007cc0]"
                        />
                      </div>
                      <div className="col-span-2 sm:col-span-1">
                        <label className="block font-bold text-[#333333] mb-1">اپراتور (اختیاری)</label>
                        <select
                          value={logOperatorName}
                          onChange={e => setLogOperatorName(e.target.value)}
                          className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-2 py-1.5 text-xs font-medium text-[#333333] focus:outline-none focus:border-[#007cc0]"
                        >
                          <option value="">— اختیاری / انتخاب نشده —</option>
                          {workbenchOperators.map(op => (
                            <option key={op.id} value={op.fullName}>
                              {op.fullName}
                              {op.personnelCode ? ` (${op.personnelCode})` : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block font-bold text-[#333333] mb-1">تعداد ضایعات این شیفت</label>
                        <input
                          type="number"
                          min={0}
                          value={logScrapInput}
                          onChange={e => setLogScrapInput(e.target.value)}
                          className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-3 py-1.5 font-mono font-bold text-sm text-[#bb0000] focus:outline-none focus:border-[#007cc0]"
                        />
                      </div>
                      <div className="p-2 rounded-sm bg-[#f7f7f7] border border-[#d9d9d9] flex flex-col justify-center">
                        <span className="text-[#666666] block text-[10px]">مانده مرحله در جدول پس از ثبت:</span>
                        <strong className="font-mono text-sm font-bold text-[#e9730c] tabular-nums">
                          {formatNumber(newRemaining)} عدد
                        </strong>
                      </div>
                    </div>

                    {newRemaining > 0 && (
                      <div className="p-2.5 rounded-sm bg-[#fff4e5] border border-[#f5cba7] flex items-center justify-between gap-2">
                        <span className="text-[#e9730c] font-bold">
                          انتقال مانده ({formatNumber(newRemaining)} عدد) به تاریخ پیوسته:
                        </span>
                        <select
                          value={rollForwardToDay}
                          onChange={e => setRollForwardToDay(Number(e.target.value))}
                          className="bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-2.5 py-1 font-mono font-bold text-[#333333] focus:outline-none focus:border-[#007cc0] cursor-pointer"
                        >
                          {WORK_DAYS.map(d => (
                            <option key={d.index} value={d.index}>
                              {toPersianDigits(formatToJalali(d.isoDate))} ({d.index === getTodayWorkDayIndex() ? 'امروز' : `+${toPersianDigits(Math.max(1, d.index))} روز`})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <div className="flex justify-end gap-2 pt-3 border-t border-[#e8e8e8]">
                      <button
                        type="button"
                        onClick={() => setActiveLogContext(null)}
                        className="sap-btn-standard px-4 py-1.5"
                      >
                        انصراف
                      </button>
                      <button
                        type="submit"
                        disabled={isPostingReceipt}
                        className="sap-btn-emphasized px-5 py-1.5"
                      >
                        {isPostingReceipt
                          ? 'در حال ثبت...'
                          : opStep.isFinalOp
                          ? 'ثبت تولید مرحله آخر + صدور رسید خودکار انبار'
                          : 'ثبت کارکرد مرحله و به‌روزرسانی موجودی خط (WIP)'}
                      </button>
                    </div>
                  </form>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 2: UNIFIED CREATE NEW MANUFACTURING ORDER (MO)                 */}
      {/* ==================================================================== */}
      <CreateMoModal
        isOpen={isAddPartModalOpen}
        onClose={() => {
          setIsAddPartModalOpen(false);
          router.closeModal();
        }}
        parts={parts}
        routings={routings}
        initialPartId={router.route.modalPartId || newPartCode || null}
        onSubmit={handleUnifiedWorkbenchCreateMo}
      />

      {/* ==================================================================== */}
      {/* MODAL: PRE-FLIGHT INTER-STAGE WIP & SUB-ASSEMBLY BOM INSPECTION     */}
      {/* ==================================================================== */}
      {inspectingPreflightOrder && (
        <PreMoWipInspectionModal
          isOpen={true}
          onClose={() => {
            setInspectingPreflightOrder(null);
            router.closeModal();
          }}
          order={inspectingPreflightOrder}
          onConfirmIssueOrder={handleConfirmIssueOrder}
          onIssueSubMo={handleIssueSubMo}
        />
      )}

      {/* ==================================================================== */}
      {/* MODAL 3: EDIT SCHEDULED PLAN ITEM (استاندارد ERPNext / Odoo mrp.production) */}
      {/* ==================================================================== */}
      {editingPlanItem && (
        <div className="fixed inset-0 z-50 bg-[#333333]/40 flex items-center justify-center p-4">
          <div className="bg-[#ffffff] border border-[#d9d9d9] rounded-sm max-w-md w-full p-5 shadow-md space-y-3.5 text-right text-xs">
            <div className="flex items-center justify-between border-b border-[#e8e8e8] pb-3">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-sm bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2]">
                  <Edit3 className="w-4 h-4" />
                </div>
                <h4 className="font-bold text-sm text-[#333333]">
                  ویرایش برنامه تولید قطعه
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setEditingPlanItem(null)}
                className="p-1 hover:bg-[#f0f0f0] rounded-sm text-[#666666] hover:text-[#333333] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveEditScheduleItem} className="space-y-3.5">
              <div className="p-3 rounded-sm bg-[#f7f7f7] border border-[#d9d9d9]">
                <span className="text-[#666666] block text-[11px]">نام و کد قطعه:</span>
                <strong className="text-[#333333] text-sm block mt-0.5">
                  {editingPlanItem.partName}
                </strong>
                <div className="flex items-center gap-1.5 mt-0.5">
                  <button
                    type="button"
                    onClick={() => router.traceDocument(editingPlanItem.partCode, 'INVENTORY_LEDGER')}
                    className="sap-doc-link font-mono text-[11px]"
                    title="رهگیری در انبار و کاردکس"
                  >
                    {editingPlanItem.partCode}
                  </button>
                  <span className="text-[#666666] text-[11px]">({editingPlanItem.carModel})</span>
                </div>
              </div>

              <div>
                <label className="block font-bold text-[#333333] mb-1">
                  شماره دستور ساخت / دستور کار (MO) *
                </label>
                <input
                  type="text"
                  required
                  value={editPartOrderCode}
                  onChange={e => setEditPartOrderCode(e.target.value)}
                  className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-3 py-1.5 font-mono font-bold text-[#333333] focus:outline-none focus:border-[#007cc0]"
                />
              </div>

              <div>
                <label className="block font-bold text-[#333333] mb-1">
                  تیراژ هفتگی هدف (عدد) *
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  value={editPartTargetQty}
                  onChange={e => setEditPartTargetQty(Number(e.target.value) || 0)}
                  className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-3 py-1.5 font-mono font-bold text-[#333333] focus:outline-none focus:border-[#007cc0]"
                />
                <span className="text-[10px] text-[#666666] mt-1 block">
                  با تغییر تیراژ، برنامه تمامی {editingPlanItem.ops.length} مرحله عملیاتی متناسب با هدف جدید بازتراز خواهد شد.
                </span>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-[#e8e8e8]">
                <button
                  type="button"
                  onClick={() => setEditingPlanItem(null)}
                  className="sap-btn-standard px-4 py-1.5"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  className="sap-btn-emphasized px-5 py-1.5"
                >
                  ذخیره تغییرات برنامه
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL: MANDATORY HOLD / PAUSE WORK ORDER OPERATION                   */}
      {/* ==================================================================== */}
      {holdModalContext && (
        <div className="fixed inset-0 z-50 bg-[#333333]/40 flex items-center justify-center p-4">
          <div className="bg-[#ffffff] border border-[#d9d9d9] rounded-sm max-w-md w-full p-5 shadow-md space-y-3.5 text-right text-xs">
            <div className="flex items-center justify-between border-b border-[#e8e8e8] pb-3">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-sm bg-[#fff4e5] text-[#e9730c] border border-[#f5cba7]">
                  <Pause className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="font-bold text-sm text-[#333333]">
                    توقف موقت کارگاه و فریز دستور کار (Hold)
                  </h4>
                  <span className="text-[10px] text-[#666666] font-mono">
                    {holdModalContext.op.opCode} • {holdModalContext.partItem.partName}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setHoldModalContext(null)}
                className="p-1 hover:bg-[#f0f0f0] rounded-sm text-[#666666] hover:text-[#333333] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-2.5 bg-[#fff4e5] border border-[#f5cba7] rounded-sm space-y-1">
              <div className="flex items-center justify-between font-bold text-[#333333]">
                <span>دستگاه متوقف‌شونده:</span>
                <span className="font-mono text-[#e9730c]">{holdModalContext.op.machineName}</span>
              </div>
              <div className="text-[11px] text-[#333333]">
                ثبت توقف موقت بلافاصله وضعیت این مرحله را فریز کرده و زمان توقف را به صورت لحظه‌ای در موتور محاسبه OEE تجهیز ثبت می‌نماید.
              </div>
            </div>

            <form
              onSubmit={e => {
                e.preventDefault();
                handleConfirmHold();
              }}
              className="space-y-3.5"
            >
              <DynamicSelect
                categoryCode="DOWNTIME_REASON"
                label="کد و علت توقف خط (استخراج شده از دیتابیس MasterItem)"
                value={holdReasonCode}
                onChange={(val, item) => {
                  setHoldReasonCode(val);
                  if (item) setHoldReasonText(item.value);
                }}
                required
                allowAddOption={true}
                showCodeBadge={true}
              />

              <div>
                <label className="block font-bold text-[#333333] mb-1">
                  تخمین مدت توقف (دقیقه) *
                </label>
                <input
                  type="number"
                  min={1}
                  max={480}
                  required
                  value={holdEstimatedMinutes}
                  onChange={e => setHoldEstimatedMinutes(Number(e.target.value) || 0)}
                  className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-3 py-1.5 font-mono font-bold text-xs text-[#bb0000] focus:outline-none focus:border-[#007cc0]"
                />
              </div>

              <div>
                <label className="block font-bold text-[#333333] mb-1">
                  توضیحات تکمیلی و شرح ریشه عیب (اختیاری)
                </label>
                <textarea
                  rows={2}
                  placeholder="مثلاً: شکستگی پین سنبه در سوراخ سوم، نیاز به تعویض قطعه یدکی قالب..."
                  value={holdDescription}
                  onChange={e => setHoldDescription(e.target.value)}
                  className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-3 py-1.5 text-xs text-[#333333] focus:outline-none focus:border-[#007cc0]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#e8e8e8]">
                <button
                  type="button"
                  onClick={() => setHoldModalContext(null)}
                  className="sap-btn-standard px-4 py-1.5"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  className="px-5 py-1.5 bg-[#e9730c] hover:bg-[#cc6208] text-white rounded-sm font-bold cursor-pointer flex items-center gap-1.5 border border-[#c05b06]"
                >
                  <Pause className="w-3.5 h-3.5" />
                  <span>تایید و فریز خط (Hold)</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL: ROLL-FORWARD REMAINING QUOTA TO NEXT SHIFT / DAY              */}
      {/* ==================================================================== */}
      {rollForwardModalContext && (
        <div className="fixed inset-0 z-50 bg-[#333333]/40 flex items-center justify-center p-4">
          <div className="bg-[#ffffff] border border-[#d9d9d9] rounded-sm max-w-md w-full p-5 shadow-md space-y-3.5 text-right text-xs">
            <div className="flex items-center justify-between border-b border-[#e8e8e8] pb-3">
              <div className="flex items-center gap-2">
                <div className="p-1.5 rounded-sm bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2]">
                  <FastForward className="w-4 h-4" />
                </div>
                <div>
                  <h4 className="font-bold text-sm text-[#333333]">
                    انتقال مانده تیراژ به شیفت / روز آینده (Roll-Forward)
                  </h4>
                  <div className="flex items-center gap-1.5 text-[10px] text-[#666666] font-mono mt-0.5">
                    <span>{rollForwardModalContext.op.opCode}</span>
                    <span>•</span>
                    <button
                      type="button"
                      onClick={() => router.traceDocument(rollForwardModalContext.partItem.orderCode, 'WIP_TRACEABILITY')}
                      className="sap-doc-link"
                    >
                      {rollForwardModalContext.partItem.orderCode}
                    </button>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRollForwardModalContext(null)}
                className="p-1 hover:bg-[#f0f0f0] rounded-sm text-[#666666] hover:text-[#333333] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3 bg-[#e5f3fa] border border-[#b3ddf2] rounded-sm space-y-1.5">
              <div className="font-bold text-[#333333]">{rollForwardModalContext.partItem.partName}</div>
              <div className="grid grid-cols-3 gap-2 text-center pt-1 font-mono">
                <div className="bg-[#ffffff] p-1.5 rounded-sm border border-[#d9d9d9]">
                  <span className="text-[9px] text-[#666666] block">هدف شیفت جاری</span>
                  <strong className="text-[#333333] text-xs tabular-nums">
                    {formatNumber(rollForwardModalContext.op.effectiveTargetQty)}
                  </strong>
                </div>
                <div className="bg-[#ffffff] p-1.5 rounded-sm border border-[#b7dfbf]">
                  <span className="text-[9px] text-[#666666] block">تولید سالم</span>
                  <strong className="text-[#107e3e] text-xs tabular-nums">
                    {formatNumber(rollForwardModalContext.op.completedGoodQty)}
                  </strong>
                </div>
                <div className="bg-[#ffffff] p-1.5 rounded-sm border border-[#f5cba7]">
                  <span className="text-[9px] text-[#666666] block">مانده قابل انتقال</span>
                  <strong className="text-[#e9730c] text-xs tabular-nums">
                    {formatNumber(rollForwardModalContext.remainingQty)}
                  </strong>
                </div>
              </div>
            </div>

            <form
              onSubmit={e => {
                e.preventDefault();
                handleExecuteRollForward();
              }}
              className="space-y-3.5"
            >
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-[#333333] mb-1">
                    تاریخ شمسی مقصد *
                  </label>
                  <JalaliDatePicker
                    value={rfTargetDate}
                    onChange={(_jalali, iso) => {
                      setRfTargetDate(iso);
                      setRfTargetDay(getTodayWorkDayIndex(new Date(`${iso}T12:00:00`)));
                    }}
                    placeholder="انتخاب تاریخ مقصد..."
                  />
                </div>
                <div>
                  <label className="block font-bold text-[#333333] mb-1">
                    شیفت کاری مقصد *
                  </label>
                  <select
                    value={rfTargetShift}
                    onChange={e => setRfTargetShift(e.target.value as any)}
                    className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-2.5 py-1.5 font-bold text-xs text-[#333333] focus:outline-none focus:border-[#007cc0] cursor-pointer"
                  >
                    <option value="شیفت صبح">شیفت صبح (۰۷:۰۰ - ۱۵:۰۰)</option>
                    <option value="شیفت عصر">شیفت عصر (۱۵:۰۰ - ۲۳:۰۰)</option>
                    <option value="شیفت شب">شیفت شب (۲۳:۰۰ - ۰۷:۰۰)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-[#333333] mb-1">
                  تیراژ انتقالی به برنامه شیفت بعد (عدد) *
                </label>
                <input
                  type="number"
                  min={1}
                  max={rollForwardModalContext.remainingQty}
                  required
                  value={rfQuantity}
                  onChange={e => setRfQuantity(Number(e.target.value) || 0)}
                  className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-3 py-1.5 font-mono font-bold text-xs text-[#007cc0] focus:outline-none focus:border-[#007cc0]"
                />
              </div>

              <div>
                <label className="block font-bold text-[#333333] mb-1">
                  علت انتقال به شیفت بعد *
                </label>
                <select
                  value={rfReason}
                  onChange={e => setRfReason(e.target.value)}
                  className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-3 py-1.5 text-xs font-bold text-[#333333] focus:outline-none focus:border-[#007cc0] cursor-pointer"
                >
                  <option value="پایان ساعت کار شیفت و تکمیل نشدن تیراژ">پایان ساعت کار شیفت و تکمیل نشدن تیراژ</option>
                  <option value="توقف موقت پرس / عیب سنبه یا قالب">توقف موقت پرس / عیب سنبه یا قالب</option>
                  <option value="کسری رول ورق یا نوار برشی پای خط">کسری رول ورق یا نوار برشی پای خط</option>
                  <option value="تغییر اولویت خط به سفارش اضطراری دیگر ساپکو">تغییر اولویت خط به سفارش اضطراری دیگر ساپکو</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-[#333333] mb-1">
                  یادداشت شیفت و توضیحات سرپرست
                </label>
                <input
                  type="text"
                  placeholder="مثلاً: هماهنگ با سرپرست شیفت عصر جهت تکمیل سقف پالت..."
                  value={rfNotes}
                  onChange={e => setRfNotes(e.target.value)}
                  className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded-sm px-3 py-1.5 text-xs text-[#333333] focus:outline-none focus:border-[#007cc0]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#e8e8e8]">
                <button
                  type="button"
                  onClick={() => setRollForwardModalContext(null)}
                  className="sap-btn-standard px-4 py-1.5"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  className="sap-btn-emphasized px-5 py-1.5 flex items-center gap-1.5"
                >
                  <FastForward className="w-3.5 h-3.5" />
                  <span>ثبت انتقال و تراز برنامه</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Visual Timeline Component for Tracking MO Status History & Lifecycle */}
      <ManufacturingOrderTimelineModal
        isOpen={isTimelineModalOpen}
        onClose={() => setIsTimelineModalOpen(false)}
        order={activeTimelineOrder}
        allOrders={scheduleItems}
        onSelectOrder={setActiveTimelineOrder}
        onOpenLogModal={(partItem, opStep) => {
          setIsTimelineModalOpen(false);
          handleOpenOpExecutionModal(partItem, opStep);
        }}
      />

      {/* Enterprise Audit Confirmation Modal (Mandatory reason >= 10 chars) */}
      <AuditConfirmationModal {...auditAction.modalProps} />

      {/* Interactive Visual Step-by-Step Guide Modal for MO Registration & OP10 Fix */}
      <MoRelationalGuideModal
        isOpen={isVisualMoGuideOpen}
        onClose={() => setIsVisualMoGuideOpen(false)}
        onOpenCreateMo={() => router.openCreateMoModal()}
      />

      {/* Unified BOM-Driven Material Load Modal (MvT 261) */}
      {loadMatModalContext && loadMatModalContext.partItem.moId && (
        <UnifiedMaterialLoadModal
          isOpen={Boolean(loadMatModalContext)}
          onClose={() => setLoadMatModalContext(null)}
          moId={loadMatModalContext.partItem.moId}
          moNumber={loadMatModalContext.partItem.orderCode}
          partId={loadMatModalContext.partItem.partId}
          partCode={loadMatModalContext.partItem.partCode}
          partName={loadMatModalContext.partItem.partName}
          plannedQty={loadMatModalContext.partItem.weeklyTargetQty}
          targetOperation={
            loadMatModalContext.opStep
              ? {
                  id: loadMatModalContext.opStep.opId,
                  stepNumber: loadMatModalContext.opStep.opNo,
                  stepCode: loadMatModalContext.opStep.opCode,
                  stepName: loadMatModalContext.opStep.opTitle,
                  availableStationQty: loadMatModalContext.opStep.wipBufferBeforeOp,
                }
              : undefined
          }
          operations={loadMatModalContext.partItem.ops.map(o => ({
            id: o.opId,
            stepNumber: o.opNo,
            stepCode: o.opCode,
            stepName: o.opTitle,
            availableStationQty: o.wipBufferBeforeOp,
          }))}
          operators={workbenchOperators}
          currentUser={getActiveFactoryUser()}
          onNavigateToInventory={() => router.navigate({ tab: 'inventory', inventorySubTab: 'MOVEMENT' })}
          onSuccess={async msg => {
            setToastNotice({
              type: 'success',
              title: `بارگذاری مواد و شارژ ایستگاه برای ${loadMatModalContext.partItem.orderCode} انجام شد`,
              detail: msg,
            });
            await fetchRealManufacturingOrders();
            onRefreshData?.();
            window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
            window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
          }}
        />
      )}

      {/* End Operation / Final Step Close & Warehouse Receipt Modal */}
      <CompleteOperationModal
        isOpen={Boolean(completeOpTarget)}
        onClose={() => setCompleteOpTarget(null)}
        target={completeOpTarget}
        onCompleted={async result => {
          setToastNotice({
            type: 'success',
            title: result.isFinalOp
              ? `پایان مرحله آخر و رسید به انبار (${completeOpTarget?.moNumber || ''})`
              : `پایان عملیات ${completeOpTarget?.stepCode || ''} ثبت شد`,
            detail: result.message,
          });
          await fetchRealManufacturingOrders();
          onRefreshData?.();
        }}
      />
    </div>
  );
};
