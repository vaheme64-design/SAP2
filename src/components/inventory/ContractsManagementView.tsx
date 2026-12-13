import React, { useState, useMemo, useEffect } from 'react';
import {
  FileSignature,
  Search,
  Filter,
  Plus,
  RefreshCw,
  Building2,
  Calendar,
  Scale,
  Layers,
  Package,
  PackageCheck,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ArrowUpRight,
  Download,
  Link as LinkIcon,
  ChevronDown,
  ChevronUp,
  Edit3,
  History,
  X,
  Save,
  PauseCircle,
  Ban,
  Trash2,
  Lock,
  Unlink,
  ShieldAlert,
} from 'lucide-react';
import {
  SapcoContract,
  Part,
  PhysicalCoil,
  ContractCommercialLine,
  ContractRevisionEntry,
  ContractDependencyReport,
} from '../../types/inventory';
import {
  formatNumber,
  formatWeightKg,
  toPersianDigits,
  formatDate,
  exportToCsv,
} from '../../utils/formatters';
import { ContractCreateModal } from './ContractCreateModal';
import { useEnterpriseUx } from '../../context/EnterpriseUxContext';
import { useErpRouter } from '../../context/RouterContext';
import { FormulaTooltip } from '../common/FormulaTooltip';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { SearchableSelect } from '../common/SearchableSelect';
import {
  FioriDynamicPage,
  FioriKpiStrip,
  FioriKpiItem,
  FioriObjectStatus,
  FioriIconTabBar,
  FioriDialog,
  FioriMessageStrip,
  FioriStatusTone,
} from '../fiori/ui';

interface ContractsManagementViewProps {
  contracts: SapcoContract[];
  parts: Part[];
  coils: PhysicalCoil[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onViewContractLedger?: (contractId: string) => void;
  initialSearchQuery?: string;
  currentUser: { uid: string; displayName: string; role: string };
  embedded?: boolean;
}

const CONTRACT_REVISIONS_STORAGE_KEY = 'kpims_contract_revisions_v1';
const CONTRACT_LOCAL_OVERRIDES_KEY = 'kpims_contract_overrides_v1';

const DEFAULT_SEEDED_REVISIONS: Record<string, ContractRevisionEntry[]> = {
  'CNT-SAPCO-1403-Q3': [
    {
      id: 'REV-SEED-1',
      revisionNumber: 2,
      timestamp: '۱۴۰۴/۰۲/۱۲ - ۱۰:۳۰',
      actor: 'مهندس رضایی (واحد بازرگانی)',
      fieldLabelFa: 'سهمیه وزنی قرارداد (الحاقیه بهاره)',
      oldQty: 40000,
      newQty: 50000,
      unit: 'کیلوگرم',
      oldStatus: 'ACTIVE',
      newStatus: 'ACTIVE',
      reasonFa: 'افزایش برنامه تولید پژو ۲۰۶ و تخصیص ۱۰ تن ورق کششی اضافه از ساپکو',
    },
    {
      id: 'REV-SEED-0',
      revisionNumber: 1,
      timestamp: '۱۴۰۴/۰۱/۱۰ - ۰۸:۱۵',
      actor: 'سیستم بازرگانی ساپکو',
      fieldLabelFa: 'ثبت اولیه سهمیه قرارداد',
      oldQty: 0,
      newQty: 40000,
      unit: 'کیلوگرم',
      oldStatus: 'ACTIVE',
      newStatus: 'ACTIVE',
      reasonFa: 'ابلاغ رسمی قرارداد تأمین ورق و تحویل قطعات فصل اول',
    },
  ],
};

export const ContractsManagementView: React.FC<ContractsManagementViewProps> = ({
  contracts,
  parts,
  coils,
  loading,
  onRefresh,
  onViewContractLedger,
  initialSearchQuery,
  currentUser,
  embedded = false,
}) => {
  const { requestConfirm, showUndoToast, recordAudit } = useEnterpriseUx();
  const { route, traceDocument } = useErpRouter();
  const [searchTerm, setSearchTerm] = useState(initialSearchQuery || route.docQuery || '');
  const [selectedCustomer, setSelectedCustomer] = useState('ALL');
  const [selectedType, setSelectedType] = useState('ALL');
  const [selectedStatus, setSelectedStatus] = useState('ALL');
  const [expandedContractId, setExpandedContractId] = useState<string | null>(null);

  useEffect(() => {
    const q = initialSearchQuery || route.docQuery;
    if (q) {
      setSearchTerm(q);
    }
  }, [initialSearchQuery, route.docQuery]);

  // Local overrides & revisions state so edits are immediate and persistent
  const [localContractOverrides, setLocalContractOverrides] = useState<Record<string, Partial<SapcoContract>>>(() => {
    try {
      const saved = window.localStorage.getItem(CONTRACT_LOCAL_OVERRIDES_KEY);
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  const [revisionsMap, setRevisionsMap] = useState<Record<string, ContractRevisionEntry[]>>(() => {
    try {
      const saved = window.localStorage.getItem(CONTRACT_REVISIONS_STORAGE_KEY);
      return saved ? { ...DEFAULT_SEEDED_REVISIONS, ...JSON.parse(saved) } : DEFAULT_SEEDED_REVISIONS;
    } catch {
      return DEFAULT_SEEDED_REVISIONS;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(CONTRACT_LOCAL_OVERRIDES_KEY, JSON.stringify(localContractOverrides));
    } catch {
      // ignore
    }
  }, [localContractOverrides]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CONTRACT_REVISIONS_STORAGE_KEY, JSON.stringify(revisionsMap));
    } catch {
      // ignore
    }
  }, [revisionsMap]);

  // Merge server contracts with local edits & revisions
  const mergedContracts = useMemo(() => {
    return contracts.map(c => {
      const ov = localContractOverrides[c.id] || localContractOverrides[c.contractNumber] || {};
      const revs =
        revisionsMap[c.id] ||
        revisionsMap[c.contractNumber] ||
        c.revisions ||
        DEFAULT_SEEDED_REVISIONS[c.contractNumber] ||
        [];
      return {
        ...c,
        ...ov,
        revisions: revs,
      } as SapcoContract;
    });
  }, [contracts, localContractOverrides, revisionsMap]);

  // Slide-Over Details & Edit Drawer State
  const [drawerContractId, setDrawerContractId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<'EDIT' | 'REVISIONS'>('EDIT');
  const [editContractNumber, setEditContractNumber] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editCustomerName, setEditCustomerName] = useState('');
  const [editMaterialGrade, setEditMaterialGrade] = useState('');
  const [editAllocatedWeightKg, setEditAllocatedWeightKg] = useState<number>(0);
  const [editStatus, setEditStatus] = useState<'ACTIVE' | 'SUSPENDED' | 'TERMINATED'>('ACTIVE');
  const [editStartDate, setEditStartDate] = useState('');
  const [editEndDate, setEditEndDate] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editRevisionReason, setEditRevisionReason] = useState('');
  const [editCommercialLines, setEditCommercialLines] = useState<ContractCommercialLine[]>([]);
  const [editErrorMsg, setEditErrorMsg] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Dependency-aware Delete / Void Dialog State
  const [deleteTargetContract, setDeleteTargetContract] = useState<SapcoContract | null>(null);
  const [dependencyLoading, setDependencyLoading] = useState(false);
  const [dependencyError, setDependencyError] = useState<string | null>(null);
  const [dependencyReport, setDependencyReport] = useState<ContractDependencyReport | null>(null);
  const [voidTargetStatus, setVoidTargetStatus] = useState<'SUSPENDED' | 'TERMINATED'>('TERMINATED');
  const [voidReason, setVoidReason] = useState('');
  const [voidCloseRemaining, setVoidCloseRemaining] = useState(true);
  const [deleteActionLoading, setDeleteActionLoading] = useState(false);
  const [unlinkingCoilId, setUnlinkingCoilId] = useState<string | null>(null);

  const activeDrawerContract = useMemo(
    () => mergedContracts.find(c => c.id === drawerContractId || c.contractNumber === drawerContractId) || null,
    [mergedContracts, drawerContractId]
  );

  const openContractDrawer = (contract: SapcoContract, tab: 'EDIT' | 'REVISIONS' = 'EDIT') => {
    setDrawerContractId(contract.id);
    setDrawerTab(tab);
    setEditErrorMsg(null);
    setEditContractNumber(contract.contractNumber || '');
    setEditTitle(contract.title || '');
    setEditCustomerName(contract.customerName || 'شرکت ساپکو');
    setEditMaterialGrade(contract.materialGrade || 'DC04');
    setEditAllocatedWeightKg(Number(contract.allocatedWeightKg) || 0);
    const normalizedStatus =
      contract.status === 'SUSPENDED'
        ? 'SUSPENDED'
        : contract.status === 'TERMINATED' || contract.status === 'FULFILLED' || contract.status === 'EXPIRED'
        ? 'TERMINATED'
        : 'ACTIVE';
    setEditStatus(normalizedStatus);
    setEditStartDate(contract.startDate ? contract.startDate.slice(0, 10) : '2026-03-21');
    setEditEndDate(contract.endDate ? contract.endDate.slice(0, 10) : '2026-09-22');
    setEditNotes(contract.notes || '');
    setEditRevisionReason('');
    const clonedLines: ContractCommercialLine[] = (contract.commercialLines || []).map(l => {
      const matchedPart = parts.find(
        p => (l.partId && p.id === l.partId) || (l.partCode && p.code === l.partCode)
      );
      return {
        ...l,
        partId: matchedPart?.id || l.partId,
        partCode: matchedPart?.code || l.partCode || '',
        partName: matchedPart?.name || l.partName || l.partCode || '',
      };
    });
    setEditCommercialLines(clonedLines);
  };

  // Modals
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [allocatingContract, setAllocatingContract] = useState<SapcoContract | null>(null);
  const [selectedCoilToAllocate, setSelectedCoilToAllocate] = useState<string>('');
  const [allocateWeight, setAllocateWeight] = useState<number>(1000);
  const [allocateLoading, setAllocateLoading] = useState(false);
  const [allocateError, setAllocateError] = useState<string | null>(null);

  // Extract unique customers
  const customers = useMemo(() => {
    const set = new Set<string>();
    mergedContracts.forEach(c => {
      if (c.customerName) set.add(c.customerName);
    });
    return Array.from(set);
  }, [mergedContracts]);

  // Aggregate Metrics
  const totalAllocatedKg = mergedContracts.reduce((sum, c) => sum + (c.allocatedWeightKg || 0), 0);
  const totalReceivedKg = mergedContracts.reduce((sum, c) => sum + (c.totalReceivedKg || 0), 0);
  const totalConsumedKg = mergedContracts.reduce((sum, c) => sum + (c.totalConsumedKg || 0), 0);
  const totalClosingBalanceKg = mergedContracts.reduce((sum, c) => sum + (c.closingBalanceKg || 0), 0);

  const totalCommittedProducts = mergedContracts.reduce((sum, c) => {
    const lines = c.commercialLines || [];
    return sum + lines.filter(l => l.lineType === 'FINISHED_PRODUCT_DELIVERY').reduce((s, l) => s + l.contractQty, 0);
  }, 0);

