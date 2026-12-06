import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  Layers,
  Loader2,
  PackagePlus,
  RefreshCw,
} from 'lucide-react';
import { AdvancedBomDefinition, BomComponentItem } from '../../types/bomAndParallelFlow';
import { formatNumber, formatWeightKg, toPersianDigits } from '../../utils/formatters';
import {
  convertBomQuantityToStockQuantity,
  getUomShortLabelFa,
  normalizeUomCode,
} from '../../utils/uomConversion';
import { SearchableOption, SearchableSelect } from '../common/SearchableSelect';
import { FioriDialog, FioriMessageStrip, FioriObjectStatus } from '../fiori/ui';

export interface UnifiedLoadOperationOption {
  id: string;
  stepNumber: number;
  stepCode: string;
  stepName: string;
  availableStationQty?: number;
  version?: number;
}

export interface UnifiedLoadOperatorOption {
  id: string;
  fullName: string;
  personnelCode?: string | null;
}

export interface UnifiedMaterialSourceOption {
  id: string;
  partId: string;
  partCode: string;
  partName: string;
  partCategory?: string;
  warehouseId?: string;
  warehouseCode: string;
  warehouseName: string;
  locationCode: string | null;
  coilId?: string | null;
  coilPackNumber?: string | null;
  coilNumber?: string | null;
  lotNumber?: string | null;
  contractNumber?: string | null;
  unitCode?: string;
  unitSymbol?: string;
  ownership?: string;
  quantityAvailable: number;
  weightKgAvailable: number;
}

export interface UnifiedMaterialLoadModalProps {
  isOpen: boolean;
  onClose: () => void;
  moId: string;
  moNumber: string;
  partId: string;
  partCode: string;
  partName: string;
  plannedQty: number;
  initialInputQty?: number;
  targetOperation?: UnifiedLoadOperationOption | null;
  operations?: UnifiedLoadOperationOption[];
  operators?: UnifiedLoadOperatorOption[];
  defaultOperatorId?: string;
  currentUser?: { uid: string; displayName: string; role?: string };
  onNavigateToInventory?: () => void;
  onSuccess: (message: string) => Promise<void> | void;
}

function flattenBomComponents(items: BomComponentItem[] = []): BomComponentItem[] {
  const result: BomComponentItem[] = [];
  const walk = (list: BomComponentItem[]) => {
    for (const item of list) {
      result.push(item);
      if (Array.isArray(item.children) && item.children.length > 0) {
        walk(item.children);
      }
    }
  };
  walk(items);
  return result;
}

