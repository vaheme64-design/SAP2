import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  GitBranch,
  RefreshCw,
  Lock,
  CheckCircle2,
  AlertTriangle,
  PlusCircle,
  Boxes,
  ArrowLeft,
  Trash2,
  Clock,
} from 'lucide-react';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { useErpRouter } from '../../context/RouterContext';
import { ManufacturingOrder, ManufacturingOperation } from '../../types/productionWip';
import { JalaliDatePicker } from '../common/JalaliDatePicker';

interface D3MaterialFlowDiagramProps {
  onRefreshData?: () => void;
  onOpenCreateMo?: () => void;
}

interface RealOpFlowNode {
  operation: ManufacturingOperation;
  previousOperation: ManufacturingOperation | null;
  opCode: string;
  opName: string;
  workCenterCode: string;
  workCenterName: string;
  previousOpGoodQty: number;
  waitingAndInProgressQty: number;
  goodOutputQty: number;
  scrapQty: number;
  readyForTransferQty: number;
  transferredQty: number;
  isFirstOperation: boolean;
  isFinalOperation: boolean;
  isPrecedenceLocked: boolean;
  lockReason: string | null;
}

interface RealBomRequirementRow {
  id: string;
  level: number;
  itemCode: string;
  itemName: string;
  itemType: string;
  unit: string;
  quantityPerParent: number;
  totalRequired: number;
  sourceLabel?: string;
}