  const totalDeliveredProducts = mergedContracts.reduce((sum, c) => {
    const lines = c.commercialLines || [];
    return sum + lines.filter(l => l.lineType === 'FINISHED_PRODUCT_DELIVERY').reduce((s, l) => s + l.deliveredOrReceivedQty, 0);
  }, 0);

  // Filtered Contracts
  const filteredContracts = useMemo(() => {
    return mergedContracts.filter(c => {
      if (selectedCustomer !== 'ALL' && c.customerName !== selectedCustomer) {
        return false;
      }
      if (selectedType !== 'ALL' && c.contractType !== selectedType) {
        return false;
      }
      if (selectedStatus !== 'ALL') {
        if (selectedStatus === 'TERMINATED') {
          if (c.status !== 'TERMINATED' && c.status !== 'FULFILLED' && c.status !== 'EXPIRED') return false;
        } else if (c.status !== selectedStatus) {
          return false;
        }
      }
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const matchHeader =
          c.contractNumber.toLowerCase().includes(q) ||
          c.title.toLowerCase().includes(q) ||
          (c.customerName && c.customerName.toLowerCase().includes(q)) ||
          (c.materialGrade && c.materialGrade.toLowerCase().includes(q));
        const matchLines = (c.commercialLines || []).some(
          l => l.partName.toLowerCase().includes(q) || l.partCode.toLowerCase().includes(q)
        );
        const matchCoils = (c.coils || []).some(
          cl => cl.coilId.toLowerCase().includes(q) || (cl.coilPackNumber && cl.coilPackNumber.toLowerCase().includes(q))
        );
        return matchHeader || matchLines || matchCoils;
      }
      return true;
    });
  }, [mergedContracts, selectedCustomer, selectedType, selectedStatus, searchTerm]);

  const handleAddEditCommercialLine = (lineType: 'CUSTOMER_SUPPLIED_MATERIAL' | 'FINISHED_PRODUCT_DELIVERY') => {
    if (!activeDrawerContract) return;
    setEditErrorMsg(null);
    setEditCommercialLines(prev => [
      ...prev,
      {
        id: `CL-${activeDrawerContract.id}-${Date.now()}-${prev.length + 1}`,
        contractId: activeDrawerContract.id,
        lineType,
        partId: undefined,
        partCode: '',
        partName: '',
        contractQty: lineType === 'CUSTOMER_SUPPLIED_MATERIAL' ? Math.max(0, Number(editAllocatedWeightKg) || 0) : 1000,
        contractWeightKg: lineType === 'CUSTOMER_SUPPLIED_MATERIAL' ? Math.max(0, Number(editAllocatedWeightKg) || 0) : 0,
        deliveredOrReceivedQty: 0,
        deliveredOrReceivedKg: 0,
        remainingQty: lineType === 'CUSTOMER_SUPPLIED_MATERIAL' ? Math.max(0, Number(editAllocatedWeightKg) || 0) : 1000,
        remainingKg: 0,
        unit: lineType === 'CUSTOMER_SUPPLIED_MATERIAL' ? 'KG' : 'PCS',
      },
    ]);
  };

  const handleUpdateEditLinePart = (idx: number, partIdVal: string) => {
    const selectedPart = parts.find(p => p.id === partIdVal || p.code === partIdVal);
    setEditErrorMsg(null);
    setEditCommercialLines(prev =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        if (!selectedPart) {
          return { ...item, partId: undefined, partCode: '', partName: '' };
        }
        return {
          ...item,
          partId: selectedPart.id,
          partCode: selectedPart.code,
          partName: selectedPart.name,
          unit:
            item.lineType === 'FINISHED_PRODUCT_DELIVERY'
              ? 'PCS'
              : selectedPart.unit === 'PCS'
              ? 'PCS'
              : 'KG',
        };
      })
    );
  };

  const handleRemoveEditLine = (idx: number) => {
    setEditErrorMsg(null);
    setEditCommercialLines(prev => prev.filter((_, i) => i !== idx));
  };

  const handleOpenDeleteContractDialog = async (contract: SapcoContract) => {
    setDeleteTargetContract(contract);
    setDependencyReport(null);
    setDependencyError(null);
    setDependencyLoading(true);
    setVoidTargetStatus(contract.status === 'SUSPENDED' ? 'TERMINATED' : 'TERMINATED');
    setVoidReason('');
    setVoidCloseRemaining(true);

    try {
      const res = await fetch(`/api/inventory/contracts/${encodeURIComponent(contract.id)}/dependencies`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setDependencyError(json.error || 'خطا در استعلام وابستگی‌های قرارداد');
      } else {
        setDependencyReport(json.data as ContractDependencyReport);
      }
    } catch (err: any) {
      setDependencyError(err?.message || 'خطا در ارتباط با سرور هنگام بررسی وابستگی‌ها');
    } finally {
      setDependencyLoading(false);
    }
  };

  const handleConfirmHardDeleteContract = async (unlinkCoils: boolean) => {
    if (!deleteTargetContract) return;
    setDeleteActionLoading(true);
    setDependencyError(null);
    try {
      const res = await fetch(
        `/api/inventory/contracts/${encodeURIComponent(deleteTargetContract.id)}${unlinkCoils ? '?unlinkCoils=true' : ''}`,
        { method: 'DELETE' }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        if (json.dependencies) {
          setDependencyReport(json.dependencies);
        }
        setDependencyError(json.error || 'حذف قرارداد با خطا مواجه شد.');
        return;
      }

      // Purge stale local overrides & revisions so deleted contract never ghosts back
      setLocalContractOverrides(prev => {
        const next = { ...prev };
        delete next[deleteTargetContract.id];
        delete next[deleteTargetContract.contractNumber];
        return next;
      });
      setRevisionsMap(prev => {
        const next = { ...prev };
        delete next[deleteTargetContract.id];
        delete next[deleteTargetContract.contractNumber];
        return next;
      });

      recordAudit({
        actionType: 'SOFT_DELETE',
        module: 'مدیریت قراردادها (SalesContracts)',
        entityId: deleteTargetContract.id,
        entityCode: deleteTargetContract.contractNumber,
        summaryFa: `حذف کامل قرارداد بدون گردش «${deleteTargetContract.contractNumber}» (${deleteTargetContract.title})`,
        beforeSnapshot: {
          contractNumber: deleteTargetContract.contractNumber,
          status: deleteTargetContract.status,
          allocatedWeightKg: deleteTargetContract.allocatedWeightKg,
        },
        afterSnapshot: { deleted: true },
      });

      showUndoToast({
        title: `قرارداد «${deleteTargetContract.contractNumber}» حذف شد`,
        description: json.message || 'قرارداد با موفقیت از سیستم حذف گردید.',
      });

      if (drawerContractId === deleteTargetContract.id) {
        setDrawerContractId(null);
      }
      setDeleteTargetContract(null);
      await onRefresh();
    } catch (err: any) {
      setDependencyError(err?.message || 'خطا در ارتباط با سرور');
    } finally {
      setDeleteActionLoading(false);
    }
  };

  const handleConfirmVoidContract = async () => {
    if (!deleteTargetContract) return;
    if (!voidReason.trim()) {
      setDependencyError('لطفاً علت ممیزی تعلیق یا ابطال رسمی قرارداد را وارد نمایید.');
      return;
    }
    setDeleteActionLoading(true);
    setDependencyError(null);
    try {
      const res = await fetch(`/api/inventory/contracts/${encodeURIComponent(deleteTargetContract.id)}/void`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetStatus: voidTargetStatus,
          reason: voidReason.trim(),
          closeRemainingCommitments: voidCloseRemaining,
          actor: currentUser?.displayName || 'کارشناس بازرگانی و قراردادها',
          user: currentUser,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        setDependencyError(json.error || 'خطا در ابطال/تعلیق رسمی قرارداد');
        return;
      }

      setLocalContractOverrides(prev => {
        const next = { ...prev };
        delete next[deleteTargetContract.id];
        delete next[deleteTargetContract.contractNumber];
        return next;
      });
      if (json.contract?.revisions) {
        setRevisionsMap(prev => ({
          ...prev,
          [deleteTargetContract.id]: json.contract.revisions,
          [deleteTargetContract.contractNumber]: json.contract.revisions,
        }));
      }

      recordAudit({
        actionType: 'UPDATE',
        module: 'مدیریت قراردادها (SalesContracts)',
        entityId: deleteTargetContract.id,
        entityCode: deleteTargetContract.contractNumber,
        summaryFa: `${voidTargetStatus === 'SUSPENDED' ? 'تعلیق' : 'ابطال رسمی'} قرارداد «${deleteTargetContract.contractNumber}» با حفظ کامل سوابق — علت: ${voidReason.trim()}`,
        beforeSnapshot: { status: deleteTargetContract.status },
        afterSnapshot: { status: voidTargetStatus, reason: voidReason.trim() },
      });

      showUndoToast({
        title: `قرارداد «${deleteTargetContract.contractNumber}» ${voidTargetStatus === 'SUSPENDED' ? 'معلق' : 'ابطال/خاتمه'} شد`,
        description: json.message,
      });

      if (drawerContractId === deleteTargetContract.id) {
        setDrawerContractId(null);
      }
      setDeleteTargetContract(null);
      await onRefresh();
    } catch (err: any) {
      setDependencyError(err?.message || 'خطا در ارتباط با سرور');
    } finally {
      setDeleteActionLoading(false);
    }
  };

  const handleUnlinkCoilFromContract = (contract: SapcoContract, coilId: string) => {
    requestConfirm({
      title: `لغو اتصال کلاف «${coilId}» از قرارداد «${contract.contractNumber}»`,
      description: 'آیا از آزادسازی تخصیص این کلاف از قرارداد اطمینان دارید؟',
      consequenceText:
        'سهمیه تخصیصی کلاف به موجودی آزاد بازگردانده می‌شود (در صورت داشتن مصرف قطعی در خط تولید، سیستم اجازه لغو نخواهد داد).',
      severity: 'warning',
      confirmLabel: 'تأیید و لغو تخصیص کلاف',
      onConfirm: async () => {
        setUnlinkingCoilId(coilId);
        setEditErrorMsg(null);
        try {
          const res = await fetch(
            `/api/inventory/contracts/${encodeURIComponent(contract.id)}/coils/${encodeURIComponent(coilId)}`,
            {
              method: 'DELETE',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ actor: currentUser?.displayName }),
            }
          );
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json.success) {
            setEditErrorMsg(json.error || 'خطا در لغو تخصیص کلاف');
            return;
          }
          showUndoToast({
            title: `اتصال کلاف «${coilId}» لغو شد`,
            description: json.message || 'تخصیص کلاف از قرارداد با موفقیت حذف شد.',
          });
          await onRefresh();
        } catch (err: any) {
          setEditErrorMsg(err?.message || 'خطا در ارتباط با سرور');
        } finally {
          setUnlinkingCoilId(null);
        }
      },
    });
  };

  const handleSaveContractEdit = () => {
    if (!activeDrawerContract) return;
    setEditErrorMsg(null);

    const trimmedContractNo = editContractNumber.trim();
    if (!trimmedContractNo) {
      setEditErrorMsg('شماره قرارداد نمی‌تواند خالی باشد.');
      return;
    }

    for (let i = 0; i < editCommercialLines.length; i++) {
      const ln = editCommercialLines[i];
      if (!ln.partCode && !ln.partId) {
        setEditErrorMsg(`در ردیف ${toPersianDigits(i + 1)} جدول قطعات قرارداد، هیچ قطعه‌ای انتخاب نشده است (یا قطعه را انتخاب کنید یا ردیف اضافی را حذف نمایید).`);
        return;
      }
      const deliveredQty = Number(ln.deliveredOrReceivedQty || 0);
      if (deliveredQty > 0 && Number(ln.contractQty || 0) < deliveredQty) {
        setEditErrorMsg(`تیراژ جدید «${ln.partName}» نمی‌تواند کمتر از مقدار تحویل/دریافت‌شده (${formatNumber(deliveredQty)}) باشد.`);
        return;
      }
    }

    const oldContract = activeDrawerContract;
    const oldQuota = Number(oldContract.allocatedWeightKg) || 0;
    const newQuota = Number(editAllocatedWeightKg) || 0;
    const oldCommQty = (oldContract.commercialLines || []).reduce((s, l) => s + (Number(l.contractQty) || 0), 0);
    const newCommQty = editCommercialLines.reduce((s, l) => s + (Number(l.contractQty) || 0), 0);
    const isStatusChanged = oldContract.status !== editStatus;
    const isSensitiveStatus = isStatusChanged && (editStatus === 'SUSPENDED' || editStatus === 'TERMINATED');
    const oldPartsSig = (oldContract.commercialLines || []).map(l => `${l.partCode}:${l.contractQty}`).join(',');
    const newPartsSig = editCommercialLines.map(l => `${l.partCode}:${l.contractQty}`).join(',');
    const isPartsChanged = oldPartsSig !== newPartsSig;

    const executeSave = async () => {
      setSavingEdit(true);
      setEditErrorMsg(null);
      const prevOverrides = { ...localContractOverrides };
      const prevRevisions = { ...revisionsMap };

      const existingRevs = [
        ...(revisionsMap[oldContract.id] ||
          revisionsMap[oldContract.contractNumber] ||
          oldContract.revisions ||
          []),
      ];

      const newRevEntries: ContractRevisionEntry[] = [];

      if (newQuota !== oldQuota) {
        newRevEntries.push({
          id: `REV-QT-${Date.now()}`,
          revisionNumber: existingRevs.length + newRevEntries.length + 1,
          timestamp: new Date().toLocaleString('fa-IR'),
          actor: currentUser?.displayName || 'مدیر بازرگانی و قراردادها',
          fieldLabelFa: 'سهمیه وزنی ورق قرارداد (Allocated Quota)',
          oldQty: oldQuota,
          newQty: newQuota,
          unit: 'کیلوگرم',
          oldStatus: oldContract.status,
          newStatus: editStatus,
          reasonFa: editRevisionReason.trim() || 'اصلاحیه سهمیه وزنی قرارداد در کشوی مدیریت قراردادها',
        });
      }

      if (newCommQty !== oldCommQty || isPartsChanged) {
        newRevEntries.push({
          id: `REV-LN-${Date.now() + 1}`,
          revisionNumber: existingRevs.length + newRevEntries.length + 1,
          timestamp: new Date().toLocaleString('fa-IR'),
          actor: currentUser?.displayName || 'مدیر بازرگانی و قراردادها',
          fieldLabelFa: 'اصلاح اقلام / تیراژ ردیف‌های تعهد محصول و مواد',
          oldQty: oldCommQty,
          newQty: newCommQty,
          unit: 'واحد/کیلوگرم',
          oldStatus: oldContract.status,
          newStatus: editStatus,
          reasonFa: editRevisionReason.trim() || 'افزودن، تغییر یا بازنگری قطعات/تیراژ قرارداد',
        });
      }

      if (newRevEntries.length === 0 && (isStatusChanged || editRevisionReason.trim())) {
        newRevEntries.push({
          id: `REV-ST-${Date.now() + 2}`,
          revisionNumber: existingRevs.length + 1,
          timestamp: new Date().toLocaleString('fa-IR'),
          actor: currentUser?.displayName || 'مدیر بازرگانی و قراردادها',
          fieldLabelFa: isStatusChanged ? 'تغییر وضعیت اجرایی قرارداد' : 'ثبت یادداشت بازنگری قرارداد',
          oldQty: oldQuota,
          newQty: newQuota,
          unit: 'کیلوگرم',
          oldStatus: oldContract.status,
          newStatus: editStatus,
          reasonFa: editRevisionReason.trim() || `تغییر وضعیت از ${oldContract.status} به ${editStatus}`,
        });
      }

      const updatedRevs = [...newRevEntries, ...existingRevs];
      const updatedCommercialLines = editCommercialLines.map(l => {
        const qty = Math.max(0, Number(l.contractQty) || 0);
        const deliv = Math.max(0, Number(l.deliveredOrReceivedQty) || 0);
        const wKg = l.unit === 'KG' ? qty : Math.max(0, Number(l.contractWeightKg) || 0);
        const delivKg = Math.max(0, Number(l.deliveredOrReceivedKg) || 0);
        return {
          ...l,
          contractQty: qty,
          contractWeightKg: wKg,
          remainingQty: Math.max(0, qty - deliv),
          remainingKg: Math.max(0, wKg - delivKg),
        };
      });

      const associatedPartCodes = Array.from(
        new Set(updatedCommercialLines.map(l => l.partCode).filter(Boolean))
      );

      const updatedPatch: Partial<SapcoContract> = {
        contractNumber: trimmedContractNo,
        title: editTitle.trim() || oldContract.title,
        customerName: editCustomerName.trim() || oldContract.customerName,
        materialGrade: editMaterialGrade.trim() || oldContract.materialGrade,
        allocatedWeightKg: newQuota,
        closingBalanceKg: Math.max(0, newQuota - (oldContract.totalConsumedKg || 0)),
        status: editStatus,
        startDate: editStartDate,
        endDate: editEndDate,
        notes: editNotes,
        commercialLines: updatedCommercialLines,
        associatedPartCodes,
        revisions: updatedRevs,
      };

      try {
        const res = await fetch(`/api/inventory/contracts/${encodeURIComponent(oldContract.id)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...updatedPatch,
            actor: currentUser?.displayName,
            user: currentUser,
            revisionReasonFa: editRevisionReason.trim(),
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.success) {
          setEditErrorMsg(json.error || 'ذخیره تغییرات قرارداد در سرور با خطا مواجه شد.');
          return;
        }

        // Server persisted cleanly: clear stale local override so server remains authoritative
        setLocalContractOverrides(prev => {
          const next = { ...prev };
          delete next[oldContract.id];
          delete next[oldContract.contractNumber];
          delete next[trimmedContractNo];
          return next;
        });
        setRevisionsMap(prev => ({
          ...prev,
          [oldContract.id]: updatedRevs,
          [trimmedContractNo]: updatedRevs,
        }));
        await onRefresh();
      } catch (err: any) {
        setLocalContractOverrides(prevOverrides);
        setRevisionsMap(prevRevisions);
        setEditErrorMsg(err?.message || 'خطا در ارتباط با سرور هنگام ذخیره قرارداد');
        return;
      } finally {
        setSavingEdit(false);
      }

      recordAudit({
        actionType: 'UPDATE',
        module: 'مدیریت قراردادها (SalesContracts)',
        entityId: oldContract.id,
        entityCode: trimmedContractNo,
        summaryFa: `ویرایش قرارداد «${trimmedContractNo}» — وضعیت: ${
          editStatus === 'ACTIVE' ? 'فعال' : editStatus === 'SUSPENDED' ? 'معلق' : 'خاتمه‌یافته'
        } | سهمیه: ${formatNumber(newQuota)} ک.گ | ردیف کالا: ${toPersianDigits(updatedCommercialLines.length)}`,
        beforeSnapshot: {
          contractNumber: oldContract.contractNumber,
          allocatedWeightKg: oldQuota,
          status: oldContract.status,
          title: oldContract.title,
          linesCount: (oldContract.commercialLines || []).length,
        },
        afterSnapshot: {
          contractNumber: trimmedContractNo,
          allocatedWeightKg: newQuota,
          status: editStatus,
          title: editTitle,
          linesCount: updatedCommercialLines.length,
        },
      });

      showUndoToast({
        title: `قرارداد «${trimmedContractNo}» به‌روزرسانی شد`,
        description:
          newRevEntries.length > 0
            ? `تغییرات قطعات، تیراژ یا وضعیت در تب «تاریخچه تغییرات تیراژ (Revisions)» ثبت شد.`
            : 'مشخصات قرارداد با موفقیت ذخیره شد.',
        onUndo: () => {
          setLocalContractOverrides(prevOverrides);
          setRevisionsMap(prevRevisions);
        },
      });

      setEditRevisionReason('');
      setDrawerTab('REVISIONS');
    };

    if (isSensitiveStatus || newQuota !== oldQuota || newCommQty !== oldCommQty) {
      requestConfirm({
        title: isSensitiveStatus
          ? `تغییر وضعیت قرارداد «${oldContract.contractNumber}»`
          : `ثبت ویرایش و بازنگری تیراژ قرارداد «${oldContract.contractNumber}»`,
        description: `آیا از اعمال تغییرات روی قرارداد «${oldContract.title}» اطمینان دارید؟`,
        consequenceText: isSensitiveStatus
          ? editStatus === 'SUSPENDED'
            ? 'با تعلیق این قرارداد، صدور حواله‌های جدید از محل سهمیه این قرارداد متوقف می‌شود.'
            : 'با خاتمه این قرارداد، پرونده تجاری آن بسته شده و در لیست قراردادهای خاتمه‌یافته قرار می‌گیرد.'
          : `تغییر سهمیه از ${formatNumber(oldQuota)} به ${formatNumber(
              newQuota
            )} کیلوگرم به صورت رسمی در تاریخچه ویرایش‌ها (Revisions) ثبت خواهد شد.`,
        severity: isSensitiveStatus ? 'warning' : 'info',
        confirmLabel: 'تأیید و ثبت در تاریخچه قرارداد',
        onConfirm: executeSave,
      });
    } else {
      executeSave();
    }
  };

  // Handle quick coil allocation to contract
  const handleConfirmAllocateCoil = async () => {
    if (!allocatingContract || !selectedCoilToAllocate) return;
    setAllocateLoading(true);
    setAllocateError(null);

    try {
      const res = await fetch(`/api/inventory/contracts/${allocatingContract.id}/allocate-coil`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          coilId: selectedCoilToAllocate,
          allocatedWeightKg: Number(allocateWeight) || 0,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        setAllocateError(data.error || 'خطا در تخصیص کلاف به قرارداد');
      } else {
        setAllocatingContract(null);
        setSelectedCoilToAllocate('');
        await onRefresh();
      }
    } catch (err: any) {
      setAllocateError(err.message || 'خطا در ارتباط با سرور');
    } finally {
      setAllocateLoading(false);
    }
  };

  const handleExportContractsCsv = () => {
    const headers = [
      'شماره قرارداد',
      'عنوان قرارداد',
      'مشتری / طرف حساب',
      'نوع قرارداد',
      'گرید ورق',
      'سهمیه کل ورق (kg)',
      'دریافتی (kg)',
      'مصرف شده (kg)',
      'مانده سهمیه (kg)',
      'تعداد ویرایش تیراژ (Revisions)',
      'وضعیت',
    ];

    const rows = filteredContracts.map(c => [
      c.contractNumber,
      c.title,
      c.customerName || 'شرکت ساپکو',
      c.contractType || 'HYBRID',
      c.materialGrade,
      c.allocatedWeightKg,
      c.totalReceivedKg,
      c.totalConsumedKg,
      c.closingBalanceKg,
      (c.revisions || []).length,
      c.status === 'ACTIVE'
        ? 'فعال'
        : c.status === 'SUSPENDED'
        ? 'معلق'
        : 'خاتمه‌یافته',
    ]);

    exportToCsv(`گزارش_قراردادها_و_تعهدات_${Date.now()}`, headers, rows);
  };

  const contractTypeBadges: Record<string, { label: string; tone: FioriStatusTone }> = {
    CONSIGNMENT_MATERIAL: { label: 'تأمین مواد امانی', tone: 'critical' },
    SALES_DELIVERY: { label: 'فروش و تحویل محصول', tone: 'positive' },
    HYBRID: { label: 'ترکیبی (تأمین ورق + تحویل قطعه)', tone: 'brand' },
  };

  const getContractStatusBadge = (status: SapcoContract['status']): { label: string; tone: FioriStatusTone } => {
    if (status === 'ACTIVE') {
      return {
        label: 'فعال (Active)',
        tone: 'positive',
      };
    }
    if (status === 'SUSPENDED') {
      return {
        label: 'معلق (Suspended)',
        tone: 'critical',
      };
    }
    return {
      label: 'خاتمه‌یافته (Terminated)',
      tone: 'neutral',
    };
  };

  const activeFiltersCount = [
    searchTerm.trim() !== '',
    selectedCustomer !== 'ALL',
    selectedType !== 'ALL',
    selectedStatus !== 'ALL',
  ].filter(Boolean).length;

  const kpiItems: FioriKpiItem[] = [
    {
      id: 'contracts-count',
      label: 'تعداد کل قراردادها',
      value: toPersianDigits(mergedContracts.length),
      unit: 'قرارداد',
      tone: 'brand',
      icon: <FileSignature className="w-4 h-4" />,
      subtext: (
        <span className="flex items-center gap-1.5">
          <span className="text-[var(--fiori-positive)] font-semibold">
            فعال: {toPersianDigits(mergedContracts.filter(c => c.status === 'ACTIVE').length)}
          </span>
          <span>·</span>
          <span className="text-[var(--fiori-critical)] font-semibold">
            معلق: {toPersianDigits(mergedContracts.filter(c => c.status === 'SUSPENDED').length)}
          </span>
          <span>·</span>
          <span>
            خاتمه:{' '}
            {toPersianDigits(
              mergedContracts.filter(c => c.status === 'TERMINATED' || c.status === 'FULFILLED' || c.status === 'EXPIRED').length
            )}
          </span>
        </span>
      ),
    },
    {
      id: 'contracts-quota',
      label: 'کل سهمیه ورق قراردادها',
      value: formatNumber(totalAllocatedKg),
      unit: 'کیلوگرم',
      tone: 'critical',
      icon: <Scale className="w-4 h-4" />,
      subtext: `دریافت: ${formatWeightKg(totalReceivedKg)} · مصرف: ${formatWeightKg(totalConsumedKg)}`,
    },
    {
      id: 'contracts-closing',
      label: 'مانده تعهد ورق امانی',
      value: formatNumber(totalClosingBalanceKg),
      unit: 'کیلوگرم',
      tone: 'positive',
      icon: <Layers className="w-4 h-4" />,
      subtext: (
        <span className="inline-flex items-center gap-1">
          <span>موجودی ورق در تعهد نزد مشتری</span>
          <FormulaTooltip
            title="فرمول مانده سهمیه ورق قرارداد"
            formula="ClosingQuota = AllocatedQuota - TotalConsumedKg"
            description="مانده سهمیه ورق امانی ساپکو که هنوز به محصول نهایی تبدیل و تسویه نشده است."
          />
        </span>
      ),
    },
    {
      id: 'contracts-delivery',
      label: 'تعهد تحویل قطعات نهایی',
      value: `${formatNumber(totalDeliveredProducts)} / ${formatNumber(totalCommittedProducts)}`,
      unit: 'عدد',
      tone: 'brand',
      icon: <PackageCheck className="w-4 h-4" />,
      subtext: `مانده تحویل به مشتری: ${formatNumber(Math.max(0, totalCommittedProducts - totalDeliveredProducts))} عدد`,
    },
  ];

  return (
    <FioriDynamicPage
      embedded={embedded}
      title="مدیریت قراردادها، وضعیت اجرایی و تاریخچه تیراژ (Revisions)"
      subtitle="ویرایش مفاد قرارداد، تغییر وضعیت اجرایی (فعال / معلق / خاتمه‌یافته) و ثبت خودکار تاریخچه بازنگری تیراژ"
      activeFiltersCount={activeFiltersCount}
      onResetFilters={() => {
        setSearchTerm('');
        setSelectedCustomer('ALL');
        setSelectedType('ALL');
        setSelectedStatus('ALL');
      }}
      headerActions={
        <>
          <button
            type="button"
            onClick={() => setIsCreateModalOpen(true)}
            className="sap-btn-emphasized flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>ثبت قرارداد جدید</span>
          </button>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="sap-btn-standard flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>به‌روزرسانی</span>
          </button>

          <button
            type="button"
            onClick={handleExportContractsCsv}
            className="fiori-btn-positive flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>خروجی اکسل</span>
          </button>
        </>
      }
      kpiStrip={<FioriKpiStrip items={kpiItems} columns={4} />}
      filterBar={
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-[var(--fiori-text-muted)] absolute right-3 top-2" />
            <input
              type="text"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              placeholder="جستجوی شماره قرارداد، مشتری، قطعه، کویل‌پک..."
              className="fiori-input w-full pr-9 pl-3 py-1.5 text-xs"
            />
          </div>

          <select
            value={selectedCustomer}
            onChange={e => setSelectedCustomer(e.target.value)}
            className="fiori-input w-full px-3 py-1.5 text-xs"
          >
            <option value="ALL">همه مشتریان / طرف‌حساب‌ها</option>
            {customers.map(cust => (
              <option key={cust} value={cust}>
                {cust}
              </option>
            ))}
          </select>

          <select
            value={selectedType}
            onChange={e => setSelectedType(e.target.value)}
            className="fiori-input w-full px-3 py-1.5 text-xs"
          >
            <option value="ALL">همه انواع قرارداد</option>
            <option value="HYBRID">ترکیبی (دریافت مواد + تحویل محصول)</option>
            <option value="CONSIGNMENT_MATERIAL">فقط دریافت مواد و ورق امانی</option>
            <option value="SALES_DELIVERY">فقط فروش و تحویل محصول نهایی</option>
          </select>

          <select
            value={selectedStatus}
            onChange={e => setSelectedStatus(e.target.value)}
            className="fiori-input w-full px-3 py-1.5 text-xs font-medium"
          >
            <option value="ALL">همه وضعیت‌ها (فعال / معلق / خاتمه‌یافته)</option>
            <option value="ACTIVE">فعال (Active)</option>
            <option value="SUSPENDED">معلق (Suspended)</option>
            <option value="TERMINATED">خاتمه‌یافته (Terminated)</option>
          </select>
        </div>
      }
    >
      {/* Contracts List */}
      <div className="space-y-3">
        {filteredContracts.length === 0 ? (
          <div className="sap-card p-8 text-center text-[var(--fiori-text-secondary)] text-xs">
            قراردادی با شرایط فیلتر انتخاب شده یافت نشد.
          </div>
        ) : (
          filteredContracts.map(contract => {
            const isExpanded = expandedContractId === contract.id;
            const badge = contractTypeBadges[contract.contractType || 'HYBRID'] || contractTypeBadges.HYBRID;
            const statusBadge = getContractStatusBadge(contract.status);
            const commercialLines = contract.commercialLines || [];
            const incomingMaterials = commercialLines.filter(l => l.lineType === 'CUSTOMER_SUPPLIED_MATERIAL');
            const productDeliveries = commercialLines.filter(l => l.lineType === 'FINISHED_PRODUCT_DELIVERY');
            const connectedCoils = contract.coils || [];
            const revCount = (contract.revisions || []).length;

            const quotaProgress = contract.allocatedWeightKg > 0
              ? Math.min(100, Math.round(((contract.totalConsumedKg || 0) / contract.allocatedWeightKg) * 100))
              : 0;

            return (
              <div
                key={contract.id}
                className="sap-card overflow-hidden transition-all"
              >
                {/* Contract Summary Bar */}
                <div className="p-4 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3 border-b border-[var(--fiori-border-subtle)]">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => openContractDrawer(contract, 'EDIT')}
                        className="fiori-ltr-code font-mono text-xs font-semibold px-2.5 py-0.5 bg-[var(--fiori-brand)] hover:bg-[var(--fiori-brand-hover)] text-white rounded-[var(--fiori-radius-sm)] transition-colors cursor-pointer"
                        title="کلیک جهت باز کردن کشوی جزئیات، ویرایش و تاریخچه تیراژ"
                      >
                        {contract.contractNumber}
                      </button>
                      <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)]">{contract.title}</h3>
                      <FioriObjectStatus tone={badge.tone} size="sm" label={badge.label} />
                      <FioriObjectStatus tone={statusBadge.tone} icon size="sm" label={statusBadge.label} />
                      {revCount > 0 && (
                        <button
                          type="button"
                          onClick={() => openContractDrawer(contract, 'REVISIONS')}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-brand-bg)] hover:bg-[var(--fiori-bg-selected)] text-[var(--fiori-brand)] border border-[var(--fiori-brand-border)] text-[10px] font-semibold cursor-pointer"
                        >
                          <History className="w-3 h-3" />
                          <span>{toPersianDigits(revCount)} ویرایش تیراژ (Rev)</span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-4 text-xs text-[var(--fiori-text-secondary)] flex-wrap">
                      <div className="flex items-center gap-1.5">
                        <Building2 className="w-3.5 h-3.5 text-[var(--fiori-text-muted)]" />
                        <span>طرف حساب: <strong className="text-[var(--fiori-text-primary)]">{contract.customerName || 'شرکت ساپکو'}</strong></span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-[var(--fiori-text-muted)]" />
                        <span>
                          دوره: {formatDate(contract.startDate)} الی {formatDate(contract.endDate)}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Scale className="w-3.5 h-3.5 text-[var(--fiori-text-muted)]" />
                        <span>گرید اصلی: <strong className="fiori-ltr-code font-mono text-[var(--fiori-text-primary)]">{contract.materialGrade}</strong></span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 w-full lg:w-auto justify-between lg:justify-end flex-wrap">
                    {/* Quota Progress */}
                    <div className="text-left font-mono tabular-nums">
                      <div className="text-[11px] text-[var(--fiori-text-secondary)]">
                        مانده سهمیه: <strong className="text-[var(--fiori-text-primary)]">{formatNumber(contract.closingBalanceKg)}</strong> / {formatNumber(contract.allocatedWeightKg)} kg
                      </div>
                      <div className="w-36 h-1.5 bg-[var(--fiori-neutral-bg)] border border-[var(--fiori-border-default)] rounded-full mt-1 overflow-hidden">
                        <div
                          className="h-full bg-[var(--fiori-brand)] rounded-full"
                          style={{ width: `${quotaProgress}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => openContractDrawer(contract, 'EDIT')}
                        className="sap-btn-emphasized flex items-center gap-1 px-2.5 py-1 text-xs cursor-pointer"
                        title="ویرایش کامل قرارداد، تغییر وضعیت و ثبت بازنگری تیراژ"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>ویرایش قرارداد</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => openContractDrawer(contract, 'REVISIONS')}
                        className="sap-btn-standard flex items-center gap-1 px-2.5 py-1 text-xs cursor-pointer"
                        title="مشاهده تاریخچه تغییرات تیراژ (Revisions)"
                      >
                        <History className="w-3.5 h-3.5" />
                        <span>تاریخچه تیراژ</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setAllocatingContract(contract);
                          setAllocateWeight(1000);
                        }}
                        className="sap-btn-standard flex items-center gap-1 px-2.5 py-1 text-xs cursor-pointer"
                        title="تخصیص کلاف یا رول جدید به این قرارداد"
                      >
                        <LinkIcon className="w-3.5 h-3.5" />
                        <span>تخصیص کلاف</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          onViewContractLedger
                            ? onViewContractLedger(contract.contractNumber)
                            : traceDocument(contract.contractNumber, 'INVENTORY_LEDGER')
                        }
                        className="sap-btn-standard flex items-center gap-1 px-2.5 py-1 text-xs cursor-pointer"
                        title="مشاهده کاردکس و گردش اسناد این قرارداد"
                      >
                        <ArrowUpRight className="w-3.5 h-3.5" />
                        <span>کاردکس</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenDeleteContractDialog(contract)}
                        className="sap-btn-standard flex items-center gap-1 px-2.5 py-1 text-xs cursor-pointer text-[var(--fiori-negative)] border-[var(--fiori-negative)]/35 hover:bg-[var(--fiori-negative-bg)]"
                        title="بررسی وابستگی‌ها و حذف یا ابطال رسمی قرارداد"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>حذف / ابطال</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setExpandedContractId(isExpanded ? null : contract.id)}
                        className="sap-btn-standard p-1.5 cursor-pointer"
                        aria-expanded={isExpanded}
                        aria-label={isExpanded ? 'بستن جزئیات قرارداد' : 'باز کردن جزئیات قرارداد'}
                      >
                        {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Expanded Details Sections */}
                {isExpanded && (
                  <div className="p-4 bg-[var(--fiori-bg-subtle)] space-y-4 border-t border-[var(--fiori-border-default)]">
                    {/* SECTION 1: INCOMING MATERIALS */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-xs font-semibold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                          <Package className="w-4 h-4 text-[var(--fiori-brand)]" />
                          مواد و قطعات دریافتی از مشتری / تأمین‌کننده (سهمیه ورق، پیچ و مهره، لاستیک)
                        </h4>
                        <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                          {toPersianDigits(incomingMaterials.length)} ردیف تعریف شده
                        </span>
                      </div>

                      {incomingMaterials.length === 0 ? (
                        <div className="p-3 text-center text-xs text-[var(--fiori-text-secondary)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
                          ردیف تفکیک شده ماده‌ای برای این قرارداد ثبت نشده است (سهمیه کلی: {formatNumber(contract.allocatedWeightKg)} kg).
                        </div>
                      ) : (
                        <div className="overflow-x-auto border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)]">
                          <table className="w-full text-xs text-right sap-table-compact">
                            <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border-b border-[var(--fiori-border-default)]">
                              <tr>
                                <th className="px-2.5 py-1.5">کد قطعه/ماده</th>
                                <th className="px-2.5 py-1.5">شرح کالا</th>
                                <th className="px-2.5 py-1.5">واحد</th>
                                <th className="px-2.5 py-1.5 text-left font-mono">سهمیه قرارداد</th>
                                <th className="px-2.5 py-1.5 text-left font-mono">دریافت شده</th>
                                <th className="px-2.5 py-1.5 text-left font-mono">مانده سهمیه</th>
                                <th className="px-2.5 py-1.5">توضیحات</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                              {incomingMaterials.map(mat => (
                                <tr key={mat.id} className="hover:bg-[var(--fiori-bg-hover)]">
                                  <td className="px-2.5 py-1.5 font-mono">
                                    <button
                                      type="button"
                                      onClick={() => traceDocument(mat.partCode, 'INVENTORY_LEDGER')}
                                      className="sap-doc-link fiori-ltr-code"
                                    >
                                      {mat.partCode}
                                    </button>
                                  </td>
                                  <td className="px-2.5 py-1.5 font-medium text-[var(--fiori-text-primary)]">{mat.partName}</td>
                                  <td className="px-2.5 py-1.5 text-[var(--fiori-text-secondary)]">{mat.unit === 'KG' ? 'کیلوگرم' : 'عدد'}</td>
                                  <td className="px-2.5 py-1.5 text-left font-mono tabular-nums text-[var(--fiori-text-primary)] font-semibold">
                                    {formatNumber(mat.contractQty)}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-left font-mono tabular-nums text-[var(--fiori-positive)]">
                                    {formatNumber(mat.deliveredOrReceivedQty || 0)}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-left font-mono tabular-nums text-[var(--fiori-critical)] font-semibold">
                                    {formatNumber(mat.remainingQty || mat.contractQty)}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-[var(--fiori-text-secondary)] text-[11px]">{mat.notes || '—'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    {/* SECTION 2: PRODUCT DELIVERY COMMITMENTS */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-xs font-semibold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                          <PackageCheck className="w-4 h-4 text-[var(--fiori-positive)]" />
                          تعهدات تجاری تحویل محصول نهایی به مشتری (ارسال جنس طبق قرارداد)
                        </h4>
                        <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                          {toPersianDigits(productDeliveries.length)} تعهد محصول
                        </span>
                      </div>

                      {productDeliveries.length === 0 ? (
                        <div className="p-3 text-center text-xs text-[var(--fiori-text-secondary)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
                          تعهد محصول نهایی به صورت مجزا در این قرارداد درج نشده است.
                        </div>
                      ) : (
                        <div className="overflow-x-auto border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-surface)]">
                          <table className="w-full text-xs text-right sap-table-compact">
                            <thead className="bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border-b border-[var(--fiori-border-default)]">
                              <tr>
                                <th className="px-2.5 py-1.5">کد محصول</th>
                                <th className="px-2.5 py-1.5">عنوان قطعه نهایی</th>
                                <th className="px-2.5 py-1.5 text-left font-mono">تیراژ تعهد شده</th>
                                <th className="px-2.5 py-1.5 text-left font-mono">تحویل شده تاکنون</th>
                                <th className="px-2.5 py-1.5 text-left font-mono">مانده تعهد تحویل</th>
                                <th className="px-2.5 py-1.5 text-center">درصد پیشرفت</th>
                                <th className="px-2.5 py-1.5">ملاحظات تحویل</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--fiori-border-subtle)]">
                              {productDeliveries.map(prod => {
                                const progress = prod.contractQty > 0
                                  ? Math.min(100, Math.round(((prod.deliveredOrReceivedQty || 0) / prod.contractQty) * 100))
                                  : 0;

                                return (
                                  <tr key={prod.id} className="hover:bg-[var(--fiori-bg-hover)]">
                                    <td className="px-2.5 py-1.5 font-mono">
                                      <button
                                        type="button"
                                        onClick={() => traceDocument(prod.partCode, 'WIP_TRACEABILITY')}
                                        className="sap-doc-link fiori-ltr-code"
                                      >
                                        {prod.partCode}
                                      </button>
                                    </td>
                                    <td className="px-2.5 py-1.5 font-medium text-[var(--fiori-text-primary)]">{prod.partName}</td>
                                    <td className="px-2.5 py-1.5 text-left font-mono tabular-nums text-[var(--fiori-text-primary)] font-semibold">
                                      {formatNumber(prod.contractQty)} عدد
                                    </td>
                                    <td className="px-2.5 py-1.5 text-left font-mono tabular-nums text-[var(--fiori-positive)] font-semibold">
                                      {formatNumber(prod.deliveredOrReceivedQty || 0)} عدد
                                    </td>
                                    <td className="px-2.5 py-1.5 text-left font-mono tabular-nums text-[var(--fiori-brand)] font-semibold">
                                      {formatNumber(prod.remainingQty || prod.contractQty)} عدد
                                    </td>
                                    <td className="px-2.5 py-1.5 text-center">
                                      <div className="flex items-center justify-center gap-1.5 font-mono text-[11px] tabular-nums">
                                        <div className="w-16 h-1.5 bg-[var(--fiori-neutral-bg)] rounded-full overflow-hidden border border-[var(--fiori-border-default)]">
                                          <div
                                            className="h-full bg-[var(--fiori-positive)] rounded-full"
                                            style={{ width: `${progress}%` }}
                                          />
                                        </div>
                                        <span>{progress}%</span>
                                      </div>
                                    </td>
                                    <td className="px-2.5 py-1.5 text-[var(--fiori-text-secondary)] text-[11px]">{prod.notes || 'تحویل ماهیانه'}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>

                    {/* SECTION 3: CONNECTED COILS & PACKS */}
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-xs font-semibold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                          <Layers className="w-4 h-4 text-[var(--fiori-brand)]" />
                          کلاف‌های ورق و کویل‌پک‌های متصل به این قرارداد
                        </h4>
                        <span className="text-[11px] text-[var(--fiori-text-secondary)]">
                          {toPersianDigits(connectedCoils.length)} کلاف متصل
                        </span>
                      </div>

                      {connectedCoils.length === 0 ? (
                        <div className="p-3 text-center text-xs text-[var(--fiori-text-secondary)] bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)]">
                          کلافی به صورت مستقیم به این قرارداد لینک نشده است. با دکمه «تخصیص کلاف» می‌توانید کلاف‌های موجود در انبار را متصل کنید.
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                          {connectedCoils.map((coil, idx) => (
                            <div
                              key={idx}
                              className="p-3 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] flex flex-col justify-between gap-2"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={() => traceDocument(coil.coilId, 'COILS')}
                                  className="sap-doc-link fiori-ltr-code text-xs"
                                  title="مشاهده شناسنامه کلاف در انبار رول‌ها"
                                >
                                  {coil.coilId}
                                </button>
                                <FioriObjectStatus
                                  tone="neutral"
                                  size="sm"
                                  label={`پکینگ: ${coil.coilPackNumber || '—'}`}
                                />
                              </div>
                              <div className="text-[11px] text-[var(--fiori-text-secondary)] space-y-0.5">
                                <div>گرید: <span className="fiori-ltr-code font-mono">{coil.materialGrade || contract.materialGrade}</span></div>
                                {coil.thicknessMm && <div>ضخامت: <span className="fiori-ltr-code font-mono">{coil.thicknessMm}mm</span> | عرض: <span className="fiori-ltr-code font-mono">{coil.widthMm}mm</span></div>}
                              </div>
                              <div className="pt-2 border-t border-[var(--fiori-border-subtle)] flex items-center justify-between text-xs font-mono tabular-nums">
                                <span className="text-[var(--fiori-text-secondary)] font-sans">سهم تخصیصی:</span>
                                <span className="font-semibold text-[var(--fiori-text-primary)]">{formatNumber(coil.allocatedWeightKg)} kg</span>
                              </div>
                              <div className="flex justify-end pt-1">
                                <button
                                  type="button"
                                  disabled={unlinkingCoilId === coil.coilId}
                                  onClick={() => handleUnlinkCoilFromContract(contract, coil.coilId)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] border border-[var(--fiori-negative)]/30 cursor-pointer disabled:opacity-50"
                                  title="حذف اتصال این کلاف از قرارداد (در صورت عدم مصرف در خط)"
                                >
                                  <Unlink className="w-3 h-3" />
                                  <span>{unlinkingCoilId === coil.coilId ? 'در حال آزادسازی...' : 'لغو اتصال کلاف'}</span>
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* ==================================================================== */}
      {/* SLIDE-OVER DRAWER: CONTRACT EDIT, STATUS & REVISIONS HISTORY          */}
      {/* ==================================================================== */}
      {activeDrawerContract && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#1d2d3e]/45 backdrop-blur-[1px]"
          dir="rtl"
          onClick={() => setDrawerContractId(null)}
        >
          <div
            className="w-full max-w-2xl bg-[var(--fiori-bg-surface)] h-full shadow-[var(--fiori-shadow-dialog)] border-r border-[var(--fiori-border-default)] flex flex-col overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            {/* Sticky Header */}
            <div className="sticky top-0 z-20 bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] px-5 py-3.5 flex items-center justify-between border-b border-[var(--fiori-border-subtle)]">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <FioriObjectStatus tone="brand" size="sm" ltrCode label={activeDrawerContract.contractNumber} />
                  <h3 className="text-sm font-semibold text-[var(--fiori-text-primary)] truncate">{activeDrawerContract.title}</h3>
                </div>
                <p className="text-[11px] text-[var(--fiori-text-secondary)] mt-1">
                  طرف حساب: {activeDrawerContract.customerName || 'شرکت ساپکو'} · گرید پایه:{' '}
                  <span className="fiori-ltr-code font-mono">{activeDrawerContract.materialGrade}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDrawerContractId(null)}
                aria-label="بستن کشو"
                className="sap-btn-standard p-1.5 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Drawer Sub-Tabs */}
            <FioriIconTabBar
              className="border-t-0 border-b border-[var(--fiori-border-subtle)]"
              activeTab={drawerTab}
              onChange={id => setDrawerTab(id as 'EDIT' | 'REVISIONS')}
              tabs={[
                {
                  id: 'EDIT',
                  label: '۱. ویرایش مشخصات، تیراژ و وضعیت قرارداد',
                  icon: <Edit3 className="w-3.5 h-3.5" />,
                },
                {
                  id: 'REVISIONS',
                  label: '۲. تاریخچه تغییرات تیراژ (Revisions)',
                  icon: <History className="w-3.5 h-3.5" />,
                  count: (activeDrawerContract.revisions || []).length,
                  badgeTone: 'brand',
                },
              ]}
            />

            {/* Drawer Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {editErrorMsg && (
                <FioriMessageStrip tone="error" title="خطا در اعتبارسنجی یا ذخیره تغییرات قرارداد" compact>
                  {editErrorMsg}
                </FioriMessageStrip>
              )}

              {drawerTab === 'EDIT' ? (
                <>
                  {/* Status Selector Banner */}
                  <div className="p-3.5 rounded-[var(--fiori-radius-md)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] space-y-2.5">
                    <label className="block text-xs font-semibold text-[var(--fiori-text-primary)]">
                      وضعیت اجرایی قرارداد (Contract Status):
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => setEditStatus('ACTIVE')}
                        className={`p-2.5 rounded-[var(--fiori-radius-sm)] border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                          editStatus === 'ACTIVE'
                            ? 'bg-[var(--fiori-positive)] text-white border-[var(--fiori-positive)]'
                            : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-positive-bg)]'
                        }`}
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>فعال (Active)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setEditStatus('SUSPENDED')}
                        className={`p-2.5 rounded-[var(--fiori-radius-sm)] border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                          editStatus === 'SUSPENDED'
                            ? 'bg-[var(--fiori-critical)] text-white border-[var(--fiori-critical)]'
                            : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-critical-bg)]'
                        }`}
                      >
                        <PauseCircle className="w-4 h-4" />
                        <span>معلق (Suspended)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setEditStatus('TERMINATED')}
                        className={`p-2.5 rounded-[var(--fiori-radius-sm)] border text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-all ${
                          editStatus === 'TERMINATED'
                            ? 'bg-[var(--fiori-neutral)] text-white border-[var(--fiori-neutral)]'
                            : 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-neutral-bg)]'
                        }`}
                      >
                        <Ban className="w-4 h-4" />
                        <span>خاتمه‌یافته (Terminated)</span>
                      </button>
                    </div>
                  </div>

                  {/* General Fields */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <div>
                      <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">شماره قرارداد:</label>
                      <input
                        type="text"
                        value={editContractNumber}
                        onChange={e => setEditContractNumber(e.target.value)}
                        className="fiori-input w-full px-3 py-2 text-xs font-mono text-left"
                        dir="ltr"
                      />
                      <span className="text-[10px] text-[var(--fiori-text-secondary)] mt-0.5 block">
                        در صورت نبود سند کاردکس/سفارش متصل قابل اصلاح است
                      </span>
                    </div>

                    <div>
                      <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">عنوان قرارداد:</label>
                      <input
                        type="text"
                        value={editTitle}
                        onChange={e => setEditTitle(e.target.value)}
                        className="fiori-input w-full px-3 py-2 text-xs"
                      />
                    </div>

                    <div>
                      <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">مشتری / طرف حساب:</label>
                      <input
                        type="text"
                        value={editCustomerName}
                        onChange={e => setEditCustomerName(e.target.value)}
                        className="fiori-input w-full px-3 py-2 text-xs"
                      />
                    </div>

                    <div>
                      <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">گرید ورق پایه:</label>
                      <input
                        type="text"
                        value={editMaterialGrade}
                        onChange={e => setEditMaterialGrade(e.target.value)}
                        className="fiori-input w-full px-3 py-2 text-xs font-mono text-left"
                        dir="ltr"
                      />
                    </div>

                    <div>
                      <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
                        سهمیه وزنی کل قرارداد (کیلوگرم):
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={editAllocatedWeightKg}
                        onChange={e => setEditAllocatedWeightKg(Number(e.target.value))}
                        className="fiori-input w-full px-3 py-2 text-xs font-mono font-semibold text-left border-[var(--fiori-brand)] bg-[var(--fiori-brand-bg)]/35"
                        dir="ltr"
                      />
                      <span className="text-[10px] text-[var(--fiori-text-secondary)] mt-1 block">
                        مقدار قبلی: {formatNumber(activeDrawerContract.allocatedWeightKg)} kg (هرگونه تغییر در Revisions ثبت می‌شود)
                      </span>
                    </div>

                    <div>
                      <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">بازه زمانی قرارداد:</label>
                      <div className="grid grid-cols-2 gap-2">
                        <JalaliDatePicker
                          value={editStartDate}
                          onChange={(_, iso) => iso && setEditStartDate(iso)}
                          placeholder="تاریخ شروع"
                          popupDirection="auto"
                        />
                        <JalaliDatePicker
                          value={editEndDate}
                          onChange={(_, iso) => iso && setEditEndDate(iso)}
                          placeholder="تاریخ پایان"
                          popupDirection="auto"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Commercial Lines & Parts Allocation Editor (ALWAYS VISIBLE) */}
                  <div className="space-y-3 p-3.5 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)]/60">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--fiori-text-primary)]">
                          قطعات و ردیف‌های تعهد مواد/محصول قرارداد ({toPersianDigits(editCommercialLines.length)} ردیف)
                        </label>
                        <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                          تخصیص قطعه جدید، تغییر قطعه قبلی یا حذف ردیف‌های بدون تحویل در این بخش انجام می‌شود.
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => handleAddEditCommercialLine('CUSTOMER_SUPPLIED_MATERIAL')}
                          className="sap-btn-standard px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                          <span>+ ماده/ورق دریافتی</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAddEditCommercialLine('FINISHED_PRODUCT_DELIVERY')}
                          className="sap-btn-emphasized px-2.5 py-1 text-[11px] flex items-center gap-1 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>+ قطعه محصول تحویلی</span>
                        </button>
                      </div>
                    </div>

                    {editCommercialLines.length === 0 ? (
                      <div className="p-4 text-center text-xs text-[var(--fiori-text-secondary)] bg-[var(--fiori-bg-surface)] border border-dashed border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)]">
                        هنوز هیچ قطعه یا ردیف کالایی به این قرارداد تخصیص نیافته است. با دکمه‌های بالا قطعه/ماده مورد نظر را اضافه کنید.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {editCommercialLines.map((line, idx) => {
                          const hasMovement =
                            Number(line.deliveredOrReceivedQty || 0) > 0 ||
                            Number(line.deliveredOrReceivedKg || 0) > 0;
                          const matchedPartValue =
                            parts.find(
                              p =>
                                (line.partId && p.id === line.partId) ||
                                (line.partCode && p.code === line.partCode)
                            )?.id || line.partId || '';

                          return (
                            <div
                              key={line.id || idx}
                              className="p-3 bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] space-y-2.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-secondary)]">
                                    #{toPersianDigits(idx + 1)}
                                  </span>
                                  {hasMovement ? (
                                    <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-[var(--fiori-positive-bg)] text-[var(--fiori-positive)] font-semibold">
                                      <Lock className="w-3 h-3" />
                                      <span>دارای سابقه تحویل/دریافت ({formatNumber(line.deliveredOrReceivedQty || 0)})</span>
                                    </span>
                                  ) : (
                                    <span className="text-[10px] px-2 py-0.5 rounded bg-[var(--fiori-brand-bg)] text-[var(--fiori-brand)] font-semibold">
                                      قابل ویرایش و حذف کامل
                                    </span>
                                  )}
                                </div>

                                {!hasMovement && (
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveEditLine(idx)}
                                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] border border-[var(--fiori-negative)]/30 cursor-pointer"
                                    title="حذف کامل این ردیف قطعه از قرارداد"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span>حذف قطعه</span>
                                  </button>
                                )}
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                                <div className="sm:col-span-5">
                                  <label className="block text-[10px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                                    انتخاب قطعه / کالا:
                                  </label>
                                  {hasMovement ? (
                                    <div className="fiori-input px-2.5 py-1.5 text-xs bg-[var(--fiori-bg-subtle)]">
                                      <div className="font-semibold text-[var(--fiori-text-primary)]">{line.partName}</div>
                                      <div className="fiori-ltr-code text-[10px] font-mono text-[var(--fiori-text-secondary)]">{line.partCode}</div>
                                    </div>
                                  ) : (
                                    <SearchableSelect
                                      value={matchedPartValue}
                                      onChange={val => handleUpdateEditLinePart(idx, val)}
                                      placeholder="جستجو و انتخاب قطعه یا ماده..."
                                      searchPlaceholder="کد یا نام قطعه را بنویسید..."
                                      options={parts.map(p => ({
                                        value: p.id,
                                        label: `[${p.code}] ${p.name}`,
                                        sublabel: `${p.category === 'FINISHED_GOOD' ? 'محصول نهایی' : p.category === 'RAW_MATERIAL' ? 'ماده اولیه/ورق' : 'قطعه/نیمه‌ساخته'} · واحد: ${p.unit}`,
                                        badge: p.code,
                                      }))}
                                    />
                                  )}
                                </div>

                                <div className="sm:col-span-3">
                                  <label className="block text-[10px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                                    نوع تعهد ردیف:
                                  </label>
                                  <select
                                    disabled={hasMovement}
                                    value={line.lineType}
                                    onChange={e => {
                                      const nextType = e.target.value as ContractCommercialLine['lineType'];
                                      setEditCommercialLines(prev =>
                                        prev.map((item, i) =>
                                          i === idx
                                            ? {
                                                ...item,
                                                lineType: nextType,
                                                unit: nextType === 'FINISHED_PRODUCT_DELIVERY' ? 'PCS' : item.unit,
                                              }
                                            : item
                                        )
                                      );
                                    }}
                                    className="fiori-input w-full px-2 py-1.5 text-xs disabled:opacity-60"
                                  >
                                    <option value="CUSTOMER_SUPPLIED_MATERIAL">سهمیه ورق / ماده دریافتی</option>
                                    <option value="FINISHED_PRODUCT_DELIVERY">تعهد تحویل قطعه نهایی</option>
                                  </select>
                                </div>

                                <div className="sm:col-span-2">
                                  <label className="block text-[10px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                                    مقدار / تیراژ:
                                  </label>
                                  <input
                                    type="number"
                                    min={Number(line.deliveredOrReceivedQty || 0)}
                                    value={line.contractQty}
                                    onChange={e => {
                                      const val = Math.max(0, Number(e.target.value) || 0);
                                      setEditCommercialLines(prev =>
                                        prev.map((item, i) => (i === idx ? { ...item, contractQty: val } : item))
                                      );
                                    }}
                                    className="fiori-input w-full px-2 py-1.5 text-xs font-mono font-semibold text-left"
                                    dir="ltr"
                                  />
                                </div>

                                <div className="sm:col-span-2">
                                  <label className="block text-[10px] font-medium text-[var(--fiori-text-secondary)] mb-1">
                                    واحد:
                                  </label>
                                  <select
                                    disabled={hasMovement}
                                    value={line.unit}
                                    onChange={e => {
                                      const nextUnit = e.target.value === 'PCS' ? 'PCS' : 'KG';
                                      setEditCommercialLines(prev =>
                                        prev.map((item, i) => (i === idx ? { ...item, unit: nextUnit } : item))
                                      );
                                    }}
                                    className="fiori-input w-full px-2 py-1.5 text-xs disabled:opacity-60"
                                  >
                                    <option value="KG">کیلوگرم</option>
                                    <option value="PCS">عدد</option>
                                  </select>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Connected Coils inside Edit Drawer for quick unlink */}
                  {(activeDrawerContract.coils || []).length > 0 && (
                    <div className="space-y-2 p-3.5 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)]/40">
                      <div className="text-xs font-semibold text-[var(--fiori-text-primary)] flex items-center gap-1.5">
                        <Layers className="w-3.5 h-3.5 text-[var(--fiori-brand)]" />
                        <span>کلاف‌های متصل به این قرارداد ({toPersianDigits((activeDrawerContract.coils || []).length)})</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {(activeDrawerContract.coils || []).map((coil, cIdx) => (
                          <div
                            key={`${coil.coilId}-${cIdx}`}
                            className="p-2.5 rounded bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-mono font-semibold fiori-ltr-code truncate">{coil.coilId}</div>
                              <div className="text-[10px] text-[var(--fiori-text-secondary)]">
                                تخصیص: {formatNumber(coil.allocatedWeightKg)} kg
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={unlinkingCoilId === coil.coilId}
                              onClick={() => handleUnlinkCoilFromContract(activeDrawerContract, coil.coilId)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] border border-[var(--fiori-negative)]/30 cursor-pointer shrink-0 disabled:opacity-50"
                            >
                              <Unlink className="w-3 h-3" />
                              <span>لغو اتصال</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Revision Reason & Notes */}
                  <div className="space-y-3 text-xs">
                    <div>
                      <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">
                        علت بازنگری تیراژ / شماره الحاقیه (جهت ثبت در تاریخچه Revisions):
                      </label>
                      <input
                        type="text"
                        value={editRevisionReason}
                        onChange={e => setEditRevisionReason(e.target.value)}
                        placeholder="مثلاً: ابلاغ الحاقیه شماره ۳ ساپکو و اصلاح قطعات قرارداد..."
                        className="fiori-input w-full px-3 py-2 text-xs bg-[var(--fiori-critical-bg)]/35"
                      />
                    </div>

                    <div>
                      <label className="block text-[var(--fiori-text-primary)] font-semibold mb-1">توضیحات کلی قرارداد:</label>
                      <textarea
                        rows={2}
                        value={editNotes}
                        onChange={e => setEditNotes(e.target.value)}
                        className="fiori-input w-full px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                </>
              ) : (
                /* TAB 2: QUANTITY REVISIONS HISTORY TIMELINE */
                <div className="space-y-4">
                  <FioriMessageStrip
                    tone="info"
                    title="تاریخچه رسمی تغییرات تیراژ و وضعیت قرارداد (Contract Revisions Log)"
                    actions={
                      <button
                        type="button"
                        onClick={() => setDrawerTab('EDIT')}
                        className="sap-btn-emphasized px-3 py-1.5 text-xs cursor-pointer shrink-0"
                      >
                        + ثبت ویرایش جدید
                      </button>
                    }
                  >
                    تمامی اصلاحیه‌های سهمیه ورق، تیراژ قطعات و تغییرات وضعیت به صورت تغییرناپذیر ثبت می‌شوند.
                  </FioriMessageStrip>

                  {(activeDrawerContract.revisions || []).length === 0 ? (
                    <div className="p-8 text-center text-xs text-[var(--fiori-text-secondary)] bg-[var(--fiori-bg-subtle)] rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-border-default)]">
                      هنوز هیچ تغییر تیراژی روی این قرارداد ثبت نشده است.
                    </div>
                  ) : (
                    <div className="relative pr-6 border-r-2 border-[var(--fiori-brand-border)] space-y-4 mr-2">
                      {(activeDrawerContract.revisions || []).map((rev, index) => {
                        const delta = (rev.newQty || 0) - (rev.oldQty || 0);
                        return (
                          <div
                            key={rev.id || index}
                            className="relative bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-3.5 shadow-[var(--fiori-shadow-card)] space-y-2"
                          >
                            <span className="absolute -right-[31px] top-4 w-4 h-4 rounded-full bg-[var(--fiori-brand)] border-2 border-white shadow" />
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--fiori-border-subtle)] pb-2">
                              <div className="flex items-center gap-2">
                                <FioriObjectStatus
                                  tone="brand"
                                  size="sm"
                                  ltrCode
                                  label={`Rev #${toPersianDigits(rev.revisionNumber || index + 1)}`}
                                />
                                <span className="text-xs font-semibold text-[var(--fiori-text-primary)]">{rev.fieldLabelFa}</span>
                              </div>
                              <span className="text-[11px] font-mono text-[var(--fiori-text-secondary)]">{rev.timestamp}</span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 bg-[var(--fiori-bg-subtle)] p-2.5 rounded-[var(--fiori-radius-sm)] text-xs font-mono tabular-nums">
                              <div>
                                <span className="text-[10px] text-[var(--fiori-text-secondary)] block font-sans">تیراژ / سهمیه قبلی:</span>
                                <strong className="text-[var(--fiori-text-primary)]">
                                  {formatNumber(rev.oldQty)} {rev.unit}
                                </strong>
                              </div>
                              <div>
                                <span className="text-[10px] text-[var(--fiori-text-secondary)] block font-sans">تیراژ / سهمیه جدید:</span>
                                <strong className="text-[var(--fiori-text-primary)]">
                                  {formatNumber(rev.newQty)} {rev.unit}
                                </strong>
                              </div>
                              <div>
                                <span className="text-[10px] text-[var(--fiori-text-secondary)] block font-sans">میزان تغییرات (Delta):</span>
                                <strong
                                  className={
                                    delta > 0
                                      ? 'text-[var(--fiori-positive)]'
                                      : delta < 0
                                      ? 'text-[var(--fiori-negative)]'
                                      : 'text-[var(--fiori-text-secondary)]'
                                  }
                                >
                                  {delta > 0 ? `+${formatNumber(delta)}` : formatNumber(delta)} {rev.unit}
                                </strong>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--fiori-text-secondary)] pt-1">
                              <div>
                                <strong>علت بازنگری: </strong>
                                <span>{rev.reasonFa}</span>
                              </div>
                              <div>
                                ثبت‌کننده: <strong className="text-[var(--fiori-text-primary)]">{rev.actor}</strong>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Sticky Footer */}
            <div className="bg-[var(--fiori-bg-subtle)] border-t border-[var(--fiori-border-default)] px-5 py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDrawerContractId(null)}
                  className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
                >
                  بستن کشو
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenDeleteContractDialog(activeDrawerContract)}
                  className="sap-btn-standard px-3 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer text-[var(--fiori-negative)] border-[var(--fiori-negative)]/40 hover:bg-[var(--fiori-negative-bg)]"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>حذف / ابطال قرارداد</span>
                </button>
              </div>

              {drawerTab === 'EDIT' && (
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={handleSaveContractEdit}
                  className="sap-btn-emphasized px-5 py-1.5 text-xs flex items-center gap-2 cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingEdit ? 'در حال ثبت تغییرات...' : 'ذخیره تغییرات و ثبت در تاریخچه تیراژ (Revisions)'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Contract Create Modal */}
      <ContractCreateModal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onSuccess={async () => {
          await onRefresh();
        }}
        parts={parts}
        coils={coils}
        currentUser={currentUser}
      />

      {/* Quick Allocate Coil Modal */}
      <FioriDialog
        isOpen={Boolean(allocatingContract)}
        onClose={() => setAllocatingContract(null)}
        title="تخصیص کلاف به قرارداد"
        subtitle={
          allocatingContract ? (
            <span className="fiori-ltr-code font-mono text-[var(--fiori-brand)]">
              {allocatingContract.contractNumber}
            </span>
          ) : undefined
        }
        icon={<LinkIcon className="w-4 h-4" />}
        tone="brand"
        size="sm"
        disableClose={allocateLoading}
        footer={
          <>
            <button
              type="button"
              onClick={() => setAllocatingContract(null)}
              disabled={allocateLoading}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              انصراف
            </button>
            <button
              type="button"
              disabled={!selectedCoilToAllocate || allocateLoading}
              onClick={handleConfirmAllocateCoil}
              className="sap-btn-emphasized px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {allocateLoading ? 'در حال ثبت...' : 'تأیید و اتصال کلاف'}
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {allocateError && (
            <FioriMessageStrip tone="error" compact>
              {allocateError}
            </FioriMessageStrip>
          )}

          <div>
            <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">
              انتخاب کلاف موجود در انبار
            </label>
            <select
              value={selectedCoilToAllocate}
              onChange={e => {
                setSelectedCoilToAllocate(e.target.value);
                const selected = coils.find(c => c.coilId === e.target.value || c.id === e.target.value);
                if (selected) {
                  setAllocateWeight(selected.remainingWeightKg);
                }
              }}
              className="fiori-input w-full px-3 py-1.5 text-xs"
            >
              <option value="">-- انتخاب کلاف و کویل‌پک --</option>
              {coils.map(c => (
                <option key={c.id} value={c.coilId}>
                  [{c.coilId}] پکینگ: {c.coilPackNumber} | {c.materialGrade} {c.thicknessMm}mm | مانده: {formatNumber(c.remainingWeightKg)} kg
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">
              وزن تخصیصی به این قرارداد (کیلوگرم)
            </label>
            <input
              type="number"
              min="1"
              value={allocateWeight}
              onChange={e => setAllocateWeight(Number(e.target.value))}
              className="fiori-input w-full px-3 py-1.5 text-xs font-mono text-left"
              dir="ltr"
            />
            <span className="text-[10px] text-[var(--fiori-text-secondary)] mt-1 block">
              می‌توانید کل وزن کلاف یا بخشی از آن (تخصیص چندقراردادی) را به این قرارداد متصل نمایید.
            </span>
          </div>
        </div>
      </FioriDialog>

      {/* Dependency-Aware ERP Contract Delete / Void Dialog */}
      <FioriDialog
        isOpen={Boolean(deleteTargetContract)}
        onClose={() => !deleteActionLoading && setDeleteTargetContract(null)}
        title="مدیریت حذف یا ابطال رسمی قرارداد (ERP Dependency Check)"
        subtitle={
          deleteTargetContract ? (
            <span className="flex items-center gap-2">
              <span className="fiori-ltr-code font-mono text-[var(--fiori-brand)]">
                {deleteTargetContract.contractNumber}
              </span>
              <span>— {deleteTargetContract.title}</span>
            </span>
          ) : undefined
        }
        icon={<ShieldAlert className="w-4 h-4" />}
        tone={dependencyReport?.summary.mustVoidInstead ? 'warning' : 'danger'}
        size="md"
        disableClose={deleteActionLoading}
        footer={
          <>
            <button
              type="button"
              disabled={deleteActionLoading}
              onClick={() => setDeleteTargetContract(null)}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              انصراف
            </button>

            {dependencyReport?.summary.canHardDeleteDirectly && (
              <button
                type="button"
                disabled={deleteActionLoading}
                onClick={() => handleConfirmHardDeleteContract(false)}
                className="px-4 py-1.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-negative)] hover:opacity-90 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{deleteActionLoading ? 'در حال حذف...' : 'تأیید و حذف کامل قرارداد'}</span>
              </button>
            )}

            {dependencyReport?.summary.canHardDeleteWithCoilUnlink && (
              <button
                type="button"
                disabled={deleteActionLoading}
                onClick={() => handleConfirmHardDeleteContract(true)}
                className="px-4 py-1.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-negative)] hover:opacity-90 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Unlink className="w-3.5 h-3.5" />
                <span>{deleteActionLoading ? 'در حال حذف...' : 'آزادسازی کلاف‌های متصل و حذف کامل قرارداد'}</span>
              </button>
            )}

            {dependencyReport?.summary.mustVoidInstead && (
              <button
                type="button"
                disabled={deleteActionLoading}
                onClick={handleConfirmVoidContract}
                className="sap-btn-emphasized px-4 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Ban className="w-3.5 h-3.5" />
                <span>
                  {deleteActionLoading
                    ? 'در حال ثبت...'
                    : voidTargetStatus === 'SUSPENDED'
                    ? 'ثبت تعلیق رسمی قرارداد (با حفظ سوابق)'
                    : 'ثبت ابطال/خاتمه رسمی (با حفظ سوابق)'}
                </span>
              </button>
            )}
          </>
        }
      >
        <div className="space-y-3 text-xs">
          {dependencyError && (
            <FioriMessageStrip tone="error" compact>
              {dependencyError}
            </FioriMessageStrip>
          )}

          {dependencyLoading ? (
            <div className="p-6 text-center text-[var(--fiori-text-secondary)]">
              در حال بررسی تمام سوابق، اسناد کاردکس، سفارشات مشتری و کلاف‌های متصل...
            </div>
          ) : dependencyReport ? (
            <>
              {dependencyReport.summary.canHardDeleteDirectly && (
                <FioriMessageStrip tone="success" title="قرارداد فاقد هرگونه سابقه یا وابستگی است">
                  این قرارداد هیچ سند انبار/کاردکس، سفارش مشتری، ردیف تحویل‌شده یا کلاف متصلی ندارد. صرف‌نظر از وضعیت فعلی قرارداد ({dependencyReport.contract.status})، امکان حذف کامل و تمیز آن بدون آسیب به سوابق سیستم وجود دارد.
                </FioriMessageStrip>
              )}

              {dependencyReport.summary.canHardDeleteWithCoilUnlink && (
                <div className="space-y-2.5">
                  <FioriMessageStrip tone="warning" title="تنها وابستگی: کلاف‌های متصل بدون سابقه مصرف">
                    این قرارداد هیچ گردش کاردکس یا سفارشی ندارد، اما {toPersianDigits(dependencyReport.softReversibleLinks.coilAllocations.length)} کلاف به آن متصل شده است. با تأیید گزینه زیر، اتصال کلاف‌ها آزاد شده و قرارداد به‌طور کامل حذف می‌شود.
                  </FioriMessageStrip>
                  <div className="border border-[var(--fiori-border-default)] rounded p-2.5 bg-[var(--fiori-bg-subtle)] space-y-1">
                    {dependencyReport.softReversibleLinks.coilAllocations.map(a => (
                      <div key={a.coilId} className="flex items-center justify-between text-[11px] font-mono">
                        <span>{a.coilId} ({a.coilPackNumber})</span>
                        <span>{formatNumber(a.allocatedWeightKg)} kg</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {dependencyReport.summary.mustVoidInstead && (
                <div className="space-y-3">
                  <FioriMessageStrip tone="warning" title="استاندارد ERP: منع حذف فیزیکی به دلیل وجود سوابق ثبت‌شده">
                    در سیستم‌های بزرگ (SAP / Oracle ERP)، قراردادی که دارای گردش کاردکس، حواله یا سفارش مشتری باشد برای حفظ یکپارچگی دفاتر و رهگیری حذف فیزیکی نمی‌شود؛ به‌جای آن، وضعیت قرارداد به‌صورت رسمی «معلق» یا «ابطال/خاتمه» شده و تاریخچه اسناد حفظ می‌گردد.
                  </FioriMessageStrip>

                  <div className="p-3 rounded border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-subtle)] space-y-1.5">
                    <div className="font-semibold text-[var(--fiori-text-primary)] mb-1">
                      وابستگی‌های شناسایی‌شده روی این قرارداد:
                    </div>
                    {dependencyReport.summary.reasons.map((r, i) => (
                      <div key={i} className="flex items-start gap-1.5 text-[11px] text-[var(--fiori-text-secondary)]">
                        <AlertTriangle className="w-3.5 h-3.5 text-[var(--fiori-critical)] shrink-0 mt-0.5" />
                        <span>{r}</span>
                      </div>
                    ))}

                    <div className="flex flex-wrap gap-1.5 pt-2">
                      {dependencyReport.hardBlocking.allInventoryDocs.samples.map(docNo => (
                        <button
                          key={docNo}
                          type="button"
                          onClick={() => {
                            setDeleteTargetContract(null);
                            traceDocument(docNo, 'INVENTORY_LEDGER');
                          }}
                          className="sap-doc-link text-[10px] px-2 py-0.5 rounded bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)]"
                        >
                          سند انبار: {docNo}
                        </button>
                      ))}
                      {dependencyReport.hardBlocking.customerOrders.samples.map(ordNo => (
                        <button
                          key={ordNo}
                          type="button"
                          onClick={() => {
                            setDeleteTargetContract(null);
                            traceDocument(ordNo, 'CONTRACTS');
                          }}
                          className="sap-doc-link text-[10px] px-2 py-0.5 rounded bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)]"
                        >
                          سفارش مشتری: {ordNo}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="p-3 rounded border border-[var(--fiori-border-default)] bg-[var(--fiori-bg-surface)] space-y-2.5">
                    <div className="font-semibold text-[var(--fiori-text-primary)]">
                      عملیات جایگزین استاندارد (ابطال / تعلیق رسمی با ثبت ممیزی):
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setVoidTargetStatus('TERMINATED')}
                        className={`p-2 rounded border text-xs font-semibold cursor-pointer ${
                          voidTargetStatus === 'TERMINATED'
                            ? 'bg-[var(--fiori-neutral)] text-white border-[var(--fiori-neutral)]'
                            : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)]'
                        }`}
                      >
                        ابطال / خاتمه رسمی (Terminated)
                      </button>
                      <button
                        type="button"
                        onClick={() => setVoidTargetStatus('SUSPENDED')}
                        className={`p-2 rounded border text-xs font-semibold cursor-pointer ${
                          voidTargetStatus === 'SUSPENDED'
                            ? 'bg-[var(--fiori-critical)] text-white border-[var(--fiori-critical)]'
                            : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)]'
                        }`}
                      >
                        تعلیق موقت (Suspended)
                      </button>
                    </div>

                    <label className="flex items-center gap-2 text-[11px] text-[var(--fiori-text-primary)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={voidCloseRemaining}
                        onChange={e => setVoidCloseRemaining(e.target.checked)}
                      />
                      <span>بستن مانده تعهدات تحویل‌نشده در ردیف‌های باز (بدون تغییر در مقادیر تحویل‌شده قبلی)</span>
                    </label>

                    <div>
                      <label className="block text-[11px] font-semibold text-[var(--fiori-text-primary)] mb-1">
                        علت ممیزی تعلیق یا ابطال رسمی (الزامی):
                      </label>
                      <input
                        type="text"
                        value={voidReason}
                        onChange={e => setVoidReason(e.target.value)}
                        placeholder="مثلاً: ثبت اشتباه قرارداد یا لغو توافق با مشتری پس از برگشت سند..."
                        className="fiori-input w-full px-3 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>
      </FioriDialog>
    </FioriDynamicPage>
  );
};
