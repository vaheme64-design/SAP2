import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  ArrowDownLeft,
  CheckCircle2,
  Layers,
  Plus,
  Trash2,
  FileText,
  ArrowLeft,
  Info,
  Sparkles,
  Building2,
  Tag,
} from 'lucide-react';
import {
  Part,
  WarehouseDefinition,
  SapcoContract,
  StockOwnership,
  StockQualityStatus,
  InventoryDocType,
} from '../../types/inventory';
import { formatNumber, formatWeightKg, toPersianDigits } from '../../utils/formatters';
import { getUomFullLabelFa, getUomShortLabelFa, normalizeUomCode } from '../../utils/uomConversion';
import { classifyMaterialFamily, isSteelSheetMaterial, MATERIAL_FAMILY_LABELS_FA } from '../../utils/materialClassification';
import { SearchableOption, SearchableSelect } from '../common/SearchableSelect';
import { ContextualHelp } from '../common/ContextualHelp';
import { FioriDialog, FioriMessageStrip, FioriObjectStatus } from '../fiori/ui';

export type GuidedReceiptSubType =
  | 'SAPCO_MATERIAL'
  | 'CUSTOMER_SUPPLIED'
  | 'SUPPLIER_PURCHASE'
  | 'OPENING_BALANCE'
  | 'FINISHED_PRODUCT';

export interface ReceiptDraftPayload {
  subType?: GuidedReceiptSubType;
  partId?: string;
  partCode?: string;
  partName?: string;
  quantity?: number | string;
  unit?: string;
  coilPackNumber?: string;
  physicalCoilCode?: string;
  heatNumber?: string;
  warehouseId?: string;
  locationCode?: string;
  ownership?: StockOwnership;
  referenceNumber?: string;
  notes?: string;
}

export interface BatchCoilRow {
  id: string;
  coilPackNumber: string;
  physicalCoilCode: string;
  weightKg: string;
  heatNumber: string;
}

interface ReceiptFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  parts: Part[];
  warehouses: WarehouseDefinition[];
  contracts: SapcoContract[];
  initialDraft?: ReceiptDraftPayload | null;
  onSubmit: (payload: any) => Promise<{ success: boolean; message?: string; error?: string }>;
  onItemCreated?: () => void;
}

