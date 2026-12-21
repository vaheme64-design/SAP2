import React, { useState, useMemo, useEffect } from 'react';
import {
  GitFork,
  Clock,
  AlertOctagon,
  Cpu,
  Plus,
  Layers,
  ChevronDown,
  ChevronUp,
  CheckCircle2,
  Settings,
  Trash2,
  Edit3,
  Wrench,
  ArrowLeft,
  X,
  PlayCircle,
  FileCheck2,
  ShieldCheck,
  Search,
  Sparkles,
  Tag,
  HelpCircle,
  Filter,
  Check,
  AlertCircle,
  FileText,
  Scissors,
} from 'lucide-react';
import {
  Routing,
  OperationStep,
  Part,
  Machine,
  DieMold,
  ProcessType,
  PROCESS_DEFINITIONS,
  CarModel,
  OperationDefinition,
} from '../types/inventory';
import { toPersianDigits, formatNumber } from '../utils/formatters';
import { MasterDataDifferenceGuideModal } from './common/MasterDataDifferenceGuideModal';
import { TraceabilityTagModal } from './wip/TraceabilityTagModal';
import { SearchableSelect } from './common/SearchableSelect';
import { EmptyState } from './common/EmptyState';
import { ClearFiltersButton } from './common/ClearFiltersButton';
import {
  FioriDialog,
  FioriMessageStrip,
  FioriObjectStatus,
  FioriToolbar,
} from './fiori/ui';
import { useErpRouter } from '../context/RouterContext';
import { useEnterpriseUx } from '../context/EnterpriseUxContext';

interface RoutingsViewProps {
  routings: Routing[];
  parts: Part[];
  machines: Machine[];
  dies?: DieMold[];
  operations?: OperationDefinition[];
  processCategories?: Array<{ code: string; name: string; description?: string; category?: string }>;
  onProcessCategoriesChanged?: () => void;
  onManageProcessCategories?: () => void;
  onManageOperations?: () => void;
  onSaveRouting: (routing: Partial<Routing>) => Promise<{ success: boolean; message?: string; error?: string }>;
  onDeleteRouting?: (id: string) => Promise<{ success: boolean; message?: string; error?: string }>;
  onDirectProduce?: (partId: string, stageId?: string, machineId?: string) => void;
  onSaveMachine?: (mch: Partial<Machine>) => Promise<{ success: boolean; message?: string; error?: string }>;
  onSaveDie?: (die: Partial<DieMold>) => Promise<{ success: boolean; message?: string; error?: string }>;
}

