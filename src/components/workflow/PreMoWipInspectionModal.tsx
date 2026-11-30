import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  X,
  Boxes,
  Layers,
  GitBranch,
  CheckCircle2,
  AlertTriangle,
  Zap,
  ShieldCheck,
  Package,
  ChevronDown,
  ChevronUp,
  Flame,
  Info,
  Check,
  RefreshCw,
  ShieldAlert,
  Lock,
} from 'lucide-react';
import { HighwayPartScenario } from './FactoryHighwayWorkbench';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { useErpRouter } from '../../context/RouterContext';
import { usePersistedExpandMap } from '../../hooks/usePersistedCollapse';
import type { BomComponentType, JoiningProcessType } from '../../types/bomAndParallelFlow';

export interface PreMoWipInspectionModalProps {
  isOpen: boolean;
  onClose: () => void;
  order: HighwayPartScenario;
  onConfirmIssueOrder?: (updatedOrder: HighwayPartScenario) => void;
  onIssueSubMo?: (subMoData: {
    parentMoId: string;
    parentOrderCode: string;
    componentPartId: string;
    componentPartCode: string;
    componentPartName: string;
    requiredQty: number;
    subRoutingId?: string;
  }) => void;
}

export interface InterStageWipStep {
  stepCode: string;
  stepName: string;
  processType: string;
  machineName: string;
  hallName: string;
  waitingInputQty: number;
  inProgressQty: number;
  goodBufferQty: number;
  scrapQty: number;
  normScrapPercent: number;
}

export interface SubComponentInspectionRow {
  id: string;
  partId: string;
  partCode: string;
  partName: string;
  componentType: 'SUB_ASSEMBLY' | 'RAW_SHEET' | 'FASTENER' | 'OTHER';
  rawBomComponentType?: BomComponentType;
  joiningProcess?: JoiningProcessType;
  stageJoinedStepNumber?: number;
  quantityPerAssembly: number;
  unit: string;
  scrapAllowancePercent: number;
  totalRequiredQty: number;
  warehouseStockQty: number;
  reservedStockQty: number;
  blockedOrQuarantinedQty: number;
  interStageWipQty: number;
  totalAvailableQty: number;
  shortageQty: number;
  coveragePercent: number;
  status: 'COVERED' | 'SHORTAGE' | 'CRITICAL';
  subMoRequired: boolean;
  hasActiveRouting: boolean;
  subRoutingId?: string;
  proposedSubMoQty: number;
  subMoIssued?: boolean;
  issuedSubMoCode?: string;
  stages: InterStageWipStep[];
}

interface BackendPreflightStage {
  stepNumber: number;
  operationName: string;
  workstation: string;
  availableWipQty: number;
  inProcessQty: number;
  status: 'SUFFICIENT' | 'PARTIAL' | 'SHORTAGE';
}

interface BackendPreflightComponent {
  componentId: string;
  componentPartId: string;
  componentCode: string;
  componentName: string;
  componentType: BomComponentType;
  joiningProcess?: JoiningProcessType;
  stageJoinedStepNumber?: number;
  requiredPerUnit: number;
  unit: string;
  scrapAllowancePercent: number;
  baseRequiredQty: number;
  totalRequiredQty: number;
  availableWarehouseQty: number;
  reservedWarehouseQty: number;
  blockedOrQuarantinedQty: number;
  availableWipQty: number;
  totalAvailableQty: number;
  shortageQty: number;
  coveragePercent: number;
  subMoRequired: boolean;
  proposedSubMoQty: number;
  hasActiveRouting: boolean;
  activeRoutingId?: string;
  stages: BackendPreflightStage[];
}

interface BackendPreflightPayload {
  partId: string;
  partCode: string;
  partName: string;
  carModel: string;
  targetQuantity: number;
  hasBom: boolean;
  bomStatus: 'ACTIVE_BOM' | 'MISSING_BOM';
  bomId: string | null;
  bomVersion: string | null;
  hasActiveRouting: boolean;
  routingId: string | null;
  routingVersion: string | null;
  components: BackendPreflightComponent[];
  summary: {
    totalComponentsCount: number;
    subAssemblyComponentsCount: number;
    componentsWithShortageCount: number;
    subMoRequiredCount: number;
    allMaterialsReady: boolean;
    totalBlockedOrQuarantinedQty: number;
    totalReservedQty: number;
  };
  warnings: string[];
  evaluatedAt: string;
}

