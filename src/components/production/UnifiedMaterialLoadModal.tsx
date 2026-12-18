import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  Clock,
  Layers,
  Loader2,
  PackageCheck,
  PackagePlus,
  Scissors,
  SlidersHorizontal,
} from 'lucide-react';
import { AdvancedBomDefinition, BomComponentItem } from '../../types/bomAndParallelFlow';
import { Part } from '../../types/inventory';
import { formatNumber, formatWeightKg, toPersianDigits } from '../../utils/formatters';
import {
  convertBomQuantityToStockQuantity,
  getUomFullLabelFa,
  getUomShortLabelFa,
  isDiscreteCountUnit,
  normalizeUomCode,
  roundQuantityByUom,
} from '../../utils/uomConversion';
import { SearchableOption, SearchableSelect } from '../common/SearchableSelect';
import { FioriDialog, FioriMessageStrip, FioriObjectStatus } from '../fiori/ui';
import { useErpRouter } from '../../context/RouterContext';
import {
  CUTTING_PREFILL_STORAGE_KEY,
  type CuttingProgramPrefillPayload,
} from './CoilCuttingProgramView';
import { resolvePartDisplayName, usePartDisplayMode } from '../../utils/partNameDisplay';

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

interface IssuedMaterialRecord {
  id: string;
  documentNumber: string;
  postedAt: string | null;
  partId: string;
  partCode: string;
  partName: string;
  unitCode: string;
  quantity: number;
  weightKg: number;
  productionOperationId: string | null;
  notes?: string;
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
  moVersion?: number;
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

const JOINING_PROCESS_LABELS_FA: Record<string, string> = {
  RAW_BLANKING: 'برش و پانچ اولیه',
  SHEARING: 'برش رول / نواربری',
  STAMPING: 'پرسکاری و فرم‌دهی',
  SPOT_WELD: 'نقطه‌جوش',
  CO2_WELD: 'جوش CO2',
  WELDING: 'جوشکاری',
  ASSEMBLY: 'مونتاژ',
  COATING: 'رنگ / کاتافورز',
  FASTENING: 'پیچ و مهره / پرچ',
};

function matchOperationForBomComponent(
  comp: BomComponentItem,
  sortedOps: UnifiedLoadOperationOption[]
): UnifiedLoadOperationOption | null {
  if (sortedOps.length === 0) return null;
  const stageNo = Number(comp.stageJoinedStepNumber || 0);

  // 1. Exact stepNumber match
  if (stageNo > 0) {
    const exact = sortedOps.find(op => Number(op.stepNumber) === stageNo);
    if (exact) return exact;

    // 2. Match numeric suffix in stepCode (e.g. "OP-35" or "OP35" -> 35)
    const codeMatch = sortedOps.find(op => {
      const m = String(op.stepCode || '').match(/(\d+)/);
      return m ? Number(m[1]) === stageNo : false;
    });
    if (codeMatch) return codeMatch;
  }

  // 3. Semantic process match using joiningProcess / stageJoinedOperationName
  const proc = String(comp.joiningProcess || '').toUpperCase();
  const stageHint = String((comp as any).stageJoinedOperationName || '').toLowerCase();
  if (stageHint) {
    const nameMatch = sortedOps.find(op => op.stepName.toLowerCase().includes(stageHint));
    if (nameMatch) return nameMatch;
  }
  if (proc === 'SHEARING' || proc === 'RAW_BLANKING') {
    const found = sortedOps.find(op => /برش|نوار|پانچ|کلاف|slit|shear|blank/i.test(op.stepName));
    if (found) return found;
  }
  if (proc === 'SPOT_WELD' || proc === 'CO2_WELD' || proc === 'WELDING') {
    const found = sortedOps.find(op => /جوش|weld/i.test(op.stepName));
    if (found) return found;
  }
  if (proc === 'COATING') {
    const found = sortedOps.find(op => /رنگ|پوشش|کاتافورز|paint|coat/i.test(op.stepName));
    if (found) return found;
  }
  if (proc === 'ASSEMBLY' || proc === 'FASTENING') {
    const found = sortedOps.find(op => /مونتاژ|لاستیک|بسته‌بندی|assembly/i.test(op.stepName));
    if (found) return found;
  }

  // 4. Sequential fallback: step <= 10 -> first op, step >= 45 -> last op
  if (stageNo > 0 && stageNo <= 10) return sortedOps[0];
  if (stageNo >= 45) return sortedOps[sortedOps.length - 1];
  if (stageNo > 0 && stageNo <= sortedOps.length) return sortedOps[stageNo - 1];
  return sortedOps[0];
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
  moVersion: propMoVersion,
  initialInputQty = 0,
  targetOperation = null,
  operations: propOperations,
  operators: propOperators,
  defaultOperatorId,
  currentUser,
  onNavigateToInventory,
  onSuccess,
}) => {
  const router = useErpRouter();
  const [loadingData, setLoadingData] = useState(false);
  const { mode: partDisplayMode } = usePartDisplayMode();
  const displayMoPartName = resolvePartDisplayName({ partId, partCode, partName }, partDisplayMode);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [inlineSuccess, setInlineSuccess] = useState('');

  const [materialSources, setMaterialSources] = useState<UnifiedMaterialSourceOption[]>([]);
  const [catalogParts, setCatalogParts] = useState<Part[]>([]);
  const [matchedBom, setMatchedBom] = useState<AdvancedBomDefinition | null>(null);
  const [moOperations, setMoOperations] = useState<UnifiedLoadOperationOption[]>([]);
  const [moVersion, setMoVersion] = useState<number | undefined>(propMoVersion);
  const [issuedMaterials, setIssuedMaterials] = useState<IssuedMaterialRecord[]>([]);

  const [selectedOperationId, setSelectedOperationId] = useState<string>('');
  const [selectedBomCompId, setSelectedBomCompId] = useState<string>('');
  const [issueMode, setIssueMode] = useState<'PRIMARY_INPUT' | 'BOM_COMPONENT_ISSUE'>('PRIMARY_INPUT');
  const [sourceBalanceId, setSourceBalanceId] = useState<string>('');
  const [showAllSources, setShowAllSources] = useState<boolean>(false);
  const [showAdvancedRouting, setShowAdvancedRouting] = useState<boolean>(false);

  const [batchQty, setBatchQty] = useState<string>('100');
  const [sourceDeductQty, setSourceDeductQty] = useState<string>('');
  const [operatorId, setOperatorId] = useState<string>(defaultOperatorId || '');
  const [notes, setNotes] = useState<string>('');

  // Quick inline roll/pack converter when warehouse stock is ROLL (حلقه) and BOM didn't store packSizeValue yet
  const [inlinePackLengthMeters, setInlinePackLengthMeters] = useState<string>('50');
  const [inlineCmPerPiece, setInlineCmPerPiece] = useState<string>('');

  const requestKeyRef = useRef<string>('');

  const allOperations = useMemo(() => {
    if (moOperations.length > 0) return moOperations;
    if (propOperations && propOperations.length > 0) return propOperations;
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

  const bomComponents = useMemo(
    () => (matchedBom ? flattenBomComponents(matchedBom.components || []) : []),
    [matchedBom]
  );

  // Lookup live catalog part unit (always authoritative over stale BOM stockUnit)
  const getLiveStockUnit = useCallback(
    (
      comp: BomComponentItem,
      sourcesList: UnifiedMaterialSourceOption[],
      partsList: Part[]
    ): string => {
      const matchingSource = sourcesList.find(
        s =>
          s.partId === comp.componentPartId ||
          (comp.componentPartCode && s.partCode.toLowerCase() === comp.componentPartCode.toLowerCase())
      );
      if (matchingSource?.unitCode) return normalizeUomCode(matchingSource.unitCode);
      const catPart = partsList.find(
        p =>
          p.id === comp.componentPartId ||
          (comp.componentPartCode && p.code.toLowerCase() === comp.componentPartCode.toLowerCase())
      );
      if (catPart?.unit) return normalizeUomCode(catPart.unit);
      return normalizeUomCode(comp.stockUnit || comp.unit || 'PCS');
    },
    []
  );

  // Sum already-issued quantities & document numbers for each part on this MO
  const issuedByPartKey = useMemo(() => {
    const map = new Map<
      string,
      { qty: number; weightKg: number; unitCode: string; count: number; documentNumbers: string[] }
    >();
    for (const rec of issuedMaterials) {
      const keys = [rec.partId, rec.partCode?.toLowerCase()].filter(Boolean) as string[];
      for (const k of keys) {
        const prev = map.get(k) || {
          qty: 0,
          weightKg: 0,
          unitCode: rec.unitCode || 'PCS',
          count: 0,
          documentNumbers: [],
        };
        const docs =
          rec.documentNumber && !prev.documentNumbers.includes(rec.documentNumber)
            ? [...prev.documentNumbers, rec.documentNumber]
            : prev.documentNumbers;
        map.set(k, {
          qty: Math.round((prev.qty + Number(rec.quantity || 0)) * 1000) / 1000,
          weightKg: Math.round((prev.weightKg + Number(rec.weightKg || 0)) * 1000) / 1000,
          unitCode: rec.unitCode || prev.unitCode,
          count: prev.count + 1,
          documentNumbers: docs,
        });
      }
    }
    return map;
  }, [issuedMaterials]);

  const getIssuedForComp = useCallback(
    (comp: BomComponentItem) => {
      return (
        issuedByPartKey.get(comp.componentPartId) ||
        (comp.componentPartCode ? issuedByPartKey.get(comp.componentPartCode.toLowerCase()) : undefined) || {
          qty: 0,
          weightKg: 0,
          unitCode: 'PCS',
          count: 0,
          documentNumbers: [],
        }
      );
    },
    [issuedByPartKey]
  );

  // Ordered BOM components by stageJoinedStepNumber
  const orderedBomComponents = useMemo(() => {
    return [...bomComponents].sort(
      (a, b) => Number(a.stageJoinedStepNumber || 10) - Number(b.stageJoinedStepNumber || 10)
    );
  }, [bomComponents]);

  const selectedBomComponent = useMemo(
    () => bomComponents.find(c => c.id === selectedBomCompId) || null,
    [bomComponents, selectedBomCompId]
  );

  const selectedSource = useMemo(
    () => materialSources.find(s => s.id === sourceBalanceId) || null,
    [materialSources, sourceBalanceId]
  );

  // Determine whether a BOM component is missing roll/pack conversion configuration
  const needsRollPackConverter = (comp: BomComponentItem, stockUnit: string): boolean => {
    const bomUnit = normalizeUomCode(comp.unit || 'PCS');
    if (stockUnit !== 'ROLL') return false;
    if (bomUnit === 'ROLL') return false;
    const hasPack = Number(comp.packSizeValue || 0) > 0;
    const hasExplicitFactor = Number(comp.uomConversionFactor || 0) > 0 && Number(comp.uomConversionFactor) !== 1;
    return !hasPack && !hasExplicitFactor;
  };

  // Compute BOM requirement for a component for a given batch quantity
  const computeComponentRequirement = useCallback(
    (
      comp: BomComponentItem,
      qtyForBatch: number,
      sourcesList: UnifiedMaterialSourceOption[],
      partsList: Part[],
      customPackMeters?: number,
      customCmPerPiece?: number
    ) => {
      const stockUnit = getLiveStockUnit(comp, sourcesList, partsList);
      const bomUnit = normalizeUomCode(comp.unit || 'PCS');
      const qtyPerAssembly = Number(comp.quantityPerAssembly || 0);
      const explicitGrossKg = Number(comp.grossWeightKg || 0);
      const explicitNetKg = Number(comp.netWeightKg || 0);
      const scrapPct = Math.max(0, Number(comp.scrapAllowancePercent || 0));
      const scrapMult = 1 + scrapPct / 100;

      // If warehouse is ROLL and BOM lacked pack size, use inline helper if user supplied cm/piece & roll length
      if (needsRollPackConverter(comp, stockUnit)) {
        const cmPerPc =
          customCmPerPiece !== undefined && customCmPerPiece > 0
            ? customCmPerPiece
            : bomUnit === 'CM'
            ? qtyPerAssembly
            : bomUnit === 'M'
            ? qtyPerAssembly * 100
            : 0;
        const packM = customPackMeters && customPackMeters > 0 ? customPackMeters : 50;
        if (cmPerPc > 0 && packM > 0) {
          const totalCm = qtyForBatch * cmPerPc * scrapMult;
          const rolls = Math.round((totalCm / (packM * 100)) * 1000) / 1000;
          return {
            stockUnit,
            bomUnit,
            stockQty: rolls,
            bomQty: Math.round(totalCm * 100) / 100,
            needsRollSetup: true,
            formulaFa: `هر ۱ حلقه = ${toPersianDigits(packM)} متر (${toPersianDigits(packM * 100)} سانتی‌متر)`,
            isReliable: true,
          };
        }
        return {
          stockUnit,
          bomUnit,
          stockQty: 0,
          bomQty: roundQuantityByUom(qtyForBatch * qtyPerAssembly * scrapMult, bomUnit),
          needsRollSetup: true,
          formulaFa: 'واحد انبار «حلقه» است؛ طول مصرفی و متراژ هر حلقه را وارد کنید',
          isReliable: false,
        };
      }

      // Guard for KG sheet BOM lines where quantityPerAssembly was left at 1 blank while grossWeightKg carries the real kg/assembly (e.g. BOM-623014: qty=1, gross=0.32, scrap=3.1%)
      const isGrossAlreadyPerAssemblyKg =
        bomUnit === 'KG' &&
        stockUnit === 'KG' &&
        explicitGrossKg > 0 &&
        ((qtyPerAssembly === 1 && explicitGrossKg !== 1) ||
          (Math.abs(qtyPerAssembly - explicitGrossKg) <= 1e-6 && explicitGrossKg > explicitNetKg));

      // Guard for PCS->KG BOM lines where uomConversionFactor was left at 1 while grossWeightKg carries the kg weight
      const isGrossConversionMissingFactor =
        bomUnit === 'PCS' &&
        stockUnit === 'KG' &&
        (!comp.uomConversionFactor || Number(comp.uomConversionFactor) === 1) &&
        explicitGrossKg > 0 &&
        explicitGrossKg !== 1;

      const grossAlreadyIncludesScrap =
        explicitGrossKg > 0 && explicitNetKg > 0 && explicitGrossKg > explicitNetKg + 1e-6 && scrapPct > 0;

      const effectiveScrapMult = isGrossAlreadyPerAssemblyKg || (isGrossConversionMissingFactor && grossAlreadyIncludesScrap)
        ? 1
        : scrapMult;

      const effectiveExplicitFactor = isGrossConversionMissingFactor
        ? explicitGrossKg / Math.max(1e-6, qtyPerAssembly)
        : comp.uomConversionFactor;

      const rawBomQty = isGrossAlreadyPerAssemblyKg
        ? Math.max(0, qtyForBatch) * explicitGrossKg
        : Math.max(0, qtyForBatch) * qtyPerAssembly * effectiveScrapMult;

      const converted = convertBomQuantityToStockQuantity(rawBomQty, {
        consumptionUnit: bomUnit,
        stockUnit,
        packSizeValue: comp.packSizeValue,
        packSizeUnit: comp.packSizeUnit,
        explicitFactor: effectiveExplicitFactor,
      });

      const roundedStockQty = roundQuantityByUom(converted.stockQty, converted.stockUnit);
      const roundedBomQty = roundQuantityByUom(rawBomQty, bomUnit);

      return {
        stockUnit: converted.stockUnit,
        bomUnit,
        stockQty: roundedStockQty,
        bomQty: roundedBomQty,
        needsRollSetup: false,
        formulaFa: converted.conversion.formulaFa,
        isReliable: true,
      };
    },
    [getLiveStockUnit]
  );

  // Select a BOM component row and intelligently configure step, mode, stock source, and deduction qty
  const selectBomComponent = useCallback(
    (
      comp: BomComponentItem,
      sourcesList: UnifiedMaterialSourceOption[],
      partsList: Part[],
      opsList: UnifiedLoadOperationOption[],
      qtyForBatch: number,
      issuedLookup?: Map<string, { qty: number; weightKg: number; unitCode: string; count: number }>
    ) => {
      setSelectedBomCompId(comp.id);
      setShowAllSources(false);
      setError('');
      requestKeyRef.current = '';

      // 1. Auto-select matching routing operation
      const matchedOp = matchOperationForBomComponent(comp, opsList);
      if (matchedOp) {
        setSelectedOperationId(matchedOp.id);
      }

      // 2. Auto-select issueMode: PRIMARY_INPUT for step 1 primary blanking sheet OR whenever step 1 currently has 0 station WIP
      const firstOp = opsList[0];
      const firstOpStepNum = firstOp ? Number(firstOp.stepNumber || 10) : 10;
      const isOnFirstOp = Boolean(firstOp && matchedOp && matchedOp.id === firstOp.id);
      const firstOpNeedsCharge = Number(firstOp?.availableStationQty || 0) <= 0;
      const isPrimarySheet =
        isOnFirstOp &&
        Number(comp.stageJoinedStepNumber || firstOpStepNum) <= firstOpStepNum &&
        (comp.componentType === 'RAW_SHEET' ||
          getLiveStockUnit(comp, sourcesList, partsList) === 'KG' ||
          firstOpNeedsCharge);
      setIssueMode(isPrimarySheet ? 'PRIMARY_INPUT' : 'BOM_COMPONENT_ISSUE');

      // 3. Pick best matching stock balance for this BOM component
      const matchingSources = sourcesList
        .filter(
          s =>
            s.partId === comp.componentPartId ||
            (comp.componentPartCode && s.partCode.toLowerCase() === comp.componentPartCode.toLowerCase())
        )
        .sort((a, b) => (b.quantityAvailable || 0) - (a.quantityAvailable || 0));

      const bestSource = matchingSources[0] || null;
      setSourceBalanceId(bestSource ? bestSource.id : '');

      // 4. Calculate remaining needed quantity in LIVE warehouse unit
      const stockUnit = getLiveStockUnit(comp, sourcesList, partsList);
      const bomUnit = normalizeUomCode(comp.unit || 'PCS');
      if (needsRollPackConverter(comp, stockUnit)) {
        setInlineCmPerPiece(
          bomUnit === 'CM'
            ? String(comp.quantityPerAssembly || '')
            : bomUnit === 'M'
            ? String((comp.quantityPerAssembly || 0) * 100)
            : ''
        );
      }

      const req = computeComponentRequirement(comp, qtyForBatch, sourcesList, partsList);
      const alreadyIssued =
        issuedLookup?.get(comp.componentPartId)?.qty ??
        (comp.componentPartCode ? issuedLookup?.get(comp.componentPartCode.toLowerCase())?.qty : undefined) ??
        0;

      if (req.isReliable && req.stockQty > 0) {
        const discreteStock = isDiscreteCountUnit(req.stockUnit);
        const remainingNeed = discreteStock
          ? Math.max(0, Math.ceil(req.stockQty - alreadyIssued - 1e-6))
          : Math.max(0, Math.round((req.stockQty - alreadyIssued) * 1000) / 1000);
        // If this BOM item is already 100% allocated to this MO, leave qty empty so the user
        // does not accidentally double-issue on reload; otherwise suggest only the remaining shortfall.
        if (alreadyIssued > 0 && remainingNeed <= 0) {
          setSourceDeductQty('');
        } else {
          const suggested = remainingNeed > 0 ? remainingNeed : req.stockQty;
          const capped = bestSource ? Math.min(suggested, bestSource.quantityAvailable) : suggested;
          const formatted = discreteStock
            ? Math.max(0, Math.floor(capped + 1e-6))
            : Math.round(capped * 1000) / 1000;
          setSourceDeductQty(formatted > 0 ? String(formatted) : '');
        }
      } else {
        setSourceDeductQty('');
      }
    },
    [computeComponentRequirement, getLiveStockUnit]
  );

  // Fetch all fresh data (material sources, parts, BOMs, MO detail + issuedMaterials)
  const fetchModalData = useCallback(
    async (keepCurrentSelection = false) => {
      if (!moId) return;
      if (!keepCurrentSelection) setLoadingData(true);
      setError('');

      try {
        const [sourcesRes, partsRes, bomsRes, moDetailRes] = await Promise.all([
          fetch('/api/wip/material-sources')
            .then(r => r.json())
            .catch(() => ({ success: false, data: [] })),
          fetch('/api/parts')
            .then(r => r.json())
            .catch(() => ({ success: false, data: [] })),
          fetch('/api/production/boms')
            .then(r => r.json())
            .catch(() => ({ success: false, data: [] })),
          fetch(`/api/wip/manufacturing-orders/${encodeURIComponent(moId)}`)
            .then(r => r.json())
            .catch(() => ({ success: false, data: null })),
        ]);

        const sources: UnifiedMaterialSourceOption[] =
          sourcesRes?.success && Array.isArray(sourcesRes.data) ? sourcesRes.data : [];
        const parts: Part[] = partsRes?.success && Array.isArray(partsRes.data) ? partsRes.data : [];
        const boms: AdvancedBomDefinition[] =
          bomsRes?.success && Array.isArray(bomsRes.data) ? bomsRes.data : [];

        setMaterialSources(sources);
        setCatalogParts(parts);

        let opsList: UnifiedLoadOperationOption[] = propOperations || [];
        const fetchedIssued: IssuedMaterialRecord[] = [];
        if (moDetailRes?.success && moDetailRes?.data) {
          if (moDetailRes.data.version != null && Number.isFinite(Number(moDetailRes.data.version))) {
            setMoVersion(Number(moDetailRes.data.version));
          }
          if (Array.isArray(moDetailRes.data.operations) && moDetailRes.data.operations.length > 0) {
            opsList = moDetailRes.data.operations.map((o: any) => ({
              id: o.id,
              stepNumber: Number(o.stepNumber || 10),
              stepCode: o.stepCode || `OP-${o.stepNumber || 10}`,
              stepName: o.stepName || o.operationName || `مرحله ${o.stepNumber}`,
              availableStationQty: Number(o.waitingInputQty || 0) + Number(o.inProgressQty || 0),
              version: Number(o.version ?? 1),
            }));
            setMoOperations(opsList);
          }
          if (Array.isArray(moDetailRes.data.issuedMaterials)) {
            fetchedIssued.push(...moDetailRes.data.issuedMaterials);
          }
        }
        setIssuedMaterials(fetchedIssued);

        // Build immediate issued lookup map for initial auto-selection
        const issuedMap = new Map<string, { qty: number; weightKg: number; unitCode: string; count: number }>();
        for (const rec of fetchedIssued) {
          const keys = [rec.partId, rec.partCode?.toLowerCase()].filter(Boolean) as string[];
          for (const k of keys) {
            const prev = issuedMap.get(k) || { qty: 0, weightKg: 0, unitCode: rec.unitCode || 'PCS', count: 0 };
            issuedMap.set(k, {
              qty: Math.round((prev.qty + Number(rec.quantity || 0)) * 1000) / 1000,
              weightKg: Math.round((prev.weightKg + Number(rec.weightKg || 0)) * 1000) / 1000,
              unitCode: rec.unitCode || prev.unitCode,
              count: prev.count + 1,
            });
          }
        }

        const sortedOps = [...(opsList.length > 0 ? opsList : targetOperation ? [targetOperation] : [])].sort(
          (a, b) => a.stepNumber - b.stepNumber
        );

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

        const flatComps = foundBom
          ? [...flattenBomComponents(foundBom.components || [])].sort(
              (a, b) => Number(a.stageJoinedStepNumber || 10) - Number(b.stageJoinedStepNumber || 10)
            )
          : [];

        const defaultPlanQty = Math.max(1, Math.round(plannedQty) || 100);
        if (!keepCurrentSelection) {
          setBatchQty(String(defaultPlanQty));
        }

        const effectiveBatchQty = keepCurrentSelection ? Math.max(1, Number(batchQty) || defaultPlanQty) : defaultPlanQty;

        if (flatComps.length > 0) {
          // Prefer targetOperation's unallocated component if clicked directly on that step, else first unallocated BOM item
          const isUnallocated = (c: BomComponentItem) => {
            const iss =
              issuedMap.get(c.componentPartId)?.qty ??
              issuedMap.get(c.componentPartCode?.toLowerCase() || '')?.qty ??
              0;
            return iss <= 0;
          };
          let nextComp = targetOperation
            ? flatComps.find(c => {
                const matched = matchOperationForBomComponent(c, sortedOps);
                return matched?.id === targetOperation.id && isUnallocated(c);
              })
            : undefined;
          if (!nextComp) {
            nextComp = flatComps.find(isUnallocated);
          }
          if (!nextComp && targetOperation) {
            nextComp = flatComps.find(c => matchOperationForBomComponent(c, sortedOps)?.id === targetOperation.id);
          }
          if (!nextComp) {
            nextComp = flatComps[0];
          }
          selectBomComponent(nextComp, sources, parts, sortedOps, effectiveBatchQty, issuedMap);
        } else {
          setSelectedBomCompId('');
          setSelectedOperationId(targetOperation?.id || sortedOps[0]?.id || '');
          setIssueMode('PRIMARY_INPUT');
          setSourceBalanceId(sources[0]?.id || '');
          setSourceDeductQty('');
        }
      } finally {
        setLoadingData(false);
      }
    },
    [moId, partId, partCode, plannedQty, propOperations, targetOperation, selectBomComponent, batchQty]
  );

  useEffect(() => {
    if (!isOpen || !moId) return;
    setInlineSuccess('');
    setNotes('');
    setShowAdvancedRouting(false);
    setMoVersion(propMoVersion);
    setOperatorId(defaultOperatorId || propOperators?.[0]?.id || '');
    requestKeyRef.current = '';
    fetchModalData(false);
  }, [isOpen, moId, partId, partCode]);

  // Reset idempotency key whenever reload inputs change so supplementary loads always use a fresh key
  useEffect(() => {
    requestKeyRef.current = '';
  }, [sourceBalanceId, sourceDeductQty, batchQty, selectedOperationId, issueMode, selectedBomCompId]);

  // Live requirement for currently selected BOM item
  const activeReqSummary = useMemo(() => {
    if (!selectedBomComponent) return null;
    const qtyNum = Math.max(1, Number(batchQty) || plannedQty || 1);
    return computeComponentRequirement(
      selectedBomComponent,
      qtyNum,
      materialSources,
      catalogParts,
      Number(inlinePackLengthMeters) || 50,
      Number(inlineCmPerPiece) || 0
    );
  }, [
    selectedBomComponent,
    batchQty,
    plannedQty,
    materialSources,
    catalogParts,
    inlinePackLengthMeters,
    inlineCmPerPiece,
    computeComponentRequirement,
  ]);

  // Recalculate suggested deduction when user changes batchQty
  const handleBatchQtyChange = (nextVal: string) => {
    setBatchQty(nextVal);
    requestKeyRef.current = '';
    if (!selectedBomComponent) return;
    const qtyNum = Number(nextVal);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) return;
    const req = computeComponentRequirement(
      selectedBomComponent,
      qtyNum,
      materialSources,
      catalogParts,
      Number(inlinePackLengthMeters) || 50,
      Number(inlineCmPerPiece) || 0
    );
    if (req.isReliable && req.stockQty > 0) {
      setSourceDeductQty(String(req.stockQty));
    }
  };

  // Apply inline roll/meter calculator directly into sourceDeductQty
  const applyInlineRollCalculator = (nextCmStr: string, nextRollMetersStr: string) => {
    setInlineCmPerPiece(nextCmStr);
    setInlinePackLengthMeters(nextRollMetersStr);
    requestKeyRef.current = '';
    const cmVal = Number(nextCmStr);
    const metersVal = Number(nextRollMetersStr);
    const qtyNum = Math.max(1, Number(batchQty) || plannedQty || 1);
    const scrapMult = selectedBomComponent
      ? 1 + Math.max(0, Number(selectedBomComponent.scrapAllowancePercent || 0)) / 100
      : 1;
    if (cmVal > 0 && metersVal > 0) {
      const rolls = Math.round(((qtyNum * cmVal * scrapMult) / (metersVal * 100)) * 1000) / 1000;
      setSourceDeductQty(String(rolls));
    }
  };

  // Focused stock source options: show ONLY matching BOM part by default unless user checks "نمایش سایر اقلام"
  const filteredMaterialSources = useMemo(() => {
    if (!selectedBomComponent || showAllSources) return materialSources;
    const matches = materialSources.filter(
      s =>
        s.partId === selectedBomComponent.componentPartId ||
        (selectedBomComponent.componentPartCode &&
          s.partCode.toLowerCase() === selectedBomComponent.componentPartCode.toLowerCase())
    );
    return matches;
  }, [materialSources, selectedBomComponent, showAllSources]);

  const sourceOptions = useMemo<SearchableOption[]>(() => {
    const compPartId = selectedBomComponent?.componentPartId;
    const compPartCode = selectedBomComponent?.componentPartCode?.toLowerCase();
    const ordered = [...filteredMaterialSources].sort((a, b) => {
      const aMatch =
        compPartId && (a.partId === compPartId || (compPartCode && a.partCode.toLowerCase() === compPartCode)) ? 0 : 1;
      const bMatch =
        compPartId && (b.partId === compPartId || (compPartCode && b.partCode.toLowerCase() === compPartCode)) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return (b.quantityAvailable || 0) - (a.quantityAvailable || 0);
    });

    return ordered.map(src => {
      const coilLabel = src.coilId || src.coilPackNumber || src.coilNumber;
      const isBomMatch =
        Boolean(compPartId) &&
        (src.partId === compPartId || (compPartCode && src.partCode.toLowerCase() === compPartCode));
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
        badge: `${formatNumber(src.quantityAvailable)} ${unitFa}${isBomMatch ? ' · مطابق BOM' : ''}`,
        badgeColor: isBomMatch
          ? 'bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border border-[var(--fiori-positive-border)]'
          : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border border-[var(--fiori-border-subtle)]',
      };
    });
  }, [filteredMaterialSources, selectedBomComponent]);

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

  // Live stock unit & overdraft check (STRICT: only check weight when unit IS KG!)
  const sourceUnitCode = normalizeUomCode(
    selectedSource?.unitCode ||
      selectedSource?.unitSymbol ||
      (selectedBomComponent ? getLiveStockUnit(selectedBomComponent, materialSources, catalogParts) : 'PCS')
  );
  const sourceUnitFa = getUomShortLabelFa(sourceUnitCode);
  const isMassSource = sourceUnitCode === 'KG';

  const parsedBatchQty = Number(batchQty) || 0;
  const parsedDeductQty = Number(sourceDeductQty) || 0;
  const maxAvailQty = Number(selectedSource?.quantityAvailable ?? 0);
  const isDeductOverdraft =
    Boolean(selectedSource) && Number.isFinite(parsedDeductQty) && parsedDeductQty > maxAvailQty + 0.001;

  const canSubmit =
    !submitting &&
    !loadingData &&
    Boolean(selectedSource) &&
    parsedBatchQty > 0 &&
    parsedDeductQty > 0 &&
    !isDeductOverdraft;

  // Allocation progress across BOM items
  const bomAllocationStats = useMemo(() => {
    const total = orderedBomComponents.length;
    let allocated = 0;
    for (const c of orderedBomComponents) {
      if (getIssuedForComp(c).qty > 0) allocated++;
    }
    return { total, allocated };
  }, [orderedBomComponents, getIssuedForComp]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInlineSuccess('');

    if (!selectedSource) {
      setError('لطفاً منبع موجودی انبار را انتخاب کنید.');
      return;
    }
    if (!Number.isFinite(parsedBatchQty) || parsedBatchQty <= 0) {
      setError('تعداد تولید هدف باید بزرگ‌تر از صفر باشد.');
      return;
    }
    if (!Number.isFinite(parsedDeductQty) || parsedDeductQty <= 0) {
      setError(`لطفاً مقدار حواله از انبار را به «${sourceUnitFa}» وارد کنید.`);
      return;
    }
    if (isDeductOverdraft) {
      setError(
        `مقدار حواله (${formatNumber(parsedDeductQty)} ${sourceUnitFa}) از موجودی آزاد انبار (${formatNumber(
          maxAvailQty
        )} ${sourceUnitFa}) بیشتر است.`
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
      // Only send sourceWeightKg when the source material is actually weight-based (KG)!
      const effectiveWeightKg = isMassSource ? parsedDeductQty : undefined;

      const res = await fetch(`/api/wip/manufacturing-orders/${encodeURIComponent(moId)}/load-material`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': requestKeyRef.current,
        },
        body: JSON.stringify({
          operationId: activeOperation?.id || undefined,
          quantity: parsedBatchQty,
          sourceStockBalanceId: selectedSource.id,
          sourceDeductQty: parsedDeductQty,
          sourceWeightKg: effectiveWeightKg,
          issueMode,
          bomComponentId: selectedBomComponent?.id || undefined,
          createdByUserId: operatorId || currentUser?.uid || undefined,
          operatorName: chosenOpObj?.fullName || currentUser?.displayName || undefined,
          notes:
            notes.trim() ||
            (selectedBomComponent
              ? `حواله ${formatNumber(parsedDeductQty)} ${sourceUnitFa} از ${selectedBomComponent.componentPartCode} به مرحله ${
                  activeOperation?.stepCode || 'خط تولید'
                }`
              : undefined),
          expectedVersion: moVersion,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        requestKeyRef.current = '';
        if (res.status === 409 || json.conflict) {
          await fetchModalData(true);
        }
        throw new Error(json.error || 'خطا در ثبت حواله و بارگذاری مواد');
      }

      if (json.data?.version != null && Number.isFinite(Number(json.data.version))) {
        setMoVersion(Number(json.data.version));
      }
      if (Array.isArray(json.data?.operations) && json.data.operations.length > 0) {
        setMoOperations(
          json.data.operations.map((o: any) => ({
            id: o.id,
            stepNumber: Number(o.stepNumber || 10),
            stepCode: o.stepCode || `OP-${o.stepNumber || 10}`,
            stepName: o.stepName || o.operationName || `مرحله ${o.stepNumber}`,
            availableStationQty: Number(o.waitingInputQty || 0) + Number(o.inProgressQty || 0),
            version: Number(o.version ?? 1),
          })),
        );
      }

      requestKeyRef.current = '';
      const successMsg =
        json.message ||
        `حواله ${formatNumber(parsedDeductQty)} ${sourceUnitFa} از «${selectedSource.partName}» با موفقیت به دستور ساخت ${moNumber} تخصیص داده شد.`;
      setInlineSuccess(successMsg);
      setNotes('');

      // Notify parent to refresh background MO/WIP tables while keeping modal open for next BOM item!
      await onSuccess(successMsg);
      await fetchModalData(true);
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
      title={`تخصیص و بارگذاری مواد اولیه (حواله ۲۶۱) — ${moNumber}`}
      subtitle={`${displayMoPartName} (${partCode}) · برنامه دستور کار: ${formatNumber(plannedQty)} عدد${
        bomAllocationStats.total > 0
          ? ` · وضعیت BOM: ${toPersianDigits(bomAllocationStats.allocated)} از ${toPersianDigits(
              bomAllocationStats.total
            )} قلم تخصیص‌یافته`
          : ''
      }`}
      icon={<PackagePlus className="w-4 h-4" />}
      tone="brand"
      size="xl"
      disableClose={submitting}
      footer={
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] text-[var(--fiori-text-secondary)]">
            {selectedBomComponent
              ? `قلم فعال: ${selectedBomComponent.componentPartCode} — ${resolvePartDisplayName(
                  {
                    partId: selectedBomComponent.componentPartId,
                    partCode: selectedBomComponent.componentPartCode,
                    partName: selectedBomComponent.componentPartName,
                  },
                  partDisplayMode,
                )} (${
                  issueMode === 'PRIMARY_INPUT' ? 'ورودی اصلی خط + شارژ صف' : 'حواله مصرفی جزء BOM'
                })`
              : 'یک قلم از چک‌لیست BOM بالا انتخاب کنید و حواله آن را ثبت نمایید.'}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {(issuedMaterials.length > 0 || Boolean(inlineSuccess)) && (
              <button
                type="button"
                onClick={() => {
                  const selIssued = selectedBomComponent ? getIssuedForComp(selectedBomComponent) : null;
                  const firstDoc =
                    selIssued?.documentNumbers[0] || issuedMaterials[0]?.documentNumber || null;
                  const prefill: CuttingProgramPrefillPayload = {
                    partId,
                    partCode,
                    partName,
                    targetQty: plannedQty,
                    manufacturingOrderId: moId,
                    manufacturingOrderNumber: moNumber,
                    rawMaterialPartId: selectedBomComponent?.componentPartId || issuedMaterials[0]?.partId || null,
                    rawMaterialCode: selectedBomComponent?.componentPartCode || issuedMaterials[0]?.partCode || undefined,
                    warehouseIssueDocNumber: firstDoc,
                    warehouseIssuedWeightKg: selIssued?.weightKg || issuedMaterials[0]?.weightKg || null,
                    materialAlreadyIssuedOnMo: true,
                    sourceLabel: `بارگذاری مواد (${moNumber})`,
                  };
                  try {
                    window.sessionStorage.setItem(CUTTING_PREFILL_STORAGE_KEY, JSON.stringify(prefill));
                  } catch {
                    // ignore
                  }
                  onClose();
                  router.navigate({
                    tab: 'production',
                    productionViewMode: 'ERP_WORKBENCH',
                    productionModuleTab: 'COIL_CUTTING_PROGRAM',
                  });
                }}
                className="sap-btn-standard px-3 py-1.5 text-xs text-[#b45309] border-[#f5d38c] bg-[#fffbf2] hover:bg-[#fef3c7] inline-flex items-center gap-1.5 cursor-pointer"
                title="صدور یا مشاهده برنامه برشکاری (FR-023) متصل به همین دستور ساخت و رول بارگذاری‌شده بدون کسر مجدد از انبار"
              >
                <Scissors className="w-3.5 h-3.5" />
                <span>برنامه برشکاری (FR-023)</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="sap-btn-standard px-3.5 py-1.5 text-xs cursor-pointer"
            >
              {inlineSuccess ? 'اتمام و بستن' : 'بستن'}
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
                  ? 'در حال ثبت حواله ۲۶۱...'
                  : selectedSource && parsedDeductQty > 0
                  ? `ثبت حواله (${formatNumber(parsedDeductQty)} ${sourceUnitFa})`
                  : 'ثبت تخصیص این قلم'}
              </span>
            </button>
          </div>
        </div>
      }
    >
      {loadingData ? (
        <div className="py-12 flex items-center justify-center gap-2 text-xs text-[var(--fiori-text-secondary)]">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--fiori-brand)]" />
          <span>در حال بارگذاری چک‌لیست BOM، حواله‌های ثبت‌شده و موجودی انبار...</span>
        </div>
      ) : (
        <form id="unified-bom-material-load-form" onSubmit={handleSubmit} className="space-y-4 text-xs">
          {inlineSuccess && (
            <FioriMessageStrip tone="success" compact onClose={() => setInlineSuccess('')}>
              {inlineSuccess}
            </FioriMessageStrip>
          )}
          {error && (
            <FioriMessageStrip tone="error" compact onClose={() => setError('')}>
              {error}
            </FioriMessageStrip>
          )}

          {/* STEP 1: Interactive BOM Allocation Checklist Table */}
          <div className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-hidden bg-[var(--fiori-bg-surface)]">
            <div className="px-3 py-2 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-[var(--fiori-text-primary)]">
                <Layers className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                <span>۱. چک‌لیست اقلام موردنیاز BOM این دستور کار ({partCode})</span>
                {matchedBom && (
                  <span className="text-[11px] font-normal text-[var(--fiori-text-secondary)]">
                    · هر قلم را انتخاب کرده و حواله انبار آن را ثبت کنید
                  </span>
                )}
              </div>
              {selectedBomComponent && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedBomCompId('');
                    setShowAllSources(true);
                    setSourceDeductQty('');
                  }}
                  className="text-[11px] text-[var(--fiori-brand)] hover:underline cursor-pointer"
                >
                  حواله کالای آزاد خارج از BOM
                </button>
              )}
            </div>

            {orderedBomComponents.length === 0 ? (
              <div className="p-3 text-[11px] text-[var(--fiori-text-secondary)]">
                برای قطعه <span className="font-mono fiori-ltr-code">{partCode}</span> هنوز ساختار BOM تعریف نشده است؛ می‌توانید کالای موردنظر را مستقیم از فهرست انبار پایین انتخاب کنید.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs border-collapse">
                  <thead>
                    <tr className="bg-[var(--fiori-bg-subtle)]/70 border-b border-[var(--fiori-border-subtle)] text-[11px] text-[var(--fiori-text-secondary)]">
                      <th className="py-2 px-3 font-semibold">قلم ماده اولیه و مرحله مصرف</th>
                      <th className="py-2 px-3 font-semibold">نیاز کل دستور کار</th>
                      <th className="py-2 px-3 font-semibold">تخصیص‌یافته به این MO</th>
                      <th className="py-2 px-3 font-semibold">موجودی آزاد انبار</th>
                      <th className="py-2 px-3 font-semibold text-center">انتخاب</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                    {orderedBomComponents.map(comp => {
                      const isSelected = selectedBomCompId === comp.id;
                      const matchingStock = materialSources.filter(
                        s =>
                          s.partId === comp.componentPartId ||
                          (comp.componentPartCode &&
                            s.partCode.toLowerCase() === comp.componentPartCode.toLowerCase())
                      );
                      const totalAvailStock = matchingStock.reduce((s, b) => s + (b.quantityAvailable || 0), 0);
                      const stockUnitCode = getLiveStockUnit(comp, materialSources, catalogParts);
                      const stockUnitFa = getUomShortLabelFa(stockUnitCode);
                      const req = computeComponentRequirement(
                        comp,
                        Math.max(1, plannedQty),
                        materialSources,
                        catalogParts
                      );
                      const issued = getIssuedForComp(comp);
                      const matchedOp = matchOperationForBomComponent(comp, sortedOperations);
                      const isFulfilled = req.isReliable && req.stockQty > 0 && issued.qty >= req.stockQty - 0.01;
                      const isAllocatedUnverified = !req.isReliable && issued.qty > 0;
                      const isAllocated = isFulfilled || isAllocatedUnverified;
                      const isPartiallyIssued = issued.qty > 0 && !isAllocated;
                      const issuedUnitFa = getUomShortLabelFa(issued.count > 0 ? issued.unitCode : stockUnitCode);
                      const procFa =
                        JOINING_PROCESS_LABELS_FA[String(comp.joiningProcess || '').toUpperCase()] || '';

                      return (
                        <tr
                          key={comp.id}
                          onClick={() =>
                            selectBomComponent(
                              comp,
                              materialSources,
                              catalogParts,
                              sortedOperations,
                              Math.max(1, plannedQty),
                              issuedByPartKey
                            )
                          }
                          className={`transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-[var(--fiori-bg-selected)]'
                              : isAllocated
                              ? 'bg-[var(--fiori-positive-bg)]/35 hover:bg-[var(--fiori-positive-bg)]/60'
                              : 'hover:bg-[var(--fiori-bg-hover)]'
                          }`}
                        >
                          <td className="py-2.5 px-3">
                            <div className="flex items-start gap-2">
                              <span className="mt-0.5 shrink-0" title={isAllocated ? 'تخصیص داده شده در انبار' : isPartiallyIssued ? 'تخصیص ناقص' : 'هنوز تخصیص داده نشده'}>
                                {isAllocated ? (
                                  <CheckCircle2 className="w-4 h-4 text-[var(--fiori-positive)]" />
                                ) : isPartiallyIssued ? (
                                  <Clock className="w-4 h-4 text-[var(--fiori-critical)]" />
                                ) : (
                                  <Circle className="w-4 h-4 text-[var(--fiori-border-input)]" />
                                )}
                              </span>
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-mono fiori-ltr-code font-bold text-[var(--fiori-brand)]">
                                    {comp.componentPartCode}
                                  </span>
                                  <span className="font-semibold text-[var(--fiori-text-primary)]">
                                    {resolvePartDisplayName(
                                      {
                                        partId: comp.componentPartId,
                                        partCode: comp.componentPartCode,
                                        partName: comp.componentPartName,
                                      },
                                      partDisplayMode,
                                    )}
                                  </span>
                                </div>
                                <div className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5 flex items-center gap-2 flex-wrap">
                                  {comp.stageJoinedStepNumber ? (
                                    <span>
                                      گام {toPersianDigits(comp.stageJoinedStepNumber)}
                                      {procFa ? ` (${procFa})` : ''}
                                    </span>
                                  ) : null}
                                  {matchedOp && (
                                    <span className="text-[var(--fiori-text-muted)]">
                                      ← ایستگاه {matchedOp.stepCode} ({matchedOp.stepName})
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="py-2.5 px-3 tabular-nums">
                            {req.isReliable ? (
                              <div>
                                <div className="font-mono font-bold text-[var(--fiori-text-primary)]">
                                  {formatNumber(req.stockQty)} {stockUnitFa}
                                </div>
                                <div className="text-[10px] text-[var(--fiori-text-secondary)]">
                                  واحد BOM: {formatNumber(comp.quantityPerAssembly)}{' '}
                                  {getUomShortLabelFa(comp.unit || 'PCS')}
                                  {comp.scrapAllowancePercent > 0
                                    ? isDiscreteCountUnit(req.stockUnit)
                                      ? ` (+${toPersianDigits(comp.scrapAllowancePercent)}٪ پرت ← گرد به عدد صحیح)`
                                      : ` (+${toPersianDigits(comp.scrapAllowancePercent)}٪ پرت)`
                                    : ''}
                                </div>
                              </div>
                            ) : (
                              <div>
                                <span className={`text-[11px] font-semibold ${isAllocated ? 'text-[var(--fiori-text-secondary)]' : 'text-[var(--fiori-critical)]'}`}>
                                  {isAllocated ? 'تخصیص بر اساس حلقه' : 'نیاز به تعیین متراژ حلقه'}
                                </span>
                                <div className="text-[10px] text-[var(--fiori-text-secondary)]">
                                  واحد انبار: {stockUnitFa}
                                </div>
                              </div>
                            )}
                          </td>

                          <td className="py-2.5 px-3 tabular-nums">
                            {isAllocated ? (
                              <div className="space-y-0.5">
                                <div className="inline-flex items-center gap-1 text-[11px] font-bold text-[var(--fiori-positive)]">
                                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                  <span>{isFulfilled ? 'تخصیص کامل' : 'تخصیص داده شده'}</span>
                                </div>
                                <div className="text-[11px] font-mono font-semibold text-[var(--fiori-text-primary)]">
                                  {formatNumber(issued.qty)} {issuedUnitFa}
                                </div>
                                {issued.documentNumbers.length > 0 && (
                                  <div className="text-[10px] font-mono text-[var(--fiori-text-muted)] fiori-ltr-code truncate max-w-[165px]" title={issued.documentNumbers.join(' , ')}>
                                    سند: {issued.documentNumbers[0]}
                                    {issued.documentNumbers.length > 1 ? ` (+${toPersianDigits(issued.documentNumbers.length - 1)})` : ''}
                                  </div>
                                )}
                              </div>
                            ) : isPartiallyIssued ? (
                              <div className="space-y-0.5">
                                <FioriObjectStatus tone="critical" size="sm" label="تخصیص ناقص" />
                                <div className="text-[11px] font-mono text-[var(--fiori-text-primary)]">
                                  {formatNumber(issued.qty)} {issuedUnitFa}
                                </div>
                                {issued.documentNumbers.length > 0 && (
                                  <div className="text-[10px] font-mono text-[var(--fiori-text-muted)] fiori-ltr-code truncate max-w-[165px]">
                                    {issued.documentNumbers[0]}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-[11px] text-[var(--fiori-text-muted)]">
                                ۰ {stockUnitFa} (منتظر حواله)
                              </span>
                            )}
                          </td>

                          <td className="py-2.5 px-3 tabular-nums">
                            {matchingStock.length > 0 ? (
                              <span className="font-mono font-bold text-[var(--fiori-positive)]">
                                {formatNumber(totalAvailStock)} {stockUnitFa}
                              </span>
                            ) : (
                              <FioriObjectStatus tone="negative" size="sm" label="ناموجود در انبار" />
                            )}
                          </td>

                          <td className="py-2.5 px-3 text-center">
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                selectBomComponent(
                                  comp,
                                  materialSources,
                                  catalogParts,
                                  sortedOperations,
                                  Math.max(1, plannedQty),
                                  issuedByPartKey
                                );
                              }}
                              className={`px-2.5 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors ${
                                isSelected
                                  ? 'bg-[var(--fiori-brand)] text-white'
                                  : isAllocated
                                  ? 'border border-[var(--fiori-positive)]/40 bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] hover:bg-[var(--fiori-positive-bg)]/80'
                                  : 'sap-btn-standard'
                              }`}
                            >
                              {isSelected ? (
                                <>
                                  <Check className="w-3 h-3" />
                                  <span>انتخاب‌شده</span>
                                </>
                              ) : isAllocated ? (
                                <>
                                  <CheckCircle2 className="w-3 h-3" />
                                  <span>تخصیص‌یافته</span>
                                </>
                              ) : (
                                <span>{issued.qty > 0 ? 'تکمیل حواله' : 'انتخاب'}</span>
                              )}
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

          {/* Notice if currently selected BOM component is already allocated in warehouse */}
          {selectedBomComponent && (() => {
            const selIssued = getIssuedForComp(selectedBomComponent);
            const selUnit = getUomShortLabelFa(
              selIssued.count > 0 ? selIssued.unitCode : getLiveStockUnit(selectedBomComponent, materialSources, catalogParts)
            );
            const selFulfilled =
              activeReqSummary?.isReliable && activeReqSummary.stockQty > 0
                ? selIssued.qty >= activeReqSummary.stockQty - 0.01
                : selIssued.qty > 0;
            if (!selFulfilled || selIssued.qty <= 0) return null;
            return (
              <FioriMessageStrip
                tone="success"
                compact
                title={`این قلم قبلاً به دستور ساخت ${moNumber} تخصیص داده شده است`}
                actions={
                  <button
                    type="button"
                    onClick={() => {
                      const prefill: CuttingProgramPrefillPayload = {
                        partId,
                        partCode,
                        partName,
                        targetQty: plannedQty,
                        manufacturingOrderId: moId,
                        manufacturingOrderNumber: moNumber,
                        rawMaterialPartId: selectedBomComponent.componentPartId,
                        rawMaterialCode: selectedBomComponent.componentPartCode,
                        warehouseIssueDocNumber: selIssued.documentNumbers[0] || null,
                        warehouseIssuedWeightKg: selIssued.weightKg || null,
                        materialAlreadyIssuedOnMo: true,
                        sourceLabel: `بارگذاری مواد (${moNumber})`,
                      };
                      try {
                        window.sessionStorage.setItem(CUTTING_PREFILL_STORAGE_KEY, JSON.stringify(prefill));
                      } catch {
                        // ignore
                      }
                      onClose();
                      router.navigate({
                        tab: 'production',
                        productionViewMode: 'ERP_WORKBENCH',
                        productionModuleTab: 'COIL_CUTTING_PROGRAM',
                      });
                    }}
                    className="sap-btn-emphasized px-2.5 py-1 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Scissors className="w-3 h-3" />
                    <span>صدور برنامه برشکاری (FR-023) برای این MO</span>
                  </button>
                }
              >
                مقدار{' '}
                <strong className="font-mono tabular-nums">
                  {formatNumber(selIssued.qty)} {selUnit}
                </strong>{' '}
                {selIssued.documentNumbers.length > 0 ? (
                  <>
                    طی سند انبار <span className="font-mono fiori-ltr-code font-semibold">{selIssued.documentNumbers.join('، ')}</span>{' '}
                  </>
                ) : null}
                در انبار حواله و همگام‌سازی شده است. نیازی به بارگذاری مجدد نیست؛ می‌توانید مستقیماً برنامه برشکاری (FR-023) این دستور ساخت را بدون کسر مجدد انبار صادر کنید.
              </FioriMessageStrip>
            );
          })()}

          {/* STEP 2: Focused Allocation Form for the Selected BOM Item */}
          <div className="p-3.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--fiori-border-subtle)]">
              <div className="flex items-center gap-2">
                <PackageCheck className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
                <span className="font-bold text-[var(--fiori-text-primary)]">
                  ۲. ثبت حواله انبار برای{' '}
                  {selectedBomComponent
                    ? `«${selectedBomComponent.componentPartCode} — ${selectedBomComponent.componentPartName}»`
                    : 'کالای انتخابی'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowAdvancedRouting(prev => !prev)}
                className="text-[11px] text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] inline-flex items-center gap-1 cursor-pointer"
              >
                <SlidersHorizontal className="w-3 h-3" />
                <span>
                  ایستگاه: {activeOperation ? activeOperation.stepCode : 'OP-1'} ·{' '}
                  {issueMode === 'PRIMARY_INPUT' ? 'ورودی اصلی خط' : 'حواله جزء BOM'}
                </span>
                {showAdvancedRouting ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>
            </div>

            {/* Warning when Step 1 has 0 station WIP yet mode is BOM_COMPONENT_ISSUE */}
            {sortedOperations[0] &&
              activeOperation &&
              sortedOperations[0].id === activeOperation.id &&
              Number(activeOperation.availableStationQty || 0) <= 0 &&
              issueMode === 'BOM_COMPONENT_ISSUE' && (
                <FioriMessageStrip
                  tone="warning"
                  compact
                  title={`صف ورودی مرحله اول (${activeOperation.stepCode}) در حال حاضر ۰ عدد است`}
                  actions={
                    <button
                      type="button"
                      onClick={() => setIssueMode('PRIMARY_INPUT')}
                      className="sap-btn-emphasized px-2.5 py-1 text-[11px] cursor-pointer"
                    >
                      تغییر به شارژ ورودی مرحله اول ({formatNumber(parsedBatchQty || plannedQty)} عدد)
                    </button>
                  }
                >
                  در حالت «حواله جزء مونتاژی BOM»، تنها کسری انبار ثبت می‌شود و موجودی قابل پردازش ایستگاه (صف ورودی) افزایش نمی‌یابد. اگر این کالا ورودی اصلی شروع تولید در {activeOperation.stepCode} است، دکمه مقابل را بزنید تا ثبت گزارش تولید آزاد شود.
                </FioriMessageStrip>
              )}

            {/* Optional collapsible routing step & issue mode override */}
            {showAdvancedRouting && (
              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 p-2.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-subtle)]">
                <div className="md:col-span-6 space-y-1">
                  <label className="block text-[11px] font-semibold text-[var(--fiori-text-primary)]">
                    مرحله مسیر تولید (ایستگاه مصرف)
                  </label>
                  <SearchableSelect
                    options={operationOptions}
                    value={activeOperation?.id || ''}
                    onChange={val => {
                      setSelectedOperationId(val);
                      requestKeyRef.current = '';
                    }}
                    placeholder="انتخاب مرحله تولید..."
                    searchPlaceholder="جستجوی کد یا نام مرحله..."
                  />
                </div>
                <div className="md:col-span-6 space-y-1">
                  <label className="block text-[11px] font-semibold text-[var(--fiori-text-primary)]">
                    نوع حواله پای‌کار
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setIssueMode('PRIMARY_INPUT')}
                      className={`px-2 py-1.5 rounded-[var(--fiori-radius-sm)] border text-[11px] font-semibold cursor-pointer ${
                        issueMode === 'PRIMARY_INPUT'
                          ? 'bg-[var(--fiori-bg-selected)] border-[var(--fiori-brand)] text-[var(--fiori-brand)]'
                          : 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-border-input)] text-[var(--fiori-text-secondary)]'
                      }`}
                    >
                      ورودی اصلی خط (شارژ صف)
                    </button>
                    <button
                      type="button"
                      onClick={() => setIssueMode('BOM_COMPONENT_ISSUE')}
                      className={`px-2 py-1.5 rounded-[var(--fiori-radius-sm)] border text-[11px] font-semibold cursor-pointer ${
                        issueMode === 'BOM_COMPONENT_ISSUE'
                          ? 'bg-[var(--fiori-bg-selected)] border-[var(--fiori-brand)] text-[var(--fiori-brand)]'
                          : 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-border-input)] text-[var(--fiori-text-secondary)]'
                      }`}
                    >
                      حواله جزء مونتاژی BOM
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Stock Source Picker (Focused on Selected BOM Component) */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="font-semibold text-[var(--fiori-text-primary)]">
                  انتخاب منبع موجودی از انبار (واحد: {getUomFullLabelFa(sourceUnitCode)}){' '}
                  <span className="text-[var(--fiori-negative)]">*</span>
                </label>
                {selectedBomComponent && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--fiori-text-secondary)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={showAllSources}
                      onChange={e => setShowAllSources(e.target.checked)}
                      className="rounded border-[var(--fiori-border-input)]"
                    />
                    <span>نمایش سایر اقلام انبار (ماده جایگزین)</span>
                  </label>
                )}
              </div>

              {filteredMaterialSources.length === 0 && selectedBomComponent && !showAllSources ? (
                <FioriMessageStrip
                  tone="warning"
                  compact
                  actions={
                    <button
                      type="button"
                      onClick={() => setShowAllSources(true)}
                      className="sap-btn-standard px-2.5 py-1 text-[11px] cursor-pointer"
                    >
                      انتخاب ماده جایگزین از انبار
                    </button>
                  }
                >
                  برای قلم <strong>{selectedBomComponent.componentPartCode}</strong> در حال حاضر موجودی آزادی در انبار یافت نشد.
                </FioriMessageStrip>
              ) : (
                <SearchableSelect
                  options={sourceOptions}
                  value={sourceBalanceId}
                  onChange={val => {
                    setSourceBalanceId(val);
                    requestKeyRef.current = '';
                  }}
                  disabled={sourceOptions.length === 0}
                  placeholder="انتخاب کلاف، رول یا موجودی آزاد از انبار..."
                  searchPlaceholder="جستجوی کد کالا، شماره کلاف، بچ یا قرارداد..."
                  required
                />
              )}

              {selectedSource && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--fiori-text-secondary)] pt-0.5 tabular-nums">
                  <span>
                    موجودی آزاد این ردیف:{' '}
                    <strong className="font-mono text-[var(--fiori-positive)]">
                      {formatNumber(selectedSource.quantityAvailable)} {sourceUnitFa}
                    </strong>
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

            {/* Smart Inline Roll <-> CM/Meter Converter when warehouse is ROLL and BOM lacks pack size */}
            {selectedBomComponent && activeReqSummary?.needsRollSetup && (
              <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-info-bg)] border border-[var(--fiori-info-border)] space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--fiori-text-primary)]">
                  <ArrowLeftRight className="w-3.5 h-3.5 text-[var(--fiori-brand)] shrink-0" />
                  <span>محاسبه‌گر سریع تبدیل سانتی‌متر به حلقه (ROLL) برای این حواله:</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                  <div>
                    <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">
                      مصرف هر قطعه (سانتی‌متر)
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={inlineCmPerPiece}
                      onChange={e => applyInlineRollCalculator(e.target.value, inlinePackLengthMeters)}
                      placeholder="مثلاً 45"
                      className="fiori-input w-full font-mono tabular-nums"
                      dir="ltr"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[var(--fiori-text-secondary)] mb-1">
                      طول هر حلقه (متر)
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="1"
                      value={inlinePackLengthMeters}
                      onChange={e => applyInlineRollCalculator(inlineCmPerPiece, e.target.value)}
                      placeholder="مثلاً 30 یا 50"
                      className="fiori-input w-full font-mono tabular-nums"
                      dir="ltr"
                    />
                  </div>
                  <div className="text-[11px] text-[var(--fiori-text-secondary)] pb-1.5 tabular-nums">
                    {Number(inlineCmPerPiece) > 0 && Number(inlinePackLengthMeters) > 0 ? (
                      <span>
                        معادل دقیق:{' '}
                        <strong className="font-mono text-[var(--fiori-brand)]">
                          {formatNumber(activeReqSummary.stockQty)} حلقه
                        </strong>
                      </span>
                    ) : (
                      <span>طول مصرفی هر قطعه را به سانتی‌متر وارد کنید یا تعداد حلقه را مستقیم بنویسید.</span>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Standard UOM Conversion Strip (when BOM already has a valid conversion formula) */}
            {activeReqSummary &&
              !activeReqSummary.needsRollSetup &&
              activeReqSummary.isReliable &&
              !activeReqSummary.formulaFa.startsWith('هم‌واحد') && (
                <div className="px-3 py-2 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-info-bg)] border border-[var(--fiori-info-border)] flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums">
                  <div className="flex items-center gap-1.5 text-[var(--fiori-text-primary)]">
                    <ArrowLeftRight className="w-3.5 h-3.5 text-[var(--fiori-brand)] shrink-0" />
                    <span>تبدیل خودکار واحد BOM به انبار:</span>
                    <strong className="font-mono">
                      {formatNumber(activeReqSummary.bomQty)} {getUomShortLabelFa(activeReqSummary.bomUnit)}
                    </strong>
                    <span>⇄</span>
                    <strong className="font-mono text-[var(--fiori-brand)]">
                      {formatNumber(activeReqSummary.stockQty)} {getUomShortLabelFa(activeReqSummary.stockUnit)}
                    </strong>
                  </div>
                  <span className="text-[var(--fiori-text-secondary)]">{activeReqSummary.formulaFa}</span>
                </div>
              )}

            {/* Clean 2-Column Quantity Inputs (NO duplicate/false kg field for non-KG items!) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1">
                <label className="block font-semibold text-[var(--fiori-text-primary)]">
                  {issueMode === 'PRIMARY_INPUT'
                    ? 'تعداد بارگذاری به صف ایستگاه (عدد) *'
                    : 'تعداد قطعه تحت پوشش این حواله (عدد) *'}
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
                <div className="flex items-center justify-between gap-2">
                  <label className="block font-semibold text-[var(--fiori-text-primary)]">
                    مقدار کسر و حواله از انبار ({sourceUnitFa}) <span className="text-[var(--fiori-negative)]">*</span>
                  </label>
                  {selectedSource && maxAvailQty > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSourceDeductQty(String(Math.round(maxAvailQty * 1000) / 1000));
                        requestKeyRef.current = '';
                      }}
                      className="text-[10px] font-semibold text-[var(--fiori-brand)] hover:underline cursor-pointer"
                    >
                      کل موجودی آزاد ({formatNumber(maxAvailQty)} {sourceUnitFa})
                    </button>
                  )}
                </div>
                <input
                  type="number"
                  required
                  min={isDiscreteCountUnit(sourceUnitCode) ? 1 : 0.001}
                  step={isDiscreteCountUnit(sourceUnitCode) ? 1 : 'any'}
                  value={sourceDeductQty}
                  onChange={e => {
                    setSourceDeductQty(e.target.value);
                    requestKeyRef.current = '';
                  }}
                  placeholder={`مقدار به ${sourceUnitFa} وارد کنید...`}
                  className={`fiori-input w-full font-mono font-bold tabular-nums ${
                    isDeductOverdraft
                      ? '!border-[var(--fiori-negative)] !bg-[var(--fiori-negative-bg)] !text-[var(--fiori-negative)]'
                      : ''
                  }`}
                  dir="ltr"
                />
                {isDeductOverdraft && (
                  <div className="text-[10px] font-semibold text-[var(--fiori-negative)]">
                    بیشتر از موجودی آزاد انبار ({formatNumber(maxAvailQty)} {sourceUnitFa})
                  </div>
                )}
              </div>
            </div>

            {/* Operator & Notes */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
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

              <div className={`space-y-1 ${operatorOptions.length === 0 ? 'sm:col-span-2' : ''}`}>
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
          </div>

          {/* Live History Strip of Already-Issued Materials for this MO */}
          {issuedMaterials.length > 0 && (
            <div className="px-3 py-2.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-subtle)] space-y-1.5">
              <div className="text-[11px] font-semibold text-[var(--fiori-text-secondary)]">
                سابقه حواله‌های تخصیص‌داده‌شده به دستور کار {moNumber} ({toPersianDigits(issuedMaterials.length)} سند):
              </div>
              <div className="flex flex-wrap gap-2">
                {issuedMaterials.slice(0, 8).map(rec => (
                  <span
                    key={rec.id}
                    className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-positive-bg)] border border-[var(--fiori-positive-border)] text-[11px] text-[var(--fiori-positive)] tabular-nums"
                  >
                    <span className="font-mono fiori-ltr-code font-semibold">{rec.partCode}</span>
                    <span>:</span>
                    <strong className="font-mono">
                      {formatNumber(rec.quantity)} {getUomShortLabelFa(rec.unitCode)}
                    </strong>
                    <span className="text-[10px] opacity-75 font-mono fiori-ltr-code">({rec.documentNumber})</span>
                  </span>
                ))}
              </div>
            </div>
          )}
        </form>
      )}
    </FioriDialog>
  );
};