export const RoutingsView: React.FC<RoutingsViewProps> = ({
  routings,
  parts,
  machines,
  dies = [],
  operations = [],
  processCategories,
  onProcessCategoriesChanged,
  onManageProcessCategories,
  onManageOperations,
  onSaveRouting,
  onDeleteRouting,
  onDirectProduce,
  onSaveMachine,
  onSaveDie,
}) => {
  const { traceDocument, route, clearDocQuery, pushSelectionStep } = useErpRouter();
  const { requestConfirm } = useEnterpriseUx();
  const [selectedRoutingId, setSelectedRoutingId] = useState<string>(routings[0]?.id || '');
  const [expandedSteps, setExpandedSteps] = useState<Record<number, boolean>>({});
  const [viewMode, setViewMode] = useState<'DIRECTORY' | 'STEPPER'>('STEPPER');

  // Dynamic Car Models from API
  const [carModelsList, setCarModelsList] = useState<CarModel[]>([]);
  const [selectedCarModel, setSelectedCarModel] = useState<string>('ALL');

  useEffect(() => {
    fetch('/api/car-models')
      .then(r => r.json())
      .then(data => {
        if (data.success && Array.isArray(data.data)) {
          setCarModelsList(data.data);
        }
      })
      .catch(() => {});
  }, []);

  // Search & Filtering State
  const [searchQuery, setSearchQuery] = useState(route.docQuery || '');

  useEffect(() => {
    if (!route.docQuery) return;
    const q = route.docQuery.trim().toLowerCase();
    setSearchQuery(route.docQuery);
    setSelectedCarModel('ALL');
    const matched = routings.find(
      r => r.partCode.toLowerCase().includes(q) || r.partName.toLowerCase().includes(q),
    );
    if (matched) {
      setSelectedRoutingId(matched.id);
      setViewMode('STEPPER');
    }
  }, [route.docQuery, routings]);

  // Modals
  const [isNewRoutingModalOpen, setIsNewRoutingModalOpen] = useState(false);
  const [isEditRoutingModalOpen, setIsEditRoutingModalOpen] = useState(false);
  const [isStepModalOpen, setIsStepModalOpen] = useState(false);
  const [editingStepIndex, setEditingStepIndex] = useState<number | null>(null);
  const [isGuideModalOpen, setIsGuideModalOpen] = useState(false);
  const [isTraceabilityModalOpen, setIsTraceabilityModalOpen] = useState(false);
  const [actionNotice, setActionNotice] = useState<{
    type: 'success' | 'error' | 'warning';
    message: string;
  } | null>(null);

  // Operations Library (from props or API)
  const [operationsLibrary, setOperationsLibrary] = useState<OperationDefinition[]>(operations);
  const [selectedMasterOpId, setSelectedMasterOpId] = useState<string>('');
  const [availableProcesses, setAvailableProcesses] = useState<
    Array<{ code: string; name: string; description?: string; category?: string }>
  >(() =>
    processCategories && processCategories.length > 0
      ? processCategories.map(p => ({
          code: String(p.code).toUpperCase(),
          name: p.name,
          description: p.description,
          category: p.category,
        }))
      : PROCESS_DEFINITIONS.map(p => ({ code: p.code, name: p.name, description: p.description })),
  );
  const [grantingMachineCap, setGrantingMachineCap] = useState(false);

  const [loadingMasterOps, setLoadingMasterOps] = useState(false);

  const refreshOperationsAndProcesses = async () => {
    setLoadingMasterOps(true);
    try {
      const [opRes, procRes] = await Promise.all([
        fetch('/api/operations?fresh=1').then(r => r.json()).catch(() => ({ success: false })),
        fetch('/api/processes?fresh=1').then(r => r.json()).catch(() => ({ success: false })),
      ]);
      if (opRes.success && Array.isArray(opRes.data)) {
        setOperationsLibrary(opRes.data);
      }
      if (procRes.success && Array.isArray(procRes.data) && procRes.data.length > 0) {
        setAvailableProcesses(
          procRes.data
            .filter((p: any) => p?.code)
            .map((p: any) => ({
              code: String(p.code).toUpperCase(),
              name: p.name || String(p.code),
              description: p.description,
              category: p.category,
            })),
        );
      }
      if (onProcessCategoriesChanged) {
        onProcessCategoriesChanged();
      }
    } finally {
      setLoadingMasterOps(false);
    }
  };

  useEffect(() => {
    if (operations && operations.length > 0) {
      setOperationsLibrary(operations);
    }
  }, [operations]);

  useEffect(() => {
    refreshOperationsAndProcesses();
  }, []);

  // Keep 1:1 synchronized with MasterDataHubView's live processCategories catalog
  useEffect(() => {
    if (processCategories && processCategories.length > 0) {
      setAvailableProcesses(
        processCategories.map(p => ({
          code: String(p.code).toUpperCase(),
          name: p.name || String(p.code),
          description: p.description,
          category: p.category,
        })),
      );
    }
  }, [processCategories]);

  // Refresh latest operations & processes whenever Step Modal opens
  useEffect(() => {
    if (!isStepModalOpen) return;
    refreshOperationsAndProcesses();
  }, [isStepModalOpen]);

  const getProcessLabel = (code?: string): string => {
    if (!code) return 'نامشخص';
    const upper = String(code).toUpperCase();
    const found = availableProcesses.find(p => p.code.toUpperCase() === upper);
    return found ? found.name : upper;
  };

  const resolveOperationProcessType = (op: OperationDefinition): ProcessType => {
    const legacyCoarse = new Set(['STAMPING', 'WELDING', 'SURFACE_FINISH', 'QC_PACK']);
    const directPt = String(op.processType || '').trim().toUpperCase().replace(/\s+/g, '_');
    if (directPt && !legacyCoarse.has(directPt)) {
      return directPt as ProcessType;
    }
    const catUpper = String(op.category || '').trim().toUpperCase().replace(/\s+/g, '_');
    if (catUpper && !legacyCoarse.has(catUpper)) {
      return catUpper as ProcessType;
    }
    const text = `${op.code || ''} ${op.name || ''} ${op.stationType || ''}`.toLowerCase();
    if (text.includes('پانچ') || text.includes('سوراخ') || text.includes('punch') || text.includes('pierc')) {
      return 'PUNCH_FORM';
    }
    if (text.includes('بلنک') || text.includes('خالی') || text.includes('blank')) {
      return 'BLANKING';
    }
    if (text.includes('کشش') || text.includes('draw')) {
      return 'DRAWING';
    }
    if (text.includes('دوربر') || text.includes('لبه‌بر') || text.includes('لبه بر') || text.includes('trim')) {
      return 'TRIMMING';
    }
    if (text.includes('خم') || text.includes('bend')) {
      return 'BENDING';
    }
    if (text.includes('برش') || text.includes('گیوتین') || text.includes('رول') || text.includes('shear') || text.includes('slit')) {
      return 'SHEARING';
    }
    if (text.includes('co2') || text.includes('میگ') || text.includes('mig')) {
      return 'CO2_WELD';
    }
    if (text.includes('جوش') || text.includes('spot') || text.includes('weld')) {
      return 'SPOT_WELD';
    }
    if (text.includes('رنگ') || text.includes('پوشش') || text.includes('آبکاری') || text.includes('paint')) {
      return 'PAINT';
    }
    if (text.includes('مونتاژ') || text.includes('بسته‌بندی') || text.includes('کنترل') || text.includes('assem') || text.includes('qc') || text.includes('pack')) {
      return 'ASSEMBLY';
    }
    if (catUpper === 'SHEARING') return 'SHEARING';
    if (catUpper === 'BENDING') return 'BENDING';
    if (catUpper === 'WELDING') return 'SPOT_WELD';
    if (catUpper === 'SURFACE_FINISH') return 'PAINT';
    if (catUpper === 'QC_PACK') return 'ASSEMBLY';
    return 'PUNCH_FORM';
  };

  const getMachineCapabilities = (m: Machine): string[] => {
    const raw = m.capabilities && m.capabilities.length > 0 ? m.capabilities : [m.processType];
    return Array.from(new Set(raw.map(c => String(c || '').trim().toUpperCase()).filter(Boolean)));
  };

  // Handle selecting a master operation from engineering library to auto-fill step fields
  const handleSelectMasterOperation = (opId: string) => {
    setSelectedMasterOpId(opId);
    if (!opId) return;
    const op = operationsLibrary.find(o => (o.id && o.id === opId) || o.code === opId);
    if (!op) return;

    const pType = resolveOperationProcessType(op);
    const compatibleActiveMachines = (machines || []).filter(m => {
      if (m.status !== 'ACTIVE') return false;
      const caps = getMachineCapabilities(m);
      return caps.includes(String(pType).toUpperCase());
    });

    setStepData(prev => {
      const currentMachine = machines.find(m => m.id === prev.machineId || m.code === prev.machineId);
      const currentIsCompatible =
        currentMachine &&
        currentMachine.status === 'ACTIVE' &&
        getMachineCapabilities(currentMachine).includes(String(pType).toUpperCase());

      let nextMachineId = '';
      let nextMachineName: string | undefined = undefined;
      if (currentIsCompatible && currentMachine) {
        nextMachineId = currentMachine.id;
        nextMachineName = currentMachine.name;
      } else if (compatibleActiveMachines.length === 1) {
        nextMachineId = compatibleActiveMachines[0].id;
        nextMachineName = compatibleActiveMachines[0].name;
      }

      return {
        ...prev,
        stepCode: op.code.startsWith('OP') ? op.code : `OP${prev.stepNumber || 10}_${op.code}`,
        stepName: op.name,
        processType: pType,
        standardCycleTimeSec: op.cycleTimeSec || prev.standardCycleTimeSec || 12,
        setupTimeMin: op.setupTimeMin || prev.setupTimeMin || 20,
        description: op.description || prev.description || '',
        machineId: nextMachineId,
        machineName: nextMachineName,
      };
    });
  };

  const handleGrantCapabilityToMachine = async (machine: Machine, procType: ProcessType) => {
    if (!machine || !procType) return;
    setGrantingMachineCap(true);
    try {
      const nextCaps = Array.from(
        new Set([...getMachineCapabilities(machine), String(procType).toUpperCase()])
      ) as ProcessType[];
      const payload: Partial<Machine> = {
        ...machine,
        capabilities: nextCaps,
      };
      if (onSaveMachine) {
        await onSaveMachine(payload);
      } else {
        await fetch(`/api/machines/${encodeURIComponent(machine.id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
      }
    } catch (err) {
      console.error('Failed to add capability to machine:', err);
    } finally {
      setGrantingMachineCap(false);
    }
  };

  // Quick Add Machine / Press Modal State
  const [isQuickMachineModalOpen, setIsQuickMachineModalOpen] = useState(false);
  const [quickMachineCode, setQuickMachineCode] = useState('');
  const [quickMachineName, setQuickMachineName] = useState('');
  const [quickMachineTonnage, setQuickMachineTonnage] = useState<number>(250);
  const [quickMachineHall, setQuickMachineHall] = useState('سالن پرس');
  const [savingQuickMachine, setSavingQuickMachine] = useState(false);

  // Quick Add Die / Mold Modal State
  const [isQuickDieModalOpen, setIsQuickDieModalOpen] = useState(false);
  const [quickDieCode, setQuickDieCode] = useState('');
  const [quickDieName, setQuickDieName] = useState('');
  const [quickDieTonnage, setQuickDieTonnage] = useState<number>(250);
  const [savingQuickDie, setSavingQuickDie] = useState(false);

  // Toggle for showing all dies vs only part-correlated dies
  const [showAllDies, setShowAllDies] = useState(false);

  // New Routing Form State
  const [newRoutingPartId, setNewRoutingPartId] = useState('');
  const [newRoutingVersion, setNewRoutingVersion] = useState('V1.0');
  const [newRoutingNotes, setNewRoutingNotes] = useState('');

  // Edit Routing Form State
  const [editVersion, setEditVersion] = useState('V1.0');
  const [editNotes, setEditNotes] = useState('');

  // Step Form State
  const [stepData, setStepData] = useState<Partial<OperationStep>>({
    stepNumber: 10,
    stepCode: 'OP10_BLNK',
    stepName: '',
    processType: 'BLANKING',
    machineId: '',
    dieMoldId: '',
    requiredTonnage: 250,
    setupTimeMin: 30,
    standardCycleTimeSec: 10,
    scrapNormPercent: 1.0,
    description: '',
    isSharedOperation: false,
    sharedPartId: '',
    sharedPartCode: '',
    sharedPartName: '',
    sharedYieldRatio: 1,
    sharedOperationNotes: '',
    autoReceiptEnabled: false,
    autoReceiptTrigger: 'ON_PRODUCTION_REPORT',
    autoReceiptTargetType: 'SAME_PART',
    autoReceiptPartId: '',
    autoReceiptPartCode: '',
    autoReceiptPartName: '',
    autoReceiptCategory: 'AUTO',
    autoReceiptYieldRatio: 1,
    autoReceiptNotes: '',
    isCuttingOperation: false,
    cuttingRole: 'PRIMARY_MATERIAL_CUT',
    consumesRawMaterial: true,
    cuttingDimensionMm: null,
    cuttingSideCutMm: null,
    cuttingPiecesPerStrip: null,
    cuttingNotes: '',
    inputPartId: '',
    outputPartId: '',
    transformationRatio: null,
  });
  const [sharedPartSearch, setSharedPartSearch] = useState('');
  const [sharedPartDropdownOpen, setSharedPartDropdownOpen] = useState(false);
  const [autoReceiptPartSearch, setAutoReceiptPartSearch] = useState('');
  const [autoReceiptPartDropdownOpen, setAutoReceiptPartDropdownOpen] = useState(false);

  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // Filtered Routings
  const filteredRoutings = useMemo(() => {
    return routings.filter(r => {
      const part = parts.find(p => p.id === r.partId || p.code === r.partCode);
      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        r.partCode.toLowerCase().includes(q) ||
        r.partName.toLowerCase().includes(q) ||
        (part?.carModel && part.carModel.toLowerCase().includes(q)) ||
        r.operations.some(op => op.stepName.toLowerCase().includes(q));

      const matchesCar =
        selectedCarModel === 'ALL' ||
        (part?.carModel && part.carModel.includes(selectedCarModel)) ||
        r.partName.includes(selectedCarModel);

      return matchesSearch && matchesCar;
    });
  }, [routings, parts, searchQuery, selectedCarModel]);

  const hasActiveFilter = Boolean(searchQuery.trim()) || selectedCarModel !== 'ALL';

  const activeRouting = useMemo(() => {
    if (hasActiveFilter) {
      if (filteredRoutings.length === 0) return null;
      if (selectedRoutingId) {
        const matchedInFilter = filteredRoutings.find(r => r.id === selectedRoutingId);
        if (matchedInFilter) return matchedInFilter;
      }
      return filteredRoutings[0];
    }
    if (selectedRoutingId) {
      const found = routings.find(r => r.id === selectedRoutingId);
      if (found) return found;
    }
    return filteredRoutings[0] || routings[0] || null;
  }, [routings, selectedRoutingId, filteredRoutings, hasActiveFilter]);

  useEffect(() => {
    if (filteredRoutings.length === 0) return;
    if (!selectedRoutingId || !filteredRoutings.some(r => r.id === selectedRoutingId)) {
      setSelectedRoutingId(filteredRoutings[0].id);
    }
  }, [filteredRoutings, selectedRoutingId]);

  const filteredDirectoryParts = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return parts.filter(p => {
      const r = routings.find(rt => rt.partId === p.id || rt.partCode === p.code);
      const matchesSearch =
        !q ||
        p.code.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        (p.carModel && p.carModel.toLowerCase().includes(q)) ||
        Boolean(r?.operations.some(op => op.stepName.toLowerCase().includes(q)));

      const matchesCar =
        selectedCarModel === 'ALL' ||
        (p.carModel && p.carModel.includes(selectedCarModel)) ||
        p.name.includes(selectedCarModel);

      return matchesSearch && matchesCar;
    });
  }, [parts, routings, searchQuery, selectedCarModel]);

  const filteredSharedParts = useMemo(() => {
    const q = sharedPartSearch.trim().toLowerCase();
    const candidates = parts.filter(p => !activeRouting || p.id !== activeRouting.partId);
    if (!q) return candidates.slice(0, 40);
    return candidates
      .filter(
        p =>
          p.code.toLowerCase().includes(q) ||
          p.name.toLowerCase().includes(q) ||
          (p.carModel && p.carModel.toLowerCase().includes(q)),
      )
      .slice(0, 60);
  }, [parts, sharedPartSearch, activeRouting]);

  const filteredAutoReceiptParts = useMemo(() => {
    const q = autoReceiptPartSearch.trim().toLowerCase();
    const candidates = parts.filter(p => p.category === 'FINISHED_GOOD' || p.category === 'WIP_PART');
    const pool = candidates.length > 0 ? candidates : parts;
    if (!q) return pool.slice(0, 40);
    return pool
      .filter(
        p =>
          p.code.toLowerCase().includes(q) ||
          p.name.toLowerCase().includes(q) ||
          (p.carModel && p.carModel.toLowerCase().includes(q)),
      )
      .slice(0, 60);
  }, [parts, autoReceiptPartSearch]);

  // ERP/MES Concept: Part-Die Correlation (همبستگی قطعه با قالب)
  // Only dies specifically tagged or correlated with this routing's part (by partId, partCode or name match)
  const correlatedDies = useMemo(() => {
    if (!activeRouting) return dies;
    const partId = activeRouting.partId;
    const partCode = (activeRouting.partCode || '').toLowerCase();
    const partName = (activeRouting.partName || '').toLowerCase();

    const matched = dies.filter(d => {
      if (d.partId && d.partId === partId) return true;
      if (d.partCode && d.partCode.toLowerCase() === partCode) return true;
      // Heuristic correlation by name/code substring
      if (partCode && d.code.toLowerCase().includes(partCode)) return true;
      if (partCode && d.name.toLowerCase().includes(partCode)) return true;
      if (partName && d.name.toLowerCase().includes(partName)) return true;
      return false;
    });

    return matched;
  }, [dies, activeRouting]);

  // Quick Add Machine / Press Handler (ERPNext / Odoo workcenter creation pattern)
  const handleCreateQuickMachine = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickMachineName.trim()) return;
    setSavingQuickMachine(true);
    try {
      const generatedCode = quickMachineCode.trim() || `PRS-${quickMachineTonnage}T-${Date.now().toString().slice(-3)}`;
      const newMch: Partial<Machine> = {
        code: generatedCode,
        name: quickMachineName.trim(),
        tonnage: quickMachineTonnage,
        processType: (stepData.processType as ProcessType) || 'BLANKING',
        capabilities: [(stepData.processType as ProcessType) || 'BLANKING'],
        location: quickMachineHall,
        status: 'ACTIVE',
      };

      let createdMachineId = generatedCode;
      if (onSaveMachine) {
        const res = await onSaveMachine(newMch);
        if ((res as any)?.data?.id) createdMachineId = (res as any).data.id;
      } else {
        const resp = await fetch('/api/machines', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(newMch),
        });
        const json = await resp.json().catch(() => null);
        if (json?.data?.id) createdMachineId = json.data.id;
      }

      setStepData(prev => ({
        ...prev,
        machineId: createdMachineId,
        machineName: quickMachineName.trim(),
        requiredTonnage: quickMachineTonnage,
      }));
      setIsQuickMachineModalOpen(false);
      setQuickMachineName('');
      setQuickMachineCode('');
    } catch (err) {
      console.error('Failed to quick add machine:', err);
    } finally {
      setSavingQuickMachine(false);
    }
  };

  // Quick Add Die / Mold Handler (Frappe/ERPNext Tool/Die creation pattern)
  const handleCreateQuickDie = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickDieName.trim()) return;
    setSavingQuickDie(true);
    try {
      const partCode = activeRouting?.partCode || 'PART';
      const generatedCode = quickDieCode.trim() || `DIE-${partCode}-${Date.now().toString().slice(-3)}`;
      const newDie: Partial<DieMold> = {
        code: generatedCode,
        name: quickDieName.trim(),
        partId: activeRouting?.partId || '',
        partCode: activeRouting?.partCode || '',
        partName: activeRouting?.partName || '',
        processType: (stepData.processType as ProcessType) || 'BLANKING',
        requiredTonnage: quickDieTonnage,
        status: 'READY',
        strokeLifeTarget: 500000,
        currentStrokes: 0,
        location: 'انبار قالب‌ها — ردیف A',
      };

      let createdDieId = generatedCode;
      if (onSaveDie) {
        const res = await onSaveDie(newDie);
        if ((res as any)?.data?.id) createdDieId = (res as any).data.id;
      } else {
        const resp = await fetch('/api/dies', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(newDie),
        });
        const json = await resp.json().catch(() => null);
        if (json?.data?.id) createdDieId = json.data.id;
      }

      setStepData(prev => ({
        ...prev,
        dieMoldId: createdDieId,
        dieMoldName: quickDieName.trim(),
        requiredTonnage: quickDieTonnage,
      }));
      setIsQuickDieModalOpen(false);
      setQuickDieName('');
      setQuickDieCode('');
    } catch (err) {
      console.error('Failed to quick add die:', err);
    } finally {
      setSavingQuickDie(false);
    }
  };

  // Open Step Modal for Add or Edit
  const handleOpenAddStep = () => {
    if (!activeRouting) return;
    const nextStepNum = activeRouting.operations.length > 0
      ? Math.max(...activeRouting.operations.map(o => o.stepNumber)) + 10
      : 10;

    setEditingStepIndex(null);
    setSelectedMasterOpId('');
    setSharedPartSearch('');
    setSharedPartDropdownOpen(false);
    const defaultProc = (
      availableProcesses.find(p => p.code.toUpperCase() === 'PUNCH_FORM')?.code ||
      availableProcesses[0]?.code ||
      'PUNCH_FORM'
    ) as ProcessType;
    setStepData({
      stepNumber: nextStepNum,
      stepCode: `OP${nextStepNum}_FORM`,
      stepName: '',
      processType: defaultProc,
      machineId: '',
      machineName: undefined,
      dieMoldId: '',
      dieMoldName: undefined,
      requiredTonnage: 0,
      setupTimeMin: 20,
      standardCycleTimeSec: 12,
      scrapNormPercent: 1.0,
      description: '',
      isSharedOperation: false,
      sharedPartId: '',
      sharedPartCode: '',
      sharedPartName: '',
      sharedYieldRatio: 1,
      sharedOperationNotes: '',
      autoReceiptEnabled: false,
      autoReceiptTrigger: 'ON_PRODUCTION_REPORT',
      autoReceiptTargetType: 'SAME_PART',
      autoReceiptPartId: '',
      autoReceiptPartCode: '',
      autoReceiptPartName: '',
      autoReceiptCategory: 'AUTO',
      autoReceiptYieldRatio: 1,
      autoReceiptNotes: '',
      isCuttingOperation: false,
      cuttingRole: 'PRIMARY_MATERIAL_CUT',
      consumesRawMaterial: true,
      cuttingDimensionMm: null,
      cuttingSideCutMm: null,
      cuttingPiecesPerStrip: null,
      cuttingNotes: '',
      inputPartId: '',
      outputPartId: '',
      transformationRatio: null,
    });
    setSharedPartSearch('');
    setSharedPartDropdownOpen(false);
    setAutoReceiptPartSearch('');
    setAutoReceiptPartDropdownOpen(false);
    setFormError(null);
    setIsStepModalOpen(true);
  };

  const handleOpenEditStep = (step: OperationStep, index: number) => {
    setEditingStepIndex(index);
    const resolvedSharedPart =
      step.isSharedOperation || step.sharedPartId || step.sharedPartCode
        ? parts.find(
            p =>
              (step.sharedPartId && (p.id === step.sharedPartId || p.code === step.sharedPartId)) ||
              (step.sharedPartCode && p.code.toLowerCase() === step.sharedPartCode.toLowerCase()),
          )
        : undefined;
    const resolvedAutoReceiptPart =
      step.autoReceiptTargetType === 'CUSTOM_PART' || step.autoReceiptPartId || step.autoReceiptPartCode
        ? parts.find(
            p =>
              (step.autoReceiptPartId && (p.id === step.autoReceiptPartId || p.code === step.autoReceiptPartId)) ||
              (step.autoReceiptPartCode && p.code.toLowerCase() === step.autoReceiptPartCode.toLowerCase()),
          )
        : undefined;
    setStepData({
      ...step,
      isSharedOperation: Boolean(step.isSharedOperation || resolvedSharedPart || step.sharedPartCode),
      sharedPartId: resolvedSharedPart?.id || step.sharedPartId || '',
      sharedPartCode: resolvedSharedPart?.code || step.sharedPartCode || '',
      sharedPartName: resolvedSharedPart?.name || step.sharedPartName || '',
      sharedYieldRatio: Number(step.sharedYieldRatio) > 0 ? Number(step.sharedYieldRatio) : 1,
      sharedOperationNotes: step.sharedOperationNotes || '',
      autoReceiptEnabled: Boolean(step.autoReceiptEnabled),
      autoReceiptTrigger: step.autoReceiptTrigger === 'ON_STEP_COMPLETE' ? 'ON_STEP_COMPLETE' : 'ON_PRODUCTION_REPORT',
      autoReceiptTargetType:
        step.autoReceiptTargetType === 'CUSTOM_PART' || Boolean(resolvedAutoReceiptPart || step.autoReceiptPartCode)
          ? 'CUSTOM_PART'
          : 'SAME_PART',
      autoReceiptPartId: resolvedAutoReceiptPart?.id || step.autoReceiptPartId || '',
      autoReceiptPartCode: resolvedAutoReceiptPart?.code || step.autoReceiptPartCode || '',
      autoReceiptPartName: resolvedAutoReceiptPart?.name || step.autoReceiptPartName || '',
      autoReceiptCategory:
        step.autoReceiptCategory === 'FINISHED_GOOD' || step.autoReceiptCategory === 'WIP_PART'
          ? step.autoReceiptCategory
          : 'AUTO',
      autoReceiptYieldRatio: Number(step.autoReceiptYieldRatio) > 0 ? Number(step.autoReceiptYieldRatio) : 1,
      autoReceiptNotes: step.autoReceiptNotes || '',
      isCuttingOperation: Boolean(
        step.isCuttingOperation || step.processType === 'SHEARING',
      ),
      cuttingRole:
        step.cuttingRole === 'SECONDARY_SUB_CUT'
          ? 'SECONDARY_SUB_CUT'
          : 'PRIMARY_MATERIAL_CUT',
      consumesRawMaterial:
        step.cuttingRole === 'SECONDARY_SUB_CUT'
          ? false
          : typeof step.consumesRawMaterial === 'boolean'
            ? step.consumesRawMaterial
            : true,
      cuttingDimensionMm:
        step.cuttingDimensionMm !== undefined && step.cuttingDimensionMm !== null && Number(step.cuttingDimensionMm) > 0
          ? Number(step.cuttingDimensionMm)
          : null,
      cuttingSideCutMm:
        step.cuttingSideCutMm !== undefined && step.cuttingSideCutMm !== null && Number(step.cuttingSideCutMm) > 0
          ? Number(step.cuttingSideCutMm)
          : null,
      cuttingPiecesPerStrip:
        step.cuttingPiecesPerStrip !== undefined && step.cuttingPiecesPerStrip !== null && Number(step.cuttingPiecesPerStrip) > 0
          ? Number(step.cuttingPiecesPerStrip)
          : null,
      cuttingNotes: step.cuttingNotes || '',
      inputPartId: step.inputPartId || '',
      outputPartId: step.outputPartId || '',
      transformationRatio:
        step.transformationRatio != null && Number(step.transformationRatio) > 0
          ? Number(step.transformationRatio)
          : null,
    });
    setSharedPartSearch('');
    setSharedPartDropdownOpen(false);
    setAutoReceiptPartSearch('');
    setAutoReceiptPartDropdownOpen(false);
    const matched = operationsLibrary.find(o => o.code === step.stepCode || o.name === step.stepName);
    setSelectedMasterOpId(matched?.id || '');
    setFormError(null);
    setIsStepModalOpen(true);
  };

  const handleDeleteStep = async (index: number) => {
    if (!activeRouting || loading) return;
    setActionNotice(null);
    if (activeRouting.operations.length <= 1) {
      setActionNotice({
        type: 'warning',
        message: 'مسیر تولید باید حداقل دارای یک مرحله عملیاتی باشد. برای حذف کامل این مسیر، از دکمه «حذف مسیر تولید» استفاده کنید.',
      });
      return;
    }
    const targetStep = activeRouting.operations[index];
    requestConfirm({
      title: 'حذف گام عملیاتی روتینگ',
      message: `آیا از حذف مرحله «${targetStep?.stepName || `OP${targetStep?.stepNumber || ''}`}» از مسیر ساخت اطمینان دارید؟`,
      variant: 'danger',
      confirmLabel: 'بله، حذف شود',
      onConfirm: async () => {
        setLoading(true);
        try {
          const updatedOps = activeRouting.operations.filter((_, i) => i !== index);
          const res = await onSaveRouting({
            ...activeRouting,
            operations: updatedOps,
          });
          if (!res.success) {
            setActionNotice({
              type: 'error',
              message: res.error || 'خطا در حذف مرحله عملیاتی از مسیر تولید.',
            });
          } else {
            setActionNotice({
              type: 'success',
              message: `مرحله «${targetStep?.stepName || ''}» با موفقیت از مسیر تولید حذف شد.`,
            });
          }
        } catch (err) {
          setActionNotice({
            type: 'error',
            message: err instanceof Error ? err.message : 'خطای غیرمنتظره در حذف مرحله عملیاتی.',
          });
        } finally {
          setLoading(false);
        }
      },
    });
  };

  const handleMoveStep = async (index: number, direction: 'UP' | 'DOWN') => {
    if (!activeRouting || loading) return;
    const targetIndex = direction === 'UP' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= activeRouting.operations.length) return;

    setActionNotice(null);
    setLoading(true);
    try {
      const newOps = [...activeRouting.operations];
      const temp = newOps[index];
      newOps[index] = newOps[targetIndex];
      newOps[targetIndex] = temp;

      const renumberedOps = newOps.map((op, i) => {
        const newStepNum = (i + 1) * 10;
        return {
          ...op,
          stepNumber: newStepNum,
          stepCode: op.stepCode.replace(/OP\d+/i, `OP${newStepNum}`),
        };
      });

      const res = await onSaveRouting({
        ...activeRouting,
        operations: renumberedOps,
      });
      if (!res.success) {
        setActionNotice({
          type: 'error',
          message: res.error || 'خطا در تغییر ترتیب مراحل مسیر تولید.',
        });
      }
    } catch (err) {
      setActionNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'خطا در جابه‌جایی مرحله.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSaveStep = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!activeRouting) return;

    if (!stepData.stepName || !stepData.processType) {
      setFormError('نام عملیات و نوع فرآیند الزامی هستند.');
      return;
    }

    setLoading(true);
    try {
      const machine = machines.find(
        m => m.id === stepData.machineId || m.code === stepData.machineId
      );
      const die = dies.find(
        d => d.id === stepData.dieMoldId || d.code === stepData.dieMoldId
      );

      const resolvedSharedPart = stepData.isSharedOperation
        ? parts.find(
            p =>
              (stepData.sharedPartId && (p.id === stepData.sharedPartId || p.code === stepData.sharedPartId)) ||
              (stepData.sharedPartCode && p.code.toLowerCase() === stepData.sharedPartCode.trim().toLowerCase()),
          )
        : undefined;

      if (stepData.isSharedOperation && !resolvedSharedPart && !stepData.sharedPartCode?.trim()) {
        setFormError('در صورت فعال‌سازی عملیات مشترک (قالب ۲ کویته)، انتخاب قطعه دوم هم‌تولید الزامی است.');
        setLoading(false);
        return;
      }

      const isAutoReceiptCustom = Boolean(stepData.autoReceiptEnabled && stepData.autoReceiptTargetType === 'CUSTOM_PART');
      const resolvedAutoReceiptPart = isAutoReceiptCustom
        ? parts.find(
            p =>
              (stepData.autoReceiptPartId && (p.id === stepData.autoReceiptPartId || p.code === stepData.autoReceiptPartId)) ||
              (stepData.autoReceiptPartCode && p.code.toLowerCase() === stepData.autoReceiptPartCode.trim().toLowerCase()),
          )
        : undefined;

      if (isAutoReceiptCustom && !resolvedAutoReceiptPart && !stepData.autoReceiptPartCode?.trim()) {
        setFormError('در قانون رسید خودکار با کالای سفارشی، انتخاب قطعه محصول نهایی یا نیمه‌ساخته مقصد الزامی است.');
        setLoading(false);
        return;
      }

      const sharedId = resolvedSharedPart?.id || stepData.sharedPartId || '';
      const sharedCode = (resolvedSharedPart?.code || stepData.sharedPartCode || '').trim().toLowerCase();
      const autoId = resolvedAutoReceiptPart?.id || stepData.autoReceiptPartId || '';
      const autoCode = (resolvedAutoReceiptPart?.code || stepData.autoReceiptPartCode || '').trim().toLowerCase();
      const duplicatesSharedCoProduct =
        Boolean(stepData.isSharedOperation) &&
        isAutoReceiptCustom &&
        ((Boolean(sharedId) && Boolean(autoId) && sharedId === autoId) ||
          (Boolean(sharedCode) && Boolean(autoCode) && sharedCode === autoCode));

      if (duplicatesSharedCoProduct) {
        setFormError(
          'قطعه هم‌تولید انتخاب‌شده در «عملیات مشترک» به‌صورت خودکار با حواله رسید (MvT 101) وارد انبار می‌شود؛ برای جلوگیری از رسید تکراری (دوباره‌رسید) نباید همان کالا را دوباره در «قانون رسید خودکار» انتخاب کنید.',
        );
        setLoading(false);
        return;
      }

      const normalizedStep: OperationStep = {
        stepNumber: Number(stepData.stepNumber) || 10,
        stepCode: stepData.stepCode || `OP${stepData.stepNumber}`,
        stepName: stepData.stepName,
        processType: stepData.processType as ProcessType,
        machineId: machine ? machine.id : stepData.machineId || undefined,
        machineName: machine ? machine.name : stepData.machineName,
        dieMoldId: die ? die.id : stepData.dieMoldId || undefined,
        dieMoldName: die ? die.name : stepData.dieMoldName,
        requiredTonnage: Number(stepData.requiredTonnage) || Number(die?.requiredTonnage) || 0,
        setupTimeMin: Number(stepData.setupTimeMin) || 0,
        standardCycleTimeSec: Number(stepData.standardCycleTimeSec) || 10,
        scrapNormPercent: Number(stepData.scrapNormPercent) || 1,
        description: stepData.description || '',
        isSharedOperation: Boolean(stepData.isSharedOperation),
        sharedPartId: stepData.isSharedOperation ? (resolvedSharedPart?.id || stepData.sharedPartId || '') : '',
        sharedPartCode: stepData.isSharedOperation
          ? (resolvedSharedPart?.code || stepData.sharedPartCode?.trim() || '')
          : '',
        sharedPartName: stepData.isSharedOperation
          ? (resolvedSharedPart?.name || stepData.sharedPartName || '')
          : '',
        sharedYieldRatio: stepData.isSharedOperation ? Math.max(0.01, Number(stepData.sharedYieldRatio) || 1) : 1,
        sharedOperationNotes: stepData.isSharedOperation ? (stepData.sharedOperationNotes || '') : '',
        autoReceiptEnabled: Boolean(stepData.autoReceiptEnabled),
        autoReceiptTrigger: stepData.autoReceiptEnabled
          ? (stepData.autoReceiptTrigger === 'ON_STEP_COMPLETE' ? 'ON_STEP_COMPLETE' : 'ON_PRODUCTION_REPORT')
          : 'ON_PRODUCTION_REPORT',
        autoReceiptTargetType: isAutoReceiptCustom ? 'CUSTOM_PART' : 'SAME_PART',
        autoReceiptPartId: isAutoReceiptCustom ? (resolvedAutoReceiptPart?.id || stepData.autoReceiptPartId || '') : '',
        autoReceiptPartCode: isAutoReceiptCustom
          ? (resolvedAutoReceiptPart?.code || stepData.autoReceiptPartCode?.trim() || '')
          : '',
        autoReceiptPartName: isAutoReceiptCustom
          ? (resolvedAutoReceiptPart?.name || stepData.autoReceiptPartName || '')
          : '',
        autoReceiptCategory: stepData.autoReceiptEnabled
          ? (stepData.autoReceiptCategory === 'FINISHED_GOOD' || stepData.autoReceiptCategory === 'WIP_PART'
              ? stepData.autoReceiptCategory
              : 'AUTO')
          : 'AUTO',
        autoReceiptYieldRatio: stepData.autoReceiptEnabled
          ? Math.max(0.01, Number(stepData.autoReceiptYieldRatio) || 1)
          : 1,
        autoReceiptNotes: stepData.autoReceiptEnabled ? (stepData.autoReceiptNotes || '') : '',
        isCuttingOperation: Boolean(stepData.isCuttingOperation),
        cuttingRole: stepData.isCuttingOperation
          ? stepData.cuttingRole === 'SECONDARY_SUB_CUT'
            ? 'SECONDARY_SUB_CUT'
            : 'PRIMARY_MATERIAL_CUT'
          : undefined,
        consumesRawMaterial: stepData.isCuttingOperation
          ? stepData.cuttingRole === 'SECONDARY_SUB_CUT'
            ? false
            : stepData.consumesRawMaterial !== false
          : undefined,
        cuttingDimensionMm:
          stepData.isCuttingOperation && Number(stepData.cuttingDimensionMm) > 0
            ? Number(stepData.cuttingDimensionMm)
            : null,
        cuttingSideCutMm:
          stepData.isCuttingOperation && Number(stepData.cuttingSideCutMm) > 0
            ? Number(stepData.cuttingSideCutMm)
            : null,
        cuttingPiecesPerStrip:
          stepData.isCuttingOperation && Number(stepData.cuttingPiecesPerStrip) > 0
            ? Number(stepData.cuttingPiecesPerStrip)
            : null,
        cuttingNotes: stepData.isCuttingOperation ? (stepData.cuttingNotes || '').trim() : '',
        inputPartId: stepData.inputPartId?.trim() || null,
        outputPartId: stepData.outputPartId?.trim() || null,
        transformationRatio:
          stepData.transformationRatio != null && Number(stepData.transformationRatio) > 0
            ? Math.round(Number(stepData.transformationRatio) * 1_000_000) / 1_000_000
            : null,
      };

      let newOps = [...activeRouting.operations];
      if (editingStepIndex !== null && editingStepIndex >= 0) {
        newOps[editingStepIndex] = normalizedStep;
      } else {
        newOps.push(normalizedStep);
      }

      newOps.sort((a, b) => a.stepNumber - b.stepNumber);

      const res = await onSaveRouting({
        ...activeRouting,
        operations: newOps,
      });

      if (res.success) {
        setIsStepModalOpen(false);
      } else {
        setFormError(res.error || 'خطا در ثبت گام عملیات');
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'خطای سرور');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateNewRouting = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!newRoutingPartId) {
      setFormError('لطفاً قطعه مورد نظر را از کاتالوگ انتخاب نمایید.');
      return;
    }

    const part = parts.find(p => p.id === newRoutingPartId);
    if (!part) return;

    setLoading(true);
    try {
      const initialStep: OperationStep = {
        stepNumber: 10,
        stepCode: 'OP10_BLNK',
        stepName: `بلنکینگ و برش اولیه ${part.name}`,
        processType: 'BLANKING',
        machineId: machines[0]?.id,
        machineName: machines[0]?.name,
        standardCycleTimeSec: 15,
        scrapNormPercent: 1.2,
        description: 'برش و آماده‌سازی بلنک مطابق نقشه مهندسی ساپکو',
      };

      const res = await onSaveRouting({
        partId: part.id,
        partCode: part.code,
        partName: part.name,
        version: newRoutingVersion || 'V1.0',
        operations: [initialStep],
        notes: newRoutingNotes,
      });

      if (res.success) {
        setIsNewRoutingModalOpen(false);
        setNewRoutingPartId('');
        setViewMode('STEPPER');
      } else {
        setFormError(res.error || 'خطا در ایجاد مسیر تولید');
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'خطای ارتباط');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenEditRouting = () => {
    if (!activeRouting) return;
    setEditVersion(activeRouting.version || 'V1.0');
    setEditNotes(activeRouting.notes || '');
    setIsEditRoutingModalOpen(true);
  };

  const handleSaveEditRouting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRouting) return;

    try {
      const res = await onSaveRouting({
        ...activeRouting,
        version: editVersion,
        notes: editNotes,
      });
      if (res.success) {
        setIsEditRoutingModalOpen(false);
      } else {
        setFormError(res.error || 'خطا در ذخیره ویرایش');
      }
    } catch {
      setFormError('خطا در ذخیره ویرایش');
    }
  };

  const handleDeleteRouting = async () => {
    if (!activeRouting) return;
    requestConfirm({
      title: 'حذف کامل مسیر تولید (Routing)',
      message: `آیا از حذف کامل مسیر تولید برای قطعه [${activeRouting.partCode}] ${activeRouting.partName} اطمینان دارید؟`,
      variant: 'danger',
      confirmLabel: 'بله، حذف مسیر',
      onConfirm: async () => {
        if (onDeleteRouting) {
          await onDeleteRouting(activeRouting.id);
        }
      },
    });
  };

  return (
    <div className="space-y-5 font-sans text-right">
      {/* SAP HANA Fiori Header Banner */}
      <div className="sap-card p-4 space-y-3.5">
        <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3">
            <div className="w-9 h-9 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] text-[var(--fiori-brand)] flex items-center justify-center shrink-0">
              <GitFork className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base font-bold text-[var(--fiori-text-primary)]">
                  مدیریت مسیرهای مهندسی تولید (Manufacturing Routings)
                </h2>
                <FioriObjectStatus
                  tone="info"
                  label={<span className="tabular-nums">{toPersianDigits(routings.length)} مسیر فعال</span>}
                />
              </div>
              <p className="text-xs text-[var(--fiori-text-secondary)] mt-0.5">
                تعیین توالی ایستگاه‌های کاری (OP10 برش، OP20 کشش، OP30 پانچ و...)، انتساب پرس، قالب و زمان‌های استاندارد
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-end lg:self-auto">
            <button
              type="button"
              onClick={() => {
                setNewRoutingPartId('');
                setNewRoutingVersion('V1.0');
                setNewRoutingNotes('');
                setFormError(null);
                setIsNewRoutingModalOpen(true);
              }}
              className="sap-btn-emphasized flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>تعریف مسیر تولید برای قطعه جدید</span>
            </button>

            <div className="inline-flex rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] p-0.5 bg-[var(--fiori-bg-subtle)] text-xs">
              <button
                type="button"
                onClick={() => {
                  if (viewMode !== 'STEPPER') {
                    pushSelectionStep(
                      'مراحل مسیر تولید',
                      () => setViewMode('DIRECTORY'),
                      'routings-stepper',
                    );
                  }
                  setViewMode('STEPPER');
                }}
                className={`px-3 py-1 rounded-[var(--fiori-radius-sm)] font-medium transition cursor-pointer ${
                  viewMode === 'STEPPER'
                    ? 'bg-[var(--fiori-bg-surface)] font-bold text-[var(--fiori-brand)] border border-[var(--fiori-border-default)]'
                    : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                }`}
              >
                نمای مراحل عملیات
              </button>
              <button
                type="button"
                onClick={() => {
                  if (viewMode !== 'DIRECTORY') {
                    pushSelectionStep(
                      'کاتالوگ مسیرها',
                      () => setViewMode('STEPPER'),
                      'routings-directory',
                    );
                  }
                  setViewMode('DIRECTORY');
                }}
                className={`px-3 py-1 rounded-[var(--fiori-radius-sm)] font-medium transition cursor-pointer tabular-nums ${
                  viewMode === 'DIRECTORY'
                    ? 'bg-[var(--fiori-bg-surface)] font-bold text-[var(--fiori-brand)] border border-[var(--fiori-border-default)]'
                    : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
                }`}
              >
                کاتالوگ کلیه قطعات ({toPersianDigits(parts.length)})
              </button>
            </div>
            {viewMode === 'STEPPER' && (
              <button
                type="button"
                onClick={() => setViewMode('DIRECTORY')}
                className="sap-btn-standard px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap"
                title="بازگشت به فهرست کلی قطعات"
              >
                بازگشت به فهرست مسیرها
              </button>
            )}
          </div>
        </div>

        {/* Filter and Search Bar */}
        <div className="pt-3 border-t border-[var(--fiori-border-subtle)] flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 flex-wrap">
            {/* Instant Search Input */}
            <div className="relative">
              <Search className="w-4 h-4 text-[var(--fiori-text-secondary)] absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="جستجو در کد فنی، نام قطعه یا گام عملیات..."
                className="fiori-input pr-9 pl-3 py-1.5 text-xs w-64"
              />
            </div>

            {/* Dynamic Car Model Filter Chips */}
            <div className="flex items-center gap-1 overflow-x-auto">
              <button
                type="button"
                onClick={() => setSelectedCarModel('ALL')}
                className={`px-2.5 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] font-medium transition cursor-pointer border ${
                  selectedCarModel === 'ALL'
                    ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border-[var(--fiori-brand)] font-bold'
                    : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-secondary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
                }`}
              >
                همه مدل‌ها
              </button>
              {carModelsList.map(m => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setSelectedCarModel(m.name)}
                  className={`px-2.5 py-1 rounded-[var(--fiori-radius-sm)] text-[11px] font-medium transition cursor-pointer border whitespace-nowrap ${
                    selectedCarModel === m.name
                      ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border-[var(--fiori-brand)] font-bold'
                      : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-secondary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
                  }`}
                >
                  {m.name}
                </button>
              ))}
            </div>

            <ClearFiltersButton
              size="xs"
              visible={Boolean(searchQuery.trim()) || selectedCarModel !== 'ALL' || Boolean(route.docQuery)}
              onClick={() => {
                setSearchQuery('');
                setSelectedCarModel('ALL');
                if (route.docQuery) clearDocQuery();
              }}
            />
          </div>

          {/* Quick Routing Selector Dropdown */}
          <div className="flex items-center gap-2 flex-wrap">
            {route.docQuery && (
              <button
                type="button"
                onClick={() => {
                  clearDocQuery();
                  setSearchQuery('');
                }}
                className="px-2 py-1 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] border border-[var(--fiori-brand-border)] flex items-center gap-1 cursor-pointer text-[11px]"
              >
                <span>فیلتر لینک: <span className="fiori-ltr-code font-mono">{route.docQuery}</span></span>
                <X className="w-3 h-3" />
              </button>
            )}
            <span className="text-[var(--fiori-text-secondary)] text-[11px]">انتخاب مسیر جاری:</span>
            <select
              value={activeRouting?.id || ''}
              onChange={e => {
                const nextId = e.target.value;
                const prevId = selectedRoutingId;
                const prevMode = viewMode;
                const targetR = routings.find(item => item.id === nextId);
                if (nextId && nextId !== prevId) {
                  pushSelectionStep(
                    `مسیر ${targetR?.partCode || nextId}`,
                    () => {
                      setSelectedRoutingId(prevId);
                      setViewMode(prevMode);
                    },
                    `routing-${nextId}`,
                  );
                }
                setSelectedRoutingId(nextId);
                setViewMode('STEPPER');
              }}
              className="fiori-input px-2.5 py-1 text-xs font-bold cursor-pointer"
            >
              {filteredRoutings.length === 0 ? (
                <option value="">مسیر منطبقی یافت نشد</option>
              ) : (
                filteredRoutings.map(r => (
                  <option key={r.id} value={r.id}>
                    [{r.partCode}] {r.partName} ({toPersianDigits(r.operations.length)} مرحله)
                  </option>
                ))
              )}
            </select>
          </div>
        </div>

        {/* Quick selectable matches when search matches multiple parts */}
        {searchQuery.trim() && filteredRoutings.length > 0 && viewMode === 'STEPPER' && (
          <div className="pt-2 border-t border-[var(--fiori-border-subtle)] flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-[var(--fiori-text-secondary)] font-semibold ml-1">
              نتایج جستجو ({toPersianDigits(filteredRoutings.length)} مسیر):
            </span>
            {filteredRoutings.slice(0, 12).map(r => {
              const isSelected = activeRouting?.id === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setSelectedRoutingId(r.id);
                    setViewMode('STEPPER');
                  }}
                  className={`px-2 py-0.5 rounded-[var(--fiori-radius-sm)] border transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
                    isSelected
                      ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)] font-bold'
                      : 'bg-[var(--fiori-surface)] text-[var(--fiori-text-primary)] border-[var(--fiori-border)] hover:border-[var(--fiori-brand)]'
                  }`}
                >
                  <span className="font-mono fiori-ltr-code">{r.partCode}</span>
                  <span className="truncate max-w-[140px]">{r.partName}</span>
                  <span className={isSelected ? 'text-white/80' : 'text-[var(--fiori-text-muted)]'}>
                    ({toPersianDigits(r.operations.length)} مرحله)
                  </span>
                </button>
              );
            })}
            {filteredRoutings.length > 12 && (
              <span className="text-[var(--fiori-text-muted)]">
                و {toPersianDigits(filteredRoutings.length - 12)} مورد دیگر در فهرست بالا
              </span>
            )}
          </div>
        )}
      </div>

      {/* Missing Routing CTA for searched/linked part */}
      {searchQuery.trim() && filteredRoutings.length === 0 && (
        <FioriMessageStrip
          tone="warning"
          title={`مسیر عملیات تولید (Routing) برای «${searchQuery.trim()}» یافت نشد`}
          actions={
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  const q = searchQuery.trim().toLowerCase();
                  const matchedPart = parts.find(
                    p =>
                      p.code.toLowerCase() === q ||
                      p.name.toLowerCase() === q ||
                      p.code.toLowerCase().includes(q) ||
                      p.name.toLowerCase().includes(q),
                  );
                  setNewRoutingPartId(matchedPart?.id || '');
                  setNewRoutingVersion('V1.0');
                  setNewRoutingNotes('');
                  setFormError(null);
                  setIsNewRoutingModalOpen(true);
                }}
                className="sap-btn-emphasized flex items-center gap-1.5 px-3 py-1 text-xs cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>تعریف مسیر عملیات برای این قطعه</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  clearDocQuery();
                  setSearchQuery('');
                }}
                className="sap-btn-standard px-3 py-1 text-xs cursor-pointer"
              >
                نمایش همه مسیرها
              </button>
            </div>
          }
        >
          برای زمان‌بندی ماشین‌آلات و صدور دستور کار (MO) ابتدا باید مسیر عملیات قطعه را تعریف کنید.
        </FioriMessageStrip>
      )}

      {actionNotice && (
        <FioriMessageStrip
          tone={
            actionNotice.type === 'error'
              ? 'error'
              : actionNotice.type === 'warning'
                ? 'warning'
                : 'success'
          }
          onClose={() => setActionNotice(null)}
        >
          {actionNotice.message}
        </FioriMessageStrip>
      )}

      {/* VIEW MODE 1: ALL PARTS DIRECTORY */}
      {viewMode === 'DIRECTORY' && (
        <div className="sap-card overflow-hidden">
          <FioriToolbar
            variant="table"
            title={
              <span className="inline-flex items-center gap-2">
                <Layers className="w-4 h-4 text-[var(--fiori-brand)]" />
                <span>وضعیت تخصیص مسیر تولید به قطعات کاتالوگ کارخانه</span>
              </span>
            }
            count={filteredDirectoryParts.length}
            countLabel={hasActiveFilter ? 'قطعه منطبق با فیلتر' : 'قطعه در کاتالوگ'}
            endContent={
              <FioriObjectStatus
                tone="positive"
                label={<span className="tabular-nums">{toPersianDigits(routings.length)} دارای مسیر ساخت</span>}
              />
            }
          />

          <div className="overflow-x-auto">
            <table className="sap-table-compact w-full text-right text-xs">
              <thead>
                <tr>
                  <th>کد قطعه</th>
                  <th>عنوان قطعه در خط</th>
                  <th>نوع کالا</th>
                  <th>مدل خودرو</th>
                  <th>وضعیت مسیر ساخت</th>
                  <th>تعداد مراحل (OP)</th>
                  <th className="text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--fiori-border-subtle)] text-[var(--fiori-text-primary)]">
                {filteredDirectoryParts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="p-4">
                      <EmptyState
                        compact
                        variant={hasActiveFilter ? 'SEARCH_NO_MATCH' : 'NO_DATA'}
                        title={
                          hasActiveFilter
                            ? 'قطعه‌ای منطبق با جستجو یا فیلتر خودرو یافت نشد'
                            : 'هیچ قطعه‌ای در کاتالوگ ثبت نشده است'
                        }
                        description={
                          hasActiveFilter
                            ? 'عبارت جستجو یا فیلتر مدل خودرو را تغییر دهید تا سایر قطعات نمایش داده شوند.'
                            : 'ابتدا قطعات را در کاتالوگ ثبت کنید تا وضعیت مسیر تولید آن‌ها نمایش داده شود.'
                        }
                      />
                    </td>
                  </tr>
                ) : (
                  filteredDirectoryParts.map(p => {
                    const r = routings.find(rt => rt.partId === p.id || rt.partCode === p.code);
                    return (
                      <tr key={p.id} className="hover:bg-[var(--fiori-bg-hover)] transition-colors">
                        <td className="font-mono font-bold">
                          <button
                            type="button"
                            onClick={() => traceDocument(p.code, 'INVENTORY_LEDGER')}
                            className="sap-doc-link fiori-ltr-code"
                          >
                            {p.code}
                          </button>
                        </td>
                        <td className="font-medium text-[var(--fiori-text-primary)]">{p.name}</td>
                        <td>
                          <FioriObjectStatus
                            tone={
                              p.category === 'FINISHED_GOOD'
                                ? 'positive'
                                : p.category === 'WIP_PART'
                                ? 'critical'
                                : 'neutral'
                            }
                            label={
                              p.category === 'FINISHED_GOOD'
                                ? 'محصول نهایی'
                                : p.category === 'WIP_PART'
                                ? 'نیمه‌ساخته'
                                : 'ماده اولیه'
                            }
                          />
                        </td>
                        <td className="text-[var(--fiori-text-secondary)]">{p.carModel || 'مشترک'}</td>
                        <td>
                          {r ? (
                            <FioriObjectStatus
                              tone="positive"
                              variant="text"
                              icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                              label={`دارای مسیر (نسخه ${r.version})`}
                            />
                          ) : (
                            <FioriObjectStatus tone="neutral" variant="text" label="فاقد مسیر تولید" />
                          )}
                        </td>
                        <td className="font-mono tabular-nums">
                          {r ? `${toPersianDigits(r.operations.length)} ایستگاه` : '—'}
                        </td>
                        <td className="text-center">
                          {r ? (
                            <button
                              type="button"
                              onClick={() => {
                                const prevId = selectedRoutingId;
                                const prevMode = viewMode;
                                pushSelectionStep(
                                  `مسیر ${r.partCode}`,
                                  () => {
                                    setSelectedRoutingId(prevId);
                                    setViewMode(prevMode);
                                  },
                                  `routing-${r.id}`,
                                );
                                setSelectedRoutingId(r.id);
                                setViewMode('STEPPER');
                              }}
                              className="sap-btn-standard px-2.5 py-1 text-xs cursor-pointer"
                            >
                              مشاهده و ویرایش مراحل ←
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setNewRoutingPartId(p.id);
                                setNewRoutingVersion('V1.0');
                                setNewRoutingNotes('');
                                setIsNewRoutingModalOpen(true);
                              }}
                              className="sap-btn-emphasized px-2.5 py-1 text-xs cursor-pointer"
                            >
                              + ایجاد مسیر برای این قطعه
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
        </div>
      )}

      {/* VIEW MODE 2: STEPPER & PROCESS DETAILS */}
      {viewMode === 'STEPPER' && activeRouting && (
        <div className="space-y-4">
          {/* Active Routing Summary Card */}
          <div className="sap-card p-4 space-y-4">
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 pb-3 border-b border-[var(--fiori-border-subtle)]">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => traceDocument(activeRouting.partCode, 'INVENTORY_LEDGER')}
                    className="sap-doc-link text-xs px-2.5 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] font-mono font-bold fiori-ltr-code"
                    title="رهگیری موجودی و کاردکس این قطعه"
                  >
                    {activeRouting.partCode}
                  </button>
                  <FioriObjectStatus tone="neutral" label={`نسخه ${activeRouting.version}`} />
                  <span className="text-xs text-[var(--fiori-text-secondary)] tabular-nums">
                    توالی: <strong>{toPersianDigits(activeRouting.operations.length)} ایستگاه عملیاتی</strong>
                  </span>
                </div>
                <h3 className="text-base font-bold text-[var(--fiori-text-primary)] mt-2">
                  {activeRouting.partName}
                </h3>
                {activeRouting.notes && (
                  <p className="text-xs text-[var(--fiori-text-secondary)] mt-1 leading-relaxed">
                    الزامات کیفی و یادداشت‌ها: {activeRouting.notes}
                  </p>
                )}
              </div>

              {/* Action Buttons for Active Routing */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div className="px-3 py-1.5 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] text-left sm:text-right">
                  <span className="text-[10px] text-[var(--fiori-text-secondary)] block">زمان چرخه کل ساخت:</span>
                  <span className="text-xs font-bold text-[var(--fiori-positive)] font-mono tabular-nums">
                    {toPersianDigits(activeRouting.operations.reduce((s, op) => s + op.standardCycleTimeSec, 0))} ثانیه
                  </span>
                </div>

                <button
                  type="button"
                  onClick={handleOpenAddStep}
                  className="sap-btn-emphasized flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ افزودن مرحله عملیاتی جدید (OP)</span>
                </button>

                <button
                  type="button"
                  onClick={handleOpenEditRouting}
                  className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
                >
                  <Edit3 className="w-3.5 h-3.5 inline ml-1" />
                  ویرایش سند
                </button>

                <button
                  type="button"
                  onClick={handleDeleteRouting}
                  className="p-1.5 text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] rounded-[var(--fiori-radius-sm)] transition cursor-pointer border border-[var(--fiori-negative-border)]"
                  title="حذف این مسیر"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Visual Process Flow Horizontal Stepper */}
            <div className="space-y-2">
              <span className="text-xs font-bold text-[var(--fiori-text-primary)] block">گردش متوالی فرآیند ساخت:</span>
              <div className="flex items-center gap-2 overflow-x-auto py-2">
                {activeRouting.operations.map((op, idx) => (
                  <React.Fragment key={op.stepNumber || idx}>
                    <div className="flex-1 min-w-[150px] p-2.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] text-right space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <FioriObjectStatus tone="brand" ltrCode label={op.stepCode} />
                        <span className="text-[10px] text-[var(--fiori-text-secondary)] font-mono tabular-nums">
                          {toPersianDigits(op.standardCycleTimeSec)}s
                        </span>
                      </div>
                      <div className="font-bold text-xs text-[var(--fiori-text-primary)] line-clamp-1 mt-1">{op.stepName}</div>
                      {op.isSharedOperation && (
                        <FioriObjectStatus
                          tone="info"
                          label={`قالب ۲ کویته (${op.sharedPartCode || 'هم‌تولید'})`}
                          className="mt-1"
                        />
                      )}
                      {op.autoReceiptEnabled && (
                        <FioriObjectStatus
                          tone="positive"
                          label={`رسید خودکار (${op.autoReceiptTargetType === 'CUSTOM_PART' && op.autoReceiptPartCode ? op.autoReceiptPartCode : 'GOODS_RECEIPT'})`}
                          className="mt-1"
                        />
                      )}
                      {op.isCuttingOperation && (
                        <FioriObjectStatus
                          tone={op.cuttingRole === 'SECONDARY_SUB_CUT' || op.consumesRawMaterial === false ? 'info' : 'critical'}
                          label={
                            op.cuttingRole === 'SECONDARY_SUB_CUT' || op.consumesRawMaterial === false
                              ? `برش ثانویه · تقسیم سایز (بدون کسر انبار)`
                              : `برش اولیه · مصرف مواد اولیه${op.cuttingDimensionMm ? ` (${toPersianDigits(op.cuttingDimensionMm)}mm)` : ''}`
                          }
                          className="mt-1"
                        />
                      )}
                      <div className="text-[11px] text-[var(--fiori-text-secondary)] line-clamp-1">{op.machineName || 'پرس دستی'}</div>
                    </div>
                    {idx < activeRouting.operations.length - 1 && (
                      <ArrowLeft className="w-4 h-4 text-[var(--fiori-text-secondary)] shrink-0" />
                    )}
                  </React.Fragment>
                ))}
              </div>
            </div>

            {/* Operations Breakdown Table */}
            <div className="border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] overflow-hidden bg-[var(--fiori-bg-surface)]">
              <FioriToolbar
                variant="table"
                title="جزئیات مهندسی ایستگاه‌ها، قالب‌ها و پارامترهای کنترل فرآیند"
                count={activeRouting.operations.length}
                countLabel="مرحله عملیاتی"
              />

              <div className="overflow-x-auto">
                <table className="sap-table-compact w-full text-right text-xs">
                  <thead>
                    <tr>
                      <th>شماره گام</th>
                      <th>کد و عنوان عملیات</th>
                      <th>نوع فرآیند</th>
                      <th>پرس / دستگاه انتسابی</th>
                      <th>قالب متصل</th>
                      <th className="text-center">تناژ لازم</th>
                      <th className="text-center">زمان سیکل (ثانیه)</th>
                      <th className="text-center">ستاپ (دقیقه)</th>
                      <th className="text-center">ضایعات مجاز</th>
                      <th className="text-center">عملیات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fiori-border-subtle)] text-[var(--fiori-text-primary)]">
                    {activeRouting.operations.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="p-4">
                          <EmptyState
                            compact
                            variant="NO_DATA"
                            title="هنوز مرحله عملیاتی برای این مسیر تعریف نشده است"
                            description="برای تعریف ایستگاه‌ها، پرس‌ها و قالب‌های مرتبط روی دکمه افزودن مرحله کلیک کنید."
                            actionLabel="افزودن مرحله عملیاتی جدید"
                            onAction={handleOpenAddStep}
                          />
                        </td>
                      </tr>
                    ) : (
                      activeRouting.operations.map((step, idx) => (
                        <tr key={step.stepNumber || idx} className="hover:bg-[var(--fiori-bg-hover)] transition-colors">
                          <td className="font-mono font-bold text-[var(--fiori-brand)]">
                            <span className="fiori-ltr-code">{step.stepCode}</span>
                          </td>
                          <td className="font-bold text-[var(--fiori-text-primary)]">
                            {step.stepName}
                            {step.isSharedOperation && (
                              <span className="mt-1 inline-flex items-center gap-1 flex-wrap text-[10px] font-bold text-[var(--fiori-brand)] bg-[var(--fiori-brand-bg)] border border-[var(--fiori-brand-border)] px-2 py-0.5 rounded-[var(--fiori-radius-sm)] w-fit tabular-nums">
                                عملیات مشترک: خروجی همزمان{' '}
                                {step.sharedPartCode ? (
                                  <button
                                    type="button"
                                    onClick={() => traceDocument(step.sharedPartCode!, 'INVENTORY_LEDGER')}
                                    className="sap-doc-link font-mono fiori-ltr-code"
                                  >
                                    [{step.sharedPartCode}]
                                  </button>
                                ) : null}{' '}
                                ({toPersianDigits(step.sharedYieldRatio || 1)} عدد در هر ضرب)
                              </span>
                            )}
                            {step.autoReceiptEnabled && (
                              <span className="mt-1 inline-flex items-center gap-1 flex-wrap text-[10px] font-bold text-[#107e3e] bg-[#eef8f2] border border-[#b5e0c6] px-2 py-0.5 rounded-[var(--fiori-radius-sm)] w-fit tabular-nums">
                                قانون رسید خودکار (GOODS_RECEIPT):{' '}
                                {step.autoReceiptTargetType === 'CUSTOM_PART' && step.autoReceiptPartCode
                                  ? `[${step.autoReceiptPartCode}]`
                                  : 'کالای دستور تولید'}{' '}
                                ·{' '}
                                {step.autoReceiptTrigger === 'ON_STEP_COMPLETE'
                                  ? 'هنگام تأیید نهایی مرحله'
                                  : 'با ثبت تولید سالم'}
                              </span>
                            )}
                            {step.isCuttingOperation && (
                              <span
                                className={`mt-1 inline-flex items-center gap-1 flex-wrap text-[10px] font-bold px-2 py-0.5 rounded-[var(--fiori-radius-sm)] w-fit tabular-nums border ${
                                  step.cuttingRole === 'SECONDARY_SUB_CUT' || step.consumesRawMaterial === false
                                    ? 'text-[#0a6ed1] bg-[#ebf5ff] border-[#b8dcff]'
                                    : 'text-[#b45309] bg-[#fffbeb] border-[#fde68a]'
                                }`}
                              >
                                <Scissors className="w-3 h-3 shrink-0" />
                                {step.cuttingRole === 'SECONDARY_SUB_CUT' || step.consumesRawMaterial === false
                                  ? 'فرآیند برشکاری ثانویه (تقسیم به سایز کوچکتر — بدون کسر مجدد مواد از انبار)'
                                  : 'فرآیند برشکاری اولیه (دارای مصرف ورق/رول از انبار · حواله ۲۶۱)'}
                                {step.cuttingDimensionMm
                                  ? ` · ابعاد: ${toPersianDigits(step.cuttingDimensionMm)} mm`
                                  : ''}
                                {step.cuttingPiecesPerStrip
                                  ? ` · ${toPersianDigits(step.cuttingPiecesPerStrip)} قطعه/نوار`
                                  : ''}
                              </span>
                            )}
                            {(step.inputPartId || step.outputPartId || (step.transformationRatio != null && Number(step.transformationRatio) !== 1)) && (
                              <span className="mt-1 inline-flex items-center gap-1 flex-wrap text-[10px] font-bold text-[#0a6ed1] bg-[#ebf5ff] border border-[#b8dcff] px-2 py-0.5 rounded-[var(--fiori-radius-sm)] w-fit tabular-nums">
                                تبدیل هویت قطعه: {step.inputPartCode || parts.find(p => p.id === step.inputPartId)?.code || 'قطعه اصلی MO'}
                                {' ← '}
                                {step.outputPartCode || parts.find(p => p.id === step.outputPartId)?.code || 'قطعه اصلی MO'}
                                {step.transformationRatio != null && Number(step.transformationRatio) > 0
                                  ? ` · ضریب ${toPersianDigits(step.transformationRatio)}`
                                  : ''}
                              </span>
                            )}
                            {step.description && (
                              <span className="block text-[11px] font-normal text-[var(--fiori-text-secondary)] mt-0.5">
                                {step.description}
                              </span>
                            )}
                          </td>
                          <td>
                            <div className="flex flex-col gap-0.5">
                              <span className="text-[11px] font-semibold text-[var(--fiori-text-primary)]">
                                {getProcessLabel(step.processType)}
                              </span>
                              <FioriObjectStatus tone="neutral" ltrCode size="sm" label={step.processType} />
                            </div>
                          </td>
                          <td className="text-[var(--fiori-text-primary)] font-medium">
                            {step.machineName || 'پرس مشترک سالن'}
                          </td>
                          <td className="font-mono text-[var(--fiori-brand)] text-[11px]">
                            {step.dieMoldName || 'فاقد قالب'}
                          </td>
                          <td className="text-center font-mono font-bold text-[var(--fiori-text-primary)] tabular-nums">
                            {step.requiredTonnage ? `${toPersianDigits(step.requiredTonnage)}T` : '—'}
                          </td>
                          <td className="text-center font-mono font-bold text-[var(--fiori-text-primary)] tabular-nums">
                            {toPersianDigits(step.standardCycleTimeSec)}
                          </td>
                          <td className="text-center font-mono text-[var(--fiori-text-secondary)] tabular-nums">
                            {toPersianDigits(step.setupTimeMin || 0)}
                          </td>
                          <td className="text-center font-mono text-[var(--fiori-critical)] font-bold tabular-nums">
                            {toPersianDigits(step.scrapNormPercent)}%
                          </td>
                          <td className="text-center">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                disabled={loading || idx === 0}
                                onClick={() => handleMoveStep(idx, 'UP')}
                                className="p-1 text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-brand-bg)] disabled:opacity-30 rounded-[var(--fiori-radius-sm)] transition cursor-pointer"
                                title="انتقال به گام قبلی (تغییر توالی)"
                              >
                                <ChevronUp className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={loading || idx === activeRouting.operations.length - 1}
                                onClick={() => handleMoveStep(idx, 'DOWN')}
                                className="p-1 text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)] hover:bg-[var(--fiori-brand-bg)] disabled:opacity-30 rounded-[var(--fiori-radius-sm)] transition cursor-pointer"
                                title="انتقال به گام بعدی (تغییر توالی)"
                              >
                                <ChevronDown className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() => handleOpenEditStep(step, idx)}
                                className="p-1.5 text-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-bg)] disabled:opacity-30 rounded-[var(--fiori-radius-sm)] transition cursor-pointer"
                                title="ویرایش گام"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                disabled={loading}
                                onClick={() => handleDeleteStep(idx)}
                                className="p-1.5 text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] disabled:opacity-30 rounded-[var(--fiori-radius-sm)] transition cursor-pointer"
                                title="حذف گام"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 1: CREATE NEW ROUTING */}
      <FioriDialog
        isOpen={isNewRoutingModalOpen}
        onClose={() => setIsNewRoutingModalOpen(false)}
        title="تعریف مسیر تولید مهندسی برای قطعه جدید"
        icon={<GitFork className="w-4 h-4" />}
        tone="brand"
        size="md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsNewRoutingModalOpen(false)}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="rtg-new-form"
              disabled={loading}
              className="sap-btn-emphasized px-5 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {loading ? 'در حال ایجاد...' : 'ایجاد مسیر تولید'}
            </button>
          </>
        }
      >
        {formError && (
          <FioriMessageStrip compact tone="error">
            {formError}
          </FioriMessageStrip>
        )}

        <form id="rtg-new-form" onSubmit={handleCreateNewRouting} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">
              انتخاب قطعه خودرویی از کاتالوگ *
            </label>
            <SearchableSelect
              value={newRoutingPartId}
              onChange={val => setNewRoutingPartId(val)}
              placeholder="جستجو و انتخاب قطعه برای ساخت مسیر..."
              searchPlaceholder="جستجوی کد یا نام قطعه..."
              options={parts.map(p => ({
                value: p.id,
                label: p.name,
                sublabel: `${p.code} • ${p.carModel || 'مشترک'}`,
                badge: p.category === 'FINISHED_GOOD' ? 'محصول' : p.category === 'WIP_PART' ? 'نیمه‌ساخته' : 'ماده اولیه',
              }))}
              required
            />
          </div>

          <div>
            <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">نسخه مهندسی نقشه ساخت *</label>
            <input
              type="text"
              required
              value={newRoutingVersion}
              onChange={e => setNewRoutingVersion(e.target.value)}
              placeholder="V1.0 یا V2.1"
              className="fiori-input w-full px-3 py-1.5 font-mono fiori-ltr-code"
            />
          </div>

          <div>
            <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">یادداشت‌ها و الزامات قرارداد ساپکو</label>
            <textarea
              rows={2}
              value={newRoutingNotes}
              onChange={e => setNewRoutingNotes(e.target.value)}
              placeholder="الزامات ابعادی، تلرانس‌های مجاز، نوع روانکاری ورق و کنترل پلیسه..."
              className="fiori-input w-full p-2.5"
            />
          </div>
        </form>
      </FioriDialog>

      {/* MODAL 2: EDIT ACTIVE ROUTING */}
      <FioriDialog
        isOpen={isEditRoutingModalOpen}
        onClose={() => setIsEditRoutingModalOpen(false)}
        title="ویرایش مشخصات سند مسیر تولید"
        icon={<Edit3 className="w-4 h-4" />}
        tone="default"
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsEditRoutingModalOpen(false)}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="rtg-edit-form"
              className="sap-btn-emphasized px-5 py-1.5 text-xs cursor-pointer"
            >
              ثبت تغییرات
            </button>
          </>
        }
      >
        <form id="rtg-edit-form" onSubmit={handleSaveEditRouting} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">نسخه مهندسی مسیر</label>
            <input
              type="text"
              required
              value={editVersion}
              onChange={e => setEditVersion(e.target.value)}
              className="fiori-input w-full px-3 py-1.5 font-mono fiori-ltr-code"
            />
          </div>

          <div>
            <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">یادداشت‌ها و الزامات نقشه</label>
            <textarea
              rows={3}
              value={editNotes}
              onChange={e => setEditNotes(e.target.value)}
              className="fiori-input w-full p-2.5"
            />
          </div>
        </form>
      </FioriDialog>

      {/* MODAL 3: ADD / EDIT OPERATION STEP */}
      <FioriDialog
        isOpen={isStepModalOpen}
        onClose={() => setIsStepModalOpen(false)}
        title={editingStepIndex !== null ? 'ویرایش گام عملیات' : 'افزودن گام عملیاتی OP جدید'}
        icon={<Settings className="w-4 h-4" />}
        tone="brand"
        size="lg"
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsStepModalOpen(false)}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="rtg-step-form"
              disabled={loading}
              className="sap-btn-emphasized px-5 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {loading ? 'در حال ذخیره...' : 'ذخیره گام عملیاتی'}
            </button>
          </>
        }
      >
        {formError && (
          <FioriMessageStrip compact tone="error">
            {formError}
          </FioriMessageStrip>
        )}

        <form id="rtg-step-form" onSubmit={handleSaveStep} className="space-y-3.5 text-xs">
          {/* MASTER OPERATION LIBRARY SELECTOR */}
          <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-info-bg)] border border-[var(--fiori-info-border)] space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label className="text-xs font-bold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                <span>اتصال به عملیات استاندارد مهندسی (Master Operations Library)</span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white border border-[var(--fiori-info-border)] text-[var(--fiori-brand)] tabular-nums">
                  {toPersianDigits(operationsLibrary.length)} عملیات
                </span>
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loadingMasterOps}
                  onClick={refreshOperationsAndProcesses}
                  className="text-[10px] font-semibold text-[var(--fiori-brand)] hover:underline cursor-pointer disabled:opacity-50"
                  title="بارگذاری مجدد آخرین عملیات استاندارد و دسته‌های فرآیندی"
                >
                  {loadingMasterOps ? 'در حال بروزرسانی...' : 'بروزرسانی لیست'}
                </button>
                {onManageOperations && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsStepModalOpen(false);
                      onManageOperations();
                    }}
                    className="text-[10px] font-semibold text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-brand)] hover:underline cursor-pointer"
                  >
                    مدیریت عملیات استاندارد
                  </button>
                )}
                {selectedMasterOpId && (
                  <button
                    type="button"
                    onClick={() => setSelectedMasterOpId('')}
                    className="text-[10px] text-[var(--fiori-negative)] hover:underline cursor-pointer"
                  >
                    قطع ارتباط
                  </button>
                )}
              </div>
            </div>
            <SearchableSelect
              value={selectedMasterOpId}
              onChange={val => handleSelectMasterOperation(val)}
              placeholder="-- انتخاب از کاتالوگ عملیات تعریف‌شده در اطلاعات پایه (تکمیل خودکار) --"
              searchPlaceholder="جستجو بر اساس کد، عنوان عملیات، نوع ایستگاه یا دسته‌بندی..."
              allowClear
              options={operationsLibrary.map(op => {
                const resolvedPt = resolveOperationProcessType(op);
                const procName = getProcessLabel(resolvedPt);
                return {
                  value: op.id || op.code,
                  label: `[${op.code}] ${op.name}`,
                  sublabel: `فرآیند: ${procName} (${resolvedPt})${op.stationType ? ` · ایستگاه: ${op.stationType}` : ''} · سیکل: ${toPersianDigits(op.cycleTimeSec)}s · ستاپ: ${toPersianDigits(op.setupTimeMin)}min`,
                  badge: procName,
                  badgeColor: 'bg-[#ebf3fe] text-[#0070f2] border border-[#b9d6fc]',
                };
              })}
            />
            {selectedMasterOpId ? (
              <p className="text-[10px] text-[var(--fiori-positive)] flex items-center gap-1 tabular-nums">
                <CheckCircle2 className="w-3 h-3 shrink-0" />
                <span>
                  عنوان، نوع فرآیند دقیق ({getProcessLabel(stepData.processType)})، زمان چرخه ({toPersianDigits(stepData.standardCycleTimeSec || 0)} ثانیه) و ستاپ ({toPersianDigits(stepData.setupTimeMin || 0)} دقیقه) بارگذاری شدند؛ اکنون دستگاه سازگار را از لیست زیر انتخاب کنید.
                </span>
              </p>
            ) : (
              <p className="text-[10px] text-[var(--fiori-text-secondary)]">
                با انتخاب عملیات استاندارد، نوع فرآیند و زمان‌های استاندارد بارگذاری شده و دستگاه‌های دارای قابلیت آن فرآیند در بالای لیست نمایش داده می‌شوند.
              </p>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">شماره گام (Step Number) *</label>
              <input
                type="number"
                step={10}
                required
                value={stepData.stepNumber || 10}
                onChange={e => setStepData({ ...stepData, stepNumber: parseInt(e.target.value, 10) || 10 })}
                className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
              />
              <span className="text-[10px] text-[var(--fiori-text-secondary)] block mt-0.5">معمولاً به صورت مضارب ۱۰ (OP10, OP20, OP30)</span>
            </div>
            <div>
              <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">کد فنی گام *</label>
              <input
                type="text"
                required
                value={stepData.stepCode || ''}
                onChange={e => setStepData({ ...stepData, stepCode: e.target.value })}
                placeholder="OP20_DRAW"
                className="fiori-input w-full px-3 py-1.5 font-mono fiori-ltr-code"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">عنوان کامل عملیات *</label>
            <input
              type="text"
              required
              value={stepData.stepName || ''}
              onChange={e => setStepData({ ...stepData, stepName: e.target.value })}
              placeholder="مثال: کشش عمیق پوسته و فرم‌دهی در پرس ۸۰۰ تن"
              className="fiori-input w-full px-3 py-1.5 font-medium"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-medium text-[var(--fiori-text-primary)]">نوع فرآیند (دسته فرآیندی) *</label>
                {onManageProcessCategories && (
                  <button
                    type="button"
                    onClick={onManageProcessCategories}
                    className="text-[10px] font-bold text-[var(--fiori-brand)] hover:underline flex items-center gap-0.5 cursor-pointer bg-[var(--fiori-brand-bg)] px-1.5 py-0.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-brand-border)]"
                    title="مدیریت دسته‌های فرآیندی یکپارچه با عملیات استاندارد و ماشین‌آلات"
                  >
                    <Plus className="w-3 h-3" />
                    <span>مدیریت دسته‌ها</span>
                  </button>
                )}
              </div>
              <select
                value={String(stepData.processType || availableProcesses[0]?.code || 'PUNCH_FORM').toUpperCase()}
                onChange={e => {
                  const nextType = e.target.value as ProcessType;
                  const upper = String(nextType).toUpperCase();
                  const isShearLike = upper === 'SHEARING' || upper === 'BLANKING';
                  setStepData(prev => ({
                    ...prev,
                    processType: nextType,
                    ...(isShearLike && !prev.isCuttingOperation
                      ? {
                          isCuttingOperation: true,
                          cuttingRole: prev.cuttingRole || 'PRIMARY_MATERIAL_CUT',
                          consumesRawMaterial: prev.cuttingRole === 'SECONDARY_SUB_CUT' ? false : true,
                        }
                      : {}),
                  }));
                }}
                className="fiori-input w-full px-3 py-1.5 font-medium"
              >
                {(() => {
                  const list = [...availableProcesses];
                  const cur = String(stepData.processType || '').toUpperCase();
                  if (cur && !list.some(p => p.code.toUpperCase() === cur)) {
                    list.push({ code: cur, name: cur });
                  }
                  return list.map(p => (
                    <option key={p.code} value={p.code.toUpperCase()}>
                      {p.name} ({p.code.toUpperCase()})
                    </option>
                  ));
                })()}
              </select>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-medium text-[var(--fiori-text-primary)]">پرس / دستگاه انتسابی</label>
                <button
                  type="button"
                  onClick={() => setIsQuickMachineModalOpen(true)}
                  className="text-[10px] text-[var(--fiori-brand)] hover:underline font-bold flex items-center gap-0.5 cursor-pointer"
                  title="افزودن سریع پرس جدید بدون خروج از این صفحه"
                >
                  <Plus className="w-3 h-3" />
                  <span>+ پرس جدید</span>
                </button>
              </div>
              {(() => {
                const pt = String(stepData.processType || '').toUpperCase();
                const procName = getProcessLabel(pt);
                const reqTon = Number(stepData.requiredTonnage) || 0;
                const evalMachine = (m: Machine) => {
                  const caps = getMachineCapabilities(m);
                  const capOk = !pt || caps.includes(pt);
                  const tonOk = !reqTon || !m.tonnage || m.tonnage >= reqTon;
                  const activeOk = m.status === 'ACTIVE';
                  return { caps, capOk, tonOk, activeOk, isRelated: activeOk && capOk && tonOk };
                };
                const related = machines.filter(m => evalMachine(m).isRelated);
                const others = machines.filter(m => !evalMachine(m).isRelated);
                const selectedMachine = machines.find(
                  m => m.id === stepData.machineId || m.code === stepData.machineId
                );
                const selectedEval = selectedMachine ? evalMachine(selectedMachine) : null;

                return (
                  <div className="space-y-1.5">
                    <SearchableSelect
                      value={selectedMachine?.id || stepData.machineId || ''}
                      onChange={val => {
                        const chosen = machines.find(m => m.id === val || m.code === val);
                        setStepData({
                          ...stepData,
                          machineId: val,
                          machineName: chosen?.name,
                        });
                      }}
                      allowClear
                      placeholder="-- بدون انتساب / انتخاب دستگاه --"
                      searchPlaceholder="جستجوی کد، نام، تناژ یا سالن دستگاه..."
                      options={[
                        ...related.map(m => {
                          const capsNames = getMachineCapabilities(m).map(c => getProcessLabel(c)).join('، ');
                          return {
                            value: m.id,
                            label: `[${m.code}] ${m.name}`,
                            sublabel: `${m.tonnage ? `${toPersianDigits(m.tonnage)} تن` : procName}${m.location ? ` • ${m.location}` : ''}${capsNames ? ` • قابلیت‌ها: ${capsNames}` : ''}`,
                            badge: 'سازگار با فرآیند',
                            badgeColor: 'bg-[#eef8f2] text-[#107e3e] border border-[#b5e0c6]',
                          };
                        }),
                        ...others.map(m => {
                          const ev = evalMachine(m);
                          const capsNames = ev.caps.map(c => getProcessLabel(c)).join('، ');
                          let reasonBadge = 'سایر دستگاه‌ها';
                          let reasonColor = 'bg-[#f3f4f6] text-[#4b5563] border border-[#d1d5db]';
                          if (!ev.activeOk) {
                            reasonBadge = `غیرفعال (${m.status})`;
                            reasonColor = 'bg-[#fef2f2] text-[#b91c1c] border border-[#fecaca]';
                          } else if (!ev.capOk) {
                            reasonBadge = `فاقد قابلیت ${procName}`;
                            reasonColor = 'bg-[#fffbeb] text-[#92400e] border border-[#fde68a]';
                          } else if (!ev.tonOk) {
                            reasonBadge = `تناژ کمتر از ${toPersianDigits(reqTon)} تن`;
                            reasonColor = 'bg-[#fff7ed] text-[#c2410c] border border-[#fed7aa]';
                          }
                          return {
                            value: m.id,
                            label: `[${m.code}] ${m.name}`,
                            sublabel: `${m.tonnage ? `${toPersianDigits(m.tonnage)} تن` : '—'}${m.location ? ` • ${m.location}` : ''}${capsNames ? ` • قابلیت فعلی: ${capsNames}` : ''}`,
                            badge: reasonBadge,
                            badgeColor: reasonColor,
                          };
                        }),
                      ]}
                    />

                    {/* Transparent compatibility status & 1-click capability linking */}
                    {selectedMachine && selectedEval && !selectedEval.capOk ? (
                      <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#fffbeb] border border-[#fde68a] text-[10px] text-[#92400e]">
                        <span className="truncate">
                          تیک قابلیت «{procName}» روی «{selectedMachine.name}» فعال نیست.
                        </span>
                        <button
                          type="button"
                          disabled={grantingMachineCap}
                          onClick={() => handleGrantCapabilityToMachine(selectedMachine, stepData.processType as ProcessType)}
                          className="shrink-0 px-2 py-0.5 rounded bg-[#0070f2] text-white font-bold hover:bg-[#0058c4] disabled:opacity-50 cursor-pointer"
                        >
                          {grantingMachineCap ? 'در حال ثبت...' : `+ افزودن قابلیت به دستگاه`}
                        </button>
                      </div>
                    ) : (
                      <p className="text-[10px] text-[var(--fiori-text-secondary)]">
                        {related.length > 0 ? (
                          <span>
                            <strong className="text-[#107e3e]">{toPersianDigits(related.length)} دستگاه</strong> با قابلیت «{procName}»
                            {reqTon > 0 ? ` (و تناژ ≥ ${toPersianDigits(reqTon)} تن)` : ''} سازگار است؛ همه دستگاه‌ها قابل انتخاب‌اند.
                          </span>
                        ) : (
                          <span className="text-[#92400e]">
                            هیچ دستگاه فعالی تیک قابلیت «{procName}»{reqTon > 0 ? ` با تناژ ≥ ${toPersianDigits(reqTon)} تن` : ''} ندارد — هر دستگاهی را انتخاب کنید تا با یک کلیک به این فرآیند وصل شود.
                          </span>
                        )}
                      </p>
                    )}
                  </div>
                );
              })()}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-medium text-[var(--fiori-text-primary)]">قالب پرس متصل (همبسته با قطعه)</label>
                <button
                  type="button"
                  onClick={() => setIsQuickDieModalOpen(true)}
                  className="text-[10px] text-[var(--fiori-brand)] hover:underline font-bold flex items-center gap-0.5 cursor-pointer"
                  title="افزودن سریع قالب جدید متصل به این قطعه"
                >
                  <Plus className="w-3 h-3" />
                  <span>+ قالب جدید</span>
                </button>
              </div>
              <SearchableSelect
                value={
                  dies.find(
                    d => d.id === stepData.dieMoldId || d.code === stepData.dieMoldId
                  )?.id ||
                  stepData.dieMoldId ||
                  ''
                }
                onChange={dId => {
                  const selectedDie = dies.find(d => d.id === dId || d.code === dId);
                  setStepData({
                    ...stepData,
                    dieMoldId: dId,
                    dieMoldName: selectedDie?.name,
                    requiredTonnage: selectedDie?.requiredTonnage || stepData.requiredTonnage,
                  });
                }}
                allowClear
                placeholder="-- بدون قالب اختصاصی --"
                searchPlaceholder="جستجوی کد قالب، نام قالب یا کد قطعه..."
                options={(() => {
                  const correlatedIds = new Set(correlatedDies.map(d => d.id));
                  const pool = showAllDies || correlatedDies.length === 0 ? dies : correlatedDies;
                  const first = pool.filter(d => correlatedIds.has(d.id));
                  const rest = pool.filter(d => !correlatedIds.has(d.id));
                  return [
                    ...first.map(d => ({
                      value: d.id,
                      label: `[${d.code}] ${d.name}`,
                      sublabel: `${d.requiredTonnage ? `${toPersianDigits(d.requiredTonnage)} تن` : '—'}${d.partCode ? ` • قطعه: ${d.partCode}` : ''}`,
                      badge: 'مرتبط با قطعه',
                      badgeColor: 'bg-[#eef8f2] text-[#107e3e] border border-[#b5e0c6]',
                    })),
                    ...rest.map(d => ({
                      value: d.id,
                      label: `[${d.code}] ${d.name}`,
                      sublabel: `${d.requiredTonnage ? `${toPersianDigits(d.requiredTonnage)} تن` : '—'}${d.partCode ? ` • قطعه: ${d.partCode}` : ''}`,
                      badge: 'سایر قالب‌ها',
                      badgeColor: 'bg-[#f3f4f6] text-[#4b5563] border border-[#d1d5db]',
                    })),
                  ];
                })()}
              />

              <div className="flex items-center justify-between mt-1 text-[10px]">
                <span className="text-[var(--fiori-text-secondary)] tabular-nums">
                  {correlatedDies.length > 0 && !showAllDies
                    ? `نمایش ${toPersianDigits(correlatedDies.length)} قالب اختصاصی «${activeRouting?.partName || 'این قطعه'}»`
                    : `نمایش کل ${toPersianDigits(dies.length)} قالب کارخانه`}
                </span>
                <button
                  type="button"
                  onClick={() => setShowAllDies(!showAllDies)}
                  className="text-[var(--fiori-brand)] hover:underline cursor-pointer font-medium"
                >
                  {showAllDies ? 'فقط قالب‌های مرتبط با این قطعه' : 'نمایش همه قالب‌ها'}
                </button>
              </div>
            </div>
            <div>
              <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">تناژ اسمی مورد نیاز (تن)</label>
              <input
                type="number"
                value={stepData.requiredTonnage || 0}
                onChange={e => setStepData({ ...stepData, requiredTonnage: parseFloat(e.target.value) || 0 })}
                placeholder="400"
                className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
              />
              <span className="text-[10px] text-[var(--fiori-text-secondary)] block mt-1">
                تنظیم خودکار بر اساس ظرفیت قالب یا پرس انتخابی
              </span>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">زمان چرخه (ثانیه) *</label>
              <input
                type="number"
                step="0.5"
                required
                value={stepData.standardCycleTimeSec || 10}
                onChange={e => setStepData({ ...stepData, standardCycleTimeSec: parseFloat(e.target.value) || 10 })}
                className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">زمان ستاپ قالب (دقیقه)</label>
              <input
                type="number"
                value={stepData.setupTimeMin || 0}
                onChange={e => setStepData({ ...stepData, setupTimeMin: parseFloat(e.target.value) || 0 })}
                className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">نرم ضایعات مجاز (٪) *</label>
              <input
                type="number"
                step="0.1"
                required
                value={stepData.scrapNormPercent || 1}
                onChange={e => setStepData({ ...stepData, scrapNormPercent: parseFloat(e.target.value) || 1 })}
                className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">دستورالعمل کنترل ابعادی و نکات قالب</label>
            <textarea
              rows={2}
              value={stepData.description || ''}
              onChange={e => setStepData({ ...stepData, description: e.target.value })}
              placeholder="نکات تنظیم لقی سنبه ماتریس، کنترل چروکیدگی کشش، روغن‌کاری ورق..."
              className="fiori-input w-full p-2.5"
            />
          </div>

          {/* Shared Operation / Dual-Output Co-Production Config */}
          <div className="p-3 bg-[var(--fiori-info-bg)] border border-[var(--fiori-info-border)] rounded-[var(--fiori-radius-sm)] space-y-2.5">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="isSharedOpCheck"
                checked={stepData.isSharedOperation || false}
                onChange={e => setStepData({ ...stepData, isSharedOperation: e.target.checked })}
                className="w-4 h-4 accent-[var(--fiori-brand)] rounded-sm cursor-pointer"
              />
              <label htmlFor="isSharedOpCheck" className="font-bold text-xs text-[var(--fiori-text-primary)] cursor-pointer">
                عملیات مشترک / خروجی همزمان دوگانه (قالب ۲ کویته متقارن مانند چپ و راست)
              </label>
            </div>

            {stepData.isSharedOperation && (
              <div className="space-y-2.5 pt-1 text-xs">
                <div className="relative">
                  <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                    جستجو و انتخاب قطعه دوم هم‌تولید (Co-Produced Part) *
                  </label>

                  {stepData.sharedPartCode && (
                    <div className="mb-1.5 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-brand)]">
                      <div className="min-w-0 truncate">
                        <span className="font-mono font-bold text-[var(--fiori-brand)] ml-1.5">
                          [{stepData.sharedPartCode}]
                        </span>
                        <span className="font-semibold text-[var(--fiori-text-primary)]">
                          {stepData.sharedPartName || 'قطعه انتخاب‌شده'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setStepData({
                            ...stepData,
                            sharedPartId: '',
                            sharedPartCode: '',
                            sharedPartName: '',
                          });
                          setSharedPartSearch('');
                          setSharedPartDropdownOpen(true);
                        }}
                        className="text-[11px] font-semibold text-[var(--fiori-negative)] hover:underline shrink-0 cursor-pointer"
                      >
                        تغییر / حذف
                      </button>
                    </div>
                  )}

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={sharedPartSearch}
                      onFocus={() => setSharedPartDropdownOpen(true)}
                      onChange={e => {
                        setSharedPartSearch(e.target.value);
                        setSharedPartDropdownOpen(true);
                      }}
                      placeholder="جستجو با کد فنی، نام قطعه یا مدل خودرو (مثلاً چپ / راست / نیمه‌ساخته)..."
                      className="fiori-input w-full pr-8 pl-3 py-1.5 font-medium"
                    />
                  </div>

                  {sharedPartDropdownOpen && (
                    <div className="mt-1 max-h-52 overflow-y-auto rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)] shadow-md divide-y divide-[var(--fiori-border-subtle)]">
                      {filteredSharedParts.length === 0 ? (
                        <div className="px-3 py-2 text-[11px] text-[var(--fiori-text-secondary)]">
                          قطعه‌ای با این عبارت یافت نشد.
                        </div>
                      ) : (
                        filteredSharedParts.map(p => {
                          const isSelected = p.id === stepData.sharedPartId || p.code === stepData.sharedPartCode;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => {
                                setStepData({
                                  ...stepData,
                                  sharedPartId: p.id,
                                  sharedPartCode: p.code,
                                  sharedPartName: p.name,
                                });
                                setSharedPartSearch('');
                                setSharedPartDropdownOpen(false);
                              }}
                              className={`w-full text-right px-3 py-1.5 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                isSelected
                                  ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)]'
                                  : 'hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)]'
                              }`}
                            >
                              <div className="min-w-0 truncate">
                                <span className="font-mono font-bold text-[11px] ml-1.5">[{p.code}]</span>
                                <span className="text-[11px] font-medium">{p.name}</span>
                              </div>
                              <span className="text-[10px] px-1.5 py-0.5 rounded-sm bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border border-[var(--fiori-border-subtle)] shrink-0">
                                {p.category === 'FINISHED_GOOD'
                                  ? 'محصول نهایی'
                                  : p.category === 'WIP_PART'
                                    ? 'نیمه‌ساخته'
                                    : p.category === 'RAW_MATERIAL'
                                      ? 'ماده اولیه'
                                      : p.category}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">کد فنی قطعه دوم</label>
                    <input
                      type="text"
                      value={stepData.sharedPartCode || ''}
                      onChange={e => {
                        const codeVal = e.target.value;
                        const found = parts.find(p => p.code.toLowerCase() === codeVal.trim().toLowerCase());
                        setStepData({
                          ...stepData,
                          sharedPartCode: codeVal,
                          sharedPartId: found?.id || stepData.sharedPartId || '',
                          sharedPartName: found?.name || stepData.sharedPartName || '',
                        });
                      }}
                      placeholder="SAPCO-ST-BACK-RH"
                      className="fiori-input w-full px-3 py-1.5 font-mono fiori-ltr-code"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">نسبت خروجی در هر ضرب</label>
                    <input
                      type="number"
                      min={0.01}
                      step="any"
                      value={stepData.sharedYieldRatio || 1}
                      onChange={e => setStepData({ ...stepData, sharedYieldRatio: parseFloat(e.target.value) || 1 })}
                      className="fiori-input w-full px-3 py-1.5 font-mono font-bold tabular-nums"
                    />
                  </div>
                </div>

                <p className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed bg-[var(--fiori-bg-surface)]/80 px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)]">
                  با ثبت تولید (تعداد سالم) در این مرحله، قطعه دوم انتخاب‌شده به‌صورت خودکار به نسبت خروجی تولید شده و بر اساس دسته‌بندی خود در انبار محصول نهایی یا انبار نیمه‌ساخته (WIP) با حواله رسید تولید (MvT 101) رسید می‌شود — <strong>نیازی به فعال‌سازی «قانون رسید خودکار» برای این قطعه دوم نیست</strong>.
                </p>
              </div>
            )}
          </div>

          {/* Cutting Process Configuration (اتصال فرآیند برشکاری در مسیر تولید به فرم FR-023 و منطق مصرف مواد) */}
          <div className="p-3 bg-[#fffbf2] border border-[#f5d38c] rounded-[var(--fiori-radius-sm)] space-y-2.5">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="isCuttingOperationCheck"
                checked={Boolean(stepData.isCuttingOperation)}
                onChange={e => {
                  const checked = e.target.checked;
                  setStepData({
                    ...stepData,
                    isCuttingOperation: checked,
                    cuttingRole: stepData.cuttingRole || 'PRIMARY_MATERIAL_CUT',
                    consumesRawMaterial:
                      (stepData.cuttingRole || 'PRIMARY_MATERIAL_CUT') === 'SECONDARY_SUB_CUT'
                        ? false
                        : true,
                  });
                }}
                className="w-4 h-4 accent-[#b45309] rounded-sm cursor-pointer"
              />
              <label
                htmlFor="isCuttingOperationCheck"
                className="font-bold text-xs text-[var(--fiori-text-primary)] cursor-pointer flex items-center gap-1.5"
              >
                <Scissors className="w-3.5 h-3.5 text-[#b45309]" />
                <span>این مرحله فرآیند «برشکاری» است (متصل به برنامه برشکاری FR-023 و کنترل مصرف ورق/رول)</span>
              </label>
            </div>

            {stepData.isCuttingOperation && (
              <div className="space-y-3 pt-1 text-xs">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      setStepData({
                        ...stepData,
                        cuttingRole: 'PRIMARY_MATERIAL_CUT',
                        consumesRawMaterial: true,
                      })
                    }
                    className={`p-2.5 rounded-[var(--fiori-radius-sm)] border text-right transition-colors cursor-pointer ${
                      stepData.cuttingRole !== 'SECONDARY_SUB_CUT'
                        ? 'bg-[#fffbeb] border-[#d97706] ring-1 ring-[#d97706]/30'
                        : 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
                    }`}
                  >
                    <div className="font-bold text-[#92400e] flex items-center justify-between gap-2">
                      <span>برش اولیه (دارای مصرف مواد از انبار)</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#fef3c7] text-[#92400e]">
                        حواله ۲۶۱
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-1 leading-relaxed">
                      برش مستقیم از رول/ورق انبار مواد اولیه؛ وزن برش از مانده رول کسر یا به حواله بارگذاری MO متصل می‌شود.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setStepData({
                        ...stepData,
                        cuttingRole: 'SECONDARY_SUB_CUT',
                        consumesRawMaterial: false,
                      })
                    }
                    className={`p-2.5 rounded-[var(--fiori-radius-sm)] border text-right transition-colors cursor-pointer ${
                      stepData.cuttingRole === 'SECONDARY_SUB_CUT'
                        ? 'bg-[#ebf5ff] border-[#0a6ed1] ring-1 ring-[#0a6ed1]/30'
                        : 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
                    }`}
                  >
                    <div className="font-bold text-[#0a6ed1] flex items-center justify-between gap-2">
                      <span>برش ثانویه / تقسیم سایز (بدون مصرف مجدد)</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#dbeafe] text-[#0a6ed1]">
                        Sub-Cut
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-1 leading-relaxed">
                      ورق/نوار قبلاً از انبار خارج شده و در این گام فقط به سایزهای کوچکتر تقسیم می‌شود؛ از موجودی انبار دوباره کسر نمی‌شود.
                    </p>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  <div>
                    <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                      ابعاد برش استاندارد (mm)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      placeholder="مثلاً 320"
                      value={stepData.cuttingDimensionMm ?? ''}
                      onChange={e =>
                        setStepData({
                          ...stepData,
                          cuttingDimensionMm: e.target.value ? parseFloat(e.target.value) : null,
                        })
                      }
                      className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                      برش از کنار / سایدکات (mm)
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      placeholder="مثلاً 15"
                      value={stepData.cuttingSideCutMm ?? ''}
                      onChange={e =>
                        setStepData({
                          ...stepData,
                          cuttingSideCutMm: e.target.value ? parseFloat(e.target.value) : null,
                        })
                      }
                      className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                      تعداد قطعه در هر نوار/برگ
                    </label>
                    <input
                      type="number"
                      min={0}
                      step="any"
                      placeholder="مثلاً 6"
                      value={stepData.cuttingPiecesPerStrip ?? ''}
                      onChange={e =>
                        setStepData({
                          ...stepData,
                          cuttingPiecesPerStrip: e.target.value ? parseFloat(e.target.value) : null,
                        })
                      }
                      className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                    توضیحات فنی برش برای اپراتور (اختیاری)
                  </label>
                  <input
                    type="text"
                    placeholder="مثلاً تقسیم ورق ۱۰۰۰×۲۰۰۰ به ۴ نوار ۲۵۰ میلی‌متری پس از گام اول"
                    value={stepData.cuttingNotes || ''}
                    onChange={e => setStepData({ ...stepData, cuttingNotes: e.target.value })}
                    className="fiori-input w-full px-3 py-1.5"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Stage Input/Output Part Transformation (تغییر هویت قطعه بین عملیات‌ها) */}
          <div className="p-3 bg-[#f5f8fc] border border-[#c6d8ec] rounded-[var(--fiori-radius-sm)] space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="font-bold text-xs text-[var(--fiori-text-primary)]">
                تبدیل هویت قطعه و ضریب تبدیل بین عملیات‌ها (اختیاری)
              </div>
              <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                در صورت خالی بودن، از همان قطعه اصلی دستور تولید (MO.partId) استفاده می‌شود
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                  قطعه ورودی این مرحله (inputPartId)
                </label>
                <SearchableSelect
                  value={stepData.inputPartId || ''}
                  onChange={val => setStepData({ ...stepData, inputPartId: val || '' })}
                  placeholder="پیش‌فرض: قطعه اصلی MO"
                  options={[
                    { value: '', label: 'پیش‌فرض — همان قطعه اصلی MO' },
                    ...parts.map(p => ({
                      value: p.id,
                      label: `${p.code} — ${p.name}`,
                      searchText: `${p.code} ${p.name}`,
                    })),
                  ]}
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                  قطعه خروجی این مرحله (outputPartId)
                </label>
                <SearchableSelect
                  value={stepData.outputPartId || ''}
                  onChange={val => setStepData({ ...stepData, outputPartId: val || '' })}
                  placeholder="پیش‌فرض: قطعه اصلی MO"
                  options={[
                    { value: '', label: 'پیش‌فرض — همان قطعه اصلی MO' },
                    ...parts.map(p => ({
                      value: p.id,
                      label: `${p.code} — ${p.name}`,
                      searchText: `${p.code} ${p.name}`,
                    })),
                  ]}
                />
              </div>
              <div>
                <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                  ضریب تبدیل ورودی به خروجی
                </label>
                <input
                  type="number"
                  min={0.000001}
                  step="any"
                  placeholder="مثلاً 4 (۱ نوار ← ۴ بلنک) یا 0.5"
                  value={stepData.transformationRatio ?? ''}
                  onChange={e =>
                    setStepData({
                      ...stepData,
                      transformationRatio: e.target.value ? parseFloat(e.target.value) : null,
                    })
                  }
                  className="fiori-input w-full px-3 py-1.5 font-mono tabular-nums"
                />
              </div>
            </div>
          </div>

          {/* Auto-Receipt Rule Configuration (قانون رسید خودکار GOODS_RECEIPT) */}
          <div className="p-3 bg-[#f2f9f5] border border-[#b5e0c6] rounded-[var(--fiori-radius-sm)] space-y-2.5">
            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="autoReceiptEnabledCheck"
                checked={stepData.autoReceiptEnabled || false}
                onChange={e => setStepData({ ...stepData, autoReceiptEnabled: e.target.checked })}
                className="w-4 h-4 accent-[#107e3e] rounded-sm cursor-pointer"
              />
              <label htmlFor="autoReceiptEnabledCheck" className="font-bold text-xs text-[var(--fiori-text-primary)] cursor-pointer">
                قانون رسید خودکار انبار (GOODS_RECEIPT) پس از تأیید عملیات در این مرحله
              </label>
            </div>

            {stepData.autoReceiptEnabled && (
              <div className="space-y-3 pt-1 text-xs">
                {(() => {
                  const isCustom = stepData.autoReceiptTargetType === 'CUSTOM_PART';
                  const sharedId = (stepData.sharedPartId || '').trim();
                  const sharedCode = (stepData.sharedPartCode || '').trim().toLowerCase();
                  const autoId = (stepData.autoReceiptPartId || '').trim();
                  const autoCode = (stepData.autoReceiptPartCode || '').trim().toLowerCase();
                  const overlapsShared =
                    Boolean(stepData.isSharedOperation) &&
                    isCustom &&
                    ((Boolean(sharedId) && Boolean(autoId) && sharedId === autoId) ||
                      (Boolean(sharedCode) && Boolean(autoCode) && sharedCode === autoCode));

                  if (overlapsShared) {
                    return (
                      <FioriMessageStrip tone="warning" compact>
                        این کالا در بخش «عملیات مشترک (قالب ۲ کویته)» هم انتخاب شده و به‌صورت خودکار رسید می‌شود. انتخاب مجدد آن در اینجا باعث تداخل و ممنوع است؛ فقط یکی از دو بخش را برای قطعه دوم استفاده کنید.
                      </FioriMessageStrip>
                    );
                  }
                  if (!isCustom) {
                    return (
                      <FioriMessageStrip tone="info" compact>
                        توجه: برای قطعه اصلی دستور ساخت، اتمام مرحله آخر مسیر به‌صورت خودکار سند رسید می‌زند. از این گزینه زمانی استفاده کنید که بخواهید خروجی همین مرحله میانی پیش از پایان مسیر وارد انبار شود (سیستم از رسید تکراری در پایان مسیر جلوگیری می‌کند).
                      </FioriMessageStrip>
                    );
                  }
                  return null;
                })()}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                      زمان اجرای خودکار سند رسید *
                    </label>
                    <select
                      value={stepData.autoReceiptTrigger || 'ON_PRODUCTION_REPORT'}
                      onChange={e =>
                        setStepData({
                          ...stepData,
                          autoReceiptTrigger:
                            e.target.value === 'ON_STEP_COMPLETE' ? 'ON_STEP_COMPLETE' : 'ON_PRODUCTION_REPORT',
                        })
                      }
                      className="fiori-input w-full px-3 py-1.5"
                    >
                      <option value="ON_PRODUCTION_REPORT">
                        بلافاصله با ثبت تایید تولید سالم در این مرحله
                      </option>
                      <option value="ON_STEP_COMPLETE">
                        هنگام تأیید نهایی و بستن مرحله عملیات (Complete)
                      </option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                      انبار مقصد سند رسید (GOODS_RECEIPT)
                    </label>
                    <select
                      value={stepData.autoReceiptCategory || 'AUTO'}
                      onChange={e =>
                        setStepData({
                          ...stepData,
                          autoReceiptCategory:
                            e.target.value === 'FINISHED_GOOD' || e.target.value === 'WIP_PART'
                              ? e.target.value
                              : 'AUTO',
                        })
                      }
                      className="fiori-input w-full px-3 py-1.5"
                    >
                      <option value="AUTO">خودکار بر اساس دسته‌بندی کالا (محصول نهایی / نیمه‌ساخته)</option>
                      <option value="FINISHED_GOOD">انبار محصولات نهایی آماده تحویل (WH-FINISHED)</option>
                      <option value="WIP_PART">انبار نیمه‌ساخته و پای کار (WH-WIP-WELD)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="md:col-span-2">
                    <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                      کالای مقصد رسید خودکار
                    </label>
                    <select
                      value={stepData.autoReceiptTargetType || 'SAME_PART'}
                      onChange={e =>
                        setStepData({
                          ...stepData,
                          autoReceiptTargetType: e.target.value === 'CUSTOM_PART' ? 'CUSTOM_PART' : 'SAME_PART',
                        })
                      }
                      className="fiori-input w-full px-3 py-1.5"
                    >
                      <option value="SAME_PART">
                        خودِ محصول یا نیمه‌ساخته دستور تولید ({activeRouting?.partCode || 'قطعه جاری'})
                      </option>
                      <option value="CUSTOM_PART">
                        انتخاب یک کالای مشخص دیگر (محصول نهایی یا نیمه‌ساخته خروجی این مرحله)
                      </option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                      ضریب مقدار رسید
                    </label>
                    <input
                      type="number"
                      min={0.01}
                      step="any"
                      value={stepData.autoReceiptYieldRatio || 1}
                      onChange={e =>
                        setStepData({ ...stepData, autoReceiptYieldRatio: parseFloat(e.target.value) || 1 })
                      }
                      className="fiori-input w-full px-3 py-1.5 font-mono font-bold tabular-nums"
                    />
                  </div>
                </div>

                {stepData.autoReceiptTargetType === 'CUSTOM_PART' && (
                  <div className="relative">
                    <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                      جستجو و انتخاب کالای مقصد رسید (محصول نهایی / نیمه‌ساخته) *
                    </label>

                    {stepData.autoReceiptPartCode && (
                      <div className="mb-1.5 flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] border border-[#107e3e]">
                        <div className="min-w-0 truncate">
                          <span className="font-mono font-bold text-[#107e3e] ml-1.5">
                            [{stepData.autoReceiptPartCode}]
                          </span>
                          <span className="font-semibold text-[var(--fiori-text-primary)]">
                            {stepData.autoReceiptPartName || 'کالای انتخاب‌شده'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setStepData({
                              ...stepData,
                              autoReceiptPartId: '',
                              autoReceiptPartCode: '',
                              autoReceiptPartName: '',
                            });
                            setAutoReceiptPartSearch('');
                            setAutoReceiptPartDropdownOpen(true);
                          }}
                          className="text-[11px] font-semibold text-[var(--fiori-negative)] hover:underline shrink-0 cursor-pointer"
                        >
                          تغییر / حذف
                        </button>
                      </div>
                    )}

                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={autoReceiptPartSearch}
                        onFocus={() => setAutoReceiptPartDropdownOpen(true)}
                        onChange={e => {
                          setAutoReceiptPartSearch(e.target.value);
                          setAutoReceiptPartDropdownOpen(true);
                        }}
                        placeholder="جستجو با کد کالا، نام محصول نهایی یا نیمه‌ساخته..."
                        className="fiori-input w-full pr-8 pl-3 py-1.5 font-medium"
                      />
                    </div>

                    {autoReceiptPartDropdownOpen && (
                      <div className="mt-1 max-h-48 overflow-y-auto rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)] shadow-md divide-y divide-[var(--fiori-border-subtle)]">
                        {filteredAutoReceiptParts.length === 0 ? (
                          <div className="px-3 py-2 text-[11px] text-[var(--fiori-text-secondary)]">
                            کالای محصول نهایی یا نیمه‌ساخته با این عبارت یافت نشد.
                          </div>
                        ) : (
                          filteredAutoReceiptParts.map(p => {
                            const isSel =
                              p.id === stepData.autoReceiptPartId || p.code === stepData.autoReceiptPartCode;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => {
                                  setStepData({
                                    ...stepData,
                                    autoReceiptPartId: p.id,
                                    autoReceiptPartCode: p.code,
                                    autoReceiptPartName: p.name,
                                  });
                                  setAutoReceiptPartSearch('');
                                  setAutoReceiptPartDropdownOpen(false);
                                }}
                                className={`w-full text-right px-3 py-1.5 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                  isSel
                                    ? 'bg-[#eef8f2] text-[#107e3e]'
                                    : 'hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)]'
                                }`}
                              >
                                <div className="min-w-0 truncate">
                                  <span className="font-mono font-bold text-[11px] ml-1.5">[{p.code}]</span>
                                  <span className="text-[11px] font-medium">{p.name}</span>
                                </div>
                                <span className="text-[10px] px-1.5 py-0.5 rounded-sm bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)] border border-[var(--fiori-border-subtle)] shrink-0">
                                  {p.category === 'FINISHED_GOOD' ? 'محصول نهایی' : 'نیمه‌ساخته'}
                                </span>
                              </button>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <label className="block font-semibold text-[var(--fiori-text-primary)] mb-1">
                    شرح پیش‌فرض سند رسید خودکار (اختیاری)
                  </label>
                  <input
                    type="text"
                    value={stepData.autoReceiptNotes || ''}
                    onChange={e => setStepData({ ...stepData, autoReceiptNotes: e.target.value })}
                    placeholder="مثلاً: رسید خودکار نیمه‌ساخته پس از اتمام مرحله OP-40"
                    className="fiori-input w-full px-3 py-1.5"
                  />
                </div>

                <p className="text-[11px] text-[var(--fiori-text-secondary)] leading-relaxed bg-[var(--fiori-bg-surface)]/90 px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[#b5e0c6]">
                  پس از تایید عملیات در این مرحله، سیستم به‌صورت خودکار در پس‌زمینه یک سند رسید انبار قطعی (<span className="font-mono">GOODS_RECEIPT / MvT 101</span>) ثبت کرده و موجودی انبار مقصد را افزایش می‌دهد (بدون نیاز به ثبت دستی سند انبار).
                </p>
              </div>
            )}
          </div>
        </form>
      </FioriDialog>

      {/* MODAL 4: QUICK ADD MACHINE / PRESS */}
      <FioriDialog
        isOpen={isQuickMachineModalOpen}
        onClose={() => setIsQuickMachineModalOpen(false)}
        title="تعریف سریع پرس / دستگاه جدید"
        icon={<Cpu className="w-4 h-4" />}
        tone="brand"
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsQuickMachineModalOpen(false)}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="rtg-quick-machine-form"
              disabled={savingQuickMachine}
              className="sap-btn-emphasized px-5 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {savingQuickMachine ? 'در حال ثبت...' : 'ثبت سریع و انتخاب پرس'}
            </button>
          </>
        }
      >
        <form id="rtg-quick-machine-form" onSubmit={handleCreateQuickMachine} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">نام و مشخصات پرس / دستگاه *</label>
            <input
              type="text"
              required
              value={quickMachineName}
              onChange={e => setQuickMachineName(e.target.value)}
              placeholder="مثال: پرس ضربه‌ای ۲۵۰ تن کوماتسو شماره ۴"
              className="fiori-input w-full px-3 py-1.5 font-medium"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">کد دستگاه (اختیاری)</label>
              <input
                type="text"
                value={quickMachineCode}
                onChange={e => setQuickMachineCode(e.target.value)}
                placeholder="PRS-250T-04"
                className="fiori-input w-full px-3 py-1.5 font-mono fiori-ltr-code"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">تناژ اسمی (تن) *</label>
              <input
                type="number"
                required
                value={quickMachineTonnage}
                onChange={e => setQuickMachineTonnage(Number(e.target.value) || 250)}
                className="fiori-input w-full px-3 py-1.5 font-mono font-bold tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">سالن استقرار</label>
            <select
              value={quickMachineHall}
              onChange={e => setQuickMachineHall(e.target.value)}
              className="fiori-input w-full px-3 py-1.5"
            >
              <option value="سالن برش">سالن برش</option>
              <option value="سالن پرس">سالن پرس</option>
              <option value="سالن پرس سنگین">سالن پرس سنگین</option>
              <option value="سالن جوشکاری">سالن جوشکاری</option>
              <option value="سالن رنگ">سالن رنگ</option>
              <option value="سالن کیفیت">سالن کیفیت</option>
            </select>
          </div>
        </form>
      </FioriDialog>

      {/* MODAL 5: QUICK ADD DIE / MOLD */}
      <FioriDialog
        isOpen={isQuickDieModalOpen}
        onClose={() => setIsQuickDieModalOpen(false)}
        title="تعریف سریع قالب اختصاصی قطعه"
        subtitle={`همبسته به قطعه: ${activeRouting?.partName || 'قطعه جاری'}`}
        icon={<Wrench className="w-4 h-4" />}
        tone="brand"
        size="sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsQuickDieModalOpen(false)}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="rtg-quick-die-form"
              disabled={savingQuickDie}
              className="sap-btn-emphasized px-5 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {savingQuickDie ? 'در حال ثبت...' : 'ثبت سریع و انتخاب قالب'}
            </button>
          </>
        }
      >
        <form id="rtg-quick-die-form" onSubmit={handleCreateQuickDie} className="space-y-3.5 text-xs">
          <div>
            <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">نام قالب پرس *</label>
            <input
              type="text"
              required
              value={quickDieName}
              onChange={e => setQuickDieName(e.target.value)}
              placeholder={`قالب سنبه ماتریس مرحله ${stepData.stepCode || 'OP'} ${activeRouting?.partName || ''}`}
              className="fiori-input w-full px-3 py-1.5 font-medium"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">کد قالب (اختیاری)</label>
              <input
                type="text"
                value={quickDieCode}
                onChange={e => setQuickDieCode(e.target.value)}
                placeholder={`DIE-${activeRouting?.partCode || 'PART'}-01`}
                className="fiori-input w-full px-3 py-1.5 font-mono fiori-ltr-code"
              />
            </div>
            <div>
              <label className="block font-medium text-[var(--fiori-text-primary)] mb-1">تناژ مورد نیاز (تن) *</label>
              <input
                type="number"
                required
                value={quickDieTonnage}
                onChange={e => setQuickDieTonnage(Number(e.target.value) || 250)}
                className="fiori-input w-full px-3 py-1.5 font-mono font-bold tabular-nums"
              />
            </div>
          </div>

          <FioriMessageStrip compact tone="warning">
            این قالب مستقیماً به کد قطعه <strong className="fiori-ltr-code font-mono">{activeRouting?.partCode}</strong> انتساب می‌یابد تا هنگام انتخاب قالب برای این قطعه، در صدر لیست و با همبستگی فنی نمایش داده شود.
          </FioriMessageStrip>
        </form>
      </FioriDialog>

      {/* Guide Modal */}
      <MasterDataDifferenceGuideModal
        isOpen={isGuideModalOpen}
        onClose={() => setIsGuideModalOpen(false)}
      />

      {/* Traceability Modal */}
      <TraceabilityTagModal
        isOpen={isTraceabilityModalOpen}
        onClose={() => setIsTraceabilityModalOpen(false)}
        parts={parts}
        machines={machines}
        dies={dies}
        initialPartCode={activeRouting?.partCode}
      />
    </div>
  );
};
