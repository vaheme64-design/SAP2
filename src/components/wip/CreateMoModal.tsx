import React, { useState, useEffect, useCallback } from 'react';
import { AlertTriangle, CheckCircle2, FilePlus, Plus, Scissors, ShieldAlert, ShieldCheck, Wrench } from 'lucide-react';
import { Machine, Part, Routing } from '../../types/inventory';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { QuickEntryModals, QuickCreateEntityType } from '../common/QuickEntryModals';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { SearchableSelect } from '../common/SearchableSelect';
import { FioriDialog, FioriMessageStrip } from '../fiori/ui';
import { useErpRouter } from '../../context/RouterContext';
import {
  CUTTING_PREFILL_STORAGE_KEY,
  type CuttingProgramPrefillPayload,
} from '../production/CoilCuttingProgramView';
import { resolvePartDisplayName, usePartDisplayMode } from '../../utils/partNameDisplay';

interface MaterialSourceOption {
  id: string;
  partId: string;
  partCode: string;
  partName: string;
  partCategory: string;
  unitCode: string;
  unitSymbol: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  locationCode: string;
  coilId?: string | null;
  lotNumber?: string | null;
  quantityAvailable: number;
  weightKgAvailable: number;
}

interface CreateMoModalProps {
  isOpen: boolean;
  onClose: () => void;
  parts: Part[];
  routings: Routing[];
  initialPartId?: string | null;
  onSubmit: (payload: any) => Promise<{ success: boolean; error?: string; data?: any }>;
}