export const UnifiedMaterialLoadModal: React.FC<UnifiedMaterialLoadModalProps> = ({
  isOpen,
  onClose,
  moId,
  moNumber,
  partId,
  partCode,
  partName,
  plannedQty,
  initialInputQty = 0,
  targetOperation = null,
  operations: propOperations,
  operators: propOperators,
  defaultOperatorId,
  currentUser,
  onNavigateToInventory,
  onSuccess,
}) => {
  const [loadingData, setLoadingData] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const [materialSources, setMaterialSources] = useState<UnifiedMaterialSourceOption[]>([]);
  const [matchedBom, setMatchedBom] = useState<AdvancedBomDefinition | null>(null);
  const [moOperations, setMoOperations] = useState<UnifiedLoadOperationOption[]>([]);

  const [selectedOperationId, setSelectedOperationId] = useState<string>('');
  const [selectedBomCompId, setSelectedBomCompId] = useState<string>('');
  const [issueMode, setIssueMode] = useState<'PRIMARY_INPUT' | 'BOM_COMPONENT_ISSUE'>('PRIMARY_INPUT');
  const [sourceBalanceId, setSourceBalanceId] = useState<string>('');
  const [batchQty, setBatchQty] = useState<string>('100');
  const [sourceDeductQty, setSourceDeductQty] = useState<string>('');
  const [sourceWeightKg, setSourceWeightKg] = useState<string>('');
  const [operatorId, setOperatorId] = useState<string>(defaultOperatorId || '');
  const [notes, setNotes] = useState<string>('');

  const requestKeyRef = useRef<string>('');

  const allOperations = useMemo(() => {
    if (propOperations && propOperations.length > 0) return propOperations;
    if (moOperations.length > 0) return moOperations;
    return targetOperation ? [targetOperation] : [];
  }, [propOperations, moOperations, targetOperation]);

  const sortedOperations = useMemo(
    () => [...allOperations].sort((a, b) => a.stepNumber - b.stepNumber),
    [allOperations]
  );

  const activeOperation = useMemo(
    () =>
      sortedOperations.find(op => op.id === selectedOperationId) ||
      targetOperation ||
      sortedOperations[0] ||
      null,
    [sortedOperations, selectedOperationId, targetOperation]
  );

  const activeOpIndex = useMemo(() => {
    if (!activeOperation) return 0;
    const idx = sortedOperations.findIndex(op => op.id === activeOperation.id);
    return idx >= 0 ? idx : 0;
  }, [sortedOperations, activeOperation]);

  const bomComponents = useMemo(
    () => (matchedBom ? flattenBomComponents(matchedBom.components || []) : []),
    [matchedBom]
  );

  // Determine whether a BOM component belongs to the currently selected routing step
  const isComponentForActiveStep = (comp: BomComponentItem): boolean => {
    if (!activeOperation) return false;
    const stepNo = Number(comp.stageJoinedStepNumber || 0);
    if (stepNo > 0) {
      if (stepNo === activeOperation.stepNumber) return true;
      // Also support sequential 1-based step numbering (e.g., 1, 2, 3) mapped against sorted index
      if (stepNo <= sortedOperations.length && sortedOperations[stepNo - 1]?.id === activeOperation.id) {
        return true;
      }
      return false;
    }
    return activeOpIndex === 0;
  };

  // Sort BOM components: matching the active step first, then by stageJoinedStepNumber
  const orderedBomComponents = useMemo(() => {
    return [...bomComponents].sort((a, b) => {
      const aMatch = isComponentForActiveStep(a) ? 0 : 1;
      const bMatch = isComponentForActiveStep(b) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return Number(a.stageJoinedStepNumber || 10) - Number(b.stageJoinedStepNumber || 10);
    });
  }, [bomComponents, activeOperation, sortedOperations, activeOpIndex]);

  const selectedBomComponent = useMemo(
    () => bomComponents.find(c => c.id === selectedBomCompId) || null,
    [bomComponents, selectedBomCompId]
  );

  const selectedSource = useMemo(
    () => materialSources.find(s => s.id === sourceBalanceId) || null,
    [materialSources, sourceBalanceId]
  );

  // Compute live BOM requirement and UOM conversion whenever batchQty or selectedBomComponent changes
  const activeConversionSummary = useMemo(() => {
    if (!selectedBomComponent) return null;
    const qtyNum = Math.max(0, Number(batchQty) || 0);
    const scrapMultiplier = 1 + Math.max(0, Number(selectedBomComponent.scrapAllowancePercent || 0)) / 100;
    const bomConsUnit = normalizeUomCode(selectedBomComponent.unit || 'PCS');
    const stockUnit = normalizeUomCode(
      selectedBomComponent.stockUnit || selectedSource?.unitCode || bomConsUnit
    );
    const rawBomQty = qtyNum * Number(selectedBomComponent.quantityPerAssembly || 0) * scrapMultiplier;
    const converted = convertBomQuantityToStockQuantity(rawBomQty, {
      consumptionUnit: bomConsUnit,
      stockUnit,
      packSizeValue: selectedBomComponent.packSizeValue,
      packSizeUnit: selectedBomComponent.packSizeUnit,
      explicitFactor: selectedBomComponent.uomConversionFactor,
    });
    const estGrossKg =
      selectedBomComponent.grossWeightKg > 0
        ? Math.round(qtyNum * selectedBomComponent.grossWeightKg * 1000) / 1000
        : stockUnit === 'KG'
        ? converted.stockQty
        : 0;
    return {
      bomQty: Math.round(rawBomQty * 1000) / 1000,
      bomUnit: bomConsUnit,
      stockQty: converted.stockQty,
      stockUnit: converted.stockUnit,
      formulaFa: converted.conversion.formulaFa,
      estGrossKg,
    };
  }, [selectedBomComponent, batchQty, selectedSource]);

  const applyBomComponentSelection = (
    comp: BomComponentItem,
    sourcesList: UnifiedMaterialSourceOption[],
    opIndex: number,
    qtyForBatch: number
  ) => {
    setSelectedBomCompId(comp.id);
    const isPrimaryCandidate =
      opIndex === 0 &&
      (comp.componentType === 'RAW_SHEET' || Number(comp.stageJoinedStepNumber || 0) <= 10);
    const nextMode: 'PRIMARY_INPUT' | 'BOM_COMPONENT_ISSUE' = isPrimaryCandidate
      ? 'PRIMARY_INPUT'
      : 'BOM_COMPONENT_ISSUE';
    setIssueMode(nextMode);

    // Find best matching stock balance for this BOM component
    const matchingSources = sourcesList.filter(
      s =>
        s.partId === comp.componentPartId ||
        (comp.componentPartCode && s.partCode === comp.componentPartCode)
    );
    const bestSource = matchingSources[0] || null;
    if (bestSource) {
      setSourceBalanceId(bestSource.id);
    }

    // Auto-calculate UOM-converted stock deduction and weight
    const scrapMultiplier = 1 + Math.max(0, Number(comp.scrapAllowancePercent || 0)) / 100;
    const rawBomQty = Math.max(0, qtyForBatch) * Number(comp.quantityPerAssembly || 0) * scrapMultiplier;
    const stockUnit = normalizeUomCode(comp.stockUnit || bestSource?.unitCode || comp.unit || 'PCS');
    const converted = convertBomQuantityToStockQuantity(rawBomQty, {
      consumptionUnit: comp.unit || 'PCS',
      stockUnit,
      packSizeValue: comp.packSizeValue,
      packSizeUnit: comp.packSizeUnit,
      explicitFactor: comp.uomConversionFactor,
    });
    const suggestedDeduct =
      converted.stockQty > 0 ? Math.round(converted.stockQty * 1000) / 1000 : 0;
    setSourceDeductQty(suggestedDeduct > 0 ? String(suggestedDeduct) : '');

    if (stockUnit === 'KG' && suggestedDeduct > 0) {
      setSourceWeightKg(String(suggestedDeduct));
    } else if (comp.grossWeightKg > 0 && qtyForBatch > 0) {
      setSourceWeightKg(String(Math.round(qtyForBatch * comp.grossWeightKg * 1000) / 1000));
    } else {
      setSourceWeightKg('');
    }
    requestKeyRef.current = '';
  };

  // Load BOM, stock sources, and MO operations when opened
  useEffect(() => {
    if (!isOpen || !moId) return;
    let cancelled = false;
    setLoadingData(true);
    setError('');
    setNotes('');
    requestKeyRef.current = '';
    setOperatorId(defaultOperatorId || propOperators?.[0]?.id || '');

    const remainingPlan = Math.max(1, Math.round(plannedQty - (initialInputQty || 0)) || plannedQty || 100);
    setBatchQty(String(remainingPlan));

    const needsOpsFetch = !propOperations || propOperations.length === 0;
    const fetches: Promise<any>[] = [
      fetch('/api/wip/material-sources')
        .then(r => r.json())
        .catch(() => ({ success: false, data: [] })),
      fetch('/api/production/boms')
        .then(r => r.json())
        .catch(() => ({ success: false, data: [] })),
    ];
    if (needsOpsFetch) {
      fetches.push(
        fetch(`/api/wip/manufacturing-orders/${encodeURIComponent(moId)}`)
          .then(r => r.json())
          .catch(() => ({ success: false, data: null }))
      );
    }

    Promise.all(fetches)
      .then(([sourcesRes, bomsRes, moDetailRes]) => {
        if (cancelled) return;
        const sources: UnifiedMaterialSourceOption[] =
          sourcesRes?.success && Array.isArray(sourcesRes.data) ? sourcesRes.data : [];
        setMaterialSources(sources);

        let opsList: UnifiedLoadOperationOption[] = propOperations || [];
        if (needsOpsFetch && moDetailRes?.success && moDetailRes?.data?.operations) {
          opsList = moDetailRes.data.operations.map((o: any) => ({
            id: o.id,
            stepNumber: Number(o.stepNumber || 10),
            stepCode: o.stepCode || `OP${o.stepNumber || 10}`,
            stepName: o.stepName || o.operationName || `مرحله ${o.stepNumber}`,
            availableStationQty: Number(o.waitingInputQty ?? o.availableStationQty ?? 0),
            version: Number(o.version ?? 1),
          }));
          setMoOperations(opsList);
        }

        const sortedOps = [...(opsList.length > 0 ? opsList : targetOperation ? [targetOperation] : [])].sort(
          (a, b) => a.stepNumber - b.stepNumber
        );
        const initialOp = targetOperation || sortedOps[0] || null;
        const initialOpIdx = initialOp
          ? Math.max(0, sortedOps.findIndex(o => o.id === initialOp.id))
          : 0;
        setSelectedOperationId(initialOp?.id || '');

        const boms: AdvancedBomDefinition[] =
          bomsRes?.success && Array.isArray(bomsRes.data) ? bomsRes.data : [];
        const foundBom =
          boms.find(
            b =>
              (b.assemblyPartId === partId ||
                (partCode && b.assemblyPartCode?.toLowerCase() === partCode.toLowerCase())) &&
              b.isActive !== false
          ) ||
          boms.find(
            b =>
              b.assemblyPartId === partId ||
              (partCode && b.assemblyPartCode?.toLowerCase() === partCode.toLowerCase())
          ) ||
          null;
        setMatchedBom(foundBom);

        const flatComps = foundBom ? flattenBomComponents(foundBom.components || []) : [];
        const stepMatchedComp =
          flatComps.find(c => {
            const st = Number(c.stageJoinedStepNumber || 0);
            if (!initialOp) return false;
            if (st > 0) {
              return (
                st === initialOp.stepNumber ||
                (st <= sortedOps.length && sortedOps[st - 1]?.id === initialOp.id)
              );
            }
            return initialOpIdx === 0;
          }) || flatComps[0] || null;

        if (stepMatchedComp) {
          applyBomComponentSelection(stepMatchedComp, sources, initialOpIdx, remainingPlan);
        } else {
          setSelectedBomCompId('');
          setIssueMode(initialOpIdx === 0 ? 'PRIMARY_INPUT' : 'BOM_COMPONENT_ISSUE');
          setSourceBalanceId(sources[0]?.id || '');
          setSourceDeductQty('');
          setSourceWeightKg('');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingData(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, moId, partId, partCode, plannedQty, initialInputQty, targetOperation?.id]);

  // Recalculate auto deduction when user changes batchQty while a BOM component is selected
  const handleBatchQtyChange = (nextVal: string) => {
    setBatchQty(nextVal);
    requestKeyRef.current = '';
    if (!selectedBomComponent) return;
    const qtyNum = Number(nextVal);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) return;
    const scrapMultiplier = 1 + Math.max(0, Number(selectedBomComponent.scrapAllowancePercent || 0)) / 100;
    const rawBomQty = qtyNum * Number(selectedBomComponent.quantityPerAssembly || 0) * scrapMultiplier;
    const stockUnit = normalizeUomCode(
      selectedBomComponent.stockUnit || selectedSource?.unitCode || selectedBomComponent.unit || 'PCS'
    );
    const converted = convertBomQuantityToStockQuantity(rawBomQty, {
      consumptionUnit: selectedBomComponent.unit || 'PCS',
      stockUnit,
      packSizeValue: selectedBomComponent.packSizeValue,
      packSizeUnit: selectedBomComponent.packSizeUnit,
      explicitFactor: selectedBomComponent.uomConversionFactor,
    });
    if (converted.stockQty > 0) {
      const rounded = Math.round(converted.stockQty * 1000) / 1000;
      setSourceDeductQty(String(rounded));
      if (stockUnit === 'KG') {
        setSourceWeightKg(String(rounded));
      } else if (selectedBomComponent.grossWeightKg > 0) {
        setSourceWeightKg(String(Math.round(qtyNum * selectedBomComponent.grossWeightKg * 1000) / 1000));
      }
    }
  };

  // Switch operation step inside modal -> auto-highlight step's BOM item
  const handleOperationChange = (nextOpId: string) => {
    setSelectedOperationId(nextOpId);
    requestKeyRef.current = '';
    const nextIdx = Math.max(0, sortedOperations.findIndex(o => o.id === nextOpId));
    const nextOp = sortedOperations[nextIdx];
    if (!nextOp) return;
    const matched = bomComponents.find(c => {
      const st = Number(c.stageJoinedStepNumber || 0);
      if (st > 0) {
        return st === nextOp.stepNumber || (st <= sortedOperations.length && sortedOperations[st - 1]?.id === nextOp.id);
      }
      return nextIdx === 0;
    });
    if (matched) {
      applyBomComponentSelection(matched, materialSources, nextIdx, Number(batchQty) || plannedQty);
    } else {
      setIssueMode(nextIdx === 0 ? 'PRIMARY_INPUT' : 'BOM_COMPONENT_ISSUE');
    }
  };

  // Build SearchableSelect options for stock sources (BOM-matching items prioritized at top)
  const sourceOptions = useMemo<SearchableOption[]>(() => {
    const compPartId = selectedBomComponent?.componentPartId;
    const compPartCode = selectedBomComponent?.componentPartCode;
    const ordered = [...materialSources].sort((a, b) => {
      const aMatch =
        compPartId && (a.partId === compPartId || (compPartCode && a.partCode === compPartCode)) ? 0 : 1;
      const bMatch =
        compPartId && (b.partId === compPartId || (compPartCode && b.partCode === compPartCode)) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return (b.quantityAvailable || 0) - (a.quantityAvailable || 0);
    });

    return ordered.map(src => {
      const coilLabel = src.coilId || src.coilPackNumber || src.coilNumber;
      const isBomMatch =
        Boolean(compPartId) && (src.partId === compPartId || (compPartCode && src.partCode === compPartCode));
      const unitFa = getUomShortLabelFa(src.unitCode || src.unitSymbol || 'PCS');
      const subParts = [
        `${src.warehouseName}${src.locationCode ? ` (${src.locationCode})` : ''}`,
        coilLabel ? `کلاف: ${coilLabel}` : src.lotNumber ? `بچ: ${src.lotNumber}` : null,
        src.contractNumber ? `قرارداد: ${src.contractNumber}` : null,
      ].filter(Boolean);

      return {
        value: src.id,
        label: `${src.partCode} — ${src.partName}`,
        sublabel: subParts.join(' · '),
        badge: isBomMatch
          ? `مطابق BOM · ${formatNumber(src.quantityAvailable)} ${unitFa}`
          : `${formatNumber(src.quantityAvailable)} ${unitFa}`,
        badgeColor: isBomMatch
          ? 'bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border border-[var(--fiori-positive-border)]'
          : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border border-[var(--fiori-border-subtle)]',
      };
    });
  }, [materialSources, selectedBomComponent]);

  const operationOptions = useMemo<SearchableOption[]>(
    () =>
      sortedOperations.map((op, idx) => ({
        value: op.id,
        label: `مرحله ${toPersianDigits(op.stepNumber)} (${op.stepCode}) — ${op.stepName}`,
        sublabel:
          typeof op.availableStationQty === 'number'
            ? `صف ورودی فعلی ایستگاه: ${formatNumber(op.availableStationQty)} عدد`
            : undefined,
        badge: idx === 0 ? 'مرحله نخست' : undefined,
      })),
    [sortedOperations]
  );

  const operatorOptions = useMemo<SearchableOption[]>(
    () =>
      (propOperators || []).map(o => ({
        value: o.id,
        label: o.fullName,
        sublabel: o.personnelCode ? `کد پرسنلی: ${o.personnelCode}` : undefined,
      })),
    [propOperators]
  );

  // Live stock overdraft checks
  const sourceUnitCode = normalizeUomCode(selectedSource?.unitCode || selectedSource?.unitSymbol || 'PCS');
  const sourceUnitFa = getUomShortLabelFa(sourceUnitCode);
  const parsedBatchQty = Number(batchQty) || 0;
  const parsedDeductQty =
    sourceDeductQty.trim() !== ''
      ? Number(sourceDeductQty)
      : sourceUnitCode === 'KG' && sourceWeightKg.trim() !== ''
      ? Number(sourceWeightKg)
      : parsedBatchQty;
  const parsedWeightKg = Number(sourceWeightKg) || 0;
  const maxAvailQty = Number(selectedSource?.quantityAvailable ?? 0);
  const maxAvailKg = Number(selectedSource?.weightKgAvailable ?? 0);
  const isDeductOverdraft =
    Boolean(selectedSource) && Number.isFinite(parsedDeductQty) && parsedDeductQty > maxAvailQty + 0.001;
  const isWeightOverdraft =
    Boolean(selectedSource) &&
    parsedWeightKg > 0 &&
    maxAvailKg > 0 &&
    parsedWeightKg > maxAvailKg + 0.01;

  const canSubmit =
    !submitting &&
    !loadingData &&
    Boolean(sourceBalanceId) &&
    parsedBatchQty > 0 &&
    parsedDeductQty > 0 &&
    !isDeductOverdraft &&
    !isWeightOverdraft;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!selectedSource) {
      setError('لطفاً منبع موجودی انبار یا کلاف را انتخاب کنید.');
      return;
    }
    if (!Number.isFinite(parsedBatchQty) || parsedBatchQty <= 0) {
      setError('تعداد تولید هدف برای بارگذاری باید بزرگ‌تر از صفر باشد.');
      return;
    }
    if (isDeductOverdraft) {
      setError(
        `مقدار حواله از انبار (${formatNumber(parsedDeductQty)} ${sourceUnitFa}) از موجودی آزاد (${formatNumber(
          maxAvailQty
        )} ${sourceUnitFa}) بیشتر است.`
      );
      return;
    }
    if (isWeightOverdraft) {
      setError(
        `وزن حواله (${formatWeightKg(parsedWeightKg)}) از وزن آزاد کلاف (${formatWeightKg(maxAvailKg)}) بیشتر است.`
      );
      return;
    }

    if (!requestKeyRef.current) {
      requestKeyRef.current = `LOAD-MAT-${moId}-${activeOperation?.id || 'OP10'}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 7)}`;
    }

    setSubmitting(true);
    try {
      const chosenOpObj = (propOperators || []).find(o => o.id === operatorId);
      const effectiveDeductQty =
        sourceDeductQty.trim() !== '' && Number(sourceDeductQty) > 0
          ? Number(sourceDeductQty)
          : undefined;
      const effectiveWeightKg =
        sourceWeightKg.trim() !== '' && Number(sourceWeightKg) > 0
          ? Number(sourceWeightKg)
          : sourceUnitCode === 'KG' && effectiveDeductQty
          ? effectiveDeductQty
          : undefined;

      const res = await fetch(`/api/wip/manufacturing-orders/${encodeURIComponent(moId)}/load-material`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': requestKeyRef.current,
        },
        body: JSON.stringify({
          operationId: activeOperation?.id || undefined,
          quantity: parsedBatchQty,
          sourceStockBalanceId: sourceBalanceId,
          sourceDeductQty: effectiveDeductQty,
          sourceWeightKg: effectiveWeightKg,
          issueMode,
          bomComponentId: selectedBomComponent?.id || undefined,
          createdByUserId: operatorId || currentUser?.uid || undefined,
          operatorName: chosenOpObj?.fullName || currentUser?.displayName || undefined,
          notes:
            notes.trim() ||
            (selectedBomComponent
              ? `بارگذاری مطابق BOM (${selectedBomComponent.componentPartCode}) در مرحله ${
                  activeOperation?.stepCode || 'OP10'
                }`
              : undefined),
          expectedVersion: activeOperation?.version,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'خطا در ثبت بارگذاری مواد در ایستگاه');
      }

      requestKeyRef.current = '';
      await onSuccess(
        json.message ||
          `مواد با موفقیت به دستور ساخت ${moNumber} (${activeOperation?.stepCode || 'خط تولید'}) بارگذاری شد.`
      );
      onClose();
    } catch (err: any) {
      setError(err?.message || 'خطا در ارتباط با سرور');
    } finally {
      setSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <FioriDialog
      isOpen={isOpen}
      onClose={onClose}
      title={`بارگذاری مواد و حواله پای‌کار (MvT 261) — ${moNumber}`}
      subtitle={`${partName} (${partCode}) · برنامه: ${formatNumber(plannedQty)} عدد${
        activeOperation ? ` · مرحله هدف: ${activeOperation.stepCode} (${activeOperation.stepName})` : ''
      }`}
      icon={<PackagePlus className="w-4 h-4" />}
      tone="brand"
      size="xl"
      disableClose={submitting}
      footer={
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">
            {issueMode === 'PRIMARY_INPUT'
              ? 'حالت ورودی اصلی خط: کسر از انبار + افزایش صف ورودی مرحله انتخاب‌شده'
              : 'حالت حواله جزء BOM (MvT 261): کسر دقیق از انبار با تبدیل واحد + انتقال به پای‌کار مرحله بدون تورم صف قطعه نهایی'}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="sap-btn-standard px-3.5 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="unified-bom-material-load-form"
              disabled={!canSubmit}
              className="sap-btn-emphasized px-4 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              <span>
                {submitting
                  ? 'در حال ثبت حواله و بارگذاری...'
                  : issueMode === 'PRIMARY_INPUT'
                  ? 'تأیید بارگذاری و شارژ صف خط'
                  : 'ثبت حواله جزء BOM به پای‌کار (۲۶۱)'}
              </span>
            </button>
          </div>
        </div>
      }
    >
      {loadingData ? (
        <div className="py-12 flex items-center justify-center gap-2 text-xs text-[var(--fiori-text-secondary)]">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--fiori-brand)]" />
          <span>در حال بارگذاری درخت محصول (BOM)، مراحل مسیر تولید و موجودی آزاد انبار...</span>
        </div>
      ) : (
        <form id="unified-bom-material-load-form" onSubmit={handleSubmit} className="space-y-4 text-xs">
          {error && (
            <FioriMessageStrip tone="error" compact onClose={() => setError('')}>
              {error}
            </FioriMessageStrip>
          )}

          {/* Row 1: Target Routing Step + Issue Mode Switch */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)]">
            <div className="md:col-span-6 space-y-1">
              <label className="block text-[11px] font-semibold text-[var(--fiori-text-primary)]">
                مرحله مسیر تولید (ایستگاه مصرف مواد)
              </label>
              {sortedOperations.length > 1 ? (
                <SearchableSelect
                  options={operationOptions}
                  value={activeOperation?.id || ''}
                  onChange={handleOperationChange}
                  placeholder="انتخاب مرحله تولید..."
                  searchPlaceholder="جستجوی کد یا نام مرحله..."
                />
              ) : (
                <div className="px-2.5 py-1.5 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-subtle)] rounded-[var(--fiori-radius-sm)] text-xs font-medium text-[var(--fiori-text-primary)]">
                  {activeOperation
                    ? `مرحله ${toPersianDigits(activeOperation.stepNumber)} (${activeOperation.stepCode}) — ${activeOperation.stepName}`
                    : 'مرحله نخست خط تولید (OP10)'}
                </div>
              )}
            </div>

            <div className="md:col-span-6 space-y-1">
              <label className="block text-[11px] font-semibold text-[var(--fiori-text-primary)]">
                نوع عملیات بارگذاری در خط (SAP PP/MM)
              </label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setIssueMode('PRIMARY_INPUT')}
                  className={`px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border text-[11px] font-semibold transition-colors cursor-pointer ${
                    issueMode === 'PRIMARY_INPUT'
                      ? 'bg-[var(--fiori-bg-selected)] border-[var(--fiori-brand)] text-[var(--fiori-brand)]'
                      : 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-border-input)] text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-hover)]'
                  }`}
                >
                  ورودی اصلی خط (افزایش صف)
                </button>
                <button
                  type="button"
                  onClick={() => setIssueMode('BOM_COMPONENT_ISSUE')}
                  className={`px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border text-[11px] font-semibold transition-colors cursor-pointer ${
                    issueMode === 'BOM_COMPONENT_ISSUE'
                      ? 'bg-[var(--fiori-bg-selected)] border-[var(--fiori-brand)] text-[var(--fiori-brand)]'
                      : 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-border-input)] text-[var(--fiori-text-secondary)] hover:bg-[var(--fiori-bg-hover)]'
                  }`}
                >
                  حواله جزء مونتاژی BOM (۲۶۱)
                </button>
              </div>
            </div>
          </div>

          {/* Row 2: BOM-Driven Material Suggestions */}
          <div className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-hidden">
            <div className="px-3 py-2 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-[var(--fiori-text-primary)]">
                <Layers className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                <span>
                  اجزای تعریف‌شده در BOM محصول ({partCode})
                </span>
                {matchedBom && (
                  <span className="text-[11px] font-normal text-[var(--fiori-text-secondary)]">
                    · نسخه {matchedBom.version} ({toPersianDigits(bomComponents.length)} جزء)
                  </span>
                )}
              </div>
              {selectedBomComponent && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedBomCompId('');
                    setSourceDeductQty('');
                  }}
                  className="text-[11px] text-[var(--fiori-brand)] hover:underline cursor-pointer"
                >
                  انتخاب آزاد خارج از BOM
                </button>
              )}
            </div>

            {orderedBomComponents.length === 0 ? (
              <div className="p-3 text-[11px] text-[var(--fiori-text-secondary)]">
                برای قطعه <span className="font-mono fiori-ltr-code">{partCode}</span> هنوز ساختار BOM تعریف نشده است؛ می‌توانید منبع موجودی انبار را مستقیماً از فهرست پایین انتخاب کنید.
              </div>
            ) : (
              <div className="divide-y divide-[var(--fiori-border-subtle)] max-h-48 overflow-y-auto bg-[var(--fiori-bg-surface)]">
                {orderedBomComponents.map(comp => {
                  const isStepMatch = isComponentForActiveStep(comp);
                  const isSelected = selectedBomCompId === comp.id;
                  const matchingStock = materialSources.filter(
                    s =>
                      s.partId === comp.componentPartId ||
                      (comp.componentPartCode && s.partCode === comp.componentPartCode)
                  );
                  const totalAvailStock = matchingStock.reduce((s, b) => s + (b.quantityAvailable || 0), 0);
                  const stockUnitCode = normalizeUomCode(
                    comp.stockUnit || matchingStock[0]?.unitCode || comp.unit || 'PCS'
                  );
                  const compUnitFa = getUomShortLabelFa(comp.unit || 'PCS');
                  const stockUnitFa = getUomShortLabelFa(stockUnitCode);
                  const qtyNum = Math.max(1, Number(batchQty) || plannedQty);
                  const scrapMult = 1 + Math.max(0, Number(comp.scrapAllowancePercent || 0)) / 100;
                  const reqInStock = convertBomQuantityToStockQuantity(
                    qtyNum * Number(comp.quantityPerAssembly || 0) * scrapMult,
                    {
                      consumptionUnit: comp.unit || 'PCS',
                      stockUnit: stockUnitCode,
                      packSizeValue: comp.packSizeValue,
                      packSizeUnit: comp.packSizeUnit,
                      explicitFactor: comp.uomConversionFactor,
                    }
                  );

                  return (
                    <button
                      key={comp.id}
                      type="button"
                      onClick={() =>
                        applyBomComponentSelection(
                          comp,
                          materialSources,
                          activeOpIndex,
                          Number(batchQty) || plannedQty
                        )
                      }
                      className={`w-full text-right px-3 py-2 flex flex-wrap items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[var(--fiori-bg-selected)]'
                          : 'hover:bg-[var(--fiori-bg-hover)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono fiori-ltr-code font-semibold text-[var(--fiori-brand)]">
                            {comp.componentPartCode}
                          </span>
                          <span className="font-medium text-[var(--fiori-text-primary)] truncate">
                            {comp.componentPartName}
                          </span>
                          {comp.stageJoinedStepNumber ? (
                            <span className="text-[10px] font-mono text-[var(--fiori-text-secondary)]">
                              · گام {toPersianDigits(comp.stageJoinedStepNumber)}
                            </span>
                          ) : null}
                          {isStepMatch && (
                            <FioriObjectStatus tone="positive" size="sm" label="مربوط به این مرحله" />
                          )}
                        </div>
                        <div className="text-[11px] text-[var(--fiori-text-secondary)] flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums">
                          <span>
                            مصرف واحد: <strong className="font-mono">{formatNumber(comp.quantityPerAssembly)}</strong>{' '}
                            {compUnitFa}
                            {comp.scrapAllowancePercent > 0
                              ? ` (+${toPersianDigits(comp.scrapAllowancePercent)}٪ پرت)`
                              : ''}
                          </span>
                          <span>
                            نیاز این نوبت:{' '}
                            <strong className="font-mono text-[var(--fiori-text-primary)]">
                              {formatNumber(reqInStock.stockQty)} {stockUnitFa}
                            </strong>
                          </span>
                          {!reqInStock.conversion.isSameUnit && (
                            <span className="text-[var(--fiori-brand)]">{reqInStock.conversion.formulaFa}</span>
                          )}
                        </div>
                      </div>

                      <div className="text-left shrink-0 tabular-nums">
                        {matchingStock.length > 0 ? (
                          <div className="text-[11px] font-mono font-semibold text-[var(--fiori-positive)]">
                            موجود: {formatNumber(totalAvailStock)} {stockUnitFa}
                          </div>
                        ) : (
                          <FioriObjectStatus tone="critical" size="sm" label="ناموجود در انبار" />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {materialSources.length === 0 && (
            <FioriMessageStrip
              tone="warning"
              title="هیچ موجودی آزادی در انبار ثبت نشده است"
              compact
              actions={
                onNavigateToInventory ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onNavigateToInventory();
                    }}
                    className="sap-btn-emphasized px-2.5 py-1 text-[11px] cursor-pointer"
                  >
                    رفتن به ثبت رسید انبار (۱۰۱)
                  </button>
                ) : undefined
              }
            >
              برای بارگذاری مواد در ایستگاه، ابتدا از بخش انبارداری رسید ورود کالا یا کلاف را ثبت و قطعی نمایید.
            </FioriMessageStrip>
          )}

          {/* Row 3: Searchable Stock / Coil Source Picker */}
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="font-semibold text-[var(--fiori-text-primary)]">
                منبع موجودی انبار / کلاف (حواله اتمیک انبار) <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                جستجو بر اساس کد کالا، نام، شماره کلاف، بچ یا قرارداد
              </span>
            </div>
            <SearchableSelect
              options={sourceOptions}
              value={sourceBalanceId}
              onChange={val => {
                setSourceBalanceId(val);
                requestKeyRef.current = '';
              }}
              disabled={materialSources.length === 0}
              placeholder="انتخاب کلاف، رول یا موجودی آزاد از انبار..."
              searchPlaceholder="جستجوی کد، نام کالا، شماره کلاف یا قرارداد..."
              required
            />
            {selectedSource && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--fiori-text-secondary)] pt-0.5 tabular-nums">
                <span>
                  موجودی آزاد انتخاب‌شده:{' '}
                  <strong className="font-mono text-[var(--fiori-positive)]">
                    {formatNumber(selectedSource.quantityAvailable)} {sourceUnitFa}
                  </strong>
                  {selectedSource.weightKgAvailable > 0 && sourceUnitCode !== 'KG'
                    ? ` (${formatWeightKg(selectedSource.weightKgAvailable)})`
                    : ''}
                </span>
                <span>
                  انبار: <strong>{selectedSource.warehouseName}</strong>
                  {selectedSource.locationCode ? ` (${selectedSource.locationCode})` : ''}
                </span>
                {selectedSource.contractNumber && (
                  <span>
                    قرارداد: <strong className="font-mono fiori-ltr-code">{selectedSource.contractNumber}</strong>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Live UOM Conversion Preview Strip */}
          {activeConversionSummary && !activeConversionSummary.formulaFa.startsWith('هم‌واحد') && (
            <div className="px-3 py-2 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-info-bg)] border border-[var(--fiori-info-border)] flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums">
              <div className="flex items-center gap-1.5 text-[var(--fiori-text-primary)]">
                <ArrowLeftRight className="w-3.5 h-3.5 text-[var(--fiori-brand)] shrink-0" />
                <span>تبدیل خودکار واحد BOM به انبار:</span>
                <strong className="font-mono">
                  {formatNumber(activeConversionSummary.bomQty)} {getUomShortLabelFa(activeConversionSummary.bomUnit)}
                </strong>
                <span>⇄</span>
                <strong className="font-mono text-[var(--fiori-brand)]">
                  {formatNumber(activeConversionSummary.stockQty)} {getUomShortLabelFa(activeConversionSummary.stockUnit)}
                </strong>
              </div>
              <span className="text-[var(--fiori-text-secondary)]">{activeConversionSummary.formulaFa}</span>
            </div>
          )}

          {/* Row 4: Quantities (Batch Qty, Warehouse Deduct Qty, Weight Kg) */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="block font-semibold text-[var(--fiori-text-primary)]">
                {issueMode === 'PRIMARY_INPUT'
                  ? 'تعداد بارگذاری به صف ایستگاه (عدد) *'
                  : 'تعداد تولید پوشش‌داده‌شده (عدد) *'}
              </label>
              <input
                type="number"
                required
                min="1"
                step="any"
                value={batchQty}
                onChange={e => handleBatchQtyChange(e.target.value)}
                className="fiori-input w-full font-mono font-semibold tabular-nums"
                dir="ltr"
              />
            </div>

            <div className="space-y-1">
              <label className="block font-semibold text-[var(--fiori-text-primary)]">
                مقدار کسر از انبار ({sourceUnitFa})
              </label>
              <input
                type="number"
                min="0.001"
                step="any"
                value={sourceDeductQty}
                onChange={e => {
                  setSourceDeductQty(e.target.value);
                  if (sourceUnitCode === 'KG') setSourceWeightKg(e.target.value);
                  requestKeyRef.current = '';
                }}
                placeholder="محاسبه خودکار از BOM"
                className={`fiori-input w-full font-mono font-semibold tabular-nums ${
                  isDeductOverdraft
                    ? '!border-[var(--fiori-negative)] !bg-[var(--fiori-negative-bg)] !text-[var(--fiori-negative)]'
                    : ''
                }`}
                dir="ltr"
              />
              {isDeductOverdraft && (
                <div className="text-[10px] font-semibold text-[var(--fiori-negative)]">
                  بیشتر از موجودی آزاد ({formatNumber(maxAvailQty)} {sourceUnitFa})
                </div>
              )}
            </div>

            <div className="space-y-1">
              <label className="block font-semibold text-[var(--fiori-text-primary)]">
                وزن حواله (kg - اختیاری)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={sourceWeightKg}
                onChange={e => {
                  setSourceWeightKg(e.target.value);
                  requestKeyRef.current = '';
                }}
                placeholder="محاسبه خودکار"
                className={`fiori-input w-full font-mono tabular-nums ${
                  isWeightOverdraft
                    ? '!border-[var(--fiori-negative)] !bg-[var(--fiori-negative-bg)] !text-[var(--fiori-negative)]'
                    : ''
                }`}
                dir="ltr"
              />
              {isWeightOverdraft && (
                <div className="text-[10px] font-semibold text-[var(--fiori-negative)]">
                  بیشتر از وزن آزاد ({formatWeightKg(maxAvailKg)})
                </div>
              )}
            </div>
          </div>

          {/* Row 5: Operator & Notes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {operatorOptions.length > 0 && (
              <div className="space-y-1">
                <label className="block font-semibold text-[var(--fiori-text-primary)]">
                  اپراتور / تحویل‌گیرنده خط
                </label>
                <SearchableSelect
                  options={operatorOptions}
                  value={operatorId}
                  onChange={val => setOperatorId(val)}
                  placeholder="انتخاب اپراتور یا سرپرست خط..."
                  searchPlaceholder="جستجوی نام یا کد پرسنلی..."
                  allowClear
                />
              </div>
            )}
            <div className={operatorOptions.length > 0 ? 'space-y-1' : 'sm:col-span-2 space-y-1'}>
              <label className="block font-semibold text-[var(--fiori-text-primary)]">
                یادداشت / شماره برگ حواله (اختیاری)
              </label>
              <input
                type="text"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="مثلاً شماره حواله پای‌کار یا یادداشت شیفت..."
                className="fiori-input w-full"
              />
            </div>
          </div>
        </form>
      )}
    </FioriDialog>
  );
};
