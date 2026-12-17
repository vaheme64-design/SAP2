import React, { useState, useMemo, useEffect } from 'react';
import {
  Cpu,
  Plus,
  Wrench,
  Activity,
  CheckCircle2,
  AlertTriangle,
  Building,
  UserCheck,
  Zap,
  X,
  Layers,
  Users,
  Search,
  Sparkles,
  ShieldCheck,
  Clock,
  Gauge,
  Edit2,
  Trash2,
  FileText,
  Settings,
  Printer,
  Download,
} from 'lucide-react';
import {
  Machine,
  DieMold,
  Operator,
  FactoryHall,
  Part,
  ProcessType,
  MachineStatus,
  PROCESS_DEFINITIONS,
  FACTORY_HALLS,
} from '../types/inventory';
import { toPersianDigits, formatNumber } from '../utils/formatters';
import { OeeModuleView } from './reports/OeeModuleView';
import { MachineUtilizationView } from './reports/MachineUtilizationView';
import { PlantMaintenanceModuleView } from './maintenance/PlantMaintenanceModuleView';
import { MachineCapabilityDiagnosticsView } from './machines/MachineCapabilityDiagnosticsView';
import { MasterDataSkeleton } from './ui/Skeleton';
import { StandardTable, StandardTableHeader, StandardTableRow, StandardTableCell, StandardTableHeadCell } from './common/StandardTable';
import { SearchableSelect } from './common/SearchableSelect';
import { useEnterpriseUx } from '../context/EnterpriseUxContext';
import { useErpRouter } from '../context/RouterContext';
import { InlinePageGuideButton } from './common/PageGuideSystem';
import { FioriDialog, FioriIconTabBar, FioriMessageStrip, FioriObjectStatus, FioriToolbar } from './fiori/ui';
import { EmptyState } from './common/EmptyState';
import { ClearFiltersButton } from './common/ClearFiltersButton';
import {
  FACTORY_PRODUCTION_LINES,
  FactoryProductionLineCode,
  PRESS_PROCESS_TYPES,
  SPOT_WELD_DEFAULT_HEADS,
  evaluateDiePressEligibility,
  getFactoryLineStandard,
  getMaxConcurrentPartsForMachine,
  inferFactoryLineFromMachine,
  isMultiPartConcurrentMachineLike,
  isPressMachineLike,
} from '../utils/factoryLineStandards';

interface MachinesViewProps {
  machines: Machine[];
  dies?: DieMold[];
  operators?: Operator[];
  halls?: FactoryHall[];
  parts?: Part[];
  processCategories?: Array<{ code: string; name: string; description?: string; category?: string }>;
  onProcessCategoriesChanged?: () => void;
  onManageProcessCategories?: () => void;
  onSaveMachine: (machine: Partial<Machine>) => Promise<{ success: boolean; message?: string; error?: string }>;
  onSaveDie?: (die: Partial<DieMold>) => Promise<{ success: boolean; message?: string; error?: string }>;
  onDeleteDie?: (id: string) => Promise<{ success: boolean; message?: string; error?: string }>;
  onSaveOperator?: (op: Partial<Operator>) => Promise<{ success: boolean; message?: string; error?: string }>;
  onDeleteOperator?: (id: string) => Promise<{ success: boolean; message?: string; error?: string }>;
  onSaveHall?: (hall: Partial<FactoryHall>) => Promise<{ success: boolean; message?: string; error?: string }>;
  initialSubTab?: 'machines' | 'diagnostics' | 'maintenance' | 'oee' | 'utilization' | 'dies' | 'halls' | 'operators';
  onSubTabChange?: (tab: 'machines' | 'diagnostics' | 'maintenance' | 'oee' | 'utilization' | 'dies' | 'halls' | 'operators') => void;
}