export const D3MaterialFlowDiagram: React.FC<D3MaterialFlowDiagramProps> = ({
  onRefreshData,
  onOpenCreateMo,
}) => {
  const { traceDocument } = useErpRouter();
  const [orders, setOrders] = useState<ManufacturingOrder[]>([]);
  const [boms, setBoms] = useState<any[]>([]);
  const [selectedMoId, setSelectedMoId] = useState<string>('');
  const [selectedOpId, setSelectedOpId] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [logGoodQty, setLogGoodQty] = useState<number>(0);
  const [logScrapQty, setLogScrapQty] = useState<number>(0);
  const [logDurationMin, setLogDurationMin] = useState<number>(60);
  const [logProductionDate, setLogProductionDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [submittingLog, setSubmittingLog] = useState<boolean>(false);
  const [deletingMo, setDeletingMo] = useState<boolean>(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState<boolean>(false);
  const [actionFeedback, setActionFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadRealWipOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [moRes, bomRes] = await Promise.all([
        fetch('/api/wip/manufacturing-orders').then(r => r.json()),
        fetch('/api/production/boms').then(r => r.json()).catch(() => ({ success: false, data: [] })),
      ]);

      if (!moRes.success || !Array.isArray(moRes.data)) {
        throw new Error(moRes.error || 'خطا در دریافت لیست دستورات ساخت واقعی (MO)');
      }

      const activeOrders: ManufacturingOrder[] = moRes.data.filter(
        (m: ManufacturingOrder) => m.status !== 'CANCELLED'
      );
      setOrders(activeOrders);

      if (bomRes?.success && Array.isArray(bomRes.data)) {
        setBoms(bomRes.data);
      }

      if (activeOrders.length > 0) {
        setSelectedMoId(prev => {
          if (prev && activeOrders.some(o => o.id === prev)) return prev;
          const inProgress = activeOrders.find(o => o.status === 'IN_PROGRESS' || o.status === 'RELEASED');
          return (inProgress || activeOrders[0]).id;
        });
      } else {
        setSelectedMoId('');
      }
    } catch (err: any) {
      setError(err instanceof Error ? err.message : 'خطا در واکشی جریان ایستگاهی دستورات ساخت');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRealWipOrders();
    const handleSync = () => {
      void loadRealWipOrders();
    };
    window.addEventListener('kpims-wip-updated', handleSync);
    window.addEventListener('kpims-master-data-updated', handleSync);
    return () => {
      window.removeEventListener('kpims-wip-updated', handleSync);
      window.removeEventListener('kpims-master-data-updated', handleSync);
    };
  }, [loadRealWipOrders]);

  const selectedMo = useMemo(
    () => orders.find(o => o.id === selectedMoId) || orders[0] || null,
    [orders, selectedMoId]
  );

  const opsFlow = useMemo<RealOpFlowNode[]>(() => {
    if (!selectedMo || !Array.isArray(selectedMo.operations)) return [];
    const sorted = [...selectedMo.operations].sort(
      (a, b) => Number(a.stepNumber || 0) - Number(b.stepNumber || 0)
    );
    const targetQty = Number(selectedMo.targetQuantity || 0);

    return sorted.map((op, idx) => {
      const prevOp = idx > 0 ? sorted[idx - 1] : null;
      const isFirst = idx === 0;
      const isFinal = idx === sorted.length - 1;
      const waitingQty = Number(op.waitingInputQty || 0);
      const inProgressQty = Number(op.inProgressQty || 0);
      const goodQty = Number(op.goodOutputQty || 0);
      const scrapQty = Number(op.scrapQty || 0);
      const readyTransferQty = Number(op.readyForTransferQty || 0);
      const transferredQty = Number(op.transferredQty || 0);
      const prevGood = prevOp ? Number(prevOp.goodOutputQty || 0) : targetQty;

      const effectiveInputBuffer = Math.max(0, waitingQty + inProgressQty);

      const isLocked = !isFirst && prevGood <= 0 && waitingQty + inProgressQty <= 0 && goodQty <= 0;
      const lockReason = isLocked
        ? `مرحله قبلی (${prevOp?.stepCode || `OP${prevOp?.stepNumber}`}) هنوز خروجی سالم ثبت نکرده است.`
        : null;

      return {
        operation: op,
        previousOperation: prevOp,
        opCode: op.stepCode || `OP${op.stepNumber}`,
        opName: op.stepName || `مرحله ${op.stepNumber}`,
        workCenterCode: op.machineCode || op.machineId || '—',
        workCenterName: op.machineName || 'ایستگاه کاری',
        previousOpGoodQty: prevGood,
        waitingAndInProgressQty: effectiveInputBuffer,
        goodOutputQty: goodQty,
        scrapQty,
        readyForTransferQty: readyTransferQty,
        transferredQty,
        isFirstOperation: isFirst,
        isFinalOperation: isFinal,
        isPrecedenceLocked: isLocked,
        lockReason,
      };
    });
  }, [selectedMo]);

  useEffect(() => {
    if (opsFlow.length === 0) {
      setSelectedOpId('');
      return;
    }
    setSelectedOpId(prev => {
      if (prev && opsFlow.some(n => n.operation.id === prev)) return prev;
      const activeNode =
        opsFlow.find(n => !n.isPrecedenceLocked && n.goodOutputQty < (selectedMo?.targetQuantity || 0)) ||
        opsFlow[0];
      return activeNode.operation.id;
    });
  }, [opsFlow, selectedMo]);

  const selectedOp = useMemo(
    () => opsFlow.find(n => n.operation.id === selectedOpId) || opsFlow[0] || null,
    [opsFlow, selectedOpId]
  );

  useEffect(() => {
    if (!selectedOp || !selectedMo) {
      setLogGoodQty(0);
      return;
    }
    const targetPlan = Number(selectedOp.operation.plannedQty || selectedMo.targetQuantity || 0);
    const remPlan = Math.max(0, targetPlan - selectedOp.goodOutputQty);
    const avail = Math.max(0, selectedOp.waitingAndInProgressQty);
    setLogGoodQty(avail > 0 ? (remPlan > 0 ? Math.min(avail, remPlan) : avail) : 0);
  }, [selectedOp?.operation.id, selectedOp?.waitingAndInProgressQty, selectedOp?.goodOutputQty, selectedMo?.targetQuantity]);

  const bomRequirements = useMemo<RealBomRequirementRow[]>(() => {
    if (!selectedMo) return [];
    const rows: RealBomRequirementRow[] = [];
    const targetQty = Number(selectedMo.targetQuantity || 0);
    const partCodeUpper = String(selectedMo.partCode || '').trim().toUpperCase();

    // 1. Check actual issued physical coil/sheet on the MO first
    if (Array.isArray(selectedMo.coilIssueRecords) && selectedMo.coilIssueRecords.length > 0) {
      selectedMo.coilIssueRecords.forEach((rec, idx) => {
        rows.push({
          id: `COIL-${rec.id || idx}`,
          level: 1,
          itemCode: rec.coilCode || selectedMo.issuedMaterialCode || 'COIL',
          itemName: `${selectedMo.issuedMaterialName || 'کلاف / ورق تحویلی به دستور کار'} (کویل‌پک: ${rec.coilCode})`,
          itemType: 'RAW_MATERIAL',
          unit: 'KG',
          quantityPerParent:
            targetQty > 0 ? Math.round((Number(rec.weightConsumedKg || 0) / targetQty) * 1000) / 1000 : 1,
          totalRequired: Number(rec.weightConsumedKg || 0),
          sourceLabel: 'حواله واقعی سرکلاف',
        });
      });
    } else if (selectedMo.issuedMaterialCode || Number(selectedMo.totalIssuedMaterialKg || 0) > 0) {
      const issuedKg = Number(selectedMo.totalIssuedMaterialKg || 0);
      rows.push({
        id: `ISSUED-MAT-${selectedMo.id}`,
        level: 1,
        itemCode: selectedMo.issuedMaterialCode || 'RAW-SHEET',
        itemName: selectedMo.issuedMaterialName || 'ورق / کلاف تحویلی به خط تولید',
        itemType: 'RAW_MATERIAL',
        unit: 'KG',
        quantityPerParent: targetQty > 0 && issuedKg > 0 ? Math.round((issuedKg / targetQty) * 1000) / 1000 : 1,
        totalRequired: issuedKg,
        sourceLabel: 'حواله انبار به خط',
      });
    }

    // 2. Match engineering BOM from /api/production/boms (supports assemblyPartId/assemblyPartCode + components[])
    const matchedBom = boms.find(b => {
      const bPartId = b.assemblyPartId || b.finishedPartId || b.parentPartId || b.partId;
      const bPartCode = String(b.assemblyPartCode || b.finishedPartCode || b.parentPartCode || b.partCode || '')
        .trim()
        .toUpperCase();
      return bPartId === selectedMo.partId || (bPartCode && bPartCode === partCodeUpper);
    });

    const bomItems = Array.isArray(matchedBom?.components)
      ? matchedBom.components
      : Array.isArray(matchedBom?.items)
        ? matchedBom.items
        : [];

    if (matchedBom && bomItems.length > 0) {
      const pushComponent = (item: any, idx: number, depthLevel: number) => {
        const coeff = Number(
          item.quantityPerAssembly ?? item.consumptionCoefficient ?? item.quantity ?? 1
        );
        const unit = String(item.unit || 'PCS').toUpperCase();
        const stageText = item.stageJoinedStepNumber ? ` · ورود در OP${item.stageJoinedStepNumber}` : '';
        rows.push({
          id: `BOM-LINE-${item.id || `${depthLevel}-${idx}`}`,
          level: Number(item.level || depthLevel),
          itemCode: item.componentPartCode || item.partCode || `CMP-${idx + 1}`,
          itemName: item.componentPartName || item.partName || 'جزء درخت محصول (BOM)',
          itemType: item.componentType || item.componentCategory || (unit === 'KG' ? 'RAW_MATERIAL' : 'WIP_PART'),
          unit,
          quantityPerParent: coeff,
          totalRequired: Math.round(coeff * targetQty * 100) / 100,
          sourceLabel: `درخت محصول (BOM)${stageText}`,
        });
        if (Array.isArray(item.children) && item.children.length > 0) {
          item.children.forEach((child: any, cIdx: number) => pushComponent(child, cIdx, depthLevel + 1));
        }
      };
      bomItems.forEach((item: any, idx: number) => pushComponent(item, idx, 1));
    }

    return rows;
  }, [selectedMo, boms]);

  const handleRegisterLiveLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOp || !selectedMo) return;
    if (logGoodQty <= 0 && logScrapQty <= 0) {
      setActionFeedback({
        type: 'error',
        text: 'تعداد تولید سالم یا ضایعات باید بزرگتر از صفر باشد.',
      });
      return;
    }

    setSubmittingLog(true);
    setActionFeedback(null);
    try {
      const res = await fetch('/api/wip/operations/production', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: selectedOp.operation.id,
          goodQuantity: logGoodQty,
          scrapQuantity: logScrapQty,
          durationMinutes: Math.max(1, Number(logDurationMin) || 60),
          operatorName: (selectedOp.operation as any).operatorName || 'اپراتور ایستگاه',
          machineId: selectedOp.operation.machineId,
          shiftName: selectedOp.operation.shiftName || 'شیفت صبح',
          reportDate: logProductionDate ? `${logProductionDate}T12:00:00.000Z` : undefined,
          autoTransferToNext: true,
          qcApprovedBy: 'تأیید ایستگاهی WIP',
          notes: `ثبت مستقیم از گراف جریان ایستگاهی مواد (${selectedOp.opCode})`,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setActionFeedback({
          type: 'error',
          text: json.error || 'خطا در ثبت کارکرد مرحله در پایگاه داده',
        });
      } else {
        setActionFeedback({
          type: 'success',
          text:
            json.message ||
            `کارکرد مرحله ${selectedOp.opCode} (${formatNumber(logGoodQty)} سالم) ثبت و در تمام تب‌های کارگاه و WIP همگام شد.`,
        });
        await loadRealWipOrders();
        onRefreshData?.();
        window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
        window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      }
    } catch (err: any) {
      setActionFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'خطای ارتباط با سرور',
      });
    } finally {
      setSubmittingLog(false);
    }
  };

  const handleDeleteSelectedMo = async () => {
    if (!selectedMo) return;
    setDeletingMo(true);
    setActionFeedback(null);
    try {
      const res = await fetch(`/api/wip/manufacturing-orders/${encodeURIComponent(selectedMo.id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cascadeSubMos: true,
          reason: 'حذف مستقیم دستور ساخت از نمای جریان ایستگاهی مواد (WIP)',
          userId: 'USR-PROD-MGR',
          userName: 'مدیر تولید و برنامه‌ریزی',
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setActionFeedback({
          type: 'error',
          text: json.error || 'خطا در حذف دستور ساخت',
        });
      } else {
        setConfirmDeleteOpen(false);
        setActionFeedback({
          type: 'success',
          text: `دستور ساخت «${selectedMo.moNumber}» حذف و موجودی مصرفی به انبار بازگردانده شد.`,
        });
        await loadRealWipOrders();
        onRefreshData?.();
        window.dispatchEvent(new CustomEvent('kpims-wip-updated'));
        window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      }
    } catch (err: any) {
      setActionFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'خطای شبکه هنگام حذف دستور ساخت',
      });
    } finally {
      setDeletingMo(false);
    }
  };

  return (
    <div className="sap-card p-3.5 space-y-3.5" dir="rtl">
      {/* Compact Header & Real MO Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e8e8e8] pb-2.5">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded bg-[#e5f3fa] border border-[#b3ddf2] text-[#007cc0] flex items-center justify-center shrink-0">
            <GitBranch className="w-4 h-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-[#333333]">
              جریان ایستگاهی مواد و موجودی پای خط (WIP — متصل به دستورات ساخت واقعی کارگاه)
            </h3>
            <p className="text-[11px] text-[#666666]">
              این نمودار مستقیماً به دستورات ساخت (MO) در تب اجرای کارگاه، برنامه مراحل (OP) و برگه شیفت متصل است
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs flex-wrap">
          <label className="font-semibold text-[#666666] whitespace-nowrap">دستور ساخت فعال (MO):</label>
          {orders.length > 0 ? (
            <select
              value={selectedMo?.id || ''}
              onChange={e => {
                setSelectedMoId(e.target.value);
                setActionFeedback(null);
                setConfirmDeleteOpen(false);
              }}
              className="bg-[#ffffff] border border-[#bfbfbf] rounded px-2.5 py-1 text-xs font-semibold text-[#333333] focus:outline-none focus:border-[#007cc0] cursor-pointer max-w-[360px]"
            >
              {orders.map(mo => (
                <option key={mo.id} value={mo.id}>
                  {mo.moNumber} — {mo.partName} ({mo.partCode}) | هدف: {formatNumber(mo.targetQuantity)}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-xs text-[#666666] bg-[#f7f7f7] px-2.5 py-1 rounded border border-[#d9d9d9]">
              هیچ دستور ساختی ثبت نشده است
            </span>
          )}

          {selectedMo && (
            <>
              <button
                type="button"
                onClick={() => traceDocument(selectedMo.moNumber, 'WIP_TRACEABILITY')}
                className="sap-doc-link text-[11px] font-mono px-2 py-1 rounded border border-[#d9d9d9] bg-[#ffffff] hover:bg-[#e5f3fa] cursor-pointer whitespace-nowrap"
                title="رهگیری کامل سند دستور ساخت"
              >
                رهگیری {selectedMo.moNumber}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(prev => !prev)}
                className="px-2 py-1 rounded bg-[#fde8e8] hover:bg-[#fbd0d0] border border-[#f5b8b8] text-[#bb0000] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                title="حذف این دستور ساخت و بازگشت خودکار مواد به انبار"
              >
                <Trash2 className="w-3 h-3" />
                <span>حذف MO</span>
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => void loadRealWipOrders()}
            className="sap-btn-standard p-1.5 cursor-pointer"
            title="بروزرسانی"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#007cc0]' : ''}`} />
          </button>
        </div>
      </div>

      {/* Inline Delete Confirmation Banner */}
      {confirmDeleteOpen && selectedMo && (
        <div className="p-3 rounded bg-[#fde8e8] border border-[#f5b8b8] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="text-[#bb0000] font-semibold">
            آیا از حذف دستور ساخت «{selectedMo.moNumber}» ({selectedMo.partName}) و بازگشت خودکار مواد مصرفی به انبار اطمینان دارید؟
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmDeleteOpen(false)}
              disabled={deletingMo}
              className="sap-btn-standard px-2.5 py-1 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="button"
              onClick={handleDeleteSelectedMo}
              disabled={deletingMo}
              className="px-3 py-1 rounded bg-[#bb0000] hover:bg-[#990000] text-white font-bold text-xs cursor-pointer disabled:opacity-50"
            >
              {deletingMo ? 'در حال حذف...' : 'تأیید حذف کامل'}
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="p-2.5 rounded bg-[#ffecec] border border-[#f5b7b1] text-[#bb0000] text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {orders.length === 0 ? (
        <div className="p-6 text-center bg-[#f9fafb] border border-dashed border-[#d9d9d9] rounded space-y-2">
          <div className="text-xs font-semibold text-[#555555]">
            در حال حاضر هیچ دستور ساختی (MO) در کارگاه وجود ندارد.
          </div>
          <p className="text-[11px] text-[#777777]">
            با صدور دستور ساخت جدید در تب «مدیریت دستورات ساخت (MO)» یا دکمه «+ صدور MO جدید» در بالای همین صفحه، جریان ایستگاهی قطعه اینجا نمایش داده می‌شود.
          </p>
          {onOpenCreateMo && (
            <button
              type="button"
              onClick={onOpenCreateMo}
              className="sap-btn-emphasized px-3 py-1.5 text-xs cursor-pointer mt-1"
            >
              + صدور دستور ساخت جدید (MO)
            </button>
          )}
        </div>
      ) : (
        <>
          {/* Clean Horizontal Station Flow Pipeline */}
          <div className="overflow-x-auto pb-1">
            <div className="flex items-stretch gap-2 min-w-[680px]">
              {opsFlow.map((node, idx) => {
                const isSelected = selectedOp?.operation.id === node.operation.id;
                const isLocked = node.isPrecedenceLocked;
                const planned = Math.max(1, Number(selectedMo?.targetQuantity || 1));
                const pct = Math.min(100, Math.round((node.goodOutputQty / planned) * 100));

                return (
                  <React.Fragment key={node.operation.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedOpId(node.operation.id)}
                      className={`flex-1 min-w-[180px] text-right rounded border p-2.5 transition-all flex flex-col justify-between gap-2 cursor-pointer ${
                        isSelected
                          ? 'bg-[#e5f3fa] text-[#333333] border-[#007cc0] ring-1 ring-[#007cc0]'
                          : isLocked
                          ? 'bg-[#ffecec] border-[#f5b7b1] hover:border-[#bb0000] text-[#333333]'
                          : 'bg-[#ffffff] border-[#d9d9d9] hover:border-[#007cc0] text-[#333333]'
                      }`}
                    >
                      <div className="space-y-1 w-full">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`font-mono text-xs font-semibold px-1.5 py-0.5 rounded ${
                              isSelected
                                ? 'bg-[#007cc0] text-[#ffffff]'
                                : 'bg-[#e5f3fa] text-[#007cc0] border border-[#b3ddf2]'
                            }`}
                          >
                            {node.opCode}
                          </span>
                          <span className="text-[10px] font-mono text-[#666666] truncate max-w-[110px]" title={node.workCenterName}>
                            {node.workCenterCode}
                          </span>
                        </div>
                        <div
                          className="text-xs font-semibold leading-snug line-clamp-1 text-[#333333]"
                          title={node.opName}
                        >
                          {node.opName}
                        </div>
                      </div>

                      <div className="space-y-1 w-full pt-1.5 border-t border-[#e8e8e8] text-[11px] tabular-nums">
                        <div className="flex items-center justify-between">
                          <span className="text-[#666666]">در صف / پای ایستگاه:</span>
                          <strong className="font-mono text-[#333333]">
                            {formatNumber(node.waitingAndInProgressQty)} عدد
                          </strong>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-[#666666]">تولید سالم:</span>
                          <strong className="font-mono text-[#107e3e]">
                            {formatNumber(node.goodOutputQty)} عدد
                          </strong>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-[#666666]">ضایعات:</span>
                          <span
                            className={`font-mono ${
                              node.scrapQty > 0 ? 'text-[#bb0000] font-semibold' : 'text-[#888888]'
                            }`}
                          >
                            {formatNumber(node.scrapQty)} عدد
                          </span>
                        </div>

                        <div className="pt-1">
                          <div className="w-full h-1.5 rounded-full overflow-hidden bg-[#e8e8e8]">
                            <div
                              className={`h-full rounded-full ${
                                isLocked ? 'bg-[#bb0000]' : 'bg-[#007cc0]'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    </button>

                    {idx < opsFlow.length - 1 && (
                      <div className="flex flex-col items-center justify-center px-1 shrink-0 text-center">
                        <span className="text-[10px] font-mono text-[#666666] whitespace-nowrap mb-0.5 tabular-nums">
                          {formatNumber(opsFlow[idx + 1].waitingAndInProgressQty)} عدد
                        </span>
                        <ArrowLeft
                          className={`w-4 h-4 ${
                            opsFlow[idx + 1].isPrecedenceLocked ? 'text-[#bb0000]' : 'text-[#107e3e]'
                          }`}
                        />
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          </div>

          {/* Selected Operation Inspection & Real BOM / Material Requirements */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-1">
            {selectedOp && (
              <div className="lg:col-span-6 p-3 rounded border border-[#d9d9d9] bg-[#f7f7f7] space-y-2.5 text-xs">
                <div className="flex items-center justify-between border-b border-[#d9d9d9] pb-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-semibold text-[#007cc0]">{selectedOp.opCode}</span>
                    <span className="text-[#bfbfbf]">·</span>
                    <span className="font-semibold text-[#333333]">{selectedOp.opName}</span>
                    <span className="text-[11px] text-[#666666]">({selectedOp.workCenterName})</span>
                  </div>
                  {selectedOp.isPrecedenceLocked ? (
                    <span className="text-[#bb0000] font-semibold text-[11px] flex items-center gap-1">
                      <Lock className="w-3 h-3" />
                      <span>قفل تقدم</span>
                    </span>
                  ) : (
                    <span className="text-[#107e3e] font-semibold text-[11px] flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>آماده ثبت تولید</span>
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2 font-mono tabular-nums">
                  <div className="p-2 bg-[#ffffff] rounded border border-[#d9d9d9]">
                    <span className="text-[10px] text-[#666666] font-sans block">
                      {selectedOp.isFirstOperation ? 'هدف دستور ساخت:' : 'خروجی سالم مرحله قبل:'}
                    </span>
                    <strong className="text-[#333333] text-sm">
                      {formatNumber(selectedOp.previousOpGoodQty)} عدد
                    </strong>
                  </div>
                  <div className="p-2 bg-[#ffffff] rounded border border-[#d9d9d9]">
                    <span className="text-[10px] text-[#666666] font-sans block">تولید سالم این مرحله:</span>
                    <strong className="text-[#107e3e] text-sm">
                      {formatNumber(selectedOp.goodOutputQty)} عدد
                    </strong>
                  </div>
                  <div className="p-2 bg-[#ffffff] rounded border border-[#d9d9d9]">
                    <span className="text-[10px] text-[#666666] font-sans block">موجودی پای این ایستگاه:</span>
                    <strong
                      className={`text-sm ${
                        selectedOp.isPrecedenceLocked ? 'text-[#bb0000]' : 'text-[#007cc0]'
                      }`}
                    >
                      {formatNumber(selectedOp.waitingAndInProgressQty)} عدد
                    </strong>
                  </div>
                </div>

                {selectedOp.isPrecedenceLocked && selectedOp.lockReason && (
                  <div className="p-2 rounded bg-[#ffecec] border border-[#f5b7b1] text-[#bb0000] text-[11px] flex items-center gap-2">
                    <Lock className="w-3.5 h-3.5 shrink-0 text-[#bb0000]" />
                    <span>{selectedOp.lockReason}</span>
                  </div>
                )}

                {/* Quick Live Production Log Form wired to /api/wip/operations/production */}
                <form onSubmit={handleRegisterLiveLog} className="pt-2 border-t border-[#d9d9d9] space-y-2">
                  <div className="font-semibold text-[#333333] flex items-center justify-between gap-1.5 flex-wrap">
                    <span className="inline-flex items-center gap-1.5">
                      <PlusCircle className="w-3.5 h-3.5 text-[#007cc0]" />
                      <span>ثبت کارکرد مرحله {selectedOp.opCode} (همگام با کارگاه و OEE):</span>
                    </span>
                    <span className="text-[11px] text-[#556b82] font-mono tabular-nums">
                      برنامه: <strong className="text-[#333333]">{formatNumber(Number(selectedOp.operation.plannedQty || selectedMo.targetQuantity || 0))}</strong> عدد
                      {' · '}آماده در ایستگاه: <strong className={selectedOp.waitingAndInProgressQty > 0 ? 'text-[#007cc0]' : 'text-[#bb0000]'}>{formatNumber(selectedOp.waitingAndInProgressQty)}</strong> عدد
                    </span>
                  </div>
                  {selectedOp.waitingAndInProgressQty <= 0 && !selectedOp.isPrecedenceLocked && (
                    <div className="p-2 rounded bg-[#fff4e5] border border-[#f5cba7] text-[#9a4d06] text-[11px]">
                      موجودی قابل پردازش پای این ایستگاه در پایگاه داده ۰ عدد است. ابتدا در کارگاه یا دستور ساخت مواد اولیه (حواله ۲۶۱) را روی این مرحله بارگذاری کنید.
                    </div>
                  )}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 items-center">
                    <JalaliDatePicker
                      label="تاریخ انجام واقعی تولید (امکان ثبت تاریخ گذشته)"
                      value={logProductionDate}
                      onChange={(_jalali, iso) => {
                        if (iso) setLogProductionDate(iso);
                      }}
                      required
                    />
                    <span className="text-[10px] text-[#666666]">
                      عملکرد ثبت‌شده در این تاریخ واقعی در OEE و کاردکس منظور می‌شود.
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2 items-end">
                    <div>
                      <label className="block text-[10px] text-[#666666] mb-1">تعداد سالم</label>
                      <input
                        type="number"
                        min={0}
                        value={logGoodQty}
                        onChange={e => setLogGoodQty(Math.max(0, Number(e.target.value) || 0))}
                        className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded px-2 py-1 font-mono font-semibold text-[#333333] focus:outline-none focus:border-[#007cc0]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#666666] mb-1">تعداد ضایعات</label>
                      <input
                        type="number"
                        min={0}
                        value={logScrapQty}
                        onChange={e => setLogScrapQty(Math.max(0, Number(e.target.value) || 0))}
                        className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded px-2 py-1 font-mono font-semibold text-[#bb0000] focus:outline-none focus:border-[#007cc0]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-[#666666] mb-1 flex items-center gap-1">
                        <Clock className="w-2.5 h-2.5" />
                        <span>زمان (دقیقه)</span>
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={logDurationMin}
                        onChange={e => setLogDurationMin(Math.max(1, Number(e.target.value) || 60))}
                        className="w-full bg-[#ffffff] border border-[#bfbfbf] rounded px-2 py-1 font-mono font-semibold text-[#333333] focus:outline-none focus:border-[#007cc0]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submittingLog || selectedOp.isPrecedenceLocked}
                      className="sap-btn-emphasized py-1 px-2.5 text-xs disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      {submittingLog ? 'در حال ثبت...' : 'ثبت کارکرد'}
                    </button>
                  </div>
                  {actionFeedback && (
                    <div
                      className={`p-2 rounded text-[11px] font-semibold ${
                        actionFeedback.type === 'error'
                          ? 'bg-[#ffecec] text-[#bb0000] border border-[#f5b7b1]'
                          : 'bg-[#ebf5ec] text-[#107e3e] border border-[#b7dfbf]'
                      }`}
                    >
                      {actionFeedback.text}
                    </div>
                  )}
                </form>
              </div>
            )}

            {/* Left 6 cols: Real BOM & Issued Coil Details */}
            <div className="lg:col-span-6 p-3 rounded border border-[#d9d9d9] bg-[#f7f7f7] space-y-2.5 text-xs">
              <div className="flex items-center justify-between border-b border-[#d9d9d9] pb-2">
                <div className="flex items-center gap-1.5 font-semibold text-[#333333]">
                  <Boxes className="w-4 h-4 text-[#007cc0]" />
                  <span>مواد اولیه، سرکلاف و اجزای درخت محصول (BOM) این دستور ساخت</span>
                </div>
                {selectedMo && (
                  <span className="font-mono text-[11px] text-[#666666] tabular-nums">
                    تیراژ هدف: <strong className="text-[#333333]">{formatNumber(selectedMo.targetQuantity)}</strong> عدد
                  </span>
                )}
              </div>

              {bomRequirements.length === 0 ? (
                <div className="text-[#666666] py-4 text-center bg-white rounded border border-[#e5e5e5] px-3">
                  برای قطعه «{selectedMo?.partName} ({selectedMo?.partCode})» هنوز درخت محصول (BOM) یا حواله سرکلاف ثبت نشده است.
                </div>
              ) : (
                <div className="overflow-x-auto bg-[#ffffff] rounded border border-[#d9d9d9]">
                  <table className="sap-table-compact w-full text-right border-collapse">
                    <thead>
                      <tr>
                        <th className="py-1.5 px-2.5">منبع / سطح</th>
                        <th className="py-1.5 px-2.5">قطعه / ماده اولیه / کلاف</th>
                        <th className="py-1.5 px-2.5">نوع</th>
                        <th className="py-1.5 px-2.5">ضریب</th>
                        <th className="py-1.5 px-2.5">مقدار کل</th>
                      </tr>
                    </thead>
                    <tbody className="tabular-nums">
                      {bomRequirements.map(item => (
                        <tr key={item.id} className="hover:bg-[#e5f3fa]">
                          <td className="py-1.5 px-2.5 font-mono text-[11px] text-[#666666] whitespace-nowrap">
                            {item.sourceLabel || `سطح ${toPersianDigits(item.level)}`}
                          </td>
                          <td className="py-1.5 px-2.5">
                            <div className="font-semibold text-[#333333]">{item.itemName}</div>
                            <button
                              type="button"
                              onClick={() =>
                                traceDocument(
                                  item.itemCode,
                                  item.itemType === 'RAW_MATERIAL' ? 'INVENTORY_LEDGER' : 'WIP_TRACEABILITY'
                                )
                              }
                              className="sap-doc-link font-mono text-[10px] cursor-pointer"
                            >
                              {item.itemCode}
                            </button>
                          </td>
                          <td className="py-1.5 px-2.5 text-[#666666] whitespace-nowrap">
                            {item.itemType === 'RAW_MATERIAL' ? 'ورق / ماده اولیه' : 'نیمه‌ساخته / جزء'}
                          </td>
                          <td className="py-1.5 px-2.5 font-mono font-semibold text-[#333333]">
                            {item.quantityPerParent}
                          </td>
                          <td className="py-1.5 px-2.5 font-mono font-semibold text-[#333333] whitespace-nowrap">
                            {formatNumber(item.totalRequired)} {item.unit === 'KG' ? 'kg' : 'عدد'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