export const PreMoWipInspectionModal: React.FC<PreMoWipInspectionModalProps> = ({
  isOpen,
  onClose,
  order,
  onConfirmIssueOrder,
  onIssueSubMo,
}) => {
  const { traceDocument } = useErpRouter();
  const [issuedSubMos, setIssuedSubMos] = useState<Record<string, { code: string; qty: number }>>({});
  const [editableSubMoQtyByCompId, setEditableSubMoQtyByCompId] = useState<Record<string, string>>({});
  const [subMoValidationErrors, setSubMoValidationErrors] = useState<Record<string, string>>({});
  const [preflightData, setPreflightData] = useState<BackendPreflightPayload | null>(null);
  const [isLoadingPreflight, setIsLoadingPreflight] = useState<boolean>(false);
  const [preflightError, setPreflightError] = useState<string | null>(null);

  const {
    toggle: toggleExpand,
    isExpanded: isStageExpanded,
    expandAll: expandAllStages,
    collapseAll: collapseAllStages,
  } = usePersistedExpandMap('pre_mo_wip_stages', {});

  const fetchPreflightEvaluation = useCallback(async () => {
    if (!isOpen || !order) return;
    const partId = String(order.partId || '').trim();
    const partCode = String(order.partCode || '').trim();
    const targetQuantity = Number(order.orderQty);

    if (!partId && !partCode) {
      setPreflightError('شناسه یا کد قطعه برای بررسی پیش‌نیاز دستور ساخت مشخص نشده است.');
      setPreflightData(null);
      return;
    }

    if (!Number.isFinite(targetQuantity) || targetQuantity <= 0) {
      setPreflightError('تیراژ هدف دستور ساخت باید عددی معتبر و بزرگتر از صفر باشد.');
      setPreflightData(null);
      return;
    }

    setIsLoadingPreflight(true);
    setPreflightError(null);

    try {
      const params = new URLSearchParams();
      if (partId) params.set('partId', partId);
      if (partCode) params.set('partCode', partCode);
      params.set('targetQuantity', String(targetQuantity));

      const response = await fetch(`/api/wip/mo-preflight?${params.toString()}`);
      const json = await response.json();

      if (!response.ok || !json?.success || !json?.data) {
        setPreflightError(json?.error || 'خطا در دریافت اطلاعات BOM و موجودی واقعی از سرور');
        setPreflightData(null);
        return;
      }

      const payload: BackendPreflightPayload = json.data;
      setPreflightData(payload);

      // Initialize editable Sub-MO quantities from actual shortage / proposedSubMoQty
      const initialQuantities: Record<string, string> = {};
      for (const comp of payload.components || []) {
        const defaultSubQty = comp.proposedSubMoQty > 0 ? comp.proposedSubMoQty : comp.shortageQty > 0 ? comp.shortageQty : comp.totalRequiredQty;
        initialQuantities[comp.componentId] = String(defaultSubQty);
      }
      setEditableSubMoQtyByCompId(initialQuantities);
      setSubMoValidationErrors({});
    } catch (err: any) {
      setPreflightError(err?.message || 'خطای شبکه در ارتباط با سرویس بررسی پیش‌نیاز دستور ساخت');
      setPreflightData(null);
    } finally {
      setIsLoadingPreflight(false);
    }
  }, [isOpen, order]);

  useEffect(() => {
    if (isOpen) {
      setIssuedSubMos({});
      fetchPreflightEvaluation();
    }
  }, [isOpen, order.partId, order.partCode, order.orderQty, fetchPreflightEvaluation]);

  // Build inspection rows strictly from backend preflight response (ZERO fake math, ZERO ECU fallback)
  const subComponents = useMemo<SubComponentInspectionRow[]>(() => {
    if (!preflightData || !preflightData.hasBom || !Array.isArray(preflightData.components)) {
      return [];
    }

    return preflightData.components.map(c => {
      const issued = issuedSubMos[c.componentId];
      const rawEditedStr = editableSubMoQtyByCompId[c.componentId];
      const parsedEditedQty =
        rawEditedStr !== undefined && rawEditedStr.trim() !== '' ? Number(rawEditedStr) : c.proposedSubMoQty;
      const effectiveSubMoQty =
        Number.isFinite(parsedEditedQty) && parsedEditedQty >= 0 ? parsedEditedQty : c.proposedSubMoQty;

      const baseAvailable = c.totalAvailableQty;
      const totalAvailWithIssuedSubMo = baseAvailable + (issued ? issued.qty : 0);
      const shortageAfterIssued = Math.max(
        0,
        Number((c.totalRequiredQty - totalAvailWithIssuedSubMo).toFixed(3))
      );
      const coveragePercent =
        c.totalRequiredQty > 0
          ? Math.min(100, Math.round((totalAvailWithIssuedSubMo / c.totalRequiredQty) * 100))
          : 100;

      const mappedType: SubComponentInspectionRow['componentType'] =
        c.componentType === 'FASTENER_HARDWARE'
          ? 'FASTENER'
          : c.componentType === 'RAW_SHEET' && !c.subMoRequired
            ? 'RAW_SHEET'
            : c.subMoRequired || c.componentType === 'WIP_SUB_PART'
              ? 'SUB_ASSEMBLY'
              : 'OTHER';

      const stages: InterStageWipStep[] = (c.stages || []).map(st => ({
        stepCode: `OP${st.stepNumber}`,
        stepName: st.operationName,
        processType: 'STAMPING',
        machineName: st.workstation,
        hallName: st.workstation,
        waitingInputQty: 0,
        inProgressQty: st.inProcessQty,
        goodBufferQty: st.availableWipQty,
        scrapQty: 0,
        normScrapPercent: c.scrapAllowancePercent || 0,
      }));

      return {
        id: c.componentId,
        partId: c.componentPartId,
        partCode: c.componentCode,
        partName: c.componentName,
        componentType: mappedType,
        rawBomComponentType: c.componentType,
        joiningProcess: c.joiningProcess,
        stageJoinedStepNumber: c.stageJoinedStepNumber,
        quantityPerAssembly: c.requiredPerUnit,
        unit: c.unit === 'PCS' ? 'عدد' : c.unit === 'KG' ? 'کیلوگرم' : c.unit,
        scrapAllowancePercent: c.scrapAllowancePercent,
        totalRequiredQty: c.totalRequiredQty,
        warehouseStockQty: c.availableWarehouseQty,
        reservedStockQty: c.reservedWarehouseQty,
        blockedOrQuarantinedQty: c.blockedOrQuarantinedQty,
        interStageWipQty: c.availableWipQty,
        totalAvailableQty: totalAvailWithIssuedSubMo,
        shortageQty: shortageAfterIssued,
        coveragePercent,
        status:
          shortageAfterIssued === 0
            ? 'COVERED'
            : shortageAfterIssued > c.totalRequiredQty * 0.5
              ? 'CRITICAL'
              : 'SHORTAGE',
        subMoRequired: c.subMoRequired,
        hasActiveRouting: c.hasActiveRouting,
        subRoutingId: c.activeRoutingId,
        proposedSubMoQty: effectiveSubMoQty,
        subMoIssued: Boolean(issued),
        issuedSubMoCode: issued?.code,
        stages,
      };
    });
  }, [preflightData, issuedSubMos, editableSubMoQtyByCompId]);

  const overallShortages = useMemo(() => {
    return subComponents.filter(c => c.shortageQty > 0 && !c.subMoIssued);
  }, [subComponents]);

  const hasValidBom = Boolean(preflightData?.hasBom && subComponents.length > 0);
  const canProceed = hasValidBom && overallShortages.length === 0;

  const handleSubMoQtyChange = (componentId: string, rawValue: string) => {
    setEditableSubMoQtyByCompId(prev => ({
      ...prev,
      [componentId]: rawValue,
    }));

    const num = Number(rawValue);
    if (rawValue.trim() === '' || !Number.isFinite(num) || num <= 0) {
      setSubMoValidationErrors(prev => ({
        ...prev,
        [componentId]: 'تیراژ Sub-MO باید عددی بزرگتر از صفر باشد.',
      }));
    } else {
      setSubMoValidationErrors(prev => {
        const next = { ...prev };
        delete next[componentId];
        return next;
      });
    }
  };

  const handleIssueSingleSubMo = (row: SubComponentInspectionRow) => {
    if (!row.subMoRequired) return;

    const rawInput = editableSubMoQtyByCompId[row.id];
    const requestedQty =
      rawInput !== undefined && rawInput.trim() !== ''
        ? Number(rawInput)
        : row.shortageQty > 0
          ? row.shortageQty
          : row.totalRequiredQty;

    if (!Number.isFinite(requestedQty) || requestedQty <= 0) {
      setSubMoValidationErrors(prev => ({
        ...prev,
        [row.id]: 'لطفاً تیراژ معتبر (بزرگتر از صفر) برای دستور ساخت فرعی وارد کنید.',
      }));
      return;
    }

    const cleanCode = row.partCode.replace(/[^A-Za-z0-9]/g, '').slice(-6) || 'SUB';
    const subMoCode = `SUB-MO-1404-${cleanCode}-${Math.floor(100 + Math.random() * 900)}`;

    setIssuedSubMos(prev => ({
      ...prev,
      [row.id]: { code: subMoCode, qty: requestedQty },
    }));

    if (onIssueSubMo) {
      onIssueSubMo({
        parentMoId: order.id,
        parentOrderCode: order.orderCode,
        componentPartId: row.partId,
        componentPartCode: row.partCode,
        componentPartName: row.partName,
        requiredQty: requestedQty,
        subRoutingId: row.subRoutingId,
      });
    }
  };

  const handleIssueAllMissingSubMos = () => {
    overallShortages.forEach(row => {
      if (row.subMoRequired) {
        handleIssueSingleSubMo(row);
      }
    });
  };

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wip-preflight-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[#333333]/40 overflow-y-auto"
    >
      <div className="bg-[#ffffff] rounded shadow-xl border border-[#d9d9d9] w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden text-right">
        {/* HEADER */}
        <div className="p-4 border-b border-[#d9d9d9] bg-[#ffffff] text-[#333333] flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2] flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5" />
                کنترل ارزیابی پیش‌نیازها و موجودی بین‌مراحل (Material Availability Check — PostgreSQL)
              </span>
              <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-[#f5f5f5] text-[#333333] border border-[#d9d9d9]">
                دستور کار: {order.orderCode}
              </span>
              {preflightData?.bomId && (
                <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-[#ebf5ec] text-[#107e3e] border border-[#b7dfbf]">
                  BOM: {preflightData.bomId} ({preflightData.bomVersion})
                </span>
              )}
            </div>

            <h2 id="wip-preflight-title" className="text-sm sm:text-base font-semibold text-[#333333] flex items-center gap-2">
              <Boxes className="w-4 h-4 text-[#007cc0] shrink-0" />
              <span>ارزیابی درختی BOM و موجودی قطعات نیمه‌ساخته (WIP) پیش از صدور دستور کار</span>
            </h2>

            <p className="text-xs text-[#666666]">
              بررسی مستقیم BOM ثبت‌شده در پایگاه داده، موجودی آزاد انبار (به تفکیک رزرو و قرنطینه کیفی)، موجودی واقعی WIP کارگاه و صدور دستور ساخت فرعی (Sub-MO)
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={fetchPreflightEvaluation}
              disabled={isLoadingPreflight}
              className="text-[#007cc0] hover:text-[#0058c4] p-1.5 rounded hover:bg-[#e5f3fa] border border-[#b3ddf2] transition-colors cursor-pointer"
              title="بروزرسانی استعلام از پایگاه داده"
            >
              <RefreshCw className={`w-4 h-4 ${isLoadingPreflight ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="text-[#666666] hover:text-[#333333] p-1.5 rounded hover:bg-[#f5f5f5] border border-[#d9d9d9] transition-colors cursor-pointer"
              aria-label="بستن فرم"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* EXECUTIVE KPI BAR */}
        <div className="bg-[#f5f5f5] border-b border-[#d9d9d9] p-3 grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
          <div className="bg-[#ffffff] p-2.5 rounded border border-[#d9d9d9] flex items-center gap-2.5">
            <div className="w-9 h-9 rounded bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2] flex items-center justify-center shrink-0">
              <Package className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[11px] text-[#666666] font-medium">تیراژ درخواستی دستور کار:</div>
              <div className="text-sm font-bold text-[#333333] font-mono tabular-nums">
                {formatNumber(order.orderQty)} <span className="text-xs text-[#666666] font-normal">عدد</span>
              </div>
            </div>
          </div>

          <div className="bg-[#ffffff] p-2.5 rounded border border-[#d9d9d9] flex items-center gap-2.5">
            <div
              className={`w-9 h-9 rounded flex items-center justify-center shrink-0 ${
                !hasValidBom
                  ? 'bg-[#ffecec] text-[#bb0000] border border-[#f5b7b1]'
                  : canProceed
                    ? 'bg-[#ebf5ec] text-[#107e3e] border border-[#b7dfbf]'
                    : 'bg-[#fff4e5] text-[#e9730c] border border-[#f5cba7]'
              }`}
            >
              <Layers className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[11px] text-[#666666] font-medium">اقلام BOM ثبت‌شده قطعه:</div>
              <div className="text-xs font-semibold text-[#333333]">
                {hasValidBom
                  ? `${toPersianDigits(subComponents.length)} جزء (${toPersianDigits(subComponents.filter(c => c.subMoRequired).length)} نیمه‌ساخته)`
                  : 'فاقد BOM ثبت‌شده'}
              </div>
              <div className="text-[11px] text-[#666666]">
                {hasValidBom
                  ? `${toPersianDigits(subComponents.filter(c => c.shortageQty === 0).length)} جزء پوشش کامل ۱۰۰٪`
                  : 'نیازمند تعریف در ماژول BOM'}
              </div>
            </div>
          </div>

          <div className="bg-[#ffffff] p-2.5 rounded border border-[#d9d9d9] flex items-center gap-2.5">
            <div className="w-9 h-9 rounded bg-[#fff4e5] text-[#e9730c] border border-[#f5cba7] flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[11px] text-[#666666] font-medium">موجودی رزرو / قرنطینه کیفی:</div>
              <div className="text-xs font-semibold text-[#333333] font-mono tabular-nums">
                رزرو: {formatNumber(preflightData?.summary?.totalReservedQty ?? 0)}
              </div>
              <div className="text-[11px] text-[#bb0000] font-mono tabular-nums">
                قرنطینه/مسدود: {formatNumber(preflightData?.summary?.totalBlockedOrQuarantinedQty ?? 0)}
              </div>
            </div>
          </div>

          <div
            className={`p-2.5 rounded border flex items-center gap-2.5 ${
              !hasValidBom
                ? 'bg-[#ffecec] border-[#f5b7b1] text-[#bb0000]'
                : canProceed
                  ? 'bg-[#ebf5ec] border-[#b7dfbf] text-[#107e3e]'
                  : 'bg-[#fff4e5] border-[#f5cba7] text-[#e9730c]'
            }`}
          >
            <div
              className={`w-9 h-9 rounded flex items-center justify-center shrink-0 ${
                !hasValidBom
                  ? 'bg-[#bb0000] text-[#ffffff]'
                  : canProceed
                    ? 'bg-[#107e3e] text-[#ffffff]'
                    : 'bg-[#e9730c] text-[#ffffff]'
              }`}
            >
              {!hasValidBom ? (
                <ShieldAlert className="w-4 h-4" />
              ) : canProceed ? (
                <CheckCircle2 className="w-4 h-4" />
              ) : (
                <AlertTriangle className="w-4 h-4" />
              )}
            </div>
            <div>
              <div className="text-[11px] font-semibold">وضعیت تایید پیش‌نیازها:</div>
              <div className="text-xs font-bold">
                {!hasValidBom
                  ? 'BOM قطعه تعریف نشده است'
                  : canProceed
                    ? 'آماده صدور و ابلاغ به خط'
                    : `${toPersianDigits(overallShortages.length)} مورد کسری موجودی`}
              </div>
              <div className="text-[10px]">
                {!hasValidBom
                  ? 'هیچ داده جایگزینی نمایش داده نمی‌شود'
                  : canProceed
                    ? 'موجودی آزاد و WIP کافی است'
                    : 'امکان ویرایش تیراژ و صدور Sub-MO'}
              </div>
            </div>
          </div>
        </div>

        {/* TREE-VIEW & MATERIAL AVAILABILITY CHECK */}
        <div className="p-4 overflow-y-auto flex-1 space-y-3.5 bg-[#f0f0f0]">
          {/* WARNINGS / ALERTS BANNER */}
          {preflightData?.warnings && preflightData.warnings.length > 0 && (
            <div className="p-3 rounded bg-[#fff4e5] border border-[#f5cba7] text-xs text-[#9c4600] space-y-1">
              {preflightData.warnings.map((w, idx) => (
                <div key={idx} className="flex items-center gap-2 font-medium">
                  <AlertTriangle className="w-4 h-4 text-[#e9730c] shrink-0" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {preflightError && (
            <div className="p-3.5 rounded bg-[#ffecec] border border-[#f5b7b1] text-xs text-[#bb0000] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-semibold">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>{preflightError}</span>
              </div>
              <button
                type="button"
                onClick={fetchPreflightEvaluation}
                className="px-2.5 py-1 rounded bg-[#bb0000] text-[#ffffff] text-[11px] font-semibold cursor-pointer"
              >
                تلاش مجدد
              </button>
            </div>
          )}

          <div className="p-3 rounded bg-[#e5f3fa] border border-[#b3ddf2] text-xs text-[#333333] flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Info className="w-4 h-4 text-[#007cc0] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">
                  نمای درختی ساختار محصول واقعی (Authoritative BOM Tree) و موازنه موجودی:
                </div>
                <p className="text-[11px] leading-relaxed text-[#666666]">
                  تمامی اقلام و مقادیر زیر مستقیماً از جداول PostgreSQL (<code>boms</code>، <code>bom_items</code>،{' '}
                  <code>stock_balances</code> و <code>production_operations</code>) خوانده می‌شوند. موجودی‌های{' '}
                  <strong>قرنطینه و مسدود کیفی</strong> از موجودی قابل مصرف کسر شده‌اند و برای هر زیرقطعه می‌توانید تیراژ{' '}
                  <strong>Sub-MO</strong> را قبل از صدور ویرایش کنید.
                </p>
              </div>
            </div>

            {hasValidBom && overallShortages.some(r => r.subMoRequired) && (
              <button
                type="button"
                onClick={handleIssueAllMissingSubMos}
                className="px-3 py-1.5 rounded bg-[#e9730c] hover:bg-[#c85f05] text-[#ffffff] font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>صدور خودکار کلیه Sub-MO های دارای کسری</span>
              </button>
            )}
          </div>

          {/* HIERARCHICAL TREE CONTAINER */}
          <div className="bg-[#ffffff] rounded border border-[#d9d9d9] p-4 space-y-3.5">
            {/* 1. ROOT NODE: PARENT ASSEMBLY */}
            <div className="p-3.5 rounded bg-[#e5f3fa] border border-[#007cc0] text-[#333333] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded bg-[#007cc0] text-[#ffffff] flex items-center justify-center font-bold shrink-0">
                  <Boxes className="w-4 h-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 rounded bg-[#007cc0] text-[#ffffff] font-semibold text-[10px]">
                      محصول نهایی (Parent Assembly)
                    </span>
                    <button
                      type="button"
                      onClick={() => traceDocument(order.partCode, 'INVENTORY_LEDGER')}
                      className="sap-doc-link font-mono text-xs cursor-pointer"
                    >
                      {order.partCode}
                    </button>
                    {preflightData?.routingId && (
                      <span className="px-2 py-0.5 rounded bg-[#ffffff] text-[#007cc0] border border-[#b3ddf2] font-mono text-[10px]">
                        مسیر تولید: {preflightData.routingId} ({preflightData.routingVersion})
                      </span>
                    )}
                  </div>
                  <h3 className="text-sm font-semibold text-[#333333] mt-1">
                    {preflightData?.partName || order.partName}
                  </h3>
                </div>
              </div>

              <div className="flex items-center gap-2.5 text-left font-mono">
                <div className="bg-[#ffffff] px-3 py-1.5 rounded border border-[#b3ddf2] text-center">
                  <div className="text-[10px] text-[#666666] font-sans">تیراژ هدف دستور کار</div>
                  <div className="text-sm font-bold text-[#107e3e] tabular-nums">
                    {formatNumber(order.orderQty)} عدد
                  </div>
                </div>
                <div className="bg-[#ffffff] px-3 py-1.5 rounded border border-[#b3ddf2] text-center">
                  <div className="text-[10px] text-[#666666] font-sans">شماره دستور تولید (MO)</div>
                  <div className="text-xs font-semibold text-[#007cc0]">
                    {order.orderCode}
                  </div>
                </div>
              </div>
            </div>

            {/* 2. LOADING / MISSING BOM / TREE BRANCHES */}
            {isLoadingPreflight ? (
              <div className="p-8 text-center text-xs text-[#666666] space-y-2">
                <RefreshCw className="w-6 h-6 text-[#007cc0] animate-spin mx-auto" />
                <div className="font-semibold">در حال استعلام BOM، موجودی انبار و WIP واقعی از پایگاه داده...</div>
              </div>
            ) : !hasValidBom ? (
              <div
                data-testid="preflight-missing-bom-alert"
                className="p-6 rounded border-2 border-dashed border-[#f5b7b1] bg-[#ffecec]/50 text-center space-y-2"
              >
                <ShieldAlert className="w-8 h-8 text-[#bb0000] mx-auto" />
                <div className="text-sm font-bold text-[#bb0000]">
                  برای قطعه «{order.partName}» (کد: {order.partCode}) هیچ ساختار درخت محصول (BOM) در پایگاه داده ثبت نشده است.
                </div>
                <p className="text-xs text-[#666666] max-w-xl mx-auto leading-relaxed">
                  بر اساس قوانین یکپارچگی داده، سیستم از نمایش BOM نمونه یا قطعات غیرمرتبط خودداری می‌کند. لطفاً ابتدا در بخش
                  «اطلاعات پایه مهندسی / BOM چندسطحی» اجزای واقعی این قطعه را ثبت نمایید.
                </p>
              </div>
            ) : (
              <div className="mr-3 sm:mr-5 pr-3 sm:pr-5 border-r-2 border-[#007cc0]/40 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-[#666666] flex items-center gap-1.5">
                    <GitBranch className="w-4 h-4 text-[#007cc0]" />
                    <span>اجزای متشکله واقعی ثبت‌شده در BOM قطعه ({toPersianDigits(subComponents.length)} جزء):</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => expandAllStages(subComponents.filter(c => c.stages && c.stages.length > 0).map(c => c.id))}
                      className="sap-btn-standard px-2 py-0.5 text-[10px] cursor-pointer"
                    >
                      باز کردن همه ایستگاه‌ها
                    </button>
                    <button
                      type="button"
                      onClick={collapseAllStages}
                      className="sap-btn-standard px-2 py-0.5 text-[10px] cursor-pointer"
                    >
                      بستن همه
                    </button>
                  </div>
                </div>

                {subComponents.map(component => {
                  const isSubMoIssued = component.subMoIssued || Boolean(issuedSubMos[component.id]);
                  const currentSubMoCode = component.issuedSubMoCode || issuedSubMos[component.id]?.code;
                  const isExpanded = isStageExpanded(component.id);
                  const inputVal =
                    editableSubMoQtyByCompId[component.id] !== undefined
                      ? editableSubMoQtyByCompId[component.id]
                      : String(component.proposedSubMoQty || component.shortageQty || component.totalRequiredQty);
                  const validationErr = subMoValidationErrors[component.id];

                  // Live preview of shortage if user issues the currently entered Sub-MO quantity
                  const enteredSubMoNum = Number(inputVal);
                  const validEnteredSubMo = Number.isFinite(enteredSubMoNum) && enteredSubMoNum > 0 ? enteredSubMoNum : 0;
                  const projectedCoverageQty = isSubMoIssued
                    ? component.totalAvailableQty
                    : component.totalAvailableQty + (component.subMoRequired ? validEnteredSubMo : 0);
                  const projectedShortageAfterSubMo = Math.max(
                    0,
                    Number((component.totalRequiredQty - projectedCoverageQty).toFixed(3))
                  );

                  return (
                    <div
                      key={component.id}
                      data-testid={`preflight-component-${component.partCode}`}
                      className={`rounded border p-3.5 transition-colors ${
                        component.shortageQty === 0
                          ? 'bg-[#ebf5ec]/50 border-[#b7dfbf]'
                          : isSubMoIssued
                            ? 'bg-[#e5f3fa]/50 border-[#b3ddf2]'
                            : 'bg-[#fff4e5]/60 border-[#f5cba7]'
                      }`}
                    >
                      {/* Node Header Row */}
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="flex items-start gap-2.5">
                          <div
                            className={`w-8 h-8 rounded flex items-center justify-center font-semibold text-xs shrink-0 border ${
                              component.componentType === 'SUB_ASSEMBLY'
                                ? 'bg-[#e5f3fa] text-[#007cc0] border-[#b3ddf2]'
                                : component.componentType === 'FASTENER'
                                  ? 'bg-[#f5f5f5] text-[#333333] border-[#d9d9d9]'
                                  : 'bg-[#f7f7f7] text-[#333333] border-[#d9d9d9]'
                            }`}
                          >
                            {component.componentType === 'SUB_ASSEMBLY' ? '⚙️' : component.componentType === 'FASTENER' ? '🔩' : '🛢️'}
                          </div>

                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-[#333333] text-xs">
                                {component.partName}
                              </span>
                              <button
                                type="button"
                                onClick={() => traceDocument(component.partCode, 'INVENTORY_LEDGER')}
                                className="sap-doc-link font-mono text-[11px] cursor-pointer"
                              >
                                {component.partCode}
                              </button>
                              <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-[#f5f5f5] text-[#333333] border border-[#d9d9d9] font-mono">
                                ضریب BOM: {toPersianDigits(component.quantityPerAssembly)} {component.unit}
                              </span>
                              {component.subRoutingId && (
                                <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2]">
                                  مسیر: {component.subRoutingId}
                                </span>
                              )}
                              {component.subMoRequired && !component.hasActiveRouting && (
                                <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-[#ffecec] text-[#bb0000] border border-[#f5b7b1]">
                                  فاقد Routing فعال
                                </span>
                              )}
                            </div>

                            <div className="text-[11px] text-[#666666] mt-1">
                              {component.subMoRequired
                                ? 'زیرمجموعه تولیدی نیازمند کنترل موجودی WIP و قابلیت صدور دستور ساخت فرعی (Sub-MO)'
                                : component.componentType === 'FASTENER'
                                  ? 'قطعه استاندارد / اتصالات (تأمین از انبار)'
                                  : 'مواد اولیه / ورق مصرفی'}
                            </div>
                          </div>
                        </div>

                        {/* EDITABLE SUB-MO QUANTITY & ISSUANCE ACTION */}
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2 shrink-0">
                          {component.subMoRequired ? (
                            isSubMoIssued ? (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#ebf5ec] text-[#107e3e] font-semibold text-xs border border-[#b7dfbf]">
                                <CheckCircle2 className="w-4 h-4 text-[#107e3e]" />
                                <span>
                                  دستور ساخت فرعی ({formatNumber(issuedSubMos[component.id]?.qty || 0)} {component.unit}) صادر شد:
                                </span>
                                {currentSubMoCode && (
                                  <button
                                    type="button"
                                    onClick={() => traceDocument(currentSubMoCode, 'WIP_TRACEABILITY')}
                                    className="sap-doc-link font-mono cursor-pointer"
                                  >
                                    {currentSubMoCode}
                                  </button>
                                )}
                              </span>
                            ) : (
                              <div className="flex flex-col items-end gap-1">
                                <div className="flex items-center gap-1.5">
                                  <label
                                    htmlFor={`submo-qty-${component.id}`}
                                    className="text-[11px] font-semibold text-[#333333] whitespace-nowrap"
                                  >
                                    تیراژ Sub-MO:
                                  </label>
                                  <input
                                    id={`submo-qty-${component.id}`}
                                    data-testid={`submo-qty-input-${component.partCode}`}
                                    type="number"
                                    min={1}
                                    step={1}
                                    value={inputVal}
                                    onChange={e => handleSubMoQtyChange(component.id, e.target.value)}
                                    className={`w-24 px-2 py-1 rounded border text-xs font-mono text-left dir-ltr bg-[#ffffff] ${
                                      validationErr ? 'border-[#bb0000] text-[#bb0000]' : 'border-[#007cc0] text-[#333333]'
                                    }`}
                                  />
                                  <button
                                    type="button"
                                    disabled={Boolean(validationErr)}
                                    onClick={() => handleIssueSingleSubMo(component)}
                                    className="sap-btn-emphasized px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                  >
                                    <Zap className="w-3.5 h-3.5" />
                                    <span>
                                      صدور Sub-MO ({formatNumber(validEnteredSubMo)} {component.unit})
                                    </span>
                                  </button>
                                </div>
                                {validationErr ? (
                                  <span className="text-[10px] text-[#bb0000] font-semibold">{validationErr}</span>
                                ) : (
                                  <span className="text-[10px] text-[#666666] font-mono">
                                    پوشش پس از Sub-MO: {formatNumber(projectedCoverageQty)} از {formatNumber(component.totalRequiredQty)}{' '}
                                    {component.unit}
                                    {projectedShortageAfterSubMo > 0
                                      ? ` (کسری باقیمانده: ${formatNumber(projectedShortageAfterSubMo)})`
                                      : ' (پوشش کامل ۱۰۰٪)'}
                                  </span>
                                )}
                              </div>
                            )
                          ) : component.shortageQty === 0 ? (
                            <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-[#ebf5ec] text-[#107e3e] font-semibold text-xs border border-[#b7dfbf]">
                              <Check className="w-3.5 h-3.5" />
                              <span>موجودی انبار کافی (۱۰۰٪)</span>
                            </span>
                          ) : (
                            <span className="text-[11px] font-semibold text-[#bb0000] bg-[#ffecec] px-2.5 py-1 rounded border border-[#f5b7b1]">
                              نیازمند تأمین / آزادسازی انبار
                            </span>
                          )}
                        </div>
                      </div>

                      {/* QUANTITATIVE BALANCE GRID (INCLUDING SEPARATED RESERVED & QUARANTINED) */}
                      <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 pt-3 mt-3 border-t border-[#e8e8e8] text-xs font-mono">
                        <div className="bg-[#ffffff] p-2 rounded border border-[#d9d9d9] text-center">
                          <span className="text-[10px] text-[#666666] font-sans block">نیاز کل BOM</span>
                          <span className="text-sm font-bold text-[#333333] tabular-nums">
                            {formatNumber(component.totalRequiredQty)} {component.unit}
                          </span>
                        </div>

                        <div className="bg-[#ffffff] p-2 rounded border border-[#d9d9d9] text-center">
                          <span className="text-[10px] text-[#107e3e] font-sans block">آزاد انبار (قابل مصرف)</span>
                          <span className="text-sm font-bold text-[#107e3e] tabular-nums">
                            {formatNumber(component.warehouseStockQty)} {component.unit}
                          </span>
                        </div>

                        <div className="bg-[#ffffff] p-2 rounded border border-[#d9d9d9] text-center">
                          <span className="text-[10px] text-[#007cc0] font-sans block">WIP پای خط (تاییدشده)</span>
                          <span className="text-sm font-bold text-[#007cc0] tabular-nums">
                            {formatNumber(component.interStageWipQty)} {component.unit}
                          </span>
                        </div>

                        <div className="bg-[#ffffff] p-2 rounded border border-[#d9d9d9] text-center">
                          <span className="text-[10px] text-[#e9730c] font-sans block">رزرو شده</span>
                          <span className="text-sm font-bold text-[#e9730c] tabular-nums">
                            {formatNumber(component.reservedStockQty)} {component.unit}
                          </span>
                        </div>

                        <div className="bg-[#ffffff] p-2 rounded border border-[#d9d9d9] text-center">
                          <span className="text-[10px] text-[#bb0000] font-sans block">قرنطینه / مسدود کیفی</span>
                          <span className="text-sm font-bold text-[#bb0000] tabular-nums">
                            {formatNumber(component.blockedOrQuarantinedQty)} {component.unit}
                          </span>
                        </div>

                        <div
                          className={`p-2 rounded border text-center ${
                            component.shortageQty === 0
                              ? 'bg-[#ebf5ec] border-[#b7dfbf] text-[#107e3e]'
                              : 'bg-[#ffecec] border-[#f5b7b1] text-[#bb0000]'
                          }`}
                        >
                          <span className="text-[10px] font-sans block">وضعیت کسری خالص</span>
                          <span className="text-sm font-bold tabular-nums">
                            {component.shortageQty === 0
                              ? 'تکمیل ۱۰۰٪'
                              : `کسری: -${formatNumber(component.shortageQty)} ${component.unit}`}
                          </span>
                        </div>
                      </div>

                      {/* COLLAPSIBLE STAGES BREAKDOWN */}
                      {component.stages && component.stages.length > 0 && (
                        <div className="mt-2.5 pt-2">
                          <button
                            type="button"
                            onClick={() => toggleExpand(component.id)}
                            className="text-[11px] font-semibold text-[#007cc0] hover:text-[#0058c4] flex items-center gap-1 cursor-pointer select-none"
                          >
                            {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                            <span>
                              {isExpanded
                                ? `بستن جزئیات ایستگاه‌های مسیر تولید (${toPersianDigits(component.stages.length)} ایستگاه)`
                                : `مشاهده تفکیک موجودی بین‌مراحل (WIP) در خطوط (${toPersianDigits(component.stages.length)} ایستگاه)`}
                            </span>
                          </button>

                          {isExpanded && (
                            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 mt-2 pt-2 border-t border-[#e8e8e8]">
                              {component.stages.map(stage => (
                                <div
                                  key={stage.stepCode}
                                  className="p-2 rounded bg-[#ffffff] border border-[#d9d9d9] text-[10px] space-y-1"
                                >
                                  <div className="flex items-center justify-between">
                                    <span className="px-1.5 py-0.5 rounded bg-[#007cc0] text-[#ffffff] font-mono font-semibold text-[9px]">
                                      {stage.stepCode}
                                    </span>
                                    <span className="text-[#107e3e] font-mono font-semibold text-[10px] tabular-nums">
                                      بافر: {formatNumber(stage.goodBufferQty)}
                                    </span>
                                  </div>
                                  <div className="font-semibold text-[#333333] truncate" title={stage.stepName}>
                                    {stage.stepName}
                                  </div>
                                  <div className="text-[#666666] truncate" title={stage.machineName}>
                                    {stage.machineName}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* 3. RAW MATERIAL COIL NODE (ONLY IF ORDER HAS EXPLICIT COIL/HEAT METADATA) */}
            {(order.coilNumber || order.heatNumber) && (
              <div className="rounded border border-[#b3ddf2] bg-[#e5f3fa]/40 p-3.5 space-y-2 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="w-8 h-8 rounded bg-[#ffffff] border border-[#b3ddf2] text-[#007cc0] flex items-center justify-center font-bold">
                      🛢️
                    </span>
                    <div>
                      <div className="font-semibold text-[#333333]">
                        اطلاعات ردیابی کلاف و ذوب مرتبط با دستور کار
                      </div>
                      <div className="text-[11px] text-[#666666] font-mono mt-0.5 flex items-center gap-1.5 flex-wrap">
                        {order.coilNumber && (
                          <>
                            <span>کلاف:</span>
                            <button
                              type="button"
                              onClick={() => traceDocument(String(order.coilNumber), 'COILS')}
                              className="sap-doc-link font-mono cursor-pointer"
                            >
                              {order.coilNumber}
                            </button>
                          </>
                        )}
                        {order.heatNumber && (
                          <>
                            <span>· شماره ذوب:</span>
                            <button
                              type="button"
                              onClick={() => traceDocument(String(order.heatNumber), 'COILS')}
                              className="sap-doc-link font-mono cursor-pointer"
                            >
                              {order.heatNumber}
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* FOOTER ACTIONS */}
        <div className="p-3.5 sm:px-5 border-t border-[#d9d9d9] bg-[#f7f7f7] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                !hasValidBom ? 'bg-[#bb0000]' : canProceed ? 'bg-[#107e3e]' : 'bg-[#e9730c]'
              }`}
            />
            <span className="font-semibold text-[#333333]">
              {!hasValidBom
                ? 'به دلیل عدم وجود BOM ثبت‌شده برای این قطعه در پایگاه داده، امکان تایید پیش‌نیاز وجود ندارد.'
                : canProceed
                  ? 'کلیه پیش‌نیازها و موجودی قطعات پیش‌ساخته تایید شدند. آماده صدور نهایی دستور کار.'
                  : 'برای ردیف‌های دارای کسری، تیراژ Sub-MO را بررسی و صادر کنید.'}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="sap-btn-standard px-3.5 py-1.5 text-xs cursor-pointer"
            >
              انصراف / بستن
            </button>

            {onConfirmIssueOrder && (
              <button
                type="button"
                disabled={!hasValidBom}
                onClick={() => {
                  if (!hasValidBom) return;
                  onConfirmIssueOrder(order);
                  onClose();
                }}
                className={`px-4 py-1.5 rounded text-xs font-semibold text-[#ffffff] transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                  canProceed
                    ? 'bg-[#007cc0] hover:bg-[#0058c4]'
                    : 'bg-[#e9730c] hover:bg-[#c85e04]'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  {canProceed
                    ? 'تایید نهایی و صدور دستور تولید اصلی (Confirm MO)'
                    : 'تایید و صدور دستور تولید همراه با Sub-MOهای صادره'}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