export const ReceiptFormModal: React.FC<ReceiptFormModalProps> = ({
  isOpen,
  onClose,
  parts: initialParts,
  warehouses: initialWarehouses,
  contracts: initialContracts,
  initialDraft,
  onSubmit,
  onItemCreated,
}) => {
  // Local master data caches to allow inline quick-creation without closing the dialog
  const [localParts, setLocalParts] = useState<Part[]>(initialParts);
  const [localWarehouses, setLocalWarehouses] = useState<WarehouseDefinition[]>(initialWarehouses);
  const [localContracts, setLocalContracts] = useState<SapcoContract[]>(initialContracts);

  useEffect(() => {
    setLocalParts(initialParts);
  }, [initialParts]);
  useEffect(() => {
    setLocalWarehouses(initialWarehouses);
  }, [initialWarehouses]);
  useEffect(() => {
    setLocalContracts(initialContracts);
  }, [initialContracts]);

  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [receiptSubType, setReceiptSubType] = useState<GuidedReceiptSubType>('SAPCO_MATERIAL');
  const [warehouseId, setWarehouseId] = useState<string>('WH-RAW');
  const [locationCode, setLocationCode] = useState<string>('LOC-RAW-A1');
  const [selectedPartId, setSelectedPartId] = useState<string>('');
  const [partSearch, setPartSearch] = useState<string>('');
  const [isAiPrefilled, setIsAiPrefilled] = useState<boolean>(false);

  // Tracking fields (Single Coil mode)
  const [coilPackNumber, setCoilPackNumber] = useState<string>('');
  const [physicalCoilCode, setPhysicalCoilCode] = useState<string>('');
  const [heatNumber, setHeatNumber] = useState<string>('');
  const [quantity, setQuantity] = useState<string>('');
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [ownership, setOwnership] = useState<StockOwnership>('SAPCO_SUPPLIER_OWNED');
  const [qualityStatus, setQualityStatus] = useState<StockQualityStatus>('AVAILABLE');
  const [notes, setNotes] = useState<string>('');
  // Explicit sheet-metal technical specifications (prefilled from catalog, editable on demand)
  const [sheetMaterialGrade, setSheetMaterialGrade] = useState<string>('');
  const [sheetThicknessMm, setSheetThicknessMm] = useState<string>('');
  const [sheetWidthMm, setSheetWidthMm] = useState<string>('');
  const [editCatalogSpecs, setEditCatalogSpecs] = useState<boolean>(false);
  const submitIdempotencyKeyRef = useRef<string | null>(null);

  // Multi-Coil Consignment Entry (e.g. multiple coils arriving together — starts clean without demo values)
  const [coilEntryMode, setCoilEntryMode] = useState<'SINGLE' | 'MULTI'>('SINGLE');
  const [entryFormatOverride, setEntryFormatOverride] = useState<'AUTO' | 'COIL' | 'PIECE'>('AUTO');
  const [batchCoils, setBatchCoils] = useState<BatchCoilRow[]>([
    { id: '1', coilPackNumber: '', physicalCoilCode: '', weightKg: '', heatNumber: '' },
  ]);

  // Quick-Create Modals State
  const [isQuickContractOpen, setIsQuickContractOpen] = useState<boolean>(false);
  const [isQuickPartOpen, setIsQuickPartOpen] = useState<boolean>(false);
  const [isQuickWarehouseOpen, setIsQuickWarehouseOpen] = useState<boolean>(false);

  // Quick-create form fields (no silent hardcoded steel defaults for parts)
  const [qContractNumber, setQContractNumber] = useState<string>('');
  const [qContractCustomer, setQContractCustomer] = useState<string>('ساپکو');
  const [qContractWeight, setQContractWeight] = useState<string>('');
  const [qContractGrade, setQContractGrade] = useState<string>('');
  const [qContractThickness, setQContractThickness] = useState<string>('');

  const [qPartCode, setQPartCode] = useState<string>('');
  const [qPartName, setQPartName] = useState<string>('');
  const [qPartCategory, setQPartCategory] = useState<'RAW_MATERIAL' | 'WIP_PART' | 'FINISHED_GOOD'>('RAW_MATERIAL');
  const [qPartUnit, setQPartUnit] = useState<string>('KG');
  const [qPartGrade, setQPartGrade] = useState<string>('');
  const [qPartThickness, setQPartThickness] = useState<string>('');
  const [qPartWidth, setQPartWidth] = useState<string>('');
  const [qPartWeightPerUnit, setQPartWeightPerUnit] = useState<string>('');

  const [qWhCode, setQWhCode] = useState<string>('');
  const [qWhName, setQWhName] = useState<string>('');
  const [qWhLocations, setQWhLocations] = useState<string>('LOC-01, LOC-02');

  // Multi-contract allocation for sheet metal coils
  const [contractAllocations, setContractAllocations] = useState<
    Array<{ contractId: string; allocatedWeightKg: string }>
  >([]);

  const [loading, setLoading] = useState<boolean>(false);
  const [submittingQuick, setSubmittingQuick] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Sync with AI initial draft when provided
  useEffect(() => {
    if (initialDraft && isOpen) {
      setIsAiPrefilled(true);
      if (initialDraft.subType) setReceiptSubType(initialDraft.subType);
      if (initialDraft.warehouseId) setWarehouseId(initialDraft.warehouseId);
      if (initialDraft.locationCode) setLocationCode(initialDraft.locationCode);
      if (initialDraft.quantity) setQuantity(String(initialDraft.quantity));
      if (initialDraft.coilPackNumber) setCoilPackNumber(initialDraft.coilPackNumber);
      if (initialDraft.physicalCoilCode) setPhysicalCoilCode(initialDraft.physicalCoilCode);
      if (initialDraft.heatNumber) setHeatNumber(initialDraft.heatNumber);
      if (initialDraft.ownership) setOwnership(initialDraft.ownership);
      if (initialDraft.referenceNumber) setReferenceNumber(initialDraft.referenceNumber);
      if (initialDraft.notes) setNotes(initialDraft.notes);

      if (initialDraft.partId) {
        setSelectedPartId(initialDraft.partId);
      } else if (initialDraft.partCode) {
        const found = localParts.find(p => p.code.toLowerCase() === initialDraft.partCode?.toLowerCase());
        if (found) setSelectedPartId(found.id);
      }
      setStep(2);
    } else if (!isOpen) {
      setIsAiPrefilled(false);
    }
  }, [initialDraft, isOpen, localParts]);

  const docType: InventoryDocType = useMemo(() => {
    if (receiptSubType === 'OPENING_BALANCE') return 'OPENING_BALANCE';
    if (receiptSubType === 'FINISHED_PRODUCT') return 'RECEIPT_FINISHED_GOODS';
    return 'RECEIPT_RAW_MATERIAL';
  }, [receiptSubType]);

  // Adjust defaults when receiptSubType changes
  useEffect(() => {
    if (receiptSubType === 'SAPCO_MATERIAL') {
      setWarehouseId('WH-RAW');
      setLocationCode('LOC-RAW-A1');
      setOwnership('SAPCO_SUPPLIER_OWNED');
    } else if (receiptSubType === 'CUSTOMER_SUPPLIED') {
      setWarehouseId('WH-RAW');
      setLocationCode('LOC-RAW-A1');
      setOwnership('CUSTOMER_SUPPLIED' as StockOwnership);
    } else if (receiptSubType === 'SUPPLIER_PURCHASE') {
      setWarehouseId('WH-RAW');
      setLocationCode('LOC-RAW-B1');
      setOwnership('COMPANY_OWNED');
    } else if (receiptSubType === 'OPENING_BALANCE') {
      setWarehouseId('WH-RAW');
      setLocationCode('LOC-RAW-A1');
      setOwnership('COMPANY_OWNED');
    } else if (receiptSubType === 'FINISHED_PRODUCT') {
      setWarehouseId('WH-FINISHED');
      setLocationCode('LOC-FIN-P1');
      setOwnership('COMPANY_OWNED');
    }
  }, [receiptSubType]);

  const currentWarehouse = useMemo(
    () => localWarehouses.find(w => w.id === warehouseId),
    [localWarehouses, warehouseId]
  );
  const availableLocations = currentWarehouse?.locations?.length
    ? currentWarehouse.locations
    : ['LOC-01'];

  // Keep locationCode strictly synced with the selected warehouse's registered locations
  useEffect(() => {
    if (
      currentWarehouse &&
      currentWarehouse.locations.length > 0 &&
      !currentWarehouse.locations.includes(locationCode)
    ) {
      setLocationCode(currentWarehouse.locations[0]);
    }
  }, [currentWarehouse, locationCode]);

  // Filter parts based on receipt type & search (normalizing Arabic/Persian characters)
  const normalizeText = (s: string) =>
    s.replace(/ك/g, 'ک').replace(/ي/g, 'ی').replace(/ى/g, 'ی').toLowerCase();

  const eligibleParts = useMemo(() => {
    const base =
      receiptSubType === 'FINISHED_PRODUCT'
        ? localParts.filter(p => p.category === 'FINISHED_GOOD')
        : receiptSubType === 'OPENING_BALANCE'
        ? localParts
        : localParts.filter(p => p.category === 'RAW_MATERIAL' || p.category === 'WIP_PART');

    if (!partSearch.trim()) return base;
    const q = normalizeText(partSearch.trim());
    return base.filter(
      p =>
        normalizeText(p.name).includes(q) ||
        normalizeText(p.code).includes(q) ||
        (p.materialGrade && normalizeText(p.materialGrade).includes(q))
    );
  }, [localParts, receiptSubType, partSearch]);

  useEffect(() => {
    if (eligibleParts.length === 0) {
      if (selectedPartId) setSelectedPartId('');
      return;
    }
    if (!selectedPartId || !eligibleParts.some(p => p.id === selectedPartId)) {
      setSelectedPartId(eligibleParts[0].id);
    }
  }, [eligibleParts, selectedPartId]);

  const selectedPart = localParts.find(p => p.id === selectedPartId);

  // Helper to extract coil width (mm) from catalog part name like "ورق رول 2*1000" or "ورق 1.5*1250"
  const parseSheetWidthFromPart = (p?: Part): string => {
    if (!p) return '';
    const explicit = Number((p as any).widthMm);
    if (Number.isFinite(explicit) && explicit > 0) return String(explicit);
    const text = `${p.name || ''} ${p.code || ''}`;
    const dimMatch = text.match(/(\d+(?:[./]\d+)?)\s*[*×xX]\s*(\d{2,4})/);
    if (dimMatch && Number(dimMatch[2]) >= 20) {
      return dimMatch[2];
    }
    return '';
  };

  // Sync sheet specifications from selected master-data part without inventing unrelated defaults
  useEffect(() => {
    setEntryFormatOverride('AUTO');
    setEditCatalogSpecs(false);
    if (selectedPart) {
      const autoCoil = isSteelSheetMaterial({
        category: selectedPart.category,
        code: selectedPart.code,
        name: selectedPart.name,
        unit: selectedPart.unit,
        materialGrade: selectedPart.materialGrade,
        thicknessMm: selectedPart.thicknessMm,
      });
      setSheetMaterialGrade(autoCoil && selectedPart.materialGrade ? String(selectedPart.materialGrade) : '');
      setSheetThicknessMm(
        autoCoil && selectedPart.thicknessMm && Number(selectedPart.thicknessMm) > 0
          ? String(selectedPart.thicknessMm)
          : ''
      );
      setSheetWidthMm(autoCoil ? parseSheetWidthFromPart(selectedPart) : '');
      if (!autoCoil && (receiptSubType === 'SUPPLIER_PURCHASE' || receiptSubType === 'OPENING_BALANCE')) {
        setContractAllocations([]);
      }
    } else {
      setSheetMaterialGrade('');
      setSheetThicknessMm('');
      setSheetWidthMm('');
    }
  }, [selectedPartId, selectedPart, receiptSubType]);

  // Determine if selected item is truly a Steel Sheet / Coil (excludes rubber, fasteners, ROLL/M/CM/PCS/LITER)
  const isAutoSheetMetal = useMemo(() => {
    if (!selectedPart) return false;
    return isSteelSheetMaterial({
      category: selectedPart.category,
      code: selectedPart.code,
      name: selectedPart.name,
      unit: selectedPart.unit,
      materialGrade: selectedPart.materialGrade,
      thicknessMm: selectedPart.thicknessMm,
    });
  }, [selectedPart]);

  const isSheetMetal = useMemo(() => {
    if (!selectedPart) return false;
    if (entryFormatOverride === 'COIL') return true;
    if (entryFormatOverride === 'PIECE') return false;
    return isAutoSheetMetal;
  }, [selectedPart, entryFormatOverride, isAutoSheetMetal]);

  const selectedUnitCode = normalizeUomCode(selectedPart?.unit || 'PCS');
  const selectedUnitShortFa = getUomShortLabelFa(selectedUnitCode);
  const selectedUnitFullFa = getUomFullLabelFa(selectedUnitCode);

  const partSelectOptions = useMemo<SearchableOption[]>(() => {
    return eligibleParts.map(p => {
      const fam = classifyMaterialFamily({
        category: p.category,
        code: p.code,
        name: p.name,
        unit: p.unit,
        materialGrade: p.materialGrade,
        thicknessMm: p.thicknessMm,
      });
      const uShort = getUomShortLabelFa(p.unit || 'PCS');
      const specBits = [
        p.code,
        MATERIAL_FAMILY_LABELS_FA[fam],
        p.materialGrade ? `گرید ${p.materialGrade}` : null,
        p.thicknessMm ? `${p.thicknessMm}mm` : null,
      ].filter(Boolean);
      return {
        value: p.id,
        label: p.name,
        sublabel: specBits.join(' · '),
        badge: `واحد: ${uShort} (${p.unit || 'PCS'})`,
      };
    });
  }, [eligibleParts]);

  const contractSelectOptions = useMemo<SearchableOption[]>(() => {
    return [
      { value: '', label: 'بدون قرارداد (موجودی آزاد ملکی / عمومی)' },
      ...localContracts.map(c => ({
        value: c.id,
        label: `${c.contractNumber} — ${c.title || c.customerName}`,
        sublabel: c.customerName ? `مشتری: ${c.customerName}` : undefined,
        badge: c.materialGrade || undefined,
      })),
    ];
  }, [localContracts]);

  // Calculate total batch weight if in MULTI mode
  const totalBatchWeightKg = useMemo(() => {
    return batchCoils.reduce((sum, item) => sum + (Number(item.weightKg) || 0), 0);
  }, [batchCoils]);

  // Sync quantity with multi-coil total when in MULTI mode
  useEffect(() => {
    if (isSheetMetal && coilEntryMode === 'MULTI') {
      setQuantity(totalBatchWeightKg > 0 ? String(totalBatchWeightKg) : '');
      if (contractAllocations.length === 1) {
        setContractAllocations([
          { ...contractAllocations[0], allocatedWeightKg: totalBatchWeightKg > 0 ? String(totalBatchWeightKg) : '' },
        ]);
      }
    }
  }, [isSheetMetal, coilEntryMode, totalBatchWeightKg, contractAllocations.length]);

  // Initialize default contract allocation ONLY for SAPCO/Customer sheet-metal coils
  useEffect(() => {
    if (
      isSheetMetal &&
      (receiptSubType === 'SAPCO_MATERIAL' || receiptSubType === 'CUSTOMER_SUPPLIED') &&
      localContracts.length > 0 &&
      contractAllocations.length === 0
    ) {
      setContractAllocations([{ contractId: localContracts[0].id, allocatedWeightKg: quantity || '' }]);
    }
  }, [isSheetMetal, receiptSubType, localContracts, contractAllocations.length, quantity]);

  const enteredQty = Number(quantity) || 0;
  const calculatedWeightKg = useMemo(() => {
    if (!selectedPart) return 0;
    if (isSheetMetal || selectedUnitCode === 'KG') return enteredQty;
    const perUnit = Number(selectedPart.weightPerUnitKg || 0);
    return perUnit > 0 ? Number((enteredQty * perUnit).toFixed(3)) : 0;
  }, [enteredQty, selectedPart, isSheetMetal, selectedUnitCode]);

  // Multi-contract allocation calculations
  const totalAllocatedKg = useMemo(() => {
    return contractAllocations.reduce((sum, item) => sum + (Number(item.allocatedWeightKg) || 0), 0);
  }, [contractAllocations]);

  const allocationDiffKg = Number((calculatedWeightKg - totalAllocatedKg).toFixed(2));

  // Reset idempotency key when modal closes or when receipt inputs materially change
  useEffect(() => {
    submitIdempotencyKeyRef.current = null;
  }, [
    isOpen,
    receiptSubType,
    warehouseId,
    locationCode,
    selectedPartId,
    coilEntryMode,
    coilPackNumber,
    physicalCoilCode,
    heatNumber,
    sheetMaterialGrade,
    sheetThicknessMm,
    sheetWidthMm,
    quantity,
    referenceNumber,
    ownership,
    qualityStatus,
    notes,
    batchCoils,
    contractAllocations,
  ]);

  if (!isOpen) return null;

  const handleAddContractRow = () => {
    if (localContracts.length === 0) return;
    const remaining = Math.max(0, allocationDiffKg);
    const usedIds = new Set(contractAllocations.map(a => a.contractId));
    const nextContract = localContracts.find(c => !usedIds.has(c.id)) || localContracts[0];
    setContractAllocations(prev => [
      ...prev,
      { contractId: nextContract.id, allocatedWeightKg: remaining > 0 ? String(remaining) : '' },
    ]);
  };

  const handleRemoveContractRow = (idx: number) => {
    setContractAllocations(prev => prev.filter((_, i) => i !== idx));
  };

  const handleAddBatchCoilRow = () => {
    setBatchCoils(prev => [
      ...prev,
      {
        id: String(Date.now()),
        coilPackNumber: '',
        physicalCoilCode: '',
        weightKg: '',
        heatNumber: prev[0]?.heatNumber || '',
      },
    ]);
  };

  const handleRemoveBatchCoilRow = (id: string) => {
    setBatchCoils(prev => prev.filter(c => c.id !== id));
  };

  const handleUpdateBatchCoil = (id: string, field: keyof BatchCoilRow, val: string) => {
    setBatchCoils(prev => prev.map(c => (c.id === id ? { ...c, [field]: val } : c)));
  };

  // Inline Quick Create Handlers
  const handleQuickCreateContract = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qContractNumber.trim()) return;
    setSubmittingQuick(true);
    try {
      const res = await fetch('/api/inventory/contracts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contractNumber: qContractNumber.trim(),
          customerName: qContractCustomer.trim() || 'ساپکو',
          allocatedWeightKg: Number(qContractWeight) || 50000,
          materialGrade: qContractGrade.trim() || 'DC04',
          thicknessMm: Number(qContractThickness) || 0.8,
          title: `قرارداد تامین ورق ${qContractGrade} - ${qContractCustomer}`,
          ownership,
          status: 'ACTIVE',
        }),
      });
      const data = await res.json();
      if (data.success && data.contract) {
        setLocalContracts(prev => [data.contract, ...prev]);
        setContractAllocations([{ contractId: data.contract.id, allocatedWeightKg: quantity || '' }]);
        setIsQuickContractOpen(false);
        setQContractNumber('');
        if (onItemCreated) onItemCreated();
      } else {
        setErrorMessage(data.error || 'خطا در ثبت قرارداد');
      }
    } catch {
      setErrorMessage('خطا در ارتباط با سرور');
    } finally {
      setSubmittingQuick(false);
    }
  };

  const handleQuickCreatePart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qPartCode.trim() || !qPartName.trim()) return;
    setSubmittingQuick(true);
    try {
      const res = await fetch('/api/parts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: qPartCode.trim(),
          name: qPartName.trim(),
          category: qPartCategory,
          unit: qPartUnit,
          materialGrade: qPartGrade.trim() || undefined,
          thicknessMm: Number(qPartThickness) > 0 ? Number(qPartThickness) : undefined,
          widthMm: Number(qPartWidth) > 0 ? Number(qPartWidth) : undefined,
          weightPerUnitKg:
            qPartUnit === 'KG'
              ? 1
              : Number(qPartWeightPerUnit) > 0
                ? Number(qPartWeightPerUnit)
                : 0,
        }),
      });
      const data = await res.json();
      if (data.success && data.data) {
        setLocalParts(prev => [data.data, ...prev]);
        setSelectedPartId(data.data.id);
        setIsQuickPartOpen(false);
        setQPartCode('');
        setQPartName('');
        setQPartGrade('');
        setQPartThickness('');
        setQPartWidth('');
        setQPartWeightPerUnit('');
        if (onItemCreated) onItemCreated();
      } else {
        setErrorMessage(data.error || 'خطا در ثبت قطعه');
      }
    } catch {
      setErrorMessage('خطا در ارتباط با سرور');
    } finally {
      setSubmittingQuick(false);
    }
  };

  const handleQuickCreateWarehouse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qWhCode.trim() || !qWhName.trim()) return;
    setSubmittingQuick(true);
    try {
      const locs = qWhLocations.split(',').map(s => s.trim()).filter(Boolean);
      const res = await fetch('/api/warehouses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: qWhCode.trim(),
          name: qWhName.trim(),
          type: 'RAW_MATERIALS',
          locations: locs.length > 0 ? locs : ['LOC-01'],
        }),
      });
      const data = await res.json();
      if (data.success && data.data) {
        setLocalWarehouses(prev => [...prev, data.data]);
        setWarehouseId(data.data.id);
        if (data.data.locations?.[0]) setLocationCode(data.data.locations[0]);
        setIsQuickWarehouseOpen(false);
        setQWhCode('');
        setQWhName('');
        if (onItemCreated) onItemCreated();
      } else {
        setErrorMessage(data.error || 'خطا در ثبت انبار');
      }
    } catch {
      setErrorMessage('خطا در ارتباط با سرور');
    } finally {
      setSubmittingQuick(false);
    }
  };

  const validateReceiptInputs = (): string | null => {
    if (!selectedPartId) {
      return 'لطفاً کالا یا ورق مورد نظر را از لیست انتخاب کنید.';
    }
    if (enteredQty <= 0) {
      return 'مقدار / وزن دریافتی باید بزرگتر از صفر باشد.';
    }
    if (isSheetMetal) {
      const gradeVal = (sheetMaterialGrade || selectedPart?.materialGrade || '').trim();
      const thicknessVal = Number(sheetThicknessMm || selectedPart?.thicknessMm || 0);
      if (!gradeVal) {
        return 'برای ثبت رسید رول/کلاف ورق، تعیین «گرید متریال ورق» الزامی است.';
      }
      if (!Number.isFinite(thicknessVal) || thicknessVal <= 0) {
        return 'برای ثبت رسید رول/کلاف ورق، ثبت «ضخامت ورق (mm)» به صورت عددی مثبت الزامی است.';
      }
      if (coilEntryMode === 'SINGLE' && !coilPackNumber.trim()) {
        return 'برای ورود ورق، ثبت «شماره کویل‌پک (Coil-Pack)» جهت رهگیری در انبار الزامی است.';
      }
      if (
        coilEntryMode === 'MULTI' &&
        batchCoils.some(c => !c.coilPackNumber.trim() || !Number(c.weightKg) || Number(c.weightKg) <= 0)
      ) {
        return 'لطفاً شماره کویل‌پک و وزن معتبر همه رول‌های محموله را مشخص کنید.';
      }
      const seenContracts = new Set<string>();
      for (const alloc of contractAllocations) {
        if (!alloc.contractId || !(Number(alloc.allocatedWeightKg) > 0)) continue;
        if (seenContracts.has(alloc.contractId)) {
          const dupCnt = localContracts.find(c => c.id === alloc.contractId);
          return `تخصیص تکراری قرارداد «${dupCnt?.contractNumber || alloc.contractId}» در ردیف‌های تسهیم مجاز نیست.`;
        }
        seenContracts.add(alloc.contractId);
      }
      if (totalAllocatedKg > calculatedWeightKg) {
        return `مجموع وزن تخصیص‌یافته به قراردادها (${formatNumber(totalAllocatedKg)} کیلوگرم) نمی‌تواند بیشتر از وزن باسکول رول دریافتی (${formatNumber(calculatedWeightKg)} کیلوگرم) باشد.`;
      }
    }
    return null;
  };

  const handleProceedToReview = () => {
    setErrorMessage(null);
    const validationErr = validateReceiptInputs();
    if (validationErr) {
      setErrorMessage(validationErr);
      return;
    }
    setStep(3);
  };

  const handleFinalSubmit = async (autoPost: boolean) => {
    if (loading) return;
    setErrorMessage(null);
    const validationErr = validateReceiptInputs();
    if (validationErr) {
      setErrorMessage(validationErr);
      return;
    }
    setLoading(true);

    if (!submitIdempotencyKeyRef.current) {
      const randomToken =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      submitIdempotencyKeyRef.current = `REC-${autoPost ? 'POST' : 'DRAFT'}-${randomToken}`;
    }

    const validAllocations = isSheetMetal
      ? contractAllocations
          .filter(a => a.contractId && Number(a.allocatedWeightKg) > 0)
          .map(a => {
            const cnt = localContracts.find(c => c.id === a.contractId);
            return {
              contractId: a.contractId,
              contractNumber: cnt?.contractNumber || a.contractId,
              allocatedWeightKg: Number(a.allocatedWeightKg),
            };
          })
      : [];

    const primaryContractId =
      validAllocations.length > 0
        ? validAllocations[0].contractId
        : contractAllocations.length > 0 && contractAllocations[0].contractId
          ? contractAllocations[0].contractId
          : undefined;
    const primaryContract = primaryContractId
      ? localContracts.find(c => c.id === primaryContractId)
      : undefined;

    // Build single coherent document lines (including physical coil & multi-contract metadata).
    // No secondary POST /api/inventory/coils call is ever issued — prevents receipt double-posting.
    let docLines: any[] = [];
    if (isSheetMetal && coilEntryMode === 'MULTI') {
      // Distribute total contract allocations across batch coils without over-allocating any coil
      const remainingPool = validAllocations.map(a => ({ ...a }));
      docLines = batchCoils.map((b, idx) => {
        const coilWeight = Number(b.weightKg);
        let coilCapacity = coilWeight;
        const perCoilAllocs: Array<{ contractId: string; contractNumber: string; allocatedWeightKg: number }> = [];

        for (const poolEntry of remainingPool) {
          if (coilCapacity <= 1e-6) break;
          if (poolEntry.allocatedWeightKg <= 1e-6) continue;
          const take = Math.round(Math.min(coilCapacity, poolEntry.allocatedWeightKg) * 1000) / 1000;
          if (take > 0) {
            perCoilAllocs.push({
              contractId: poolEntry.contractId,
              contractNumber: poolEntry.contractNumber,
              allocatedWeightKg: take,
            });
            poolEntry.allocatedWeightKg = Math.round((poolEntry.allocatedWeightKg - take) * 1000) / 1000;
            coilCapacity = Math.round((coilCapacity - take) * 1000) / 1000;
          }
        }

        const coilCode = b.physicalCoilCode.trim() || b.coilPackNumber.trim() || `COIL-${Date.now().toString().slice(-5)}-${idx + 1}`;
        const packNo = b.coilPackNumber.trim() || coilCode;
        const linePrimaryContract = perCoilAllocs[0];

        const validatedGrade = sheetMaterialGrade.trim();
        const validatedThickness = Number(sheetThicknessMm);
        const validatedWidth = Number(sheetWidthMm);

        return {
          partId: selectedPartId,
          partCode: selectedPart?.code,
          partName: selectedPart?.name,
          coilId: coilCode,
          coilPackNumber: packNo,
          lotNumber: packNo,
          heatNumber: b.heatNumber.trim() || undefined,
          materialGrade: validatedGrade,
          thicknessMm: validatedThickness,
          widthMm: validatedWidth,
          ownership,
          contractId: linePrimaryContract?.contractId || primaryContract?.id,
          contractNumber: linePrimaryContract?.contractNumber || primaryContract?.contractNumber,
          contractAllocations: perCoilAllocs.length > 0 ? perCoilAllocs : undefined,
          locationCode,
          quantity: coilWeight,
          quantityKg: coilWeight,
          unit: 'KG',
          qualityStatus,
          notes: notes.trim() || `ورود کلاف محموله دسته‌ای ${coilCode}`,
        };
      });
    } else {
      const packNo = coilPackNumber.trim() || physicalCoilCode.trim() || undefined;
      const coilCode = isSheetMetal
        ? physicalCoilCode.trim() || coilPackNumber.trim() || undefined
        : undefined;
      const validatedGrade = isSheetMetal ? (sheetMaterialGrade || selectedPart?.materialGrade || '').trim() || undefined : undefined;
      const validatedThickness = isSheetMetal ? Number(sheetThicknessMm || selectedPart?.thicknessMm || 0) || undefined : undefined;
      const validatedWidth = isSheetMetal && Number(sheetWidthMm) > 0 ? Number(sheetWidthMm) : undefined;
      docLines = [
        {
          partId: selectedPartId,
          partCode: selectedPart?.code,
          partName: selectedPart?.name,
          coilId: coilCode,
          coilPackNumber: isSheetMetal ? packNo : undefined,
          lotNumber: packNo,
          heatNumber: heatNumber.trim() || undefined,
          materialGrade: validatedGrade,
          thicknessMm: validatedThickness,
          widthMm: validatedWidth,
          ownership,
          contractId: primaryContract?.id,
          contractNumber: primaryContract?.contractNumber,
          contractAllocations: isSheetMetal && validAllocations.length > 0 ? validAllocations : undefined,
          locationCode,
          quantity: enteredQty,
          quantityKg: isSheetMetal ? calculatedWeightKg : undefined,
          unit: isSheetMetal ? 'KG' : selectedPart?.unit || 'PCS',
          qualityStatus,
          notes: notes.trim() || undefined,
        },
      ];
    }

    const payload = {
      documentType: docType,
      warehouseId,
      ownership,
      contractId: primaryContract?.id,
      contractNumber: primaryContract?.contractNumber,
      idempotencyKey: submitIdempotencyKeyRef.current,
      referenceType:
        receiptSubType === 'SAPCO_MATERIAL'
          ? 'SAPCO_WAYBILL'
          : receiptSubType === 'FINISHED_PRODUCT'
          ? 'PRODUCTION_REPORT'
          : 'SUPPLIER_WAYBILL',
      referenceNumber: referenceNumber.trim() || undefined,
      autoPost,
      lines: docLines,
    };

    const res = await onSubmit(payload);
    setLoading(false);

    if (res.success) {
      submitIdempotencyKeyRef.current = null;
      onItemCreated?.();
      setStep(1);
      setQuantity('');
      setCoilPackNumber('');
      setPhysicalCoilCode('');
      setHeatNumber('');
      onClose();
    } else {
      setErrorMessage(res.error || 'خطا در ثبت سند رسید کالا');
    }
  };

  const receiptTypes: Array<{ id: GuidedReceiptSubType; title: string; subtitle: string }> = [
    {
      id: 'SAPCO_MATERIAL',
      title: 'رسید ورق و مواد امانی ساپکو',
      subtitle: 'ورود رول ورق یا اقلام امانی خودروساز با حواله ساپکو',
    },
    {
      id: 'CUSTOMER_SUPPLIED',
      title: 'رسید مواد ارسالی مستقیم مشتری',
      subtitle: 'ورق، پیچ و مهره یا قطعاتی که مشتری طبق قرارداد تامین می‌کند',
    },
    {
      id: 'SUPPLIER_PURCHASE',
      title: 'خرید مستقیم از تامین‌کننده (ملکی)',
      subtitle: 'ورق، پیچ، مهره و لاستیک خریداری‌شده با مالکیت شرکت کوثر',
    },
    {
      id: 'OPENING_BALANCE',
      title: 'ثبت موجودی اول دوره',
      subtitle: 'ورود موجودی شمارش‌شده ابتدای دوره به کاردکس انبار',
    },
    {
      id: 'FINISHED_PRODUCT',
      title: 'رسید محصول نهایی از سالن تولید',
      subtitle: 'تحویل قطعات پرسکاری و مونتاژشده به انبار محصول',
    },
  ];

  return (
    <>
      <FioriDialog
        isOpen={isOpen}
        onClose={onClose}
        title="ثبت رسید ورود کالا، رول ورق و قطعات به انبار"
        subtitle="ثبت بدون وقفه محموله‌ها، تعریف سریع قرارداد/کالا/انبار درجا، و پشتیبانی از ورود همزمان چند رول"
        icon={<ArrowDownLeft className="w-4 h-4" />}
        tone="positive"
        size="xl"
        disableClose={loading}
        footer={
          <div className="w-full flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={loading}
                className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
              >
                انصراف
              </button>
              {step > 1 && (
                <button
                  type="button"
                  onClick={() => setStep((step - 1) as 1 | 2)}
                  disabled={loading}
                  className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
                >
                  بازگشت
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {step === 1 && (
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="sap-btn-emphasized px-5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <span>ادامه: انتخاب کالا و مقدار</span>
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}

              {step === 2 && (
                <button
                  type="button"
                  onClick={handleProceedToReview}
                  className="sap-btn-emphasized px-5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <span>پیش‌نمایش سند</span>
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}

              {step === 3 && (
                <>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => handleFinalSubmit(false)}
                    className="px-4 py-1.5 bg-[var(--fiori-critical-bg)] hover:opacity-90 text-[var(--fiori-critical)] border border-[var(--fiori-critical-border)] rounded-[var(--fiori-radius-sm)] text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    ثبت موقت (پیش‌نویس)
                  </button>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => handleFinalSubmit(true)}
                    className="fiori-btn-positive px-5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{loading ? 'در حال ثبت...' : 'ثبت قطعی در کاردکس'}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        }
      >
        {/* Guided Stepper Bar */}
        <div className="-mx-4 -mt-3.5 px-4 py-2.5 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-subtle)] flex items-center justify-between text-xs overflow-x-auto gap-3 mb-3">
          {[
            { num: 1, label: '۱. نوع رسید و انبار مقصد' },
            { num: 2, label: '۲. انتخاب کالا، وزن، محموله رول و قرارداد' },
            { num: 3, label: '۳. پیش‌نمایش و ثبت قطعی / موقت' },
          ].map(s => (
            <button
              key={s.num}
              type="button"
              onClick={() => {
                if (s.num < step) setStep(s.num as 1 | 2 | 3);
              }}
              className={`flex items-center gap-2 font-semibold whitespace-nowrap cursor-pointer ${
                step === s.num
                  ? 'text-[var(--fiori-brand)]'
                  : step > s.num
                  ? 'text-[var(--fiori-positive)]'
                  : 'text-[var(--fiori-text-muted)]'
              }`}
            >
              <span
                className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] ${
                  step === s.num
                    ? 'bg-[var(--fiori-brand)] text-white'
                    : step > s.num
                    ? 'bg-[var(--fiori-positive)] text-white'
                    : 'bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]'
                }`}
              >
                {toPersianDigits(s.num)}
              </span>
              <span>{s.label}</span>
            </button>
          ))}
        </div>

        <div className="space-y-4 text-xs">
          {isAiPrefilled && (
            <FioriMessageStrip
              tone="success"
              icon={<Sparkles className="w-4 h-4 shrink-0" />}
              title="تکمیل هوشمند توسط دستیار کارخانه"
              actions={<FioriObjectStatus tone="positive" label="آماده تایید" />}
            >
              فیلدهای رسید کالا با مشخصات دریافتی از دستور شما پر شده‌اند.
            </FioriMessageStrip>
          )}

          {errorMessage && (
            <FioriMessageStrip tone="error">{errorMessage}</FioriMessageStrip>
          )}

          {/* STEP 1: Receipt Type & Warehouse */}
          {step === 1 && (
            <div className="space-y-4">
              <div>
                <label className="block text-[var(--fiori-text-primary)] font-semibold mb-2">
                  گام اول: نوع عملیات ورود کالا را انتخاب کنید <span className="text-[var(--fiori-negative)]">*</span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {receiptTypes.map(rt => {
                    const active = receiptSubType === rt.id;
                    return (
                      <button
                        key={rt.id}
                        type="button"
                        onClick={() => setReceiptSubType(rt.id)}
                        className={`p-3 rounded-[var(--fiori-radius-md)] border text-right transition-all cursor-pointer ${
                          active
                            ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-text-primary)] border-[var(--fiori-brand)] shadow-xs'
                            : 'bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)]'
                        }`}
                      >
                        <div className={`font-semibold text-xs ${active ? 'text-[var(--fiori-brand)]' : ''}`}>{rt.title}</div>
                        <div className="text-[11px] mt-1 text-[var(--fiori-text-secondary)]">
                          {rt.subtitle}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 pt-3 border-t border-[var(--fiori-border-subtle)]">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[var(--fiori-text-secondary)] font-semibold">
                      انبار تحویل‌گیرنده <span className="text-[var(--fiori-negative)]">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsQuickWarehouseOpen(true)}
                      className="text-[var(--fiori-positive)] hover:underline font-semibold text-[11px] flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>انبار جدید</span>
                    </button>
                  </div>
                  <select
                    value={warehouseId}
                    onChange={e => {
                      setWarehouseId(e.target.value);
                      const wh = localWarehouses.find(w => w.id === e.target.value);
                      if (wh && wh.locations.length > 0) setLocationCode(wh.locations[0]);
                    }}
                    className="fiori-input w-full"
                  >
                    {localWarehouses.map(w => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1.5">
                    جایگاه / پالت انبارش
                    <ContextualHelp
                      title="جایگاه انبارش"
                      description="کد محل قرارگیری فیزیکی رول یا پالت در سالن انبار."
                      example="LOC-RAW-A1"
                    />
                  </label>
                  <select
                    value={locationCode}
                    onChange={e => setLocationCode(e.target.value)}
                    className="fiori-input w-full fiori-ltr-code font-mono"
                  >
                    {availableLocations.map(loc => (
                      <option key={loc} value={loc}>
                        {loc}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1.5">
                    شماره بارنامه / قبض باسکول
                  </label>
                  <input
                    type="text"
                    value={referenceNumber}
                    onChange={e => setReferenceNumber(e.target.value)}
                    placeholder="مثلاً WB-1403-8821"
                    className="fiori-input w-full fiori-ltr-code font-mono"
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Item Selection, Smart Progressive Disclosure & Multi-Contract Split */}
          {step === 2 && (
            <div className="space-y-4">
              {/* Item Searchable Select + Quick Create Part Button */}
              <div className="grid grid-cols-1 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[var(--fiori-text-secondary)] font-semibold">
                      انتخاب کالا / ماده اولیه از کاتالوگ <span className="text-[var(--fiori-negative)]">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsQuickPartOpen(true)}
                      className="text-[var(--fiori-positive)] hover:underline font-semibold text-[11px] flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>تعریف سریع کالا / ورق جدید</span>
                    </button>
                  </div>
                  <SearchableSelect
                    options={partSelectOptions}
                    value={selectedPartId}
                    onChange={val => setSelectedPartId(val)}
                    disabled={eligibleParts.length === 0}
                    placeholder="جستجو و انتخاب کالا با کد، نام یا گرید..."
                    searchPlaceholder="تایپ کد کالا (مثلاً 150009) یا نام کالا..."
                    required
                  />
                </div>
              </div>

              {/* Automatic Read-Only Item Master Specification Banner + Explicit Entry Mode Selector */}
              {selectedPart && (
                <div className="bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Info className="w-4 h-4 text-[var(--fiori-brand)] shrink-0" />
                      <span className="text-[var(--fiori-text-secondary)]">مشخصات ثبت‌شده در کاتالوگ:</span>
                      <strong className="text-[var(--fiori-text-primary)]">{selectedPart.name}</strong>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-[var(--fiori-text-secondary)]">
                      <span className="font-mono fiori-ltr-code">کد: {selectedPart.code}</span>
                      <span>·</span>
                      <span className="font-semibold text-[var(--fiori-brand)]">
                        واحد انبارداری کاتالوگ: {selectedUnitFullFa}
                      </span>
                      {isSheetMetal && selectedPart.materialGrade && (
                        <>
                          <span>·</span>
                          <span className="font-mono">گرید: {selectedPart.materialGrade}</span>
                        </>
                      )}
                      {isSheetMetal && selectedPart.thicknessMm && (
                        <>
                          <span>·</span>
                          <span className="font-mono">ضخامت: {selectedPart.thicknessMm} mm</span>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Explicit Roll/Coil vs Standard Item Mode Switcher */}
                  <div className="flex items-center gap-1.5 bg-[var(--fiori-bg-surface)] p-1 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)]">
                    <span className="text-[10px] font-semibold text-[var(--fiori-text-secondary)] px-1.5">حالت ثبت:</span>
                    <button
                      type="button"
                      onClick={() => setEntryFormatOverride('COIL')}
                      className={`px-2.5 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] font-semibold transition-all cursor-pointer ${
                        isSheetMetal
                          ? 'bg-[var(--fiori-brand)] text-white'
                          : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                      }`}
                    >
                      رول / کلاف ورق فولادی (kg)
                    </button>
                    <button
                      type="button"
                      onClick={() => setEntryFormatOverride('PIECE')}
                      className={`px-2.5 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] font-semibold transition-all cursor-pointer ${
                        !isSheetMetal
                          ? 'bg-[var(--fiori-brand)] text-white'
                          : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                      }`}
                    >
                      کالا / قطعه ({selectedUnitShortFa})
                    </button>
                  </div>
                </div>
              )}

              {/* PROGRESSIVE DISCLOSURE: Sheet Metal Specific Tracking & Multi-Coil Consignment */}
              {isSheetMetal ? (
                <div className="space-y-4 bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] rounded-[var(--fiori-radius-md)] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-[var(--fiori-text-primary)] flex items-center gap-2">
                      <Layers className="w-4 h-4 text-[var(--fiori-brand)]" />
                      <span>نحوه ورود رول/کلاف‌های ورق فولادی</span>
                    </div>

                    {/* Mode Toggle: Single Coil vs Multi-Coils (Batch) */}
                    <div className="flex items-center bg-[var(--fiori-bg-surface)] p-1 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)]">
                      <button
                        type="button"
                        onClick={() => setCoilEntryMode('SINGLE')}
                        className={`px-3 py-1 rounded-[var(--fiori-radius-sm)] text-xs font-semibold transition-all cursor-pointer ${
                          coilEntryMode === 'SINGLE'
                            ? 'bg-[var(--fiori-brand)] text-white'
                            : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                        }`}
                      >
                        ثبت تک‌رول
                      </button>
                      <button
                        type="button"
                        onClick={() => setCoilEntryMode('MULTI')}
                        className={`px-3 py-1 rounded-[var(--fiori-radius-sm)] text-xs font-semibold transition-all cursor-pointer ${
                          coilEntryMode === 'MULTI'
                            ? 'bg-[var(--fiori-brand)] text-white'
                            : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                        }`}
                      >
                        ورود دسته‌ای چند رول همزمان (مثلاً ۳ رول)
                      </button>
                    </div>
                  </div>

                  {/* Sheet-Metal Technical Specs: auto-loaded from catalog; only expand inputs if missing or user clicks Edit */}
                  {sheetMaterialGrade.trim() && Number(sheetThicknessMm) > 0 && !editCatalogSpecs ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-[var(--fiori-bg-surface)] px-3 py-2 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)] text-xs">
                      <div className="flex flex-wrap items-center gap-3 text-[var(--fiori-text-secondary)]">
                        <span className="font-semibold text-[var(--fiori-text-primary)]">مشخصات فنی ورق (از کاتالوگ):</span>
                        <span>
                          گرید: <strong className="font-mono text-[var(--fiori-brand)] fiori-ltr-code">{sheetMaterialGrade}</strong>
                        </span>
                        <span>·</span>
                        <span>
                          ضخامت: <strong className="font-mono text-[var(--fiori-text-primary)]">{toPersianDigits(sheetThicknessMm)} mm</strong>
                        </span>
                        {Number(sheetWidthMm) > 0 && (
                          <>
                            <span>·</span>
                            <span>
                              عرض: <strong className="font-mono text-[var(--fiori-text-primary)]">{toPersianDigits(sheetWidthMm)} mm</strong>
                            </span>
                          </>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditCatalogSpecs(true)}
                        className="text-[11px] font-semibold text-[var(--fiori-brand)] hover:underline cursor-pointer"
                      >
                        ویرایش مشخصات این محموله
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-[var(--fiori-bg-surface)] p-3 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)]">
                      <div>
                        <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                          گرید متریال ورق <span className="text-[var(--fiori-negative)]">*</span>
                        </label>
                        <input
                          type="text"
                          value={sheetMaterialGrade}
                          onChange={e => setSheetMaterialGrade(e.target.value)}
                          placeholder="مثلاً DC04 یا ST12"
                          className="fiori-input w-full fiori-ltr-code font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                          ضخامت ورق (mm) <span className="text-[var(--fiori-negative)]">*</span>
                        </label>
                        <input
                          type="number"
                          step="0.05"
                          min="0"
                          value={sheetThicknessMm}
                          onChange={e => setSheetThicknessMm(e.target.value)}
                          placeholder="مثلاً 1.5"
                          className="fiori-input w-full font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                          عرض رول ورق (mm - اختیاری)
                        </label>
                        <input
                          type="number"
                          step="1"
                          min="0"
                          value={sheetWidthMm}
                          onChange={e => setSheetWidthMm(e.target.value)}
                          placeholder="مثلاً 1000 یا 1250"
                          className="fiori-input w-full font-mono"
                        />
                      </div>
                    </div>
                  )}

                  {coilEntryMode === 'SINGLE' ? (
                    /* Single Coil Fields — Roll Weight highlighted prominently */
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[var(--fiori-text-primary)] font-bold mb-1">
                          وزن رول / باسکول (کیلوگرم) <span className="text-[var(--fiori-negative)]">*</span>
                        </label>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          value={quantity}
                          onChange={e => {
                            const val = e.target.value;
                            setQuantity(val);
                            if (contractAllocations.length === 1) {
                              setContractAllocations([{ ...contractAllocations[0], allocatedWeightKg: val }]);
                            }
                          }}
                          placeholder="وزن خالص رول به کیلوگرم (مثلاً 2450)"
                          className={`fiori-input w-full font-mono font-bold ${
                            enteredQty <= 0 ? '!border-[var(--fiori-brand)] ring-1 ring-[var(--fiori-brand-border)]' : ''
                          }`}
                        />
                      </div>

                      <div>
                        <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                          شماره کویل‌پک (Coil-Pack) <span className="text-[var(--fiori-negative)]">*</span>
                        </label>
                        <input
                          type="text"
                          value={coilPackNumber}
                          onChange={e => setCoilPackNumber(e.target.value)}
                          placeholder="مثلاً PK-ST12-1403-09"
                          className="fiori-input w-full fiori-ltr-code font-mono"
                        />
                      </div>

                      <div>
                        <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                          شناسه رول در کارخانه (اختیاری)
                        </label>
                        <input
                          type="text"
                          value={physicalCoilCode}
                          onChange={e => setPhysicalCoilCode(e.target.value)}
                          placeholder="مثلاً COIL-01"
                          className="fiori-input w-full fiori-ltr-code font-mono"
                        />
                      </div>

                      <div>
                        <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                          شماره ذوب (Heat No)
                        </label>
                        <input
                          type="text"
                          value={heatNumber}
                          onChange={e => setHeatNumber(e.target.value)}
                          placeholder="مثلاً HT-MOB-9921"
                          className="fiori-input w-full fiori-ltr-code font-mono"
                        />
                      </div>
                    </div>
                  ) : (
                    /* Multi-Coil Consignment Table (3 coils scenario) */
                    <div className="space-y-3 bg-[var(--fiori-bg-surface)] p-3.5 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)]">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--fiori-text-primary)] text-xs">
                          فهرست رول‌های محموله (تعداد: {batchCoils.length} حلقه رول)
                        </span>
                        <button
                          type="button"
                          onClick={handleAddBatchCoilRow}
                          className="sap-btn-standard px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>افزودن رول دیگر به محموله</span>
                        </button>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-right text-xs sap-table-compact">
                          <thead>
                            <tr>
                              <th>ردیف</th>
                              <th>شماره کویل‌پک (پلاک ساپکو)</th>
                              <th>کد رول در کارگاه</th>
                              <th>وزن خالص باسکول (kg)</th>
                              <th>شماره ذوب</th>
                              <th className="text-center">حذف</th>
                            </tr>
                          </thead>
                          <tbody>
                            {batchCoils.map((coil, idx) => (
                              <tr key={coil.id}>
                                <td className="font-mono text-[var(--fiori-text-muted)]">{idx + 1}</td>
                                <td>
                                  <input
                                    type="text"
                                    value={coil.coilPackNumber}
                                    onChange={e => handleUpdateBatchCoil(coil.id, 'coilPackNumber', e.target.value)}
                                    placeholder="CP-1403-..."
                                    className="fiori-input w-full fiori-ltr-code font-mono text-xs !py-1"
                                  />
                                </td>
                                <td>
                                  <input
                                    type="text"
                                    value={coil.physicalCoilCode}
                                    onChange={e => handleUpdateBatchCoil(coil.id, 'physicalCoilCode', e.target.value)}
                                    placeholder="COIL-..."
                                    className="fiori-input w-full fiori-ltr-code font-mono text-xs !py-1"
                                  />
                                </td>
                                <td>
                                  <input
                                    type="number"
                                    value={coil.weightKg}
                                    onChange={e => handleUpdateBatchCoil(coil.id, 'weightKg', e.target.value)}
                                    placeholder="2000"
                                    className="fiori-input w-full font-mono font-bold text-xs !py-1"
                                  />
                                </td>
                                <td>
                                  <input
                                    type="text"
                                    value={coil.heatNumber}
                                    onChange={e => handleUpdateBatchCoil(coil.id, 'heatNumber', e.target.value)}
                                    placeholder="HT-..."
                                    className="fiori-input w-full fiori-ltr-code font-mono text-xs !py-1"
                                  />
                                </td>
                                <td className="text-center">
                                  {batchCoils.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveBatchCoilRow(coil.id)}
                                      className="p-1 text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] rounded-[var(--fiori-radius-sm)] cursor-pointer"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-[var(--fiori-border-subtle)] font-semibold text-xs">
                        <span className="text-[var(--fiori-text-secondary)]">مجموع وزن باسکول محموله ({batchCoils.length} رول):</span>
                        <span className="font-mono text-[var(--fiori-brand)] font-bold text-sm tabular-nums">
                          {formatWeightKg(totalBatchWeightKg)}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Multi-Contract Split Section + Quick Create Contract Button */}
                  <div className="pt-3 border-t border-[var(--fiori-brand-border)] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold text-[var(--fiori-text-primary)]">
                        تخصیص وزن رول به قراردادها
                        <ContextualHelp
                          title="تخصیص قرارداد"
                          description="اگر این رول‌ها برای قرارداد خاصی هستند، آن را انتخاب کنید. اگر هنوز قراردادی ثبت نشده، با کلیک بر روی «تعریف سریع قرارداد جدید» درجا آن را بسازید."
                        />
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setIsQuickContractOpen(true)}
                          className="sap-btn-standard px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>تعریف سریع قرارداد جدید</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleAddContractRow}
                          className="sap-btn-standard px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>تسهیم چند قراردادی</span>
                        </button>
                      </div>
                    </div>

                    {localContracts.length === 0 ? (
                      <FioriMessageStrip
                        tone="warning"
                        compact
                        actions={
                          <button
                            type="button"
                            onClick={() => setIsQuickContractOpen(true)}
                            className="sap-btn-emphasized px-2.5 py-1 text-[11px] cursor-pointer"
                          >
                            ثبت فوری قرارداد
                          </button>
                        }
                      >
                        هنوز هیچ قراردادی در سیستم تعریف نشده است. جهت ثبت سهمیه، قرارداد جدید تعریف کنید.
                      </FioriMessageStrip>
                    ) : (
                      contractAllocations.map((row, index) => (
                        <div key={index} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center bg-[var(--fiori-bg-surface)] p-2.5 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)]">
                          <div className="sm:col-span-7">
                            <select
                              value={row.contractId}
                              onChange={e => {
                                const next = [...contractAllocations];
                                next[index].contractId = e.target.value;
                                setContractAllocations(next);
                              }}
                              className="fiori-input w-full"
                            >
                              {localContracts.map(c => (
                                <option key={c.id} value={c.id}>
                                  {c.contractNumber} — {c.title || c.customerName} ({c.materialGrade || 'DC04'})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="sm:col-span-4 flex items-center gap-1.5">
                            <input
                              type="number"
                              step="any"
                              value={row.allocatedWeightKg}
                              onChange={e => {
                                const next = [...contractAllocations];
                                next[index].allocatedWeightKg = e.target.value;
                                setContractAllocations(next);
                              }}
                              placeholder="وزن سهم (kg)"
                              className="fiori-input w-full font-mono font-bold"
                            />
                            <span className="text-[var(--fiori-text-secondary)] font-mono">kg</span>
                          </div>
                          <div className="sm:col-span-1 flex justify-end">
                            {contractAllocations.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleRemoveContractRow(index)}
                                className="p-1.5 text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] rounded-[var(--fiori-radius-sm)] cursor-pointer"
                                title="حذف این ردیف قرارداد"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))
                    )}

                    <div className="flex flex-wrap items-center justify-between text-[11px] pt-1 text-[var(--fiori-text-secondary)]">
                      <span>
                        مجموع تخصیص‌یافته به قراردادها:{' '}
                        <strong className="font-mono text-[var(--fiori-text-primary)]">{formatWeightKg(totalAllocatedKg)}</strong>
                      </span>
                      <span
                        className={`font-mono font-semibold ${
                          allocationDiffKg < 0
                            ? 'text-[var(--fiori-negative)]'
                            : allocationDiffKg === 0
                            ? 'text-[var(--fiori-positive)]'
                            : 'text-[var(--fiori-critical)]'
                        }`}
                      >
                        {allocationDiffKg === 0
                          ? '✓ کل وزن رول به طور کامل به قرارداد(ها) تخصیص یافت'
                          : allocationDiffKg > 0
                          ? `وزن آزاد / بدون قرارداد: ${formatWeightKg(allocationDiffKg)}`
                          : `خطا: اضافه‌تخصیص بیش از وزن رول (${formatWeightKg(Math.abs(allocationDiffKg))})`}
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                /* Non-Steel Items: Rubber Rolls, Fasteners, Consumables, Length Items, Finished Goods */
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 bg-[var(--fiori-bg-subtle)] p-3.5 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)]">
                  <div>
                    <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                      مقدار دریافتی ({selectedUnitFullFa}) <span className="text-[var(--fiori-negative)]">*</span>
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={quantity}
                      onChange={e => setQuantity(e.target.value)}
                      placeholder={selectedUnitCode === 'ROLL' ? 'مثلاً 50 حلقه' : 'مثلاً 500'}
                      className="fiori-input w-full font-mono font-bold tabular-nums"
                      dir="ltr"
                    />
                  </div>
                  <div>
                    <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                      شماره بچ / ردیابی (اختیاری)
                    </label>
                    <input
                      type="text"
                      value={coilPackNumber}
                      onChange={e => setCoilPackNumber(e.target.value)}
                      placeholder="BATCH-..."
                      className="fiori-input w-full fiori-ltr-code font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                      قرارداد مرتبط (اختیاری)
                    </label>
                    <SearchableSelect
                      options={contractSelectOptions}
                      value={contractAllocations[0]?.contractId || ''}
                      onChange={val =>
                        setContractAllocations(
                          val ? [{ contractId: val, allocatedWeightKg: String(calculatedWeightKg || enteredQty) }] : []
                        )
                      }
                      placeholder="بدون قرارداد (موجودی آزاد ملکی)"
                      searchPlaceholder="جستجوی شماره یا عنوان قرارداد..."
                      allowClear
                    />
                  </div>
                </div>
              )}

              {/* Quality Status & Notes */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                    وضعیت تایید کنترل کیفیت (QC)
                  </label>
                  <select
                    value={qualityStatus}
                    onChange={e => setQualityStatus(e.target.value as StockQualityStatus)}
                    className="fiori-input w-full"
                  >
                    <option value="AVAILABLE">سالم و قابل مصرف در خطوط پرس</option>
                    <option value="QUARANTINE">در انتظار آزمایشگاه / قرنطینه</option>
                    <option value="QUALITY_BLOCKED">مردود / بلوکه کیفی</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                    توضیحات و یادداشت سند
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder="نام راننده، شماره پلاک خودرو، توضیحات تخلیه..."
                    className="fiori-input w-full"
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: Review & Confirm */}
          {step === 3 && (
            <div className="bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-4 space-y-3.5">
              <div className="flex items-center gap-2 text-[var(--fiori-text-primary)] font-semibold text-sm border-b border-[var(--fiori-border-subtle)] pb-2.5">
                <FileText className="w-4 h-4 text-[var(--fiori-positive)]" />
                <span>پیش‌نمایش اطلاعات سند پیش از ثبت نهایی</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="sap-card p-3">
                  <span className="text-[var(--fiori-text-secondary)] block">نوع رسید و انبار:</span>
                  <strong className="text-[var(--fiori-text-primary)] mt-1 block">
                    {receiptTypes.find(r => r.id === receiptSubType)?.title} — {currentWarehouse?.name} ({locationCode})
                  </strong>
                </div>

                <div className="sap-card p-3">
                  <span className="text-[var(--fiori-text-secondary)] block">کالا / متریال انتخابی:</span>
                  <strong className="text-[var(--fiori-text-primary)] mt-1 block">
                    {selectedPart?.name} ({selectedPart?.code})
                  </strong>
                </div>

                <div className="bg-[var(--fiori-positive-bg)] p-3 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-positive-border)]">
                  <span className="text-[var(--fiori-positive)] block">مقدار کل ورودی به انبار:</span>
                  <strong className="text-[var(--fiori-positive)] font-mono text-sm mt-1 block tabular-nums">
                    {isSheetMetal || selectedUnitCode === 'KG'
                      ? formatWeightKg(calculatedWeightKg)
                      : `${formatNumber(enteredQty)} ${selectedUnitShortFa} (${selectedUnitCode})`}
                  </strong>
                </div>
              </div>

              {isSheetMetal && coilEntryMode === 'MULTI' && (
                <div className="sap-card p-3">
                  <span className="text-[var(--fiori-text-secondary)] block mb-1.5 font-semibold">
                    کلاف‌های ثبت‌شده در این محموله ({batchCoils.length} رول):
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {batchCoils.map((c, i) => (
                      <FioriObjectStatus
                        key={i}
                        tone="neutral"
                        ltrCode
                        label={`${c.coilPackNumber} (${formatNumber(Number(c.weightKg))} kg)`}
                      />
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </FioriDialog>

      {/* QUICK CONTRACT CREATION MODAL */}
      <FioriDialog
        isOpen={isQuickContractOpen}
        onClose={() => setIsQuickContractOpen(false)}
        title="تعریف سریع قرارداد و سهمیه جدید (درجا)"
        icon={<Tag className="w-4 h-4" />}
        tone="positive"
        size="sm"
        disableClose={submittingQuick}
        footer={
          <div className="w-full flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsQuickContractOpen(false)}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="quick-receipt-contract-form"
              disabled={submittingQuick}
              className="fiori-btn-positive px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submittingQuick ? 'در حال ثبت...' : 'ثبت و انتخاب قرارداد'}
            </button>
          </div>
        }
      >
        <form id="quick-receipt-contract-form" onSubmit={handleQuickCreateContract} className="space-y-3 text-xs">
          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
              شماره قرارداد <span className="text-[var(--fiori-negative)]">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="مثلاً CNT-1403-SAPCO-12"
              value={qContractNumber}
              onChange={e => setQContractNumber(e.target.value)}
              className="fiori-input w-full fiori-ltr-code font-mono"
            />
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
              طرف حساب / مشتری
            </label>
            <input
              type="text"
              placeholder="ساپکو / شرکت سازه‌گستر..."
              value={qContractCustomer}
              onChange={e => setQContractCustomer(e.target.value)}
              className="fiori-input w-full"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">سهمیه وزنی (kg)</label>
              <input
                type="number"
                value={qContractWeight}
                onChange={e => setQContractWeight(e.target.value)}
                className="fiori-input w-full font-mono"
              />
            </div>
            <div>
              <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">گرید متریال</label>
              <input
                type="text"
                value={qContractGrade}
                onChange={e => setQContractGrade(e.target.value)}
                placeholder="DC04"
                className="fiori-input w-full fiori-ltr-code font-mono"
              />
            </div>
          </div>
        </form>
      </FioriDialog>

      {/* QUICK PART CREATION MODAL */}
      <FioriDialog
        isOpen={isQuickPartOpen}
        onClose={() => setIsQuickPartOpen(false)}
        title="تعریف سریع کالا / ورق در کاتالوگ (درجا)"
        icon={<Layers className="w-4 h-4" />}
        tone="positive"
        size="sm"
        disableClose={submittingQuick}
        footer={
          <div className="w-full flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsQuickPartOpen(false)}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="quick-receipt-part-form"
              disabled={submittingQuick}
              className="fiori-btn-positive px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submittingQuick ? 'در حال ثبت...' : 'ثبت و انتخاب کالا'}
            </button>
          </div>
        }
      >
        <form id="quick-receipt-part-form" onSubmit={handleQuickCreatePart} className="space-y-3 text-xs">
          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
              کد کالا / رول <span className="text-[var(--fiori-negative)]">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="مثلاً PRT-RAW-DC04-08"
              value={qPartCode}
              onChange={e => setQPartCode(e.target.value)}
              className="fiori-input w-full fiori-ltr-code font-mono"
            />
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
              نام کالا / شرح ورق <span className="text-[var(--fiori-negative)]">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="ورق رول DC04 ضخامت ۰.۸ میلیمتر عرض ۱۲۵۰"
              value={qPartName}
              onChange={e => setQPartName(e.target.value)}
              className="fiori-input w-full"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">گروه کالا</label>
              <select
                value={qPartCategory}
                onChange={e => setQPartCategory(e.target.value as any)}
                className="fiori-input w-full"
              >
                <option value="RAW_MATERIAL">ماده اولیه (ورق و رول)</option>
                <option value="WIP_PART">نیم‌ساخته (WIP)</option>
                <option value="FINISHED_GOOD">محصول نهایی</option>
              </select>
            </div>
            <div>
              <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">واحد سنجش</label>
              <select
                value={qPartUnit}
                onChange={e => setQPartUnit(e.target.value)}
                className="fiori-input w-full"
              >
                <option value="KG">کیلوگرم (KG)</option>
                <option value="PCS">عدد (PCS)</option>
                <option value="ROLL">حلقه / رول (ROLL)</option>
                <option value="M">متر (M)</option>
                <option value="CM">سانتی‌متر (CM)</option>
                <option value="MM">میلی‌متر (MM)</option>
                <option value="G">گرم (G)</option>
                <option value="SET">ست / دست (SET)</option>
                <option value="LITER">لیتر (LITER)</option>
                <option value="SHEET">برگ ورق (SHEET)</option>
              </select>
            </div>
          </div>

          {qPartUnit === 'KG' || qPartUnit === 'SHEET' ? (
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">گرید</label>
                <input
                  type="text"
                  value={qPartGrade}
                  onChange={e => setQPartGrade(e.target.value)}
                  placeholder="مثلاً S235JR"
                  className="fiori-input w-full fiori-ltr-code font-mono"
                />
              </div>
              <div>
                <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">ضخامت (mm)</label>
                <input
                  type="number"
                  step="0.05"
                  min="0"
                  value={qPartThickness}
                  onChange={e => setQPartThickness(e.target.value)}
                  placeholder="مثلاً 1.5"
                  className="fiori-input w-full font-mono"
                />
              </div>
              <div>
                <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">عرض رول (mm)</label>
                <input
                  type="number"
                  min="0"
                  value={qPartWidth}
                  onChange={e => setQPartWidth(e.target.value)}
                  placeholder="مثلاً 1250"
                  className="fiori-input w-full font-mono"
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                وزن تقریبی هر {getUomShortLabelFa(qPartUnit)} (کیلوگرم - اختیاری)
              </label>
              <input
                type="number"
                step="any"
                min="0"
                value={qPartWeightPerUnit}
                onChange={e => setQPartWeightPerUnit(e.target.value)}
                placeholder="در صورت نیاز وارد کنید (مثلاً 0.45)"
                className="fiori-input w-full font-mono"
              />
            </div>
          )}
        </form>
      </FioriDialog>

      {/* QUICK WAREHOUSE CREATION MODAL */}
      <FioriDialog
        isOpen={isQuickWarehouseOpen}
        onClose={() => setIsQuickWarehouseOpen(false)}
        title="تعریف سریع انبار جدید (درجا)"
        icon={<Building2 className="w-4 h-4" />}
        tone="positive"
        size="sm"
        disableClose={submittingQuick}
        footer={
          <div className="w-full flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsQuickWarehouseOpen(false)}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="quick-receipt-wh-form"
              disabled={submittingQuick}
              className="fiori-btn-positive px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submittingQuick ? 'در حال ثبت...' : 'ثبت و انتخاب انبار'}
            </button>
          </div>
        }
      >
        <form id="quick-receipt-wh-form" onSubmit={handleQuickCreateWarehouse} className="space-y-3 text-xs">
          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
              کد انبار <span className="text-[var(--fiori-negative)]">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="مثلاً WH-RAW-NEW"
              value={qWhCode}
              onChange={e => setQWhCode(e.target.value)}
              className="fiori-input w-full fiori-ltr-code font-mono"
            />
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
              نام انبار <span className="text-[var(--fiori-negative)]">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="مثلاً انبار مرکزی رول و ورق شماره ۲"
              value={qWhName}
              onChange={e => setQWhName(e.target.value)}
              className="fiori-input w-full"
            />
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
              جایگاه‌های فیزیکی (با کاما جدا کنید)
            </label>
            <input
              type="text"
              placeholder="LOC-A1, LOC-A2, LOC-B1"
              value={qWhLocations}
              onChange={e => setQWhLocations(e.target.value)}
              className="fiori-input w-full fiori-ltr-code font-mono"
            />
          </div>
        </form>
      </FioriDialog>
    </>
  );
};