export const CreateMoModal: React.FC<CreateMoModalProps> = ({
  isOpen,
  onClose,
  parts: initialParts,
  routings,
  initialPartId,
  onSubmit,
}) => {
  const router = useErpRouter();
  const { mode: partDisplayMode } = usePartDisplayMode();
  const [localParts, setLocalParts] = useState<Part[]>(initialParts);
  const [activeQuickModal, setActiveQuickModal] = useState<QuickCreateEntityType | null>(null);
  const [openCuttingAfterCreate, setOpenCuttingAfterCreate] = useState(false);

  useEffect(() => {
    setLocalParts(initialParts);
  }, [initialParts]);

  const [selectedPartId, setSelectedPartId] = useState('');
  const [targetQuantity, setTargetQuantity] = useState('500');
  const [initialInputQuantity, setInitialInputQuantity] = useState('0');
  const [sourceStockBalanceId, setSourceStockBalanceId] = useState('');
  const [sourceWeightKg, setSourceWeightKg] = useState('');
  const [materialSources, setMaterialSources] = useState<MaterialSourceOption[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [dueDate, setDueDate] = useState(
    new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString().slice(0, 10)
  );
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [stepMachineOverrides, setStepMachineOverrides] = useState<Record<number, string>>({});
  const [allMachines, setAllMachines] = useState<Machine[]>([]);
  const [compatLoading, setCompatLoading] = useState(false);
  const [compatSyncing, setCompatSyncing] = useState(false);
  const [compatReport, setCompatReport] = useState<{
    valid: boolean;
    hasBlockingErrors: boolean;
    hasWarnings: boolean;
    summary: { totalSteps: number; okSteps: number; warningSteps: number; errorSteps: number; autoFixableSteps: number };
    steps: Array<{
      stepNumber: number;
      stepCode: string;
      stepName: string;
      inferredProcessType: string;
      plannedMachineId: string | null;
      plannedMachineCode: string | null;
      plannedMachineName: string | null;
      machineStatus: string | null;
      requiredTonnage: number;
      severity: 'OK' | 'WARNING' | 'ERROR';
      autoFixable: boolean;
      reasons: string[];
      suggestedMachines: Array<{ id: string; code: string; name: string; tonnageCapacity: number }>;
    }>;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setSourcesLoading(true);
    setSourceStockBalanceId('');
    setSourceWeightKg('');
    setInitialInputQuantity('0');
    setStepMachineOverrides({});
    setCompatReport(null);
    setErrorMsg(null);
    setOpenCuttingAfterCreate(false);
    if (initialPartId) {
      const matched = localParts.find(p => p.id === initialPartId || p.code === initialPartId);
      setSelectedPartId(matched ? matched.id : '');
    }
    Promise.all([
      fetch('/api/wip/material-sources')
        .then(r => r.json())
        .catch(() => null),
      fetch('/api/machines')
        .then(r => r.json())
        .catch(() => null),
      fetch('/api/parts')
        .then(r => r.json())
        .catch(() => null),
    ])
      .then(([srcJson, mchJson, prtJson]) => {
        if (!cancelled) {
          setMaterialSources(srcJson?.success && Array.isArray(srcJson.data) ? srcJson.data : []);
          setAllMachines(mchJson?.success && Array.isArray(mchJson.data) ? mchJson.data : []);
          if (prtJson?.success && Array.isArray(prtJson.data) && prtJson.data.length > 0) {
            setLocalParts(prtJson.data);
            setSelectedPartId(prev => {
              if (!prev) return prev;
              const match = prtJson.data.find((p: Part) => p.id === prev || p.code === prev);
              return match ? match.id : prev;
            });
          }
        }
      })
      .finally(() => {
        if (!cancelled) setSourcesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, initialPartId]);

  const selectedPart = localParts.find(p => p.id === selectedPartId || p.code === selectedPartId);
  const selectedSource = materialSources.find(s => s.id === sourceStockBalanceId);
  const matchingRouting = selectedPart
    ? routings.find(r => r.partId === selectedPart.id || r.partCode === selectedPart.code)
    : undefined;

  const runCompatibilityCheck = useCallback(
    async (partObj: Part | undefined, routingId: string | undefined, overrides: Record<number, string>) => {
      if (!partObj) {
        setCompatReport(null);
        return;
      }
      setCompatLoading(true);
      try {
        const res = await fetch('/api/planning/validate-mo-compatibility', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            partId: partObj.id,
            partCode: partObj.code,
            routingId,
            stepOverrides: Object.entries(overrides).map(([stepNum, machineId]) => ({
              stepNumber: Number(stepNum),
              machineId: machineId || null,
            })),
          }),
        });
        const json = await res.json();
        if (res.ok && json?.success && json.data) {
          setCompatReport(json.data);
        }
      } catch {
        // non-fatal network failure
      } finally {
        setCompatLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!isOpen) return;
    if (!selectedPart) {
      setCompatReport(null);
      return;
    }
    void runCompatibilityCheck(selectedPart, matchingRouting?.id, stepMachineOverrides);
  }, [isOpen, selectedPart, matchingRouting?.id, stepMachineOverrides, runCompatibilityCheck]);

  const handleSyncCapabilitiesForPart = async () => {
    setCompatSyncing(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/machines/capability-diagnostics/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ syncAll: true }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'خطا در همگام‌سازی قابلیت ماشین‌آلات');
      }
      await runCompatibilityCheck(selectedPart, matchingRouting?.id, stepMachineOverrides);
    } catch (err: any) {
      setErrorMsg(err?.message || 'خطا در همگام‌سازی قابلیت‌ها');
    } finally {
      setCompatSyncing(false);
    }
  };

  if (!isOpen) return null;

  const handleSourceChange = (nextId: string) => {
    setSourceStockBalanceId(nextId);
    if (!nextId) {
      setInitialInputQuantity('0');
      return;
    }
    const src = materialSources.find(s => s.id === nextId);
    const targetNum = Math.max(0, Number(targetQuantity) || 0);
    if (src) {
      if (src.unitCode === 'KG') {
        setInitialInputQuantity(String(targetNum > 0 ? targetNum : 1));
      } else {
        const capped = Math.min(
          targetNum || Math.floor(src.quantityAvailable),
          Math.floor(src.quantityAvailable)
        );
        setInitialInputQuantity(String(Math.max(1, capped)));
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPartId) {
      setErrorMsg('لطفاً قطعه مورد نظر را انتخاب کنید.');
      return;
    }

    const targetQty = Number(targetQuantity);
    const inputQty = Number(initialInputQuantity);

    if (isNaN(targetQty) || targetQty <= 0) {
      setErrorMsg('تعداد هدف باید یک عدد مثبت باشد.');
      return;
    }
    if (isNaN(inputQty) || inputQty < 0) {
      setErrorMsg('مقدار ماده اولیه ورودی اولیه نمی‌تواند منفی باشد.');
      return;
    }
    if (inputQty > 0 && !sourceStockBalanceId) {
      setErrorMsg('برای بارگذاری ورودی اولیه بیشتر از صفر، انتخاب منبع موجودی از انبار الزامی است.');
      return;
    }
    if (
      selectedSource &&
      selectedSource.unitCode !== 'KG' &&
      inputQty > selectedSource.quantityAvailable + 1e-6
    ) {
      setErrorMsg(
        `موجودی آزاد در منبع انتخابی (${formatNumber(selectedSource.quantityAvailable)} ${
          selectedSource.unitSymbol
        }) کمتر از مقدار درخواستی است.`
      );
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const overrideEntries = Object.entries(stepMachineOverrides)
        .filter(([, mId]) => Boolean(mId))
        .map(([stepNumber, machineId]) => ({ stepNumber: Number(stepNumber), machineId }));

      const res = await onSubmit({
        partId: selectedPart?.id || selectedPartId,
        partCode: selectedPart?.code,
        partName: selectedPart?.name,
        targetQuantity: targetQty,
        initialInputQuantity: inputQty,
        sourceStockBalanceId: inputQty > 0 ? sourceStockBalanceId : undefined,
        sourceWeightKg:
          inputQty > 0 && sourceWeightKg.trim() !== '' && Number(sourceWeightKg) > 0
            ? Number(sourceWeightKg)
            : undefined,
        routingId: matchingRouting?.id,
        stepMachineOverrides: overrideEntries.length > 0 ? overrideEntries : undefined,
        startDate,
        dueDate,
        notes: notes.trim(),
      });

      if (res.success) {
        if (openCuttingAfterCreate) {
          const createdMo = res.data || null;
          const routingCutSteps = (matchingRouting?.operations || []).filter(
            op =>
              Boolean(op.isCuttingOperation) ||
              String(op.processType || '').toUpperCase() === 'SHEARING' ||
              String(op.processType || '').toUpperCase() === 'BLANKING',
          );
          const firstCut = routingCutSteps[0] || null;
          const prefillPayload: CuttingProgramPrefillPayload = {
            partId: selectedPart?.id || selectedPartId,
            partCode: selectedPart?.code,
            partName: selectedPart?.name,
            targetQty,
            manufacturingOrderId: createdMo?.id || null,
            manufacturingOrderNumber: createdMo?.moNumber || null,
            manufacturingOrderStatus: createdMo?.status || 'PLANNED',
            coilId: inputQty > 0 ? selectedSource?.coilId || null : null,
            rawMaterialPartId: inputQty > 0 ? selectedSource?.partId || null : null,
            rawMaterialCode: inputQty > 0 ? selectedSource?.partCode || undefined : undefined,
            materialAlreadyIssuedOnMo: Boolean(inputQty > 0 && selectedSource),
            routingStepNumber: firstCut?.stepNumber ?? null,
            routingStepCode: firstCut?.stepCode ?? null,
            routingStepName: firstCut?.stepName ?? null,
            cuttingRole: firstCut?.cuttingRole || 'PRIMARY_MATERIAL_CUT',
            consumesRawMaterial:
              firstCut?.cuttingRole === 'SECONDARY_SUB_CUT'
                ? false
                : firstCut?.consumesRawMaterial !== false,
            cutDimensionMm: firstCut?.cuttingDimensionMm ?? null,
            sideCutMm: firstCut?.cuttingSideCutMm ?? null,
            piecesPerStrip: firstCut?.cuttingPiecesPerStrip ?? null,
            sourceLabel: createdMo?.moNumber
              ? `صدور دستور ساخت ${createdMo.moNumber}`
              : 'فرم صدور دستور ساخت جدید',
          };
          try {
            window.sessionStorage.setItem(CUTTING_PREFILL_STORAGE_KEY, JSON.stringify(prefillPayload));
          } catch {
            // ignore storage quota errors
          }
          onClose();
          router.navigate({
            tab: 'production',
            productionViewMode: 'ERP_WORKBENCH',
            productionModuleTab: 'COIL_CUTTING_PROGRAM',
          });
        } else {
          onClose();
        }
      } else {
        setErrorMsg(res.error || 'خطا در ثبت دستور تولید');
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'خطا در ارتباط با سرور');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <FioriDialog
        isOpen={isOpen}
        onClose={onClose}
        title="صدور دستور کار ساخت جدید (MO)"
        subtitle="تولید خودکار مراحل عملیاتی از روی مسیر فرآیند مصوب قطعه"
        icon={<FilePlus className="w-4 h-4" />}
        tone="brand"
        size="lg"
        disableClose={isSubmitting}
        footer={
          <>
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="create-mo-form"
              disabled={isSubmitting || compatLoading || Boolean(compatReport?.hasBlockingErrors)}
              className="sap-btn-emphasized inline-flex items-center gap-1.5 px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              <FilePlus className={`w-3.5 h-3.5 ${isSubmitting ? 'animate-spin' : ''}`} />
              <span>
                {isSubmitting
                  ? 'در حال ثبت...'
                  : compatReport?.hasBlockingErrors
                    ? 'ابتدا مغایرت ماشین را رفع کنید'
                    : 'ایجاد دستور ساخت و تولید عملیات'}
              </span>
            </button>
          </>
        }
      >
        {errorMsg && (
          <FioriMessageStrip tone="error" compact onClose={() => setErrorMsg(null)}>
            {errorMsg}
          </FioriMessageStrip>
        )}

        <form id="create-mo-form" onSubmit={handleSubmit} className="space-y-4 text-xs">
          {/* Group 1: Part & Routing */}
          <div className="space-y-2.5">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="font-semibold text-[var(--fiori-text-primary)]">
                  انتخاب قطعه خودرویی <span className="text-[var(--fiori-negative)]">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => setActiveQuickModal('PART')}
                  className="text-[11px] font-semibold text-[var(--fiori-positive)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>تعریف سریع قطعه جدید</span>
                </button>
              </div>
              <SearchableSelect
                value={selectedPartId}
                onChange={val => {
                  setSelectedPartId(val);
                  setStepMachineOverrides({});
                }}
                placeholder="جستجو و انتخاب قطعه از فهرست قطعات فعال..."
                searchPlaceholder="تایپ نام قطعه، اسم مستعار، کد قطعه یا مدل خودرو..."
                allowClear
                required
                onAddNew={() => setActiveQuickModal('PART')}
                addNewText="+ تعریف سریع قطعه جدید"
                options={localParts.map(p => ({
                  value: p.id,
                  label: `${resolvePartDisplayName(
                    { partId: p.id, partCode: p.code, partName: p.name, shopFloorAlias: p.shopFloorAlias },
                    partDisplayMode,
                  )} (${p.code})`,
                  sublabel: `${p.shopFloorAlias ? `مستعار: ${p.shopFloorAlias} • ` : ''}${p.carModel || 'سازه بدنه'} • ${p.materialGrade || 'ST14'}${p.thicknessMm ? ` / ${p.thicknessMm}mm` : ''}`,
                  badge: p.unit || 'PCS',
                }))}
              />
            </div>

            {selectedPart && (
              <div className="space-y-2.5">
                <div className="p-3 bg-[var(--fiori-bg-subtle)] rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] space-y-1.5">
                  <div className="flex items-center justify-between text-[var(--fiori-text-primary)]">
                    <span className="text-[var(--fiori-text-secondary)]">مسیر فرآیند مصوب:</span>
                    <span className="font-semibold text-[var(--fiori-brand)] font-mono">
                      {matchingRouting
                        ? `نسخه ${matchingRouting.version} (${matchingRouting.operations.length} مرحله عملیاتی)`
                        : 'مسیر استاندارد پیش‌فرض'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-[var(--fiori-text-secondary)]">
                    <span>گرید فولاد / ضخامت:</span>
                    <span className="font-mono fiori-ltr-code text-[var(--fiori-text-primary)]">
                      {selectedPart.materialGrade || 'ST14'} / {selectedPart.thicknessMm || 1.2}mm
                    </span>
                  </div>
                </div>

                {/* Planning -> Shop Floor Execution Machine-Operation Compatibility Validation Layer */}
                <div className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-hidden bg-[var(--fiori-bg-surface)]">
                  <div className="px-3 py-2 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 font-semibold text-[11px]">
                      {compatLoading ? (
                        <span className="text-[var(--fiori-text-secondary)]">
                          در حال کنترل سازگاری ماشین‌آلات با عملیات‌های مسیر...
                        </span>
                      ) : compatReport?.hasBlockingErrors ? (
                        <>
                          <ShieldAlert className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />
                          <span className="text-[#DC2626]">
                            کنترل سازگاری برنامه‌ریزی ← اجرا: {toPersianDigits(compatReport.summary.errorSteps)} مغایرت مسدودکننده
                          </span>
                        </>
                      ) : compatReport?.hasWarnings ? (
                        <>
                          <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                          <span className="text-[#D97706]">
                            کنترل سازگاری برنامه‌ریزی ← اجرا: {toPersianDigits(compatReport.summary.warningSteps)} هشدار همگام‌سازی
                          </span>
                        </>
                      ) : (
                        <>
                          <ShieldCheck className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
                          <span className="text-[#16A34A]">
                            تمام مراحل مسیر ({toPersianDigits(compatReport?.summary.totalSteps ?? 0)} عملیات) با قابلیت ماشین‌آلات سازگار است
                          </span>
                        </>
                      )}
                    </div>
                    {compatReport && compatReport.summary.autoFixableSteps > 0 && (
                      <button
                        type="button"
                        disabled={compatSyncing}
                        onClick={handleSyncCapabilitiesForPart}
                        className="sap-btn-standard inline-flex items-center gap-1 px-2 py-0.5 text-[11px] cursor-pointer"
                      >
                        <Wrench className={`w-3 h-3 ${compatSyncing ? 'animate-spin' : ''}`} />
                        <span>{compatSyncing ? 'در حال همگام‌سازی...' : 'همگام‌سازی خودکار قابلیت‌ها'}</span>
                      </button>
                    )}
                  </div>

                  {compatReport && compatReport.steps.length > 0 && (
                    <div className="max-h-48 overflow-y-auto divide-y divide-[var(--fiori-border-subtle)]">
                      {compatReport.steps.map(step => (
                        <div
                          key={step.stepNumber}
                          className={`px-3 py-2 text-[11px] flex flex-col gap-1 ${
                            step.severity === 'ERROR'
                              ? 'bg-[#fef2f2]/70'
                              : step.severity === 'WARNING'
                                ? 'bg-[#fffbeb]/60'
                                : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-1.5">
                              {step.severity === 'OK' ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A] shrink-0" />
                              ) : (
                                <AlertTriangle
                                  className={`w-3.5 h-3.5 shrink-0 ${
                                    step.severity === 'ERROR' ? 'text-[#DC2626]' : 'text-[#D97706]'
                                  }`}
                                />
                              )}
                              <span className="font-mono font-bold text-[var(--fiori-text-primary)]">
                                {step.stepCode}
                              </span>
                              <span className="text-[var(--fiori-text-secondary)]">{step.stepName}</span>
                              <span className="text-[var(--fiori-text-muted)] font-mono">
                                ({step.inferredProcessType})
                              </span>
                            </div>

                            <div className="w-full sm:w-72 shrink-0">
                              <SearchableSelect
                                value={stepMachineOverrides[step.stepNumber] ?? step.plannedMachineId ?? ''}
                                onChange={val =>
                                  setStepMachineOverrides(prev => ({
                                    ...prev,
                                    [step.stepNumber]: val,
                                  }))
                                }
                                allowClear
                                placeholder="جستجو و انتخاب دستگاه (خالی = تعیین در اجرا)"
                                searchPlaceholder="جستجوی کد، نام، تناژ یا سالن دستگاه..."
                                options={(() => {
                                  const suggestedIds = new Set(step.suggestedMachines.map(sm => sm.id));
                                  const suggestedCodes = new Set(
                                    step.suggestedMachines.map(sm => String(sm.code || '').toUpperCase())
                                  );
                                  const stepPt = String(step.inferredProcessType || '').toUpperCase();
                                  const reqTon = Number(step.requiredTonnage) || 0;

                                  const relatedOptions = step.suggestedMachines.map(sm => {
                                    const full = allMachines.find(
                                      m => m.id === sm.id || String(m.code || '').toUpperCase() === String(sm.code || '').toUpperCase()
                                    );
                                    return {
                                      value: sm.id,
                                      label: `${sm.code} — ${sm.name}`,
                                      sublabel: `${sm.tonnageCapacity ? `${toPersianDigits(sm.tonnageCapacity)} تن` : full?.processType || stepPt}${full?.location ? ` • ${full.location}` : ''}`,
                                      badge: 'مرتبط / سازگار',
                                      badgeColor: 'bg-[#eef8f2] text-[#107e3e] border border-[#b5e0c6]',
                                    };
                                  });

                                  // Include any additional compatible active machines from /api/machines not yet in suggestedMachines
                                  const extraRelated: typeof relatedOptions = [];
                                  const otherOptions: typeof relatedOptions = [];

                                  for (const m of allMachines) {
                                    const mCodeUpper = String(m.code || '').toUpperCase();
                                    if (suggestedIds.has(m.id) || suggestedCodes.has(mCodeUpper)) continue;
                                    const caps = (m.capabilities && m.capabilities.length > 0 ? m.capabilities : [m.processType]).map(c =>
                                      String(c || '').toUpperCase()
                                    );
                                    const capMatch = Boolean(stepPt && caps.includes(stepPt));
                                    const tonMatch = !reqTon || !m.tonnage || m.tonnage >= reqTon;
                                    const opt = {
                                      value: m.id,
                                      label: `${m.code} — ${m.name}`,
                                      sublabel: `${m.tonnage ? `${toPersianDigits(m.tonnage)} تن` : m.processType}${m.location ? ` • ${m.location}` : ''}`,
                                      badge:
                                        m.status === 'ACTIVE' && capMatch && tonMatch
                                          ? 'مرتبط / سازگار'
                                          : m.status !== 'ACTIVE'
                                            ? m.status
                                            : 'سایر دستگاه‌ها',
                                      badgeColor:
                                        m.status === 'ACTIVE' && capMatch && tonMatch
                                          ? 'bg-[#eef8f2] text-[#107e3e] border border-[#b5e0c6]'
                                          : 'bg-[#f3f4f6] text-[#4b5563] border border-[#d1d5db]',
                                    };
                                    if (m.status === 'ACTIVE' && capMatch && tonMatch) {
                                      extraRelated.push(opt);
                                    } else {
                                      otherOptions.push(opt);
                                    }
                                  }

                                  // If current plannedMachineId isn't in either list, ensure it remains selectable/visible
                                  const combined = [...relatedOptions, ...extraRelated, ...otherOptions];
                                  if (
                                    step.plannedMachineId &&
                                    !combined.some(o => o.value === step.plannedMachineId)
                                  ) {
                                    combined.unshift({
                                      value: step.plannedMachineId,
                                      label: `${step.plannedMachineCode || ''} — ${step.plannedMachineName || ''}`,
                                      sublabel: 'ماشین فعلی مسیر تولید',
                                      badge: step.severity === 'ERROR' ? 'مغایرت فعلی' : 'فعلی',
                                      badgeColor:
                                        step.severity === 'ERROR'
                                          ? 'bg-[#fef2f2] text-[#dc2626] border border-[#fecaca]'
                                          : 'bg-[#eff6ff] text-[#1d4ed8] border border-[#bfdbfe]',
                                    });
                                  }
                                  return combined;
                                })()}
                              />
                            </div>
                          </div>

                          {step.reasons.length > 0 && (
                            <div
                              className={`text-[10px] leading-relaxed ${
                                step.severity === 'ERROR' ? 'text-[#DC2626]' : 'text-[#B45309]'
                              }`}
                            >
                              {step.reasons.join(' — ')}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Group 2: Material Source & Quantities */}
          <div className="space-y-3 pt-2 border-t border-[var(--fiori-border-subtle)]">
            <div className="space-y-1.5">
              <label className="font-semibold text-[var(--fiori-text-primary)] block">
                منبع موجودی انبار / کلاف برای بارگذاری اولیه (حواله اتمیک انبار)
              </label>
              <SearchableSelect
                value={sourceStockBalanceId}
                onChange={val => handleSourceChange(val)}
                disabled={sourcesLoading}
                allowClear
                placeholder={
                  sourcesLoading
                    ? 'در حال بارگذاری موجودی انبارها...'
                    : 'بدون بارگذاری اولیه — ۰ ورودی (بارگذاری بعدی با حواله انبار)'
                }
                searchPlaceholder="جستجوی کد کالا، نام ورق، شماره کلاف یا انبار..."
                options={materialSources.map(src => ({
                  value: src.id,
                  label: `${src.partCode} — ${src.partName}${
                    src.coilId ? ` | کلاف ${src.coilId}` : src.lotNumber ? ` | لات ${src.lotNumber}` : ''
                  }`,
                  sublabel: `${src.warehouseName} (${src.locationCode || '-'}) • آزاد: ${formatNumber(
                    src.quantityAvailable,
                  )} ${src.unitSymbol} (${formatNumber(src.weightKgAvailable)} kg)`,
                  badge: src.unitSymbol,
                }))}
              />
            </div>

            {!sourcesLoading && materialSources.length === 0 && (
              <FioriMessageStrip tone="info" compact>
                در حال حاضر هیچ موجودی آزادی در انبار ثبت نشده است. می‌توانید دستور ساخت را با ورودی اولیه ۰ صادر کرده و پس از ثبت رسید ورود رول در انبار، از دکمه «شارژ OP10» مواد اولیه را تزریق کنید.
              </FioriMessageStrip>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="font-semibold text-[var(--fiori-text-primary)] block">
                  تعداد هدف محصول نهایی (عدد){' '}
                  <span className="text-[var(--fiori-negative)]">*</span>
                </label>
                <input
                  type="number"
                  min="1"
                  value={targetQuantity}
                  onChange={e => setTargetQuantity(e.target.value)}
                  className="fiori-input w-full p-2 font-mono text-left"
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-[var(--fiori-text-primary)] block">
                  ورودی شیت/بلنک مرحله ۱ (عدد)
                </label>
                <input
                  type="number"
                  min="0"
                  disabled={!sourceStockBalanceId}
                  value={initialInputQuantity}
                  onChange={e => setInitialInputQuantity(e.target.value)}
                  className="fiori-input w-full p-2 font-mono text-left"
                />
                <p className="text-[10px] text-[var(--fiori-text-secondary)] leading-4">
                  فقط هنگام انتخاب منبع موجودی بالا فعال می‌شود؛ به همین تعداد از انبار کسر و در صف ورودی OP10 شارژ می‌گردد.
                </p>
              </div>
            </div>

            {selectedSource && selectedSource.unitCode === 'KG' && (
              <div className="space-y-1.5">
                <label className="font-semibold text-[var(--fiori-text-primary)] block">
                  وزن مصرفی از کلاف / ورق (kg - اختیاری)
                </label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={sourceWeightKg}
                  onChange={e => setSourceWeightKg(e.target.value)}
                  placeholder="خالی = محاسبه خودکار از وزن ناخالص قطعه"
                  className="fiori-input w-full p-2 font-mono text-left"
                />
              </div>
            )}
          </div>

          {/* Group 3: Schedule (Jalali) & Notes */}
          <div className="space-y-3 pt-2 border-t border-[var(--fiori-border-subtle)]">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="font-semibold text-[var(--fiori-text-primary)] block">
                  تاریخ شروع ساخت (شمسی)
                </label>
                <JalaliDatePicker
                  value={startDate}
                  onChange={(_jalali, gregorian) => {
                    if (gregorian) setStartDate(gregorian);
                  }}
                  placeholder="انتخاب تاریخ شروع..."
                  required
                />
              </div>

              <div className="space-y-1.5">
                <label className="font-semibold text-[var(--fiori-text-primary)] block">
                  موعد تحویل به انبار (شمسی)
                </label>
                <JalaliDatePicker
                  value={dueDate}
                  onChange={(_jalali, gregorian) => {
                    if (gregorian) setDueDate(gregorian);
                  }}
                  placeholder="انتخاب موعد تحویل..."
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="font-semibold text-[var(--fiori-text-primary)] block">
                توضیحات و الزامات کیفی ساپکو
              </label>
              <input
                type="text"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="مثال: اولویت تحویل خط رنگ، کلاف امانی ساپکو..."
                className="fiori-input w-full p-2"
              />
            </div>

            {/* Direct Cutting Program (FR-023) linkage after MO creation */}
            {(() => {
              const cutSteps = (matchingRouting?.operations || []).filter(
                op =>
                  Boolean(op.isCuttingOperation) ||
                  String(op.processType || '').toUpperCase() === 'SHEARING' ||
                  String(op.processType || '').toUpperCase() === 'BLANKING',
              );
              return (
                <div className="p-2.5 rounded-[var(--fiori-radius-sm)] bg-[#fffbf2] border border-[#f5d38c] space-y-1.5">
                  <label className="flex items-center gap-2 cursor-pointer font-bold text-xs text-[var(--fiori-text-primary)]">
                    <input
                      type="checkbox"
                      checked={openCuttingAfterCreate}
                      onChange={e => setOpenCuttingAfterCreate(e.target.checked)}
                      className="w-4 h-4 accent-[#b45309] rounded-sm cursor-pointer"
                    />
                    <Scissors className="w-3.5 h-3.5 text-[#b45309] shrink-0" />
                    <span>
                      پس از صدور دستور ساخت، فرم «برنامه برشکاری ورق رول (FR-023)» متصل به این MO باز شود
                    </span>
                  </label>
                  {cutSteps.length > 0 && (
                    <div className="text-[11px] text-[var(--fiori-text-secondary)] pr-6 flex flex-wrap items-center gap-1.5">
                      <span>گام‌های برشکاری تعریف‌شده در مسیر تولید:</span>
                      {cutSteps.map(cs => (
                        <span
                          key={cs.stepNumber}
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${
                            cs.cuttingRole === 'SECONDARY_SUB_CUT' || cs.consumesRawMaterial === false
                              ? 'bg-[#ebf5ff] border-[#9ecbff] text-[#0a6ed1]'
                              : 'bg-[#fffbeb] border-[#fde68a] text-[#92400e]'
                          }`}
                        >
                          {cs.stepCode} ({cs.stepName}) ·{' '}
                          {cs.cuttingRole === 'SECONDARY_SUB_CUT' || cs.consumesRawMaterial === false
                            ? 'تقسیم سایز — بدون کسر انبار'
                            : 'برش اولیه — مصرف مواد'}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        </form>
      </FioriDialog>

      <QuickEntryModals
        activeModal={activeQuickModal}
        onClose={() => setActiveQuickModal(null)}
        defaultPartCategory="FINISHED_GOOD"
        onCreated={(type, item) => {
          if (type === 'PART') {
            setLocalParts(prev => [item, ...prev]);
            setSelectedPartId(item.id);
          }
        }}
      />
    </>
  );
};