export const MachinesView: React.FC<MachinesViewProps> = ({
  machines,
  dies = [],
  operators = [],
  halls = FACTORY_HALLS,
  parts = [],
  processCategories,
  onProcessCategoriesChanged,
  onManageProcessCategories,
  onSaveMachine,
  onSaveDie,
  onDeleteDie,
  onSaveOperator,
  onDeleteOperator,
  onSaveHall,
  initialSubTab = 'machines',
  onSubTabChange,
}) => {
  const { requestConfirm, showUndoToast, recordAudit } = useEnterpriseUx();
  const { traceDocument } = useErpRouter();
  type SubTab = 'machines' | 'diagnostics' | 'maintenance' | 'oee' | 'utilization' | 'dies' | 'halls' | 'operators';
  const [activeSubTab, setActiveSubTab] = useState<SubTab>(initialSubTab);

  useEffect(() => {
    if (initialSubTab) {
      setActiveSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  const handleSelectSubTab = (tab: SubTab) => {
    setActiveSubTab(tab);
    if (onSubTabChange) onSubTabChange(tab);
  };

  // Search & Filter
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedFactoryLineFilter, setSelectedFactoryLineFilter] = useState<'ALL' | FactoryProductionLineCode>('ALL');

  // Modals
  const [isMachineModalOpen, setIsMachineModalOpen] = useState(false);
  const [editingMachine, setEditingMachine] = useState<Partial<Machine> | null>(null);
  const [machineFormData, setMachineFormData] = useState<Partial<Machine>>({
    code: '',
    name: '',
    productionLine: 'PRESS',
    shearingMode: undefined,
    toolingHeads: [],
    executionMode: 'SINGLE_PART',
    maxConcurrentParts: 1,
    capabilities: [...PRESS_PROCESS_TYPES],
    processType: 'BLANKING',
    tonnage: 250,
    bolsterSize: '1800x1200 mm',
    strokeLengthMm: 250,
    strokesPerMinute: 30,
    hallId: 'HALL-HEAVY-PRESS',
    location: 'سالن پرسکاری',
    status: 'ACTIVE',
    operatorName: '',
  });

  // Die Modal
  const [isDieModalOpen, setIsDieModalOpen] = useState(false);
  const [editingDie, setEditingDie] = useState<Partial<DieMold> | null>(null);
  const [dieFormData, setDieFormData] = useState<Partial<DieMold>>({
    code: '',
    name: '',
    partId: '',
    processType: 'BLANKING',
    requiredTonnage: 250,
    compatibleMachineCodes: [],
    excludedMachineCodes: [],
    excludedMachineIds: [],
    strokeLifeTarget: 250000,
    currentStrokes: 0,
    status: 'READY',
    location: 'قفسه A-01 انبار قالب',
    notes: '',
  });

  // Operator State & Modals
  const [isOpModalOpen, setIsOpModalOpen] = useState(false);
  const [editingOperator, setEditingOperator] = useState<Partial<Operator> | null>(null);
  const [opFormData, setOpFormData] = useState<Partial<Operator>>({
    personnelCode: '',
    fullName: '',
    skillProcessTypes: ['BLANKING', 'DRAWING'],
    defaultShift: 'MORNING',
    hallId: 'HALL-HEAVY-PRESS',
    phone: '',
    active: true,
  });
  const [operatorSearch, setOperatorSearch] = useState('');
  const [selectedOpForReport, setSelectedOpForReport] = useState<Operator | null>(null);
  const [opTimesheetData, setOpTimesheetData] = useState<any>(null);
  const [loadingTimesheet, setLoadingTimesheet] = useState(false);

  // Dynamic Factory Halls State
  const [hallsList, setHallsList] = useState<FactoryHall[]>(halls);
  const [isQuickHallModalOpen, setIsQuickHallModalOpen] = useState(false);
  const [editingHallId, setEditingHallId] = useState<string | null>(null);
  const [quickHallCode, setQuickHallCode] = useState('');
  const [quickHallName, setQuickHallName] = useState('');
  const [quickHallType, setQuickHallType] = useState<FactoryHall['type']>('STAMPING');
  const [quickHallSupervisor, setQuickHallSupervisor] = useState('');
  const [quickHallCapacityDesc, setQuickHallCapacityDesc] = useState('');
  const [savingQuickHall, setSavingQuickHall] = useState(false);

  const reloadHallsFromServer = async () => {
    try {
      const r = await fetch('/api/halls');
      const data = await r.json();
      if (data.success && Array.isArray(data.data)) {
        setHallsList(data.data);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (halls && halls.length > 0) {
      setHallsList(halls);
    } else {
      reloadHallsFromServer();
    }
  }, [halls]);

  const handleOpenCreateHall = () => {
    setEditingHallId(null);
    setQuickHallCode('');
    setQuickHallName('');
    setQuickHallType('STAMPING');
    setQuickHallSupervisor('');
    setQuickHallCapacityDesc('');
    setIsQuickHallModalOpen(true);
  };

  const handleOpenEditHall = (hall: FactoryHall) => {
    setEditingHallId(hall.id);
    setQuickHallCode(hall.code || '');
    setQuickHallName(hall.name || '');
    setQuickHallType(hall.type || 'STAMPING');
    setQuickHallSupervisor(hall.supervisorName || '');
    setQuickHallCapacityDesc(hall.capacityDesc || '');
    setIsQuickHallModalOpen(true);
  };

  const handleDeleteHall = (hall: FactoryHall) => {
    requestConfirm({
      title: 'حذف سالن تولید',
      message: `آیا از حذف سالن «${hall.name}» (${hall.code}) اطمینان دارید؟`,
      confirmLabel: 'حذف سالن',
      cancelLabel: 'انصراف',
      variant: 'danger',
      onConfirm: async () => {
        try {
          const res = await fetch(`/api/halls/${encodeURIComponent(hall.id)}`, { method: 'DELETE' });
          const data = await res.json();
          if (res.ok && data.success) {
            setHallsList(prev => prev.filter(h => h.id !== hall.id));
            window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
            showUndoToast({ title: `سالن «${hall.name}» حذف شد.`, variant: 'info' });
          } else {
            showUndoToast({ title: data.error || 'خطا در حذف سالن', variant: 'danger' });
          }
        } catch {
          showUndoToast({ title: 'خطا در ارتباط با سرور هنگام حذف سالن', variant: 'danger' });
        }
      },
    });
  };

  const handleCreateQuickHall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickHallCode.trim() || !quickHallName.trim()) return;
    setSavingQuickHall(true);
    try {
      const payload: Partial<FactoryHall> = {
        ...(editingHallId ? { id: editingHallId } : {}),
        code: quickHallCode.trim(),
        name: quickHallName.trim(),
        type: quickHallType,
        supervisorName: quickHallSupervisor.trim(),
        capacityDesc: quickHallCapacityDesc.trim(),
        active: true,
      };
      let savedHall: FactoryHall | null = null;
      if (editingHallId) {
        const res = await fetch(`/api/halls/${encodeURIComponent(editingHallId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          showUndoToast({ title: data.error || 'خطا در ویرایش سالن', variant: 'danger' });
          return;
        }
        savedHall = data.data as FactoryHall;
      } else if (onSaveHall) {
        await onSaveHall(payload);
        await reloadHallsFromServer();
      } else {
        const res = await fetch('/api/halls', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          showUndoToast({ title: data.error || 'خطا در ثبت سالن جدید', variant: 'danger' });
          return;
        }
        savedHall = data.data as FactoryHall;
      }

      if (savedHall) {
        setHallsList(prev => {
          const exists = prev.some(h => h.id === savedHall!.id);
          return exists ? prev.map(h => (h.id === savedHall!.id ? savedHall! : h)) : [...prev, savedHall!];
        });
        if (!editingHallId && isMachineModalOpen) {
          setMachineFormData(prev => ({
            ...prev,
            hallId: savedHall!.id,
            location: savedHall!.name,
          }));
        }
      }

      window.dispatchEvent(new CustomEvent('kpims-master-data-updated'));
      showUndoToast({
        title: editingHallId
          ? `نام و مشخصات سالن «${quickHallName.trim()}» به‌روزرسانی شد.`
          : `سالن «${quickHallName.trim()}» ثبت شد.`,
        variant: 'success',
      });
      setIsQuickHallModalOpen(false);
      setEditingHallId(null);
      setQuickHallCode('');
      setQuickHallName('');
      setQuickHallSupervisor('');
      setQuickHallCapacityDesc('');
    } catch (err) {
      console.error(err);
      showUndoToast({ title: 'خطا در ارتباط با سرور هنگام ذخیره سالن', variant: 'danger' });
    } finally {
      setSavingQuickHall(false);
    }
  };

  // Dynamic Machine Process Capabilities (1:1 synchronized with Standard Operations & Routings)
  const [availableProcesses, setAvailableProcesses] = useState<
    Array<{ code: string; name: string; category?: string; description?: string }>
  >(() =>
    processCategories && processCategories.length > 0
      ? processCategories.map(p => ({
          code: String(p.code).toUpperCase(),
          name: p.name,
          category: p.category,
          description: p.description,
        }))
      : [...PROCESS_DEFINITIONS],
  );
  const [isNewProcessModalOpen, setIsNewProcessModalOpen] = useState(false);
  const [newProcCode, setNewProcCode] = useState('');
  const [newProcName, setNewProcName] = useState('');

  const loadProcesses = async () => {
    try {
      const res = await fetch('/api/processes?fresh=1');
      const json = await res.json();
      if (json.success && Array.isArray(json.data) && json.data.length > 0) {
        setAvailableProcesses(
          json.data.map((p: any) => ({
            code: String(p.code).toUpperCase(),
            name: p.name || String(p.code),
            category: p.category,
            description: p.description,
          })),
        );
      }
    } catch (err) {
      console.warn('Using default processes', err);
    }
  };

  useEffect(() => {
    if (processCategories && processCategories.length > 0) {
      setAvailableProcesses(
        processCategories.map(p => ({
          code: String(p.code).toUpperCase(),
          name: p.name || String(p.code),
          category: p.category,
          description: p.description,
        })),
      );
      return;
    }
    loadProcesses();
  }, [processCategories]);

  const handleCreateProcess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProcCode.trim() || !newProcName.trim()) return;
    const cleanCode = newProcCode.trim().toUpperCase().replace(/\s+/g, '_');
    try {
      const res = await fetch('/api/processes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: cleanCode,
          name: newProcName.trim(),
          category: cleanCode,
        }),
      });
      const json = await res.json();
      if (json.success) {
        setMachineFormData(prev => ({
          ...prev,
          capabilities: Array.from(new Set([...(prev.capabilities || []), cleanCode as ProcessType])),
        }));
        setNewProcCode('');
        setNewProcName('');
        setIsNewProcessModalOpen(false);
        await loadProcesses();
        onProcessCategoriesChanged?.();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleDeleteProcess = (code: string) => {
    const procItem = availableProcesses.find(p => p.code.toUpperCase() === code.toUpperCase());
    requestConfirm({
      title: `حذف منطقی قابلیت فرآیندی «${code}»`,
      description: `آیا از حذف قابلیت فرآیندی «${procItem?.name || code}» از کاتالوگ قابلیت‌های پرس اطمینان دارید؟`,
      consequences: [
        'این قابلیت از لیست انتخاب فرآیندهای جدید پرس‌ها، عملیات استاندارد و مسیر تولید حذف می‌شود.',
        'ماشین‌آلاتی که قبلاً این قابلیت را داشته‌اند بدون تغییر باقی می‌مانند.',
        'امکان بازگردانی فوری با دکمه «لغو (Undo)» وجود دارد.',
      ],
      confirmLabel: 'تایید و حذف قابلیت',
      variant: 'danger',
      onConfirm: async () => {
        const prevList = [...availableProcesses];
        setAvailableProcesses(prev => prev.filter(p => p.code.toUpperCase() !== code.toUpperCase()));
        try {
          await fetch(`/api/processes/${encodeURIComponent(code)}`, { method: 'DELETE' });
          onProcessCategoriesChanged?.();
        } catch (err) {
          console.error(err);
        }
        recordAudit({
          actionType: 'SOFT_DELETE',
          moduleTitle: 'مدیریت ماشین‌آلات و قابلیت‌های فرآیندی',
          entityId: code,
          entityCode: code,
          summaryFa: `حذف قابلیت فرآیندی «${procItem?.name || code}»`,
        });
        showUndoToast({
          title: `قابلیت فرآیندی «${code}» حذف شد`,
          description: 'برای بازگردانی فوری روی «لغو (Undo)» کلیک کنید.',
          onUndo: () => {
            setAvailableProcesses(prevList);
          },
        });
      },
    });
  };

  const handleOpenTimesheetReport = async (op: Operator) => {
    setSelectedOpForReport(op);
    setLoadingTimesheet(true);
    setOpTimesheetData(null);
    try {
      const res = await fetch(`/api/operators/${op.id}/timesheet`);
      const json = await res.json();
      if (json.success && json.data) {
        setOpTimesheetData(json.data);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingTimesheet(false);
    }
  };

  const handleEditOp = (op: Operator) => {
    setEditingOperator(op);
    setOpFormData({
      id: op.id,
      personnelCode: op.personnelCode,
      fullName: op.fullName,
      skillProcessTypes: op.skillProcessTypes || ['BLANKING'],
      defaultShift: op.defaultShift || 'MORNING',
      hallId: op.hallId || 'HALL-HEAVY-PRESS',
      phone: op.phone || '',
      active: op.active !== undefined ? op.active : true,
    });
    setFormError(null);
    setIsOpModalOpen(true);
  };

  const handleDeleteOp = (op: Operator) => {
    requestConfirm({
      title: `حذف منطقی اپراتور «${op.fullName}»`,
      description: `آیا از غیرفعال‌سازی و حذف منطقی اپراتور «${op.fullName}» (کد پرسنلی ${op.personnelCode}) اطمینان دارید؟`,
      consequences: [
        'اپراتور از لیست تخصیص شیفت‌های جدید خط تولید خارج می‌شود.',
        'کارنامه و سوابق تایم‌شیت قبلی اپراتور در سیستم محفوظ می‌ماند.',
        'در صورت نیاز می‌توانید با دکمه «لغو (Undo)» اپراتور را بازگردانید.',
      ],
      confirmLabel: 'تایید و حذف منطقی اپراتور',
      variant: 'danger',
      onConfirm: async () => {
        if (onDeleteOperator) {
          await onDeleteOperator(op.id);
        } else {
          await fetch(`/api/operators/${op.id}`, { method: 'DELETE' });
        }
        recordAudit({
          actionType: 'SOFT_DELETE',
          moduleTitle: 'مدیریت اپراتورها و پرسنل تولید',
          entityId: op.id,
          entityCode: op.personnelCode,
          summaryFa: `حذف منطقی اپراتور «${op.fullName}» (${op.personnelCode})`,
        });
        showUndoToast({
          title: `اپراتور «${op.fullName}» به صورت منطقی حذف شد`,
          description: `کد پرسنلی: ${op.personnelCode}`,
          onUndo: async () => {
            if (onSaveOperator) {
              await onSaveOperator(op);
            }
          },
        });
      },
    });
  };

  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  if (machines.length === 0 && parts.length === 0) {
    return <MasterDataSkeleton />;
  }

  // Toggle machine capability checkbox (case-insensitive)
  const toggleCapability = (proc: string) => {
    const target = String(proc || '').trim().toUpperCase();
    const current = Array.from(
      new Set(((machineFormData.capabilities || []) as string[]).map(c => String(c || '').trim().toUpperCase()).filter(Boolean)),
    );
    if (current.includes(target)) {
      if (current.length === 1) return; // Keep at least one
      setMachineFormData({ ...machineFormData, capabilities: current.filter(c => c !== target) as ProcessType[] });
    } else {
      setMachineFormData({ ...machineFormData, capabilities: [...current, target] as ProcessType[] });
    }
  };

  // Apply standard defaults when switching one of the 7 factory production lines
  const handleSelectMachineFactoryLine = (lineCode: FactoryProductionLineCode) => {
    const std = getFactoryLineStandard(lineCode);
    setMachineFormData(prev => ({
      ...prev,
      productionLine: lineCode,
      processType: std.defaultProcessType,
      capabilities: [...std.defaultCapabilities],
      executionMode: std.executionMode,
      maxConcurrentParts: std.defaultMaxConcurrentParts,
      shearingMode: lineCode === 'SHEARING' ? (prev.shearingMode || 'COIL_TO_BAND') : undefined,
      toolingHeads:
        lineCode === 'SPOT_WELD'
          ? (prev.toolingHeads && prev.toolingHeads.length > 0 ? prev.toolingHeads : [...SPOT_WELD_DEFAULT_HEADS])
          : undefined,
      tonnage: lineCode === 'PRESS' ? (Number(prev.tonnage || 0) > 0 ? prev.tonnage : 160) : 0,
      location: prev.location || std.defaultHallName,
    }));
  };

  // MACHINE MODAL HANDLERS
  const handleOpenNewMachine = () => {
    setEditingMachine(null);
    setMachineFormData({
      code: '',
      name: '',
      productionLine: 'PRESS',
      shearingMode: undefined,
      toolingHeads: undefined,
      executionMode: 'SINGLE_PART',
      maxConcurrentParts: 1,
      capabilities: [...PRESS_PROCESS_TYPES],
      processType: 'BLANKING',
      tonnage: 160,
      bolsterSize: '1800x1200 mm',
      strokeLengthMm: 250,
      strokesPerMinute: 25,
      hallId: hallsList[0]?.id || 'HALL-HEAVY-PRESS',
      location: 'سالن پرسکاری',
      status: 'ACTIVE',
      operatorName: '',
    });
    setFormError(null);
    setIsMachineModalOpen(true);
  };

  const handleEditMachine = (m: Machine) => {
    setEditingMachine(m);
    const line = inferFactoryLineFromMachine(m);
    const std = getFactoryLineStandard(line);
    const storedCaps = (m.capabilities || [])
      .map(c => String(c || '').trim().toUpperCase())
      .filter(Boolean);
    setMachineFormData({
      ...m,
      productionLine: m.productionLine || line,
      shearingMode: line === 'SHEARING' ? (m.shearingMode || 'BOTH') : undefined,
      toolingHeads: line === 'SPOT_WELD' ? (m.toolingHeads && m.toolingHeads.length > 0 ? m.toolingHeads : [...SPOT_WELD_DEFAULT_HEADS]) : undefined,
      executionMode: m.executionMode || std.executionMode,
      maxConcurrentParts: m.maxConcurrentParts || std.defaultMaxConcurrentParts,
      capabilities: (
        storedCaps.length > 0
          ? Array.from(new Set(storedCaps))
          : line === 'PRESS'
            ? [...PRESS_PROCESS_TYPES]
            : [...std.defaultCapabilities]
      ) as ProcessType[],
    });
    setFormError(null);
    setIsMachineModalOpen(true);
  };

  const handleMachineSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!machineFormData.code || !machineFormData.name) {
      setFormError('کد و نام ماشین الزامی است.');
      return;
    }

    setLoading(true);
    try {
      const selectedHall = hallsList.find(h => h.id === machineFormData.hallId);
      const line = inferFactoryLineFromMachine(machineFormData);
      const std = getFactoryLineStandard(line);
      const finalCaps =
        line === 'PRESS'
          ? Array.from(new Set([...(machineFormData.capabilities || []), ...PRESS_PROCESS_TYPES]))
          : (machineFormData.capabilities && machineFormData.capabilities.length > 0
              ? machineFormData.capabilities
              : [...std.defaultCapabilities]);
      const payload: Partial<Machine> = {
        ...machineFormData,
        productionLine: line,
        executionMode: machineFormData.executionMode || std.executionMode,
        maxConcurrentParts: Number(machineFormData.maxConcurrentParts || std.defaultMaxConcurrentParts),
        capabilities: finalCaps,
        location: selectedHall ? selectedHall.name : (machineFormData.location || std.defaultHallName),
        processType: finalCaps[0] || std.defaultProcessType,
      };

      const res = await onSaveMachine(payload);
      if (res.success) {
        setIsMachineModalOpen(false);
      } else {
        setFormError(res.error || 'خطا در ثبت مشخصات ماشین.');
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'خطای سرور');
    } finally {
      setLoading(false);
    }
  };

  // DIE MODAL HANDLERS
  const [diePressSearch, setDiePressSearch] = useState('');
  const [diePressFilter, setDiePressFilter] = useState<
    'ALL_PRESSES' | 'ELIGIBLE_ONLY' | 'EXCLUDED_ONLY' | 'INSUFFICIENT_ONLY'
  >('ALL_PRESSES');

  const handleOpenNewDie = () => {
    setEditingDie(null);
    setDiePressSearch('');
    setDiePressFilter('ALL_PRESSES');
    const defaultTon = 100;
    const eligiblePresses = machines.filter(
      m => isPressMachineLike(m) && (Number(m.tonnage || 0) >= defaultTon || Number(m.tonnage || 0) === 0),
    );
    setDieFormData({
      code: '',
      name: '',
      partId: parts[0]?.id || '',
      processType: 'BLANKING',
      requiredTonnage: defaultTon,
      compatibleMachineCodes: eligiblePresses.map(m => m.code),
      compatibleMachineIds: eligiblePresses.map(m => m.id),
      excludedMachineCodes: [],
      excludedMachineIds: [],
      strokeLifeTarget: 250000,
      currentStrokes: 0,
      status: 'READY',
      location: 'قفسه A-01 انبار قالب‌ها',
      notes: '',
    });
    setFormError(null);
    setIsDieModalOpen(true);
  };

  const handleEditDie = (die: DieMold) => {
    setEditingDie(die);
    setDiePressSearch('');
    setDiePressFilter('ALL_PRESSES');
    const legacyMachineId = (die as any).machineId;
    const codes = Array.isArray(die.compatibleMachineCodes) && die.compatibleMachineCodes.length > 0
      ? die.compatibleMachineCodes
      : (legacyMachineId ? [legacyMachineId] : []);
    setDieFormData({
      ...die,
      compatibleMachineCodes: codes,
      compatibleMachineIds: die.compatibleMachineIds || machines.filter(m => codes.includes(m.code)).map(m => m.id),
      excludedMachineCodes: die.excludedMachineCodes || [],
      excludedMachineIds: die.excludedMachineIds || [],
    });
    setFormError(null);
    setIsDieModalOpen(true);
  };

  const handleDieSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!onSaveDie) return;

    if (!dieFormData.code || !dieFormData.name || !dieFormData.partId) {
      setFormError('کد قالب، عنوان قالب و قطعه مربوطه الزامی هستند.');
      return;
    }

    // Automatically compute eligible presses using factory tonnage rule minus explicit exclusions
    const autoEligiblePresses = machines.filter(
      m =>
        isPressMachineLike(m) &&
        evaluateDiePressEligibility(m, {
          requiredTonnage: Number(dieFormData.requiredTonnage || 0),
          excludedMachineCodes: dieFormData.excludedMachineCodes || [],
          excludedMachineIds: dieFormData.excludedMachineIds || [],
        }).eligible,
    );

    setLoading(true);
    try {
      const res = await onSaveDie({
        ...dieFormData,
        compatibleMachineCodes: autoEligiblePresses.map(m => m.code),
        compatibleMachineIds: autoEligiblePresses.map(m => m.id),
      });
      if (res.success) {
        setIsDieModalOpen(false);
      } else {
        setFormError(res.error || 'خطا در ثبت قالب');
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'خطای ارتباط');
    } finally {
      setLoading(false);
    }
  };

  // OPERATOR MODAL HANDLERS
  const handleOpenNewOp = () => {
    setOpFormData({
      personnelCode: '',
      fullName: '',
      skillProcessTypes: ['BLANKING', 'PUNCH_FORM'],
      defaultShift: 'MORNING',
      hallId: halls[0]?.id || '',
      phone: '',
      active: true,
    });
    setFormError(null);
    setIsOpModalOpen(true);
  };

  const handleOpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!onSaveOperator) return;

    if (!opFormData.personnelCode || !opFormData.fullName) {
      setFormError('کد پرسنلی و نام اپراتور الزامی است.');
      return;
    }

    setLoading(true);
    try {
      const res = await onSaveOperator(opFormData);
      if (res.success) {
        setIsOpModalOpen(false);
      } else {
        setFormError(res.error || 'خطا در ثبت اپراتور');
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'خطای سرور');
    } finally {
      setLoading(false);
    }
  };

  const handleToggleStatus = async (m: Machine) => {
    const nextStatus: MachineStatus =
      m.status === 'ACTIVE' ? 'MAINTENANCE' : m.status === 'MAINTENANCE' ? 'IDLE' : 'ACTIVE';
    await onSaveMachine({ ...m, status: nextStatus });
  };

  return (
    <div className="space-y-5">
      {/* SAP Horizon Header Card & FioriIconTabBar */}
      <div className="bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] shadow-[var(--fiori-shadow-card)] overflow-hidden">
        <div className="px-4 py-3 flex flex-col md:flex-row items-start md:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-3">
            <div className="w-9 h-9 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-info-bg)] border border-[var(--fiori-info-border)] text-[var(--fiori-brand)] flex items-center justify-center shrink-0">
              <Cpu className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-semibold text-[var(--fiori-text-primary)]">
                مرکز تجهیزات، نگهداری و تعمیرات، قالب‌های پرس و OEE
              </h2>
              <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-0.5">
                مدیریت پرس‌های چندمنظوره، دستورکارهای نت (TPM)، شاخص OEE، قالب‌های سنبه ماتریس، سالن‌ها و پرسنل خطوط
              </p>
            </div>
          </div>

          {/* Primary Action Button */}
          <div className="flex items-center gap-2 self-end md:self-auto flex-wrap">
            <InlinePageGuideButton
              routeContext={{ tab: 'machines', machineSubTab: activeSubTab }}
              label="آموزش این بخش و سناریوها"
            />
            {activeSubTab === 'machines' && (
              <>
                <button
                  type="button"
                  onClick={() => handleSelectSubTab('diagnostics')}
                  className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap shrink-0"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                  <span>عیب‌یابی قابلیت و تخصیص</span>
                </button>
                <button
                  type="button"
                  onClick={handleOpenNewMachine}
                  className="sap-btn-emphasized flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>ثبت پرس / دستگاه جدید</span>
                </button>
              </>
            )}
            {activeSubTab === 'dies' && (
              <button
                type="button"
                onClick={handleOpenNewDie}
                className="sap-btn-emphasized flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>تعریف قالب پرس جدید</span>
              </button>
            )}
            {activeSubTab === 'operators' && (
              <button
                type="button"
                onClick={handleOpenNewOp}
                className="sap-btn-emphasized flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>افزودن اپراتور جدید</span>
              </button>
            )}
          </div>
        </div>

        <FioriIconTabBar
          ariaLabel="بخش‌های ماشین‌آلات و نگهداری و تعمیرات"
          activeTab={activeSubTab}
          onChange={id => handleSelectSubTab(id as SubTab)}
          tabs={[
            { id: 'machines', label: '۱. پرس‌ها و ماشین‌آلات', count: machines.length },
            { id: 'diagnostics', label: '۲. عیب‌یابی قابلیت و تخصیص' },
            { id: 'maintenance', label: '۳. نگهداری و تعمیرات (TPM)' },
            { id: 'oee', label: '۴. داشبورد OEE' },
            { id: 'utilization', label: '۵. بهره ماشین' },
            { id: 'dies', label: '۶. قالب‌های پرس', count: dies.length },
            { id: 'halls', label: '۷. سالن‌های کارخانه', count: halls.length },
            { id: 'operators', label: '۸. اپراتورها و پرسنل', count: operators.length },
          ]}
        />
      </div>

      {/* TAB CAPABILITY DIAGNOSTICS */}
      {activeSubTab === 'diagnostics' && (
        <MachineCapabilityDiagnosticsView
          machines={machines}
          onEditMachine={m => handleEditMachine(m)}
        />
      )}

      {/* TAB MAINTENANCE & TPM MODULE */}
      {activeSubTab === 'maintenance' && (
        <PlantMaintenanceModuleView
          embedded
          machines={machines}
          dies={dies}
          operators={operators}
        />
      )}

      {/* TAB OEE MODULE */}
      {activeSubTab === 'oee' && <OeeModuleView embedded machines={machines} />}

      {/* TAB MACHINE UTILIZATION MODULE */}
      {activeSubTab === 'utilization' && <MachineUtilizationView embedded machines={machines} />}

      {/* TAB 1: MACHINES & 7 STANDARDIZED PRODUCTION LINES */}
      {activeSubTab === 'machines' && (() => {
        const lineCounts = FACTORY_PRODUCTION_LINES.reduce<Record<string, number>>((acc, l) => {
          acc[l.code] = machines.filter(m => inferFactoryLineFromMachine(m) === l.code).length;
          return acc;
        }, {});
        const visibleMachines = machines.filter(m => {
          if (selectedFactoryLineFilter !== 'ALL' && inferFactoryLineFromMachine(m) !== selectedFactoryLineFilter) {
            return false;
          }
          if (searchTerm.trim()) {
            const q = searchTerm.trim().toLowerCase();
            return (
              m.code.toLowerCase().includes(q) ||
              m.name.toLowerCase().includes(q) ||
              (m.location || '').toLowerCase().includes(q)
            );
          }
          return true;
        });

        return (
          <div className="space-y-4">
            <FioriMessageStrip tone="info" title="ساختار استاندارد ۷ خط تولید کارخانه:">
              برشکاری (رول‌بازکن باند و گیوتین سایز قالب) · پرسکاری (تمامی پرس‌ها همه فرآیندها را انجام می‌دهند؛ جایگزینی خودکار بر اساس تناژ قالب مگر استثنای کارشناس) · پرس جوش (تعویض سری بدون نیاز به قالب پرس) · جوشکاری CO2 · خط رنگ پودری (اجرای هم‌زمان چند قطعه روی کانوایر) · مونتاژ · بسته‌بندی.
            </FioriMessageStrip>

            {/* 7 Factory Lines Filter Bar */}
            <div className="sap-card p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedFactoryLineFilter('ALL')}
                  className={`px-2.5 py-1.5 text-xs font-semibold rounded-[var(--fiori-radius-sm)] border transition cursor-pointer ${
                    selectedFactoryLineFilter === 'ALL'
                      ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                      : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
                  }`}
                >
                  همه خطوط ({toPersianDigits(machines.length)})
                </button>
                {FACTORY_PRODUCTION_LINES.map(line => {
                  const active = selectedFactoryLineFilter === line.code;
                  return (
                    <button
                      key={line.code}
                      type="button"
                      onClick={() => setSelectedFactoryLineFilter(line.code)}
                      className={`px-2.5 py-1.5 text-xs font-semibold rounded-[var(--fiori-radius-sm)] border transition cursor-pointer ${
                        active
                          ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                          : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
                      }`}
                    >
                      {line.shortName} ({toPersianDigits(lineCounts[line.code] || 0)})
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <div className="relative flex-1 sm:w-56">
                  <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-2.5" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                    placeholder="جستجوی کد یا نام دستگاه..."
                    className="fiori-input w-full pr-8 pl-2.5 py-1.5 text-xs"
                  />
                </div>
                <ClearFiltersButton
                  size="xs"
                  visible={Boolean(searchTerm.trim()) || selectedFactoryLineFilter !== 'ALL'}
                  onClick={() => {
                    setSearchTerm('');
                    setSelectedFactoryLineFilter('ALL');
                  }}
                />
              </div>
            </div>

            {visibleMachines.length === 0 ? (
              <div className="sap-card">
                <EmptyState
                  compact
                  variant="NO_DATA"
                  title="دستگاهی در این خط یافت نشد"
                  description="می‌توانید دستگاه جدیدی در این خط تولید تعریف کنید یا فیلتر را به «همه خطوط» تغییر دهید."
                  actionLabel="ثبت دستگاه جدید"
                  onAction={handleOpenNewMachine}
                />
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {visibleMachines.map(m => {
                  const isActive = m.status === 'ACTIVE';
                  const isMaintenance = m.status === 'MAINTENANCE';
                  const lineCode = inferFactoryLineFromMachine(m);
                  const lineStd = getFactoryLineStandard(lineCode);
                  const isPress = lineCode === 'PRESS';
                  const isPaintConcurrent = isMultiPartConcurrentMachineLike(m);
                  const maxConcurrent = getMaxConcurrentPartsForMachine(m);
                  const caps = isPress
                    ? Array.from(new Set([...(m.capabilities || []), ...PRESS_PROCESS_TYPES]))
                    : (m.capabilities && m.capabilities.length > 0 ? m.capabilities : [m.processType]);
                  const compatibleDies = isPress
                    ? dies.filter(d => evaluateDiePressEligibility(m, d).eligible)
                    : [];

                  return (
                    <div
                      key={m.id}
                      className={`p-4 rounded-[var(--fiori-radius-md)] border transition-colors ${
                        isActive
                          ? 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-border-default)] hover:border-[var(--fiori-brand)]'
                          : isMaintenance
                          ? 'bg-[var(--fiori-critical-bg)] border-[var(--fiori-critical-border)]'
                          : 'bg-[var(--fiori-bg-subtle)] border-[var(--fiori-border-default)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="fiori-ltr-code text-xs font-bold text-[var(--fiori-brand)] bg-[var(--fiori-info-bg)] px-2.5 py-0.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-info-border)]">
                            {m.code}
                          </span>
                          <FioriObjectStatus tone="info" size="sm" label={lineStd.shortName} />
                        </div>

                        {/* Status Toggle Button */}
                        <button
                          type="button"
                          onClick={() => handleToggleStatus(m)}
                          className={`text-[11px] px-2.5 py-1 rounded-[var(--fiori-radius-sm)] font-bold flex items-center gap-1.5 border transition-colors cursor-pointer ${
                            isActive
                              ? 'bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] border-[var(--fiori-positive-border)]'
                              : isMaintenance
                              ? 'bg-[var(--fiori-critical-bg)] text-[var(--fiori-critical)] border-[var(--fiori-critical-border)]'
                              : 'bg-[var(--fiori-neutral-bg)] text-[var(--fiori-neutral)] border-[var(--fiori-neutral-border)]'
                          }`}
                          title="کلیک برای تغییر وضعیت فعالیت"
                        >
                          <span
                            className={`w-2 h-2 rounded-sm ${
                              isActive
                                ? 'bg-[var(--fiori-positive)]'
                                : isMaintenance
                                ? 'bg-[var(--fiori-critical)]'
                                : 'bg-[var(--fiori-neutral)]'
                            }`}
                          />
                          <span>
                            {isActive ? 'فعال در خط' : isMaintenance ? 'تعمیرات (PM)' : 'متوقف'}
                          </span>
                        </button>
                      </div>

                      <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] mt-3 line-clamp-1">{m.name}</h3>

                      {/* Line-Specific Engineering Capabilities */}
                      <div className="mt-2.5 space-y-1.5">
                        {lineCode === 'SHEARING' && (
                          <div className="text-[11px] px-2 py-1 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-subtle)] text-[var(--fiori-text-primary)] font-medium">
                            نوع برش:{' '}
                            {m.shearingMode === 'COIL_TO_BAND'
                              ? 'رول‌بازکن و برش مستقیم باند'
                              : m.shearingMode === 'SHEET_TO_BLANK'
                              ? 'گیوتین برش سایز کوچک مطابق قالب'
                              : 'دوکاره (رول‌بازکن + برش سایز قالب)'}
                          </div>
                        )}
                        {lineCode === 'SPOT_WELD' && (
                          <div className="space-y-1">
                            <span className="text-[10px] text-[var(--fiori-text-muted)] block">
                              سری‌های قابل تعویض (بدون نیاز به قالب پرس):
                            </span>
                            <div className="flex flex-wrap gap-1">
                              {(m.toolingHeads && m.toolingHeads.length > 0 ? m.toolingHeads : [...SPOT_WELD_DEFAULT_HEADS]).map((h, idx) => (
                                <FioriObjectStatus key={idx} tone="neutral" size="sm" label={h} />
                              ))}
                            </div>
                          </div>
                        )}
                        {isPaintConcurrent && (
                          <div className="text-[11px] px-2 py-1 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-positive-bg)] border border-[var(--fiori-positive-border)] text-[var(--fiori-positive)] font-bold">
                            اجرای هم‌زمان چند قطعه: تا {toPersianDigits(maxConcurrent)} قطعه هم‌زمان روی کانوایر/آویز
                          </div>
                        )}
                        {isPress && (
                          <div>
                            <span className="text-[10px] text-[var(--fiori-text-muted)] block mb-1">
                              عملیات پرسکاری (خودکار برای تمام عملیات بر اساس تناژ):
                            </span>
                            <div className="flex flex-wrap gap-1">
                              {caps.map((c, i) => (
                                <FioriObjectStatus key={i} tone="neutral" size="sm" ltrCode label={c} />
                              ))}
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="mt-3 space-y-1.5 text-xs text-[var(--fiori-text-primary)]">
                        {isPress && (
                          <div className="flex items-center justify-between pb-1.5 border-b border-[var(--fiori-border-subtle)]">
                            <span className="text-[var(--fiori-text-secondary)]">تناژ اسمی پرس:</span>
                            <span className="font-mono font-bold text-[var(--fiori-brand)] tabular-nums">
                              {m.tonnage ? `${toPersianDigits(m.tonnage)} تن` : 'نامشخص'}
                            </span>
                          </div>
                        )}
                        {m.bolsterSize && isPress && (
                          <div className="flex items-center justify-between pb-1.5 border-b border-[var(--fiori-border-subtle)]">
                            <span className="text-[var(--fiori-text-secondary)]">ابعاد میز پرس:</span>
                            <span className="fiori-ltr-code text-[var(--fiori-text-primary)] font-medium">{m.bolsterSize}</span>
                          </div>
                        )}
                        <div className="flex items-center justify-between pb-1.5 border-b border-[var(--fiori-border-subtle)]">
                          <span className="text-[var(--fiori-text-secondary)]">سالن استقرار:</span>
                          <span className="text-[var(--fiori-text-primary)] flex items-center gap-1 font-medium">
                            <Building className="w-3 h-3 text-[var(--fiori-text-muted)]" />
                            {m.location}
                          </span>
                        </div>
                        {isPress ? (
                          <div className="flex items-center justify-between">
                            <span className="text-[var(--fiori-text-secondary)]">قالب‌های مجاز (بر اساس تناژ):</span>
                            <span className="text-[var(--fiori-positive)] font-bold tabular-nums">
                              {toPersianDigits(compatibleDies.length)} قالب
                            </span>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between">
                            <span className="text-[var(--fiori-text-secondary)]">حالت اجرا در خط:</span>
                            <span className="text-[var(--fiori-text-primary)] font-semibold">
                              {isPaintConcurrent ? `چندقطعه هم‌زمان (${toPersianDigits(maxConcurrent)})` : 'تک‌قطعه در ایستگاه'}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="mt-4 pt-3 border-t border-[var(--fiori-border-subtle)] flex items-center justify-between">
                        <button
                          type="button"
                          onClick={() => handleEditMachine(m)}
                          className="text-xs text-[var(--fiori-brand)] hover:text-[var(--fiori-brand-hover)] font-bold transition-colors cursor-pointer"
                        >
                          ویرایش مشخصات
                        </button>
                        <span className="text-[11px] text-[var(--fiori-text-muted)]">
                          {m.operatorName ? `مسئول: ${m.operatorName}` : 'مشترک سالن'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* TAB 2: DIES & MOLDS MANAGEMENT */}
      {activeSubTab === 'dies' && (
        <div className="space-y-4">
          <FioriMessageStrip tone="info" title="شناسنامه قالب‌های پرس (Dies & Molds):">
            هر قطعه بدنه خودرو با قالب‌های تخصصی سنبه ماتریس، کشش عمیق، پانچ یا خم‌کاری شکل می‌گیرد. ردیابی عمر ضرب و نگهداری پیشگیرانه از توقف خط جلوگیری می‌کند.
          </FioriMessageStrip>

          <div className="sap-card overflow-hidden">
            <FioriToolbar
              variant="table"
              title="لیست قالب‌های پرس و فیکسچرها"
              count={dies.length}
              countLabel="قالب"
            />
            {dies.length === 0 ? (
              <EmptyState
                compact
                variant="NO_DATA"
                title="هیچ قالب پرسی ثبت نشده است"
                description="برای شروع، شناسنامه اولین قالب پرس کارخانه را تعریف کنید."
                actionLabel="تعریف قالب پرس جدید"
                onAction={handleOpenNewDie}
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="sap-table-compact w-full text-right text-xs">
                  <thead>
                    <tr className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-primary)] font-semibold">
                      <th>کد قالب</th>
                      <th>عنوان قالب پرس</th>
                      <th>قطعه تولیدی مرتبط</th>
                      <th>عملیات فرآیندی</th>
                      <th>تناژ مورد نیاز</th>
                      <th>پرس‌های سازگار</th>
                      <th>کارکرد ضرب / عمر اسمی</th>
                      <th>محل در انبار</th>
                      <th>وضعیت</th>
                      <th>عملیات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fiori-border-subtle)] text-[var(--fiori-text-primary)]">
                    {dies.map(d => {
                      const healthPct = Math.round((d.currentStrokes / (d.strokeLifeTarget || 1)) * 100);
                      return (
                        <tr key={d.id} className="hover:bg-[var(--fiori-bg-hover)] transition-colors">
                          <td className="fiori-ltr-code font-bold text-[var(--fiori-brand)]">{d.code}</td>
                          <td className="text-[var(--fiori-text-primary)] font-bold max-w-xs">{d.name}</td>
                          <td className="text-[var(--fiori-text-primary)]">
                            <div className="font-medium">{d.partName}</div>
                            {d.partCode ? (
                              <button
                                type="button"
                                onClick={() => traceDocument(d.partCode!, 'INVENTORY_LEDGER')}
                                className="sap-doc-link text-[10px] fiori-ltr-code"
                                title="رهگیری قطعه در انبار و کاردکس"
                              >
                                {d.partCode}
                              </button>
                            ) : null}
                          </td>
                          <td>
                            <FioriObjectStatus tone="neutral" size="sm" ltrCode label={d.processType} />
                          </td>
                          <td className="font-mono font-bold text-[var(--fiori-text-primary)] tabular-nums">{d.requiredTonnage} تن</td>
                          <td className="text-[11px] text-[var(--fiori-text-secondary)]">
                            {(() => {
                              const pressList = machines.filter(m => isPressMachineLike(m));
                              const autoEligible = pressList.filter(m => evaluateDiePressEligibility(m, d).eligible);
                              const excludedCount = (d.excludedMachineCodes || []).length;
                              return (
                                <div className="space-y-0.5">
                                  <div className="font-bold text-[var(--fiori-positive)] tabular-nums">
                                    {toPersianDigits(autoEligible.length)} پرس مجاز خودکار (≥ {toPersianDigits(d.requiredTonnage)} تن)
                                  </div>
                                  {excludedCount > 0 && (
                                    <div className="text-[10px] text-[var(--fiori-negative)] font-semibold">
                                      {toPersianDigits(excludedCount)} پرس مستثنی توسط کارشناس ({(d.excludedMachineCodes || []).join(', ')})
                                    </div>
                                  )}
                                </div>
                              );
                            })()}
                          </td>
                          <td>
                            <div className="font-mono text-xs text-[var(--fiori-text-primary)] font-semibold tabular-nums">
                              {formatNumber(d.currentStrokes)} / {formatNumber(d.strokeLifeTarget)}
                            </div>
                            <div className="w-24 bg-[var(--fiori-bg-subtle)] h-1.5 rounded-sm mt-1 overflow-hidden border border-[var(--fiori-border-default)]">
                              <div
                                className={`h-full rounded-sm ${
                                  healthPct > 80 ? 'bg-[var(--fiori-negative)]' : 'bg-[var(--fiori-positive)]'
                                }`}
                                style={{ width: `${Math.min(100, healthPct)}%` }}
                              />
                            </div>
                          </td>
                          <td className="text-[var(--fiori-text-secondary)] text-[11px]">{d.location}</td>
                          <td>
                            <FioriObjectStatus
                              tone={d.status === 'READY' ? 'positive' : 'critical'}
                              size="sm"
                              label={d.status === 'READY' ? 'آماده تولید' : 'سرویس / تیزکاری'}
                            />
                          </td>
                          <td>
                            <button
                              type="button"
                              onClick={() => handleEditDie(d)}
                              className="text-xs text-[var(--fiori-brand)] hover:text-[var(--fiori-brand-hover)] font-bold transition-colors cursor-pointer"
                            >
                              ویرایش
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
        </div>
      )}

      {/* TAB 3: FACTORY HALLS */}
      {activeSubTab === 'halls' && (
        <div className="space-y-4">
          <div className="sap-card p-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">
                مدیریت نام و مشخصات سالن‌های تولید کارخانه ({toPersianDigits(hallsList.length)} سالن)
              </h3>
              <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                می‌توانید نام هر سالن را مطابق نام‌گذاری واقعی کارخانه خود ویرایش کنید، سالن جدید اضافه نمایید یا سالن‌های اضافه را حذف کنید.
              </p>
            </div>
            <button
              type="button"
              onClick={handleOpenCreateHall}
              className="sap-btn-emphasized flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>تعریف سالن جدید</span>
            </button>
          </div>

          {hallsList.length === 0 ? (
            <div className="sap-card">
              <EmptyState
                compact
                variant="NO_DATA"
                title="سالنی ثبت نشده است"
                description="برای شروع، نام و کد اولین سالن تولید کارخانه را تعریف کنید."
                actionLabel="تعریف سالن جدید"
                onAction={handleOpenCreateHall}
              />
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {hallsList.map(hall => {
                const machinesInHall = machines.filter(m => m.location?.includes(hall.name) || m.hallId === hall.id);
                return (
                  <div key={hall.id} className="sap-card p-4 space-y-3 flex flex-col justify-between">
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="fiori-ltr-code text-xs font-bold text-[var(--fiori-brand)] bg-[var(--fiori-info-bg)] px-2.5 py-0.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-info-border)]">
                          {hall.code}
                        </span>
                        <FioriObjectStatus tone="neutral" size="sm" label={hall.type} />
                      </div>

                      <h3 className="text-sm font-bold text-[var(--fiori-text-primary)]">{hall.name}</h3>

                      <div className="space-y-1.5 text-xs text-[var(--fiori-text-primary)]">
                        <div className="flex justify-between pb-1 border-b border-[var(--fiori-border-subtle)]">
                          <span className="text-[var(--fiori-text-secondary)]">سرپرست سالن:</span>
                          <span className="text-[var(--fiori-text-primary)] font-bold">{hall.supervisorName || '-'}</span>
                        </div>
                        <div className="flex justify-between pb-1 border-b border-[var(--fiori-border-subtle)]">
                          <span className="text-[var(--fiori-text-secondary)]">تجهیزات و پرس‌ها:</span>
                          <span className="text-[var(--fiori-positive)] font-bold tabular-nums">{toPersianDigits(machinesInHall.length)} دستگاه</span>
                        </div>
                        {hall.capacityDesc && (
                          <p className="text-[11px] text-[var(--fiori-text-secondary)] pt-1 leading-relaxed">
                            {hall.capacityDesc}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="pt-2.5 border-t border-[var(--fiori-border-subtle)] flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenEditHall(hall)}
                        className="inline-flex items-center gap-1 text-xs font-bold text-[var(--fiori-brand)] hover:text-[var(--fiori-brand-hover)] cursor-pointer"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        <span>ویرایش / تغییر نام</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteHall(hall)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--fiori-negative)] hover:opacity-80 cursor-pointer"
                        title="حذف سالن"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>حذف</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: OPERATORS & LINE TECHNICIANS */}
      {activeSubTab === 'operators' && (() => {
        const filteredOps = operators.filter(op => {
          if (!operatorSearch.trim()) return true;
          const q = operatorSearch.toLowerCase();
          return (
            op.fullName.toLowerCase().includes(q) ||
            op.personnelCode.toLowerCase().includes(q) ||
            op.skillProcessTypes?.some(s => s.toLowerCase().includes(q))
          );
        });

        return (
          <div className="space-y-3">
            {/* Search bar and counter */}
            <div className="sap-card flex flex-col sm:flex-row items-center justify-between gap-3 p-3">
              <div className="flex items-center gap-2 w-full sm:w-auto">
                <div className="relative flex-1 sm:w-80">
                  <Search className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-[var(--fiori-text-muted)]" />
                  <input
                    type="text"
                    placeholder="جستجو در اپراتورها (نام، کد پرسنلی، مهارت)..."
                    value={operatorSearch}
                    onChange={e => setOperatorSearch(e.target.value)}
                    className="fiori-input w-full pr-8 pl-3 py-1.5 text-xs"
                  />
                </div>
                <ClearFiltersButton
                  size="xs"
                  visible={Boolean(operatorSearch.trim())}
                  onClick={() => setOperatorSearch('')}
                />
              </div>
              <div className="flex items-center gap-2 text-xs text-[var(--fiori-text-secondary)] tabular-nums">
                <span>تعداد پرسنل فعال: {toPersianDigits(operators.filter(o => o.active).length)} نفر</span>
                <button
                  type="button"
                  onClick={handleOpenNewOp}
                  className="sap-btn-emphasized flex items-center gap-1 px-3 py-1.5 text-xs cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+ اپراتور جدید</span>
                </button>
              </div>
            </div>

            <div className="sap-card overflow-hidden">
              <FioriToolbar
                variant="table"
                title="پرسنل و اپراتورهای خطوط تولید"
                count={filteredOps.length}
                countLabel="نفر"
              />
              {filteredOps.length === 0 ? (
                <EmptyState
                  compact
                  variant={operatorSearch.trim() ? 'SEARCH_NO_MATCH' : 'NO_DATA'}
                  title={operatorSearch.trim() ? 'اپراتوری با این مشخصات یافت نشد' : 'اپراتوری ثبت نشده است'}
                  description={
                    operatorSearch.trim()
                      ? 'عبارت جستجو را تغییر دهید یا فیلتر را پاک کنید.'
                      : 'برای ثبت اولین اپراتور خط تولید روی دکمه افزودن اپراتور جدید کلیک کنید.'
                  }
                  actionLabel={operatorSearch.trim() ? 'پاک کردن جستجو' : 'افزودن اپراتور جدید'}
                  onAction={() => {
                    if (operatorSearch.trim()) {
                      setOperatorSearch('');
                    } else {
                      handleOpenNewOp();
                    }
                  }}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="sap-table-compact w-full text-right text-xs">
                    <thead>
                      <tr className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-primary)] font-semibold">
                        <th>کد پرسنلی</th>
                        <th>نام و نام خانوادگی</th>
                        <th>مهارت‌های تخصصی</th>
                        <th>شیفت پیش‌فرض</th>
                        <th>تماس</th>
                        <th className="text-center">وضعیت</th>
                        <th className="text-center">عملیات و گزارش</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--fiori-border-subtle)] text-[var(--fiori-text-primary)]">
                      {filteredOps.map(op => (
                        <tr key={op.id} className="hover:bg-[var(--fiori-bg-hover)] transition-colors">
                          <td className="fiori-ltr-code font-bold text-[var(--fiori-brand)]">{op.personnelCode}</td>
                          <td className="text-[var(--fiori-text-primary)] font-bold">{op.fullName}</td>
                          <td>
                            <div className="flex flex-wrap gap-1">
                              {op.skillProcessTypes?.map((s, i) => (
                                <FioriObjectStatus key={i} tone="neutral" size="sm" ltrCode label={s} />
                              ))}
                            </div>
                          </td>
                          <td className="text-[var(--fiori-text-primary)]">
                            {op.defaultShift === 'MORNING' ? 'شیفت صبح' : op.defaultShift === 'EVENING' ? 'شیفت عصر' : 'شیفت شب'}
                          </td>
                          <td className="fiori-ltr-code text-[var(--fiori-text-secondary)] text-[11px]">{op.phone || '-'}</td>
                          <td className="text-center">
                            <FioriObjectStatus
                              tone="positive"
                              size="sm"
                              icon={<CheckCircle2 className="w-3 h-3" />}
                              label="شاغل"
                            />
                          </td>
                          <td className="text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleOpenTimesheetReport(op)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-info-bg)] hover:bg-[var(--fiori-bg-selected)] text-[var(--fiori-brand)] border border-[var(--fiori-info-border)] font-semibold text-[11px] transition cursor-pointer"
                                title="مشاهده کارنامه و ساعات کارکرد"
                              >
                                <FileText className="w-3 h-3" />
                                <span>گزارش کارکرد</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleEditOp(op)}
                                className="p-1 rounded-[var(--fiori-radius-sm)] hover:bg-[var(--fiori-info-bg)] text-[var(--fiori-brand)] transition cursor-pointer"
                                title="ویرایش مشخصات اپراتور"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteOp(op)}
                                className="p-1 rounded-[var(--fiori-radius-sm)] hover:bg-[var(--fiori-negative-bg)] text-[var(--fiori-negative)] transition cursor-pointer"
                                title="حذف اپراتور"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* SLIDE-OVER DRAWER: ADD / EDIT MACHINE */}
      {isMachineModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px] flex justify-end"
          onClick={() => setIsMachineModalOpen(false)}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="bg-[var(--fiori-bg-surface)] border-r border-[var(--fiori-border-default)] w-full max-w-lg h-full p-6 shadow-2xl overflow-y-auto"
          >
            <div className="sticky top-0 z-10 bg-[var(--fiori-bg-surface)] flex items-center justify-between pb-3 border-b border-[var(--fiori-border-subtle)]">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-2">
                <Cpu className="w-4 h-4 text-[var(--fiori-brand)]" />
                <span>{editingMachine ? 'کشوی ویرایش مشخصات ماشین / پرس' : 'کشوی ثبت پرس یا دستگاه جدید'}</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsMachineModalOpen(false)}
                className="text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <FioriMessageStrip compact tone="error" className="mt-3">
                {formError}
              </FioriMessageStrip>
            )}

            <form onSubmit={handleMachineSubmit} className="mt-4 space-y-4 text-xs">
              {/* 7 Standardized Factory Production Lines Selector */}
              <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] space-y-2">
                <label className="text-[var(--fiori-text-primary)] font-bold block">
                  خط تولید استاندارد کارخانه (۷ خط اصلی) *
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                  {FACTORY_PRODUCTION_LINES.map(line => {
                    const currentLine = inferFactoryLineFromMachine(machineFormData);
                    const isSelected = currentLine === line.code;
                    return (
                      <button
                        key={line.code}
                        type="button"
                        onClick={() => handleSelectMachineFactoryLine(line.code)}
                        className={`px-2.5 py-2 rounded-[var(--fiori-radius-sm)] border text-right text-[11px] font-semibold transition cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                            : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-hover)]'
                        }`}
                      >
                        {line.shortName}
                      </button>
                    );
                  })}
                </div>
                <p className="text-[10px] text-[var(--fiori-text-secondary)] leading-relaxed">
                  {getFactoryLineStandard(inferFactoryLineFromMachine(machineFormData)).description}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[var(--fiori-text-primary)] font-medium">کد شناسایی دستگاه *</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={machineFormData.code || ''}
                    onChange={e => setMachineFormData({ ...machineFormData, code: e.target.value })}
                    placeholder={
                      inferFactoryLineFromMachine(machineFormData) === 'PRESS'
                        ? 'PRS-160-01'
                        : inferFactoryLineFromMachine(machineFormData) === 'SHEARING'
                        ? 'SHT-COIL-01'
                        : inferFactoryLineFromMachine(machineFormData) === 'PAINT'
                        ? 'PNT-LINE-01'
                        : 'WLD-SPOT-01'
                    }
                    className="fiori-input fiori-ltr-code w-full px-3 py-2"
                    required
                  />
                </div>
                {inferFactoryLineFromMachine(machineFormData) === 'PRESS' ? (
                  <div className="space-y-1">
                    <label className="text-[var(--fiori-text-primary)] font-medium">تناژ اسمی پرس (تن) *</label>
                    <input
                      type="number"
                      min={1}
                      value={machineFormData.tonnage || 0}
                      onChange={e => setMachineFormData({ ...machineFormData, tonnage: parseFloat(e.target.value) || 0 })}
                      placeholder="160"
                      className="fiori-input fiori-ltr-code w-full px-3 py-2 font-bold"
                      required
                    />
                  </div>
                ) : inferFactoryLineFromMachine(machineFormData) === 'PAINT' || inferFactoryLineFromMachine(machineFormData) === 'PACKAGING' ? (
                  <div className="space-y-1">
                    <label className="text-[var(--fiori-text-primary)] font-medium">سقف قطعات هم‌زمان (کانوایر/آویز)</label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={machineFormData.maxConcurrentParts || 10}
                      onChange={e =>
                        setMachineFormData({
                          ...machineFormData,
                          executionMode: 'MULTI_PART_CONCURRENT',
                          maxConcurrentParts: Math.max(1, parseInt(e.target.value, 10) || 1),
                        })
                      }
                      className="fiori-input fiori-ltr-code w-full px-3 py-2 font-bold"
                    />
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label className="text-[var(--fiori-text-primary)] font-medium">ظرفیت / تناژ (اختیاری)</label>
                    <input
                      type="number"
                      min={0}
                      value={machineFormData.tonnage || 0}
                      onChange={e => setMachineFormData({ ...machineFormData, tonnage: parseFloat(e.target.value) || 0 })}
                      placeholder="0"
                      className="fiori-input fiori-ltr-code w-full px-3 py-2"
                    />
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="text-[var(--fiori-text-primary)] font-medium">عنوان کامل دستگاه در کارخانه *</label>
                <input
                  type="text"
                  value={machineFormData.name || ''}
                  onChange={e => setMachineFormData({ ...machineFormData, name: e.target.value })}
                  placeholder="مثال: پرس ضربه‌ای ۱۶۰ تن ردیف ۱ / گیوتین رول‌بازکن / خط رنگ پودری"
                  className="fiori-input w-full px-3 py-2"
                  required
                />
              </div>

              {/* Line-Specific Engineering Rules Panel */}
              {inferFactoryLineFromMachine(machineFormData) === 'SHEARING' && (
                <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-info-bg)] border border-[var(--fiori-info-border)] space-y-2">
                  <label className="text-[var(--fiori-text-primary)] font-bold block">
                    نوع کاربری گیوتین برشکاری:
                  </label>
                  <select
                    value={machineFormData.shearingMode || 'BOTH'}
                    onChange={e => setMachineFormData({ ...machineFormData, shearingMode: e.target.value as any })}
                    className="fiori-input w-full px-3 py-2 font-medium"
                  >
                    <option value="COIL_TO_BAND">گیوتین رول‌بازکن و برش مستقیم باند (Coil → Band)</option>
                    <option value="SHEET_TO_BLANK">گیوتین برش سایز کوچک مطابق قالب پرس (Sheet → Blank)</option>
                    <option value="BOTH">دوکاره (هم رول‌بازکن باند و هم برش سایز قالب)</option>
                  </select>
                </div>
              )}

              {inferFactoryLineFromMachine(machineFormData) === 'PRESS' && (
                <FioriMessageStrip compact tone="success" title="قانون خودکار پرسکاری و ماشین جایگزین:">
                  تمامی فرآیندهای پرسکاری (بلنک، کشش، فرم، پانچ، خم و دوربری) برای این پرس خودکار فعال است. این پرس برای هر قالبی با تناژ مساوی یا کمتر به‌طور خودکار مجاز و جایگزین خواهد بود (مگر اینکه کارشناس در شناسنامه قالب آن را مستثنی کند).
                </FioriMessageStrip>
              )}

              {inferFactoryLineFromMachine(machineFormData) === 'SPOT_WELD' && (
                <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] space-y-2">
                  <label className="text-[var(--fiori-text-primary)] font-bold block">
                    سری‌های قابل تعویض روی پرس جوش (بدون نیاز به قالب پرس):
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {SPOT_WELD_DEFAULT_HEADS.map(head => {
                      const currentHeads = machineFormData.toolingHeads || [];
                      const checked = currentHeads.includes(head);
                      return (
                        <label key={head} className="flex items-center gap-2 text-[11px] bg-[var(--fiori-bg-surface)] px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              const next = checked
                                ? currentHeads.filter(h => h !== head)
                                : [...currentHeads, head];
                              setMachineFormData({ ...machineFormData, toolingHeads: next });
                            }}
                            className="rounded accent-[var(--fiori-brand)]"
                          />
                          <span>{head}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {inferFactoryLineFromMachine(machineFormData) === 'PAINT' && (
                <FioriMessageStrip compact tone="success" title="خط رنگ پودری — اجرای هم‌زمان چند قطعه:">
                  برخلاف پرس‌ها که در هر لحظه یک قطعه اجرا می‌کنند، خط رنگ پودری می‌تواند تا {toPersianDigits(machineFormData.maxConcurrentParts || 10)} قطعه مختلف را هم‌زمان روی کانوایر/آویز رنگ‌آمیزی کند بدون آنکه خطای تداخل شیفتی ایجاد شود.
                </FioriMessageStrip>
              )}

              {/* Multi-Capability Checkboxes */}
              <div className="space-y-1.5 p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)]">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-[var(--fiori-text-primary)] font-bold">
                    قابلیت‌های فرآیندی (یکپارچه با عملیات استاندارد و مسیر تولید):
                  </label>
                  <button
                    type="button"
                    onClick={() => (onManageProcessCategories ? onManageProcessCategories() : setIsNewProcessModalOpen(true))}
                    className="text-[11px] font-bold text-[var(--fiori-brand)] hover:text-[var(--fiori-brand-hover)] flex items-center gap-1 cursor-pointer bg-[var(--fiori-info-bg)] px-2 py-0.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-info-border)]"
                  >
                    <Plus className="w-3 h-3" />
                    <span>+ مدیریت دسته‌های فرآیندی</span>
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 bg-[var(--fiori-bg-surface)] p-2.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)]">
                  {availableProcesses.map(p => {
                    const codeUpper = String(p.code).toUpperCase();
                    const isChecked = (machineFormData.capabilities || [])
                      .map(c => String(c || '').toUpperCase())
                      .includes(codeUpper);
                    return (
                      <label key={codeUpper} className="flex items-center justify-between gap-1 cursor-pointer text-[11px] text-[var(--fiori-text-primary)] hover:text-[var(--fiori-brand)] bg-[var(--fiori-bg-subtle)] px-2 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)]">
                        <div className="flex items-center gap-1.5 truncate">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => toggleCapability(codeUpper)}
                            className="rounded accent-[var(--fiori-brand)] cursor-pointer"
                          />
                          <span className="truncate">{p.name}</span>
                        </div>
                        <span className="fiori-ltr-code text-[9px] text-[var(--fiori-text-muted)]">{codeUpper}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[var(--fiori-text-primary)] font-medium">ابعاد میز / مشخصه فنی</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={machineFormData.bolsterSize || ''}
                    onChange={e => setMachineFormData({ ...machineFormData, bolsterSize: e.target.value })}
                    placeholder="2200x1400 mm"
                    className="fiori-input fiori-ltr-code w-full px-3 py-2"
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="text-[var(--fiori-text-primary)] font-medium">سالن استقرار</label>
                    <button
                      type="button"
                      onClick={handleOpenCreateHall}
                      className="text-[11px] text-[var(--fiori-brand)] hover:text-[var(--fiori-brand-hover)] font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>+ سالن جدید</span>
                    </button>
                  </div>
                  <select
                    value={machineFormData.hallId || ''}
                    onChange={e => {
                      const selectedH = hallsList.find(h => h.id === e.target.value);
                      setMachineFormData({
                        ...machineFormData,
                        hallId: e.target.value,
                        location: selectedH ? selectedH.name : machineFormData.location,
                      });
                    }}
                    className="fiori-input w-full px-3 py-2 font-medium"
                  >
                    {hallsList.map(h => (
                      <option key={h.id} value={h.id}>
                        {h.name} ({h.code})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-4 border-t border-[var(--fiori-border-subtle)]">
                <button
                  type="button"
                  onClick={() => setIsMachineModalOpen(false)}
                  className="sap-btn-standard text-xs"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="sap-btn-emphasized text-xs"
                >
                  {loading ? 'در حال ثبت...' : 'ذخیره مشخصات دستگاه'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER DRAWER: ADD / EDIT DIE / MOLD */}
      {isDieModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px] flex justify-end"
          onClick={() => setIsDieModalOpen(false)}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="bg-[var(--fiori-bg-surface)] border-r border-[var(--fiori-border-default)] w-full max-w-lg h-full p-6 shadow-2xl overflow-y-auto"
          >
            <div className="sticky top-0 z-10 bg-[var(--fiori-bg-surface)] flex items-center justify-between pb-3 border-b border-[var(--fiori-border-subtle)]">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-2">
                <Wrench className="w-4 h-4 text-[var(--fiori-brand)]" />
                <span>{editingDie ? 'کشوی ویرایش شناسنامه فنی قالب' : 'کشوی ثبت و تعریف قالب جدید تولیدی'}</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsDieModalOpen(false)}
                className="text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <FioriMessageStrip compact tone="error" className="mt-3">
                {formError}
              </FioriMessageStrip>
            )}

            <form onSubmit={handleDieSubmit} className="mt-4 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[var(--fiori-text-primary)] font-medium">کد فنی قالب *</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={dieFormData.code || ''}
                    onChange={e => setDieFormData({ ...dieFormData, code: e.target.value })}
                    placeholder="DIE-206-BRK05"
                    className="fiori-input fiori-ltr-code w-full px-3 py-2 font-bold"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="text-[var(--fiori-text-primary)] font-medium">عملیات فرآیندی *</label>
                    <button
                      type="button"
                      onClick={() => setIsNewProcessModalOpen(true)}
                      className="text-[10px] text-[var(--fiori-brand)] hover:text-[var(--fiori-brand-hover)] font-bold cursor-pointer"
                    >
                      + فرآیند جدید
                    </button>
                  </div>
                  <select
                    value={dieFormData.processType}
                    onChange={e => setDieFormData({ ...dieFormData, processType: e.target.value as ProcessType })}
                    className="fiori-input w-full px-3 py-2 font-medium"
                  >
                    {availableProcesses.map(p => (
                      <option key={p.code} value={p.code}>
                        {p.name} ({p.code})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[var(--fiori-text-primary)] font-medium">عنوان شناسنامه فنی قالب *</label>
                <input
                  type="text"
                  value={dieFormData.name || ''}
                  onChange={e => setDieFormData({ ...dieFormData, name: e.target.value })}
                  placeholder="مثال: قالب کشش عمیق و برش پیرسینگ دیاق سپر جلو"
                  className="fiori-input w-full px-3 py-2 font-medium"
                  required
                />
              </div>

              {/* SEARCHABLE SELECT FOR PART */}
              <div className="space-y-1">
                <label className="text-[var(--fiori-text-primary)] font-medium">قطعه تولیدی مرتبط *</label>
                <SearchableSelect
                  options={parts.map(p => ({
                    value: p.id,
                    label: p.name,
                    sublabel: `کد فنی: ${p.code} | رده خودرو: ${p.carModel || 'مشترک'}`,
                    badge: p.materialGrade || p.unit || 'قطعه',
                  }))}
                  value={dieFormData.partId || ''}
                  onChange={val => setDieFormData({ ...dieFormData, partId: val })}
                  placeholder="جستجو و انتخاب قطعه از کاتالوگ..."
                  searchPlaceholder="جستجوی کد فنی، نام یا رده خودرو..."
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[var(--fiori-text-primary)] font-bold">تناژ پرس مورد نیاز قالب (تن) *</label>
                  <input
                    type="number"
                    min={1}
                    value={dieFormData.requiredTonnage || 0}
                    onChange={e => setDieFormData({ ...dieFormData, requiredTonnage: parseFloat(e.target.value) || 0 })}
                    placeholder="80"
                    className="fiori-input fiori-ltr-code w-full px-3 py-2 font-bold"
                    required
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--fiori-text-primary)] font-medium">طول عمر اسمی قالب (تعداد ضرب)</label>
                  <input
                    type="number"
                    value={dieFormData.strokeLifeTarget || 250000}
                    onChange={e => setDieFormData({ ...dieFormData, strokeLifeTarget: parseInt(e.target.value, 10) || 250000 })}
                    placeholder="250000"
                    className="fiori-input fiori-ltr-code w-full px-3 py-2"
                  />
                </div>
              </div>

              {/* FACTORY TONNAGE RULE + EXPERT EXCLUSION MATRIX */}
              {(() => {
                const pressMachines = machines
                  .filter(m => isPressMachineLike(m))
                  .sort((a, b) => Number(a.tonnage || 0) - Number(b.tonnage || 0));
                const reqTon = Number(dieFormData.requiredTonnage || 0);
                const excludedCodes = dieFormData.excludedMachineCodes || [];
                const excludedIds = dieFormData.excludedMachineIds || [];

                const evaluatedPresses = pressMachines.map(m => ({
                  machine: m,
                  evalRes: evaluateDiePressEligibility(m, {
                    requiredTonnage: reqTon,
                    excludedMachineCodes: excludedCodes,
                    excludedMachineIds: excludedIds,
                  }),
                }));

                const eligibleCount = evaluatedPresses.filter(x => x.evalRes.eligible).length;
                const excludedCount = evaluatedPresses.filter(x => x.evalRes.excludedByExpert).length;
                const insufficientCount = evaluatedPresses.filter(x => x.evalRes.insufficientTonnage).length;

                const normalizeText = (s: string) =>
                  String(s || '')
                    .replace(/[۰-۹]/g, ch => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(ch)))
                    .replace(/[٠-٩]/g, ch => String('٠١٢٣٤٥٦٧٨٩'.indexOf(ch)))
                    .replace(/ي/g, 'ی')
                    .replace(/ك/g, 'ک')
                    .toLowerCase()
                    .trim();

                const searchQ = normalizeText(diePressSearch);
                const visiblePresses = evaluatedPresses.filter(({ machine: m, evalRes }) => {
                  if (diePressFilter === 'ELIGIBLE_ONLY' && !evalRes.eligible) return false;
                  if (diePressFilter === 'EXCLUDED_ONLY' && !evalRes.excludedByExpert) return false;
                  if (diePressFilter === 'INSUFFICIENT_ONLY' && !evalRes.insufficientTonnage) return false;
                  if (!searchQ) return true;
                  const hay = normalizeText(
                    `${m.code || ''} ${m.name || ''} ${m.tonnage || 0} ${m.location || ''}`
                  );
                  return hay.includes(searchQ);
                });

                const toggleExpertExclusion = (m: Machine) => {
                  const isExcluded = excludedCodes.includes(m.code) || excludedIds.includes(m.id);
                  const nextCodes = isExcluded
                    ? excludedCodes.filter(c => c !== m.code)
                    : Array.from(new Set([...excludedCodes, m.code]));
                  const nextIds = isExcluded
                    ? excludedIds.filter(id => id !== m.id)
                    : Array.from(new Set([...excludedIds, m.id]));
                  setDieFormData({
                    ...dieFormData,
                    excludedMachineCodes: nextCodes,
                    excludedMachineIds: nextIds,
                  });
                };

                const excludeAllVisibleEligible = () => {
                  const toExclude = visiblePresses
                    .filter(x => !x.evalRes.insufficientTonnage && !x.evalRes.excludedByExpert)
                    .map(x => x.machine);
                  if (toExclude.length === 0) return;
                  setDieFormData({
                    ...dieFormData,
                    excludedMachineCodes: Array.from(new Set([...excludedCodes, ...toExclude.map(m => m.code)])),
                    excludedMachineIds: Array.from(new Set([...excludedIds, ...toExclude.map(m => m.id)])),
                  });
                };

                return (
                  <div className="p-3 bg-[var(--fiori-bg-subtle)] rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)] space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <label className="text-[var(--fiori-text-primary)] font-bold block">
                          قانون خودکار تناژ پرس و استثنای کارشناس (Press Tonnage & Expert Exclusions)
                        </label>
                        <span className="text-[10px] text-[var(--fiori-text-secondary)] block mt-0.5 leading-relaxed">
                          فقط دستگاه‌های خط پرسکاری ({toPersianDigits(pressMachines.length)} پرس) در این فهرست نمایش داده می‌شوند. تمام پرس‌های با تناژ ≥ {toPersianDigits(reqTon)} تن به‌صورت خودکار مجاز هستند؛ با جستجو و فیلتر زیر می‌توانید پرس‌های مورد نظر را سریع مستثنی کنید.
                        </span>
                      </div>
                      {excludedCodes.length > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setDieFormData({
                              ...dieFormData,
                              excludedMachineCodes: [],
                              excludedMachineIds: [],
                            })
                          }
                          className="text-[10px] text-[var(--fiori-brand)] hover:underline font-bold shrink-0 cursor-pointer"
                        >
                          حذف همه استثناها
                        </button>
                      )}
                    </div>

                    {/* Search & Status Filter Toolbar */}
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2 pt-1">
                      <div className="relative flex-1">
                        <Search className="w-3.5 h-3.5 text-[var(--fiori-text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={diePressSearch}
                          onChange={e => setDiePressSearch(e.target.value)}
                          placeholder="جستجوی کد پرس، نام، تناژ (مثلاً 80 یا 160 یا PR-IM)..."
                          className="fiori-input w-full pr-8 pl-7 py-1.5 text-[11px]"
                        />
                        {diePressSearch && (
                          <button
                            type="button"
                            onClick={() => setDiePressSearch('')}
                            className="absolute left-2 top-1/2 -translate-y-1/2 text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
                            title="پاک کردن جستجو"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        {[
                          { id: 'ALL_PRESSES', label: `همه پرس‌ها (${toPersianDigits(pressMachines.length)})` },
                          { id: 'ELIGIBLE_ONLY', label: `مجازها (${toPersianDigits(eligibleCount)})` },
                          { id: 'EXCLUDED_ONLY', label: `مستثنی‌ها (${toPersianDigits(excludedCount)})` },
                          { id: 'INSUFFICIENT_ONLY', label: `تناژ ناکافی (${toPersianDigits(insufficientCount)})` },
                        ].map(tab => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setDiePressFilter(tab.id as any)}
                            className={`px-2 py-1 rounded-[var(--fiori-radius-sm)] text-[10px] font-semibold border transition cursor-pointer ${
                              diePressFilter === tab.id
                                ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)]'
                                : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-secondary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-bg-subtle)]'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {diePressSearch.trim() !== '' &&
                      visiblePresses.some(x => !x.evalRes.insufficientTonnage && !x.evalRes.excludedByExpert) && (
                        <div className="flex items-center justify-between bg-[var(--fiori-bg-surface)] px-2.5 py-1.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-subtle)] text-[10px]">
                          <span className="text-[var(--fiori-text-secondary)]">
                            {toPersianDigits(visiblePresses.length)} پرس منطبق با جستجوی «{diePressSearch}»
                          </span>
                          <button
                            type="button"
                            onClick={excludeAllVisibleEligible}
                            className="text-[var(--fiori-negative)] hover:underline font-bold cursor-pointer"
                          >
                            مستثنی کردن همه نتایج مجاز این جستجو
                          </button>
                        </div>
                      )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto pt-1">
                      {visiblePresses.length === 0 ? (
                        <div className="col-span-2 py-6 text-center text-[11px] text-[var(--fiori-text-secondary)] bg-[var(--fiori-bg-surface)] rounded-[var(--fiori-radius-sm)] border border-dashed border-[var(--fiori-border-default)]">
                          پرسی با فیلتر یا عبارت جستجوی فعلی یافت نشد.
                        </div>
                      ) : (
                        visiblePresses.map(({ machine: m, evalRes }) => {
                          return (
                            <div
                              key={m.id}
                              className={`flex flex-col justify-between gap-1.5 p-2.5 rounded-[var(--fiori-radius-sm)] border transition-colors ${
                                evalRes.excludedByExpert
                                  ? 'bg-[var(--fiori-negative-bg)] border-[var(--fiori-negative-border)]'
                                  : evalRes.insufficientTonnage
                                  ? 'bg-[var(--fiori-bg-subtle)] border-[var(--fiori-border-subtle)] opacity-65'
                                  : 'bg-[var(--fiori-positive-bg)] border-[var(--fiori-positive-border)]'
                              }`}
                            >
                              <div>
                                <div className="flex items-center justify-between gap-1">
                                  <span className="fiori-ltr-code text-[11px] font-bold text-[var(--fiori-text-primary)]">{m.code}</span>
                                  <span className="text-[10px] px-1.5 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] font-bold tabular-nums border border-[var(--fiori-border-subtle)]">
                                    {toPersianDigits(m.tonnage || 0)} تن
                                  </span>
                                </div>
                                <p className="text-[10px] text-[var(--fiori-text-secondary)] truncate mt-0.5">{m.name}</p>
                              </div>

                              <div className="flex items-center justify-between gap-1 pt-1 border-t border-[var(--fiori-border-subtle)]">
                                <span
                                  className={`text-[10px] font-bold ${
                                    evalRes.excludedByExpert
                                      ? 'text-[var(--fiori-negative)]'
                                      : evalRes.insufficientTonnage
                                      ? 'text-[var(--fiori-text-muted)]'
                                      : 'text-[var(--fiori-positive)]'
                                  }`}
                                >
                                  {evalRes.excludedByExpert
                                    ? 'مستثنی (غیرمجاز)'
                                    : evalRes.insufficientTonnage
                                    ? 'تناژ ناکافی'
                                    : evalRes.isExactTonnageMatch
                                    ? 'مجاز (تطابق دقیق)'
                                    : 'مجاز خودکار (جایگزین)'}
                                </span>
                                {!evalRes.insufficientTonnage && (
                                  <button
                                    type="button"
                                    onClick={() => toggleExpertExclusion(m)}
                                    className={`px-2 py-0.5 rounded-[var(--fiori-radius-sm)] text-[10px] font-bold border transition cursor-pointer ${
                                      evalRes.excludedByExpert
                                        ? 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-positive)] border-[var(--fiori-positive-border)] hover:bg-[var(--fiori-positive-bg)]'
                                        : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-negative)] border-[var(--fiori-negative-border)] hover:bg-[var(--fiori-negative-bg)]'
                                    }`}
                                  >
                                    {evalRes.excludedByExpert ? 'بازگردانی به مجاز' : 'مستثنی کردن'}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>

                    <div className="text-[10px] text-[var(--fiori-text-primary)] font-medium flex items-center justify-between gap-2 pt-1.5 border-t border-[var(--fiori-border-subtle)] tabular-nums">
                      <span className="flex items-center gap-1 text-[var(--fiori-positive)] font-bold">
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {toPersianDigits(eligibleCount)} از {toPersianDigits(pressMachines.length)} پرس به‌صورت خودکار مجاز هستند
                        </span>
                      </span>
                      {excludedCodes.length > 0 && (
                        <span className="text-[var(--fiori-negative)] font-bold">
                          {toPersianDigits(excludedCodes.length)} استثنای کارشناس
                        </span>
                      )}
                    </div>
                  </div>
                );
              })()}

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[var(--fiori-text-primary)] font-medium">محل در انبار قالب‌ها</label>
                  <input
                    type="text"
                    value={dieFormData.location || ''}
                    onChange={e => setDieFormData({ ...dieFormData, location: e.target.value })}
                    placeholder="قفسه A-04"
                    className="fiori-input w-full px-3 py-2"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[var(--fiori-text-primary)] font-medium">وضعیت فعلی</label>
                  <select
                    value={dieFormData.status}
                    onChange={e => setDieFormData({ ...dieFormData, status: e.target.value as any })}
                    className="fiori-input w-full px-3 py-2"
                  >
                    <option value="READY">آماده به کار در خط تولید</option>
                    <option value="UNDER_MAINTENANCE">در حال تعمیرات و تیزکاری سنبه ماتریس</option>
                    <option value="CALIBRATION">کالیبراسیون و انطباق ابعادی CMM</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-4 border-t border-[var(--fiori-border-subtle)]">
                <button
                  type="button"
                  onClick={() => setIsDieModalOpen(false)}
                  className="sap-btn-standard text-xs"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="sap-btn-emphasized text-xs"
                >
                  {loading ? 'در حال ثبت...' : 'ذخیره مشخصات قالب'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER DRAWER: ADD / EDIT OPERATOR */}
      {isOpModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[1px] flex justify-end"
          onClick={() => setIsOpModalOpen(false)}
        >
          <div
            onClick={e => e.stopPropagation()}
            className="bg-[var(--fiori-bg-surface)] border-r border-[var(--fiori-border-default)] w-full max-w-md h-full p-6 shadow-2xl overflow-y-auto"
          >
            <div className="sticky top-0 z-10 bg-[var(--fiori-bg-surface)] flex items-center justify-between pb-3 border-b border-[var(--fiori-border-subtle)]">
              <h3 className="text-sm font-bold text-[var(--fiori-text-primary)] flex items-center gap-2">
                <Users className="w-4 h-4 text-[var(--fiori-positive)]" />
                <span>کشوی ثبت و ویرایش اپراتور خط تولید</span>
              </h3>
              <button
                type="button"
                onClick={() => setIsOpModalOpen(false)}
                className="text-[var(--fiori-text-muted)] hover:text-[var(--fiori-text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <FioriMessageStrip compact tone="error" className="mt-3">
                {formError}
              </FioriMessageStrip>
            )}

            <form onSubmit={handleOpSubmit} className="mt-4 space-y-4 text-xs">
              <div className="space-y-1">
                <label className="text-[var(--fiori-text-primary)] font-medium">کد پرسنلی *</label>
                <input
                  type="text"
                  dir="ltr"
                  value={opFormData.personnelCode || ''}
                  onChange={e => setOpFormData({ ...opFormData, personnelCode: e.target.value })}
                  placeholder="EMP-115"
                  className="fiori-input fiori-ltr-code w-full px-3 py-2"
                  required
                />
              </div>

              <div className="space-y-1">
                <label className="text-[var(--fiori-text-primary)] font-medium">نام و نام خانوادگی *</label>
                <input
                  type="text"
                  value={opFormData.fullName || ''}
                  onChange={e => setOpFormData({ ...opFormData, fullName: e.target.value })}
                  placeholder="محمد حسینی"
                  className="fiori-input w-full px-3 py-2"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1">
                  <label className="text-[var(--fiori-text-primary)] font-medium">شیفت کاری</label>
                  <select
                    value={opFormData.defaultShift}
                    onChange={e => setOpFormData({ ...opFormData, defaultShift: e.target.value as any })}
                    className="fiori-input w-full px-3 py-2"
                  >
                    <option value="MORNING">شیفت صبح</option>
                    <option value="EVENING">شیفت عصر</option>
                    <option value="NIGHT">شیفت شب</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[var(--fiori-text-primary)] font-medium">تلفن تماس</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={opFormData.phone || ''}
                    onChange={e => setOpFormData({ ...opFormData, phone: e.target.value })}
                    placeholder="0912..."
                    className="fiori-input fiori-ltr-code w-full px-3 py-2"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-4 border-t border-[var(--fiori-border-subtle)]">
                <button
                  type="button"
                  onClick={() => {
                    setIsOpModalOpen(false);
                    setEditingOperator(null);
                  }}
                  className="sap-btn-standard px-4 py-1.5 cursor-pointer"
                >
                  انصراف
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="sap-btn-emphasized px-5 py-1.5 cursor-pointer"
                >
                  {loading ? 'در حال ثبت...' : editingOperator ? 'ذخیره تغییرات اپراتور' : 'ثبت اپراتور جدید'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: OPERATOR TIMESHEET & PERFORMANCE REPORT (گزارش کارکرد هر نفر) */}
      <FioriDialog
        isOpen={Boolean(selectedOpForReport)}
        onClose={() => setSelectedOpForReport(null)}
        title={selectedOpForReport ? `گزارش کارکرد و بازدهی: ${selectedOpForReport.fullName}` : ''}
        subtitle={
          selectedOpForReport
            ? `کد پرسنلی: ${selectedOpForReport.personnelCode} • شیفت: ${selectedOpForReport.defaultShift === 'MORNING' ? 'صبح' : 'عصر'}`
            : undefined
        }
        icon={<FileText className="w-4 h-4" />}
        size="lg"
        footer={
          <>
            <button
              type="button"
              onClick={() => window.print()}
              className="sap-btn-standard flex items-center gap-1.5 px-3.5 py-1.5 text-xs cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>چاپ کارنامه</span>
            </button>
            <button
              type="button"
              onClick={() => setSelectedOpForReport(null)}
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer"
            >
              بستن
            </button>
          </>
        }
      >
        {loadingTimesheet ? (
          <div className="py-12 text-center text-xs text-[var(--fiori-text-secondary)]">
            در حال فراخوانی آمار و کارکرد شیفت‌ها...
          </div>
        ) : opTimesheetData ? (
          <div className="space-y-4 text-xs">
            {/* KPI Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] text-right">
                <span className="text-[10px] text-[var(--fiori-text-secondary)] block">ساعات کارکرد کل:</span>
                <span className="text-base font-extrabold text-[var(--fiori-text-primary)] font-mono tabular-nums">
                  {toPersianDigits(opTimesheetData.summary.totalHoursWorked)} ساعت
                </span>
              </div>
              <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-positive-bg)] border border-[var(--fiori-positive-border)] text-right">
                <span className="text-[10px] text-[var(--fiori-positive)] block">تولید سالم کل:</span>
                <span className="text-base font-extrabold text-[var(--fiori-positive)] font-mono tabular-nums">
                  {formatNumber(opTimesheetData.summary.totalPiecesProduced)} عدد
                </span>
              </div>
              <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-critical-bg)] border border-[var(--fiori-critical-border)] text-right">
                <span className="text-[10px] text-[var(--fiori-critical)] block">توقفات ثبت‌شده:</span>
                <span className="text-base font-extrabold text-[var(--fiori-critical)] font-mono tabular-nums">
                  {toPersianDigits(opTimesheetData.summary.downtimeReportedHours)} ساعت
                </span>
              </div>
              <div className="p-3 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-info-bg)] border border-[var(--fiori-info-border)] text-right">
                <span className="text-[10px] text-[var(--fiori-brand)] block">راندمان عملکرد:</span>
                <span className="text-base font-extrabold text-[var(--fiori-brand)] font-mono tabular-nums">
                  {toPersianDigits(opTimesheetData.summary.overallEfficiencyPercent)}%
                </span>
              </div>
            </div>

            {/* Shift Log Table */}
            <div className="sap-card overflow-hidden">
              <FioriToolbar
                variant="table"
                title="ریز عملکرد روزانه و شیفت‌های اخیر"
                count={opTimesheetData.shiftRecords.length}
                countLabel="شیفت"
              />
              <div className="overflow-x-auto">
                <table className="sap-table-compact w-full text-right text-xs">
                  <thead className="bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-default)] text-[var(--fiori-text-primary)] font-semibold">
                    <tr>
                      <th>تاریخ و شیفت</th>
                      <th>دستگاه</th>
                      <th>قطعه تولیدی</th>
                      <th className="text-center">تولید سالم</th>
                      <th className="text-center">ضایعات</th>
                      <th className="text-center">توقف (دقیقه)</th>
                      <th>علت توقف</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fiori-border-subtle)] text-[var(--fiori-text-primary)] font-mono tabular-nums">
                    {opTimesheetData.shiftRecords.map((r: any, idx: number) => (
                      <tr key={idx} className="hover:bg-[var(--fiori-bg-hover)]">
                        <td className="font-sans font-medium text-[var(--fiori-text-primary)]">
                          {r.date} <span className="text-[10px] text-[var(--fiori-text-muted)] block">{r.shift}</span>
                        </td>
                        <td className="fiori-ltr-code font-bold text-[var(--fiori-text-primary)]">{r.machineCode}</td>
                        <td className="font-sans">
                          <span className="font-semibold text-[var(--fiori-text-primary)]">{r.partName}</span>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedOpForReport(null);
                              traceDocument(r.partCode, 'INVENTORY_LEDGER');
                            }}
                            className="sap-doc-link text-[10px] block fiori-ltr-code"
                          >
                            {r.partCode}
                          </button>
                        </td>
                        <td className="text-center font-bold text-[var(--fiori-positive)]">
                          {formatNumber(r.actualProduced)}
                        </td>
                        <td className="text-center text-[var(--fiori-negative)] font-semibold">
                          {toPersianDigits(r.scrapCount)}
                        </td>
                        <td className="text-center text-[var(--fiori-critical)]">
                          {toPersianDigits(r.downtimeMin)}
                        </td>
                        <td className="font-sans text-[var(--fiori-text-secondary)] text-[11px] max-w-xs truncate">
                          {r.downtimeReason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : null}
      </FioriDialog>

      {/* MODAL: DYNAMIC PROCESS CAPABILITIES MANAGEMENT (مدیریت قابلیت‌های فرآیندی پرس) */}
      <FioriDialog
        isOpen={isNewProcessModalOpen}
        onClose={() => setIsNewProcessModalOpen(false)}
        title="مدیریت قابلیت‌های فرآیندی پرس‌ها"
        icon={<Settings className="w-4 h-4" />}
        size="md"
        footer={
          <>
            <button
              type="button"
              onClick={() => setIsNewProcessModalOpen(false)}
              className="sap-btn-standard text-xs"
            >
              بستن
            </button>
            <button
              type="submit"
              form="mch-new-proc-form"
              className="sap-btn-emphasized text-xs"
            >
              + افزودن قابلیت
            </button>
          </>
        }
      >
        <div className="space-y-4 text-xs">
          {/* Existing Processes List */}
          <div className="space-y-1 max-h-48 overflow-y-auto divide-y divide-[var(--fiori-border-subtle)]">
            <span className="text-[11px] font-bold text-[var(--fiori-text-secondary)] block mb-1">قابلیت‌های ثبت‌شده در سیستم:</span>
            {availableProcesses.map(p => (
              <div key={p.code} className="flex items-center justify-between py-1.5 px-1">
                <div>
                  <span className="fiori-ltr-code font-bold text-[var(--fiori-text-primary)]">{p.code}</span>
                  <span className="text-[var(--fiori-text-secondary)] mr-2 text-[11px]">{p.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleDeleteProcess(p.code)}
                  className="text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] p-1 rounded-[var(--fiori-radius-sm)] cursor-pointer"
                  title="حذف قابلیت"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>

          {/* Form to add a new process */}
          <form id="mch-new-proc-form" onSubmit={handleCreateProcess} className="pt-3 border-t border-[var(--fiori-border-subtle)] space-y-2.5">
            <span className="text-[11px] font-bold text-[var(--fiori-text-primary)] block">افزودن قابلیت فرآیندی جدید:</span>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-[var(--fiori-text-secondary)] block mb-0.5">شناسه انگلیسی (Code) *</label>
                <input
                  type="text"
                  dir="ltr"
                  required
                  placeholder="مثال: COINING یا FLANGING"
                  value={newProcCode}
                  onChange={e => setNewProcCode(e.target.value)}
                  className="fiori-input fiori-ltr-code w-full px-2.5 py-1.5 text-xs uppercase"
                />
              </div>
              <div>
                <label className="text-[10px] text-[var(--fiori-text-secondary)] block mb-0.5">عنوان فارسی فرایند *</label>
                <input
                  type="text"
                  required
                  placeholder="مثال: سکه‌زنی یا فلنج‌کاری"
                  value={newProcName}
                  onChange={e => setNewProcName(e.target.value)}
                  className="fiori-input w-full px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
          </form>
        </div>
      </FioriDialog>

      {/* MODAL: ADD / EDIT FACTORY HALL (تعریف و تغییر نام سالن تولید) */}
      <FioriDialog
        isOpen={isQuickHallModalOpen}
        onClose={() => {
          setIsQuickHallModalOpen(false);
          setEditingHallId(null);
        }}
        title={editingHallId ? 'ویرایش و تغییر نام سالن تولید' : 'ثبت و تعریف سالن تولید جدید'}
        icon={<Building className="w-4 h-4" />}
        size="md"
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                setIsQuickHallModalOpen(false);
                setEditingHallId(null);
              }}
              className="sap-btn-standard text-xs"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="mch-quick-hall-form"
              disabled={savingQuickHall}
              className="sap-btn-emphasized text-xs disabled:opacity-50"
            >
              {savingQuickHall ? 'در حال ثبت...' : editingHallId ? 'ذخیره تغییرات سالن' : 'ثبت و انتخاب سالن'}
            </button>
          </>
        }
      >
        <form id="mch-quick-hall-form" onSubmit={handleCreateQuickHall} className="space-y-3 text-xs">
          <div>
            <label className="text-[11px] font-bold text-[var(--fiori-text-primary)] block mb-1">کد سالن *</label>
            <input
              type="text"
              dir="ltr"
              required
              placeholder="HALL-PRESS-02"
              value={quickHallCode}
              onChange={e => setQuickHallCode(e.target.value)}
              className="fiori-input fiori-ltr-code w-full px-3 py-2 uppercase font-bold"
            />
          </div>

          <div>
            <label className="text-[11px] font-bold text-[var(--fiori-text-primary)] block mb-1">نام سالن تولید *</label>
            <input
              type="text"
              required
              placeholder="مثال: سالن پرس ۱، سالن برشکاری، خط رنگ..."
              value={quickHallName}
              onChange={e => setQuickHallName(e.target.value)}
              className="fiori-input w-full px-3 py-2 font-medium"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[11px] font-bold text-[var(--fiori-text-primary)] block mb-1">نوع سالن / خط *</label>
              <select
                value={quickHallType}
                onChange={e => setQuickHallType(e.target.value as any)}
                className="fiori-input w-full px-3 py-2"
              >
                <option value="STAMPING">پرسکاری / برشکاری</option>
                <option value="WELDING">پرس‌جوش و جوشکاری CO2</option>
                <option value="PAINT">خط رنگ و پوشش‌دهی</option>
                <option value="ASSEMBLY">مونتاژ و بسته‌بندی</option>
                <option value="WAREHOUSE">انبار و لجستیک داخلی</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] font-bold text-[var(--fiori-text-primary)] block mb-1">سرپرست سالن</label>
              <input
                type="text"
                placeholder="نام سرپرست (اختیاری)"
                value={quickHallSupervisor}
                onChange={e => setQuickHallSupervisor(e.target.value)}
                className="fiori-input w-full px-3 py-2"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] font-bold text-[var(--fiori-text-primary)] block mb-1">توضیحات ظرفیت و استقرار (اختیاری)</label>
            <textarea
              rows={2}
              placeholder="شرح ماشین‌آلات، ظرفیت یا توضیحات سالن..."
              value={quickHallCapacityDesc}
              onChange={e => setQuickHallCapacityDesc(e.target.value)}
              className="fiori-input w-full px-3 py-2"
            />
          </div>
        </form>
      </FioriDialog>
    </div>
  );
};
