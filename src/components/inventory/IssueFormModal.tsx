import React, { useState, useMemo, useEffect } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  FileText,
  ArrowLeft,
  Sparkles,
  Plus,
  Building2,
  Truck,
  Layers,
} from 'lucide-react';
import {
  Part,
  WarehouseDefinition,
  DetailedStockBalance,
  CustomerDefinition,
  SapcoContract,
} from '../../types/inventory';
import { formatNumber, formatWeightKg } from '../../utils/formatters';
import { ContextualHelp } from '../common/ContextualHelp';
import { SearchableSelect } from '../common/SearchableSelect';
import { FioriDialog, FioriMessageStrip, FioriObjectStatus } from '../fiori/ui';

export interface IssueDraftPayload {
  partId?: string;
  partCode?: string;
  partName?: string;
  quantity?: number | string;
  unit?: string;
  warehouseId?: string;
  targetWarehouseId?: string;
  issuePurpose?: 'PRODUCTION_LINE' | 'CUSTOMER_DELIVERY' | 'SUBCONTRACTOR';
  customerId?: string;
  customerName?: string;
  lotNumber?: string;
  referenceNumber?: string;
  vehiclePlate?: string;
  driverName?: string;
  notes?: string;
}

interface IssueFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  parts: Part[];
  warehouses: WarehouseDefinition[];
  customers?: CustomerDefinition[];
  contracts?: SapcoContract[];
  balances: DetailedStockBalance[];
  initialDraft?: IssueDraftPayload | null;
  onSubmit: (payload: any) => Promise<{ success: boolean; message?: string; error?: string }>;
  onItemCreated?: () => void;
}

export const IssueFormModal: React.FC<IssueFormModalProps> = ({
  isOpen,
  onClose,
  parts: initialParts,
  warehouses: initialWarehouses,
  customers: initialCustomers = [],
  contracts: initialContracts = [],
  balances,
  initialDraft,
  onSubmit,
  onItemCreated,
}) => {
  // Local master data caches to allow inline quick-creation without dialog disruption
  const [localParts, setLocalParts] = useState<Part[]>(initialParts);
  const [localWarehouses, setLocalWarehouses] = useState<WarehouseDefinition[]>(initialWarehouses);
  const [localCustomers, setLocalCustomers] = useState<CustomerDefinition[]>(initialCustomers);
  const [localContracts, setLocalContracts] = useState<SapcoContract[]>(initialContracts);

  useEffect(() => setLocalParts(initialParts), [initialParts]);
  useEffect(() => setLocalWarehouses(initialWarehouses), [initialWarehouses]);
  useEffect(() => setLocalCustomers(initialCustomers), [initialCustomers]);
  useEffect(() => setLocalContracts(initialContracts), [initialContracts]);

  const [step, setStep] = useState<1 | 2>(1);
  const [issuePurpose, setIssuePurpose] = useState<'PRODUCTION_LINE' | 'CUSTOMER_DELIVERY' | 'SUBCONTRACTOR'>('PRODUCTION_LINE');
  const [warehouseId, setWarehouseId] = useState<string>('WH-RAW');
  const [targetWarehouseId, setTargetWarehouseId] = useState<string>('WH-WIP-STAMP');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [selectedContractId, setSelectedContractId] = useState<string>('');
  const [selectedPartId, setSelectedPartId] = useState<string>('');
  const [selectedLotNumber, setSelectedLotNumber] = useState<string>('');
  const [quantity, setQuantity] = useState<string>('');
  const [referenceNumber, setReferenceNumber] = useState<string>('');
  const [vehiclePlate, setVehiclePlate] = useState<string>('');
  const [driverName, setDriverName] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [isAiPrefilled, setIsAiPrefilled] = useState<boolean>(false);

  const [loading, setLoading] = useState<boolean>(false);
  const [submittingQuick, setSubmittingQuick] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Quick-Create sub-modals state
  const [isQuickPartOpen, setIsQuickPartOpen] = useState(false);
  const [isQuickCustomerOpen, setIsQuickCustomerOpen] = useState(false);
  const [isQuickWarehouseOpen, setIsQuickWarehouseOpen] = useState(false);
  const [isQuickContractOpen, setIsQuickContractOpen] = useState(false);

  // Quick-create form states
  const [qPartCode, setQPartCode] = useState('');
  const [qPartName, setQPartName] = useState('');
  const [qPartCategory, setQPartCategory] = useState<'RAW_MATERIAL' | 'WIP_PART' | 'FINISHED_GOOD'>('FINISHED_GOOD');
  const [qPartUnit, setQPartUnit] = useState('PCS');

  const [qCustCode, setQCustCode] = useState('');
  const [qCustName, setQCustName] = useState('');

  const [qWhCode, setQWhCode] = useState('');
  const [qWhName, setQWhName] = useState('');

  const [qCntNumber, setQCntNumber] = useState('');
  const [qCntTitle, setQCntTitle] = useState('');
  const [qCntCustomer, setQCntCustomer] = useState('شرکت ساپکو');
  const [qCntWeight, setQCntWeight] = useState('50000');

  // Sync AI initialDraft when provided
  useEffect(() => {
    if (initialDraft && isOpen) {
      setIsAiPrefilled(true);
      if (initialDraft.issuePurpose) setIssuePurpose(initialDraft.issuePurpose);
      if (initialDraft.quantity) setQuantity(String(initialDraft.quantity));
      if (initialDraft.warehouseId) setWarehouseId(initialDraft.warehouseId);
      if (initialDraft.targetWarehouseId) setTargetWarehouseId(initialDraft.targetWarehouseId);
      if (initialDraft.customerId) setSelectedCustomerId(initialDraft.customerId);
      if (initialDraft.referenceNumber) setReferenceNumber(initialDraft.referenceNumber);
      if (initialDraft.vehiclePlate) setVehiclePlate(initialDraft.vehiclePlate);
      if (initialDraft.driverName) setDriverName(initialDraft.driverName);
      if (initialDraft.notes) setNotes(initialDraft.notes);
      if (initialDraft.partId) {
        setSelectedPartId(initialDraft.partId);
      } else if (initialDraft.partCode) {
        const found = localParts.find(p => p.code.toLowerCase() === initialDraft.partCode?.toLowerCase());
        if (found) setSelectedPartId(found.id);
      }
      setStep(1);
    } else if (!isOpen) {
      setIsAiPrefilled(false);
    }
  }, [initialDraft, isOpen, localParts]);

  // Real active Manufacturing Orders fetched from backend (replaces hardcoded demo chips)
  const [activeMoNumbers, setActiveMoNumbers] = useState<string[]>([]);
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    fetch('/api/wip/manufacturing-orders')
      .then(r => r.json())
      .then(json => {
        if (!cancelled && json?.success && Array.isArray(json.data)) {
          const active = json.data
            .filter((m: any) => m && m.moNumber && m.status !== 'COMPLETED' && m.status !== 'CANCELLED')
            .slice(0, 6)
            .map((m: any) => String(m.moNumber));
          setActiveMoNumbers(active);
        }
      })
      .catch(() => {
        if (!cancelled) setActiveMoNumbers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  // Adjust defaults when issuePurpose changes or modal opens (strictly using registered warehouses)
  useEffect(() => {
    if (!isOpen) return;
    const findWh = (preferredId: string, fallbackType?: string) =>
      localWarehouses.find(w => w.id === preferredId)?.id ||
      (fallbackType ? localWarehouses.find(w => w.type === fallbackType)?.id : undefined) ||
      localWarehouses[0]?.id ||
      preferredId;

    if (issuePurpose === 'CUSTOMER_DELIVERY') {
      setWarehouseId(findWh('WH-FINISHED', 'FINISHED_GOODS'));
      setTargetWarehouseId('');
      if (localCustomers.length > 0 && !selectedCustomerId) {
        setSelectedCustomerId(localCustomers[0].id || localCustomers[0].code);
      }
    } else if (issuePurpose === 'PRODUCTION_LINE') {
      setWarehouseId(findWh('WH-RAW', 'RAW_MATERIALS'));
      setTargetWarehouseId(findWh('WH-WIP-STAMP', 'WIP'));
    } else if (issuePurpose === 'SUBCONTRACTOR') {
      setWarehouseId(findWh('WH-RAW', 'RAW_MATERIALS'));
      setTargetWarehouseId(findWh('WH-WIP-STAMP', 'WIP'));
    }
  }, [issuePurpose, isOpen, localWarehouses]);

  // Eligible items: filter based on purpose
  const eligibleParts = useMemo(() => {
    if (issuePurpose === 'CUSTOMER_DELIVERY') {
      const fg = localParts.filter(p => p.category === 'FINISHED_GOOD');
      return fg.length > 0 ? fg : localParts;
    }
    const raw = localParts.filter(p => p.category === 'RAW_MATERIAL');
    return raw.length > 0 ? [...raw, ...localParts.filter(p => p.category !== 'RAW_MATERIAL')] : localParts;
  }, [localParts, issuePurpose]);

  useEffect(() => {
    if (eligibleParts.length > 0 && (!selectedPartId || !eligibleParts.some(p => p.id === selectedPartId))) {
      setSelectedPartId(eligibleParts[0].id);
    }
  }, [eligibleParts, selectedPartId]);

  const selectedPart = localParts.find(p => p.id === selectedPartId || p.code === selectedPartId);

  // Match lots by partId OR partCode; prefer current warehouse, fallback to all warehouses if current has none
  const availableLots = useMemo(() => {
    const matchesPart = (b: DetailedStockBalance) =>
      b.partId === selectedPartId ||
      (selectedPart && (b.partId === selectedPart.id || b.partCode === selectedPart.code));

    const inSelectedWh = balances.filter(
      b => matchesPart(b) && b.warehouseId === warehouseId && b.availableQty > 0
    );
    if (inSelectedWh.length > 0) return inSelectedWh;

    // Fallback: any warehouse that holds available stock for this part
    return balances.filter(b => matchesPart(b) && b.availableQty > 0);
  }, [balances, selectedPartId, selectedPart, warehouseId]);

  useEffect(() => {
    if (availableLots.length > 0) {
      const firstLot = availableLots[0];
      setSelectedLotNumber(firstLot.lotNumber || '');
      // If the lot is in a different warehouse, sync warehouseId automatically
      if (firstLot.warehouseId && firstLot.warehouseId !== warehouseId) {
        setWarehouseId(firstLot.warehouseId);
      }
    } else {
      setSelectedLotNumber('');
    }
  }, [availableLots]);

  const selectedLotBalance =
    availableLots.find(l => (l.lotNumber || '') === selectedLotNumber) || availableLots[0];

  // Auto-populate contract when a part or coil/lot with an associated contract is selected
  useEffect(() => {
    if (selectedLotBalance && (selectedLotBalance.contractId || selectedLotBalance.contractNumber)) {
      const matchedCnt = localContracts.find(
        c =>
          c.id === selectedLotBalance.contractId ||
          c.contractNumber === selectedLotBalance.contractNumber ||
          c.contractNumber === selectedLotBalance.contractId
      );
      if (matchedCnt) {
        setSelectedContractId(matchedCnt.id);
        return;
      }
    }
    // Also check if any lot of this part has a contract or if a contract matches this part/grade
    const lotWithContract = availableLots.find(l => l.contractId || l.contractNumber);
    if (lotWithContract) {
      const matchedCnt = localContracts.find(
        c =>
          c.id === lotWithContract.contractId ||
          c.contractNumber === lotWithContract.contractNumber ||
          c.contractNumber === lotWithContract.contractId
      );
      if (matchedCnt) {
        setSelectedContractId(matchedCnt.id);
        return;
      }
    }
  }, [selectedPartId, selectedLotNumber, selectedLotBalance, availableLots, localContracts]);

  const totalAvailableInWarehouse = useMemo(() => {
    const matchesPart = (b: DetailedStockBalance) =>
      b.partId === selectedPartId ||
      (selectedPart && (b.partId === selectedPart.id || b.partCode === selectedPart.code));
    const list = balances.filter(b => matchesPart(b) && b.warehouseId === warehouseId);
    const sumWh = list.reduce((sum, b) => sum + b.availableQty, 0);
    if (sumWh > 0) return sumWh;
    return balances.filter(b => matchesPart(b)).reduce((sum, b) => sum + b.availableQty, 0);
  }, [balances, selectedPartId, selectedPart, warehouseId]);

  const availableToIssue = selectedLotBalance ? selectedLotBalance.availableQty : totalAvailableInWarehouse;
  const requestedQty = Number(quantity) || 0;
  const isOverdraft = requestedQty > availableToIssue;

  const calculatedWeightKg = useMemo(() => {
    if (!selectedPart) return 0;
    if (selectedPart.unit === 'KG') return requestedQty;
    return Number((requestedQty * (selectedPart.weightPerUnitKg || 1)).toFixed(3));
  }, [requestedQty, selectedPart]);

  if (!isOpen) return null;

  // Inline Quick Creation Handlers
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
          weightPerUnitKg: 1,
        }),
      });
      const data = await res.json();
      if (data.success && data.data) {
        setLocalParts(prev => [data.data, ...prev]);
        setSelectedPartId(data.data.id);
        setIsQuickPartOpen(false);
        setQPartCode('');
        setQPartName('');
        if (onItemCreated) onItemCreated();
      } else {
        setErrorMessage(data.error || 'خطا در ثبت کالا');
      }
    } catch {
      setErrorMessage('خطا در ارتباط با سرور');
    } finally {
      setSubmittingQuick(false);
    }
  };

  const handleQuickCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qCustCode.trim() || !qCustName.trim()) return;
    setSubmittingQuick(true);
    try {
      const res = await fetch('/api/customers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: qCustCode.trim(),
          name: qCustName.trim(),
          contractType: 'خرید قطعات پرسکاری',
        }),
      });
      const data = await res.json();
      if (data.success && data.data) {
        setLocalCustomers(prev => [...prev, data.data]);
        setSelectedCustomerId(data.data.id || data.data.code);
        setIsQuickCustomerOpen(false);
        setQCustCode('');
        setQCustName('');
        if (onItemCreated) onItemCreated();
      } else {
        setErrorMessage(data.error || 'خطا در ثبت مشتری');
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
      const res = await fetch('/api/warehouses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: qWhCode.trim(),
          name: qWhName.trim(),
          type: issuePurpose === 'CUSTOMER_DELIVERY' ? 'FINISHED_GOODS' : 'RAW_MATERIALS',
          locations: ['LOC-01'],
        }),
      });
      const data = await res.json();
      if (data.success && data.data) {
        setLocalWarehouses(prev => [...prev, data.data]);
        setWarehouseId(data.data.id);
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

  const handleQuickCreateContract = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!qCntNumber.trim()) return;
    setSubmittingQuick(true);
    try {
      const res = await fetch('/api/inventory/contracts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contractNumber: qCntNumber.trim(),
          title: qCntTitle.trim() || `قرارداد تحویل قطعات به ${qCntCustomer}`,
          customerName: qCntCustomer.trim() || 'شرکت ساپکو',
          allocatedWeightKg: Number(qCntWeight) || 50000,
          materialGrade: 'DC04',
          ownership: 'COMPANY_OWNED',
          status: 'ACTIVE',
        }),
      });
      const data = await res.json();
      const created = data.contract || data.data;
      if (data.success && created) {
        setLocalContracts(prev => [created, ...prev]);
        setSelectedContractId(created.id);
        setIsQuickContractOpen(false);
        setQCntNumber('');
        setQCntTitle('');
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

  const handleProceedToReview = () => {
    setErrorMessage(null);
    if (requestedQty <= 0) {
      setErrorMessage('لطفاً مقدار یا وزن درخواستی برای خروج از انبار را وارد نمایید.');
      return;
    }
    if (isOverdraft) {
      setErrorMessage(
        `موجودی قابل استفاده این رول/کالا کافی نیست. موجودی قابل استفاده: ${formatNumber(availableToIssue)} ${
          selectedPart?.unit === 'KG' ? 'کیلوگرم' : 'عدد'
        }؛ مقدار درخواست‌شده: ${formatNumber(requestedQty)} ${selectedPart?.unit === 'KG' ? 'کیلوگرم' : 'عدد'}.`
      );
      return;
    }
    setStep(2);
  };

  const handleFinalSubmit = async (autoPost: boolean) => {
    setLoading(true);
    setErrorMessage(null);

    const effectiveWarehouseId = selectedLotBalance?.warehouseId || warehouseId;
    const warehouse = localWarehouses.find(w => w.id === effectiveWarehouseId);
    const targetWh = localWarehouses.find(w => w.id === targetWarehouseId);
    const customer = localCustomers.find(c => c.id === selectedCustomerId || c.code === selectedCustomerId);
    const contract = localContracts.find(c => c.id === selectedContractId);

    const docType =
      issuePurpose === 'CUSTOMER_DELIVERY'
        ? 'DELIVERY_CUSTOMER'
        : issuePurpose === 'SUBCONTRACTOR'
        ? 'TRANSFER'
        : 'ISSUE_RAW_MATERIAL';

    const payload = {
      documentType: docType,
      warehouseId: effectiveWarehouseId,
      warehouseName: warehouse?.name,
      targetWarehouseId: issuePurpose === 'CUSTOMER_DELIVERY' ? undefined : targetWarehouseId || undefined,
      targetWarehouseName: targetWh?.name || (issuePurpose === 'CUSTOMER_DELIVERY' ? `تحویل به ${customer?.name || 'مشتری'}` : undefined),
      ownership: selectedLotBalance?.ownership || 'COMPANY_OWNED',
      contractId: contract?.id || selectedLotBalance?.contractId,
      contractNumber: contract?.contractNumber || selectedLotBalance?.contractNumber,
      referenceType: issuePurpose === 'CUSTOMER_DELIVERY' ? 'SHIPPING_WAYBILL' : 'MANUFACTURING_ORDER',
      referenceNumber: referenceNumber.trim() || undefined,
      autoPost,
      lines: [
        {
          partId: selectedPart?.id || selectedPartId,
          partCode: selectedPart?.code,
          partName: selectedPart?.name,
          lotNumber: selectedLotNumber || undefined,
          heatNumber: selectedLotBalance?.heatNumber,
          ownership: selectedLotBalance?.ownership || 'COMPANY_OWNED',
          contractId: contract?.id || selectedLotBalance?.contractId,
          contractNumber: contract?.contractNumber || selectedLotBalance?.contractNumber,
          locationCode: selectedLotBalance?.locationCode || warehouse?.locations?.[0] || undefined,
          quantity: requestedQty,
          unit: selectedPart?.unit || 'PCS',
          qualityStatus: 'AVAILABLE',
          notes: notes.trim()
            ? `${notes.trim()}${driverName ? ` | راننده: ${driverName}` : ''}${vehiclePlate ? ` | پلاک: ${vehiclePlate}` : ''}`
            : driverName || vehiclePlate
            ? `راننده: ${driverName || '—'} | پلاک: ${vehiclePlate || '—'}`
            : undefined,
        },
      ],
    };

    const res = await onSubmit(payload);
    setLoading(false);

    if (res.success) {
      setStep(1);
      setQuantity('');
      setReferenceNumber('');
      setVehiclePlate('');
      setDriverName('');
      onClose();
    } else {
      setErrorMessage(res.error || 'خطا در صدور حواله خروج از انبار');
    }
  };

  return (
    <>
      <FioriDialog
        isOpen={isOpen}
        onClose={onClose}
        title={
          issuePurpose === 'CUSTOMER_DELIVERY'
            ? 'صدور حواله خروج و تحویل محصول نهایی به مشتری / خودروساز'
            : 'صدور حواله خروج کالا و ارسال رول / متریال به خط تولید'
        }
        subtitle="ثبت بدون وقفه خروج‌ها، ثبت درجا مشتری/کالا/انبار/قرارداد، و کسر هوشمند از کاردکس موجودی"
        icon={<ArrowUpRight className="w-4 h-4" />}
        tone="warning"
        size="xl"
        disableClose={loading}
        footer={
          <div className="w-full flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={loading}
                className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
              >
                انصراف
              </button>
              {step === 2 && (
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  disabled={loading}
                  className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
                >
                  بازگشت
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {step === 1 ? (
                <button
                  type="button"
                  onClick={handleProceedToReview}
                  disabled={requestedQty <= 0 || isOverdraft}
                  className="sap-btn-emphasized px-5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <span>پیش‌نمایش حواله خروج</span>
                  <ArrowLeft className="w-4 h-4" />
                </button>
              ) : (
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
                    <span>{loading ? 'در حال خروج...' : 'ثبت قطعی و کسر از کاردکس'}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        }
      >
        {/* Stepper */}
        <div className="-mx-4 -mt-3.5 px-4 py-2.5 bg-[var(--fiori-bg-subtle)] border-b border-[var(--fiori-border-subtle)] flex items-center gap-4 text-xs mb-3">
          <div className={`flex items-center gap-2 font-semibold ${step === 1 ? 'text-[var(--fiori-brand)]' : 'text-[var(--fiori-positive)]'}`}>
            <span
              className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] ${
                step === 1 ? 'bg-[var(--fiori-brand)] text-white' : 'bg-[var(--fiori-positive)] text-white'
              }`}
            >
              ۱
            </span>
            <span>انتخاب هدف خروج، کالا و مقدار</span>
          </div>
          <span className="text-[var(--fiori-border-default)]">───</span>
          <div className={`flex items-center gap-2 font-semibold ${step === 2 ? 'text-[var(--fiori-brand)]' : 'text-[var(--fiori-text-secondary)]'}`}>
            <span
              className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] ${
                step === 2
                  ? 'bg-[var(--fiori-brand)] text-white'
                  : 'bg-[var(--fiori-bg-surface)] border border-[var(--fiori-border-default)] text-[var(--fiori-text-secondary)]'
              }`}
            >
              ۲
            </span>
            <span>پیش‌نمایش و ثبت قطعی / موقت</span>
          </div>
        </div>

        <div className="space-y-4 text-xs">
          {isAiPrefilled && (
            <FioriMessageStrip
              tone="warning"
              icon={<Sparkles className="w-4 h-4 shrink-0" />}
              title="پیش‌نویس خودکار توسط دستیار"
              actions={<FioriObjectStatus tone="critical" label="آماده تایید" />}
            >
              مقادیر کالا، مقدار خروج و انبارها پر شده است. لطفاً بررسی و تایید بفرمایید.
            </FioriMessageStrip>
          )}

          {errorMessage && (
            <FioriMessageStrip tone="error">{errorMessage}</FioriMessageStrip>
          )}

          {step === 1 ? (
            <div className="space-y-4">
              {/* Purpose Selection Bar */}
              <div>
                <label className="block text-[var(--fiori-text-primary)] font-semibold mb-2">
                  ۱. نوع عملیات خروج از انبار را انتخاب کنید <span className="text-[var(--fiori-negative)]">*</span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {[
                    { id: 'PRODUCTION_LINE', label: 'ارسال مواد و رول به خط تولید', desc: 'خروج ورق، پیچ، مهره، لاستیک جهت مصرف در سالن پرس و مونتاژ' },
                    { id: 'CUSTOMER_DELIVERY', label: 'تحویل محصول نهایی به مشتری', desc: 'ارسال قطعات پرسکاری و مجموعه‌های نهایی به ساپکو، سایپا و...' },
                    { id: 'SUBCONTRACTOR', label: 'ارسال به پیمانکار بیرونی', desc: 'خروج کالا برای عملیات آبکاری، رنگ یا پوشش‌دهی بیرون کارخانه' },
                  ].map(p => {
                    const active = issuePurpose === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setIssuePurpose(p.id as any)}
                        className={`p-3 rounded-[var(--fiori-radius-md)] border text-right transition-all cursor-pointer ${
                          active
                            ? 'bg-[var(--fiori-brand-bg)] text-[var(--fiori-text-primary)] border-[var(--fiori-brand)] shadow-xs'
                            : 'bg-[var(--fiori-bg-subtle)] hover:bg-[var(--fiori-bg-hover)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)]'
                        }`}
                      >
                        <div className={`font-semibold text-xs ${active ? 'text-[var(--fiori-brand)]' : ''}`}>{p.label}</div>
                        <div className="text-[11px] mt-1 text-[var(--fiori-text-secondary)]">{p.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Warehouse & Customer Select Row */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-[var(--fiori-border-subtle)]">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[var(--fiori-text-secondary)] font-semibold">
                      انبار مبدا خروج <span className="text-[var(--fiori-negative)]">*</span>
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
                    onChange={e => setWarehouseId(e.target.value)}
                    className="fiori-input w-full"
                  >
                    {localWarehouses.map(w => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.code})
                      </option>
                    ))}
                  </select>
                </div>

                {issuePurpose === 'CUSTOMER_DELIVERY' ? (
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[var(--fiori-text-secondary)] font-semibold">
                        مشتری / خودروساز تحویل‌گیرنده <span className="text-[var(--fiori-negative)]">*</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => setIsQuickCustomerOpen(true)}
                        className="text-[var(--fiori-positive)] hover:underline font-semibold text-[11px] flex items-center gap-0.5 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        <span>مشتری جدید</span>
                      </button>
                    </div>
                    <select
                      value={selectedCustomerId}
                      onChange={e => setSelectedCustomerId(e.target.value)}
                      className="fiori-input w-full font-semibold"
                    >
                      {localCustomers.map(c => (
                        <option key={c.id || c.code} value={c.id || c.code}>
                          {c.name} ({c.code})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                      انبار مقصد تحویل <span className="text-[var(--fiori-negative)]">*</span>
                    </label>
                    <select
                      value={targetWarehouseId}
                      onChange={e => setTargetWarehouseId(e.target.value)}
                      className="fiori-input w-full"
                    >
                      {localWarehouses
                        .filter(w => w.id !== warehouseId)
                        .map(w => (
                          <option key={w.id} value={w.id}>
                            {w.name} ({w.code})
                          </option>
                        ))}
                    </select>
                  </div>
                )}

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-[var(--fiori-text-secondary)] font-semibold">
                      {issuePurpose === 'CUSTOMER_DELIVERY'
                        ? 'شماره حواله خروج / بارنامه'
                        : 'شماره دستور ساخت (MO)'}
                    </label>
                  </div>
                  <input
                    type="text"
                    value={referenceNumber}
                    onChange={e => setReferenceNumber(e.target.value)}
                    placeholder={issuePurpose === 'CUSTOMER_DELIVERY' ? 'شماره بارنامه یا حواله خروج...' : 'شماره دستور ساخت فعال (MO)...'}
                    className="fiori-input w-full fiori-ltr-code font-mono font-bold"
                  />
                  {issuePurpose !== 'CUSTOMER_DELIVERY' && activeMoNumbers.length > 0 && (
                    <div className="flex items-center gap-1.5 mt-1.5 flex-wrap text-[10px]">
                      <span className="text-[var(--fiori-text-secondary)]">دستورات فعال:</span>
                      {activeMoNumbers.map(moCode => (
                        <button
                          key={moCode}
                          type="button"
                          onClick={() => setReferenceNumber(moCode)}
                          className={`px-2 py-0.5 rounded-[var(--fiori-radius-sm)] font-mono border cursor-pointer ${
                            referenceNumber === moCode
                              ? 'bg-[var(--fiori-brand)] text-white border-[var(--fiori-brand)] font-semibold'
                              : 'bg-[var(--fiori-bg-subtle)] text-[var(--fiori-text-primary)] border-[var(--fiori-border-default)] hover:bg-[var(--fiori-brand-bg)]'
                          }`}
                        >
                          {moCode}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Contract & Part Selection Row */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="md:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[var(--fiori-text-secondary)] font-semibold">
                      {issuePurpose === 'CUSTOMER_DELIVERY'
                        ? 'جستجو و انتخاب محصول نهایی / مجموعه جهت تحویل'
                        : 'جستجو و انتخاب کالا / ورق / قطعه مورد نیاز'}{' '}
                      <span className="text-[var(--fiori-negative)]">*</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setIsQuickPartOpen(true)}
                      className="text-[var(--fiori-positive)] hover:underline font-semibold text-[11px] flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      <span>تعریف سریع کالا جدید</span>
                    </button>
                  </div>
                  <SearchableSelect
                    value={selectedPartId}
                    onChange={val => setSelectedPartId(val)}
                    placeholder="جستجو با نام، کد کالا، گرید ورق یا ابعاد..."
                    searchPlaceholder="تایپ نام یا کد ورق / کالا (مثلاً DC01A یا 1140)..."
                    options={eligibleParts.map(p => {
                      const partStock = balances
                        .filter(b => b.partId === p.id || b.partCode === p.code)
                        .reduce((s, b) => s + b.availableQty, 0);
                      return {
                        value: p.id,
                        label: `${p.name} (${p.code})`,
                        sublabel: `واحد: ${p.unit === 'KG' ? 'کیلوگرم' : 'عدد'}${
                          p.materialGrade ? ` • گرید: ${p.materialGrade}` : ''
                        }`,
                        badge: `موجودی: ${formatNumber(partStock)} ${p.unit === 'KG' ? 'kg' : 'عدد'}`,
                      };
                    })}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[var(--fiori-text-secondary)] font-semibold">
                      قرارداد مرتبط (قابل حذف)
                    </label>
                    <div className="flex items-center gap-2">
                      {selectedContractId && (
                        <button
                          type="button"
                          onClick={() => setSelectedContractId('')}
                          className="text-[var(--fiori-negative)] font-semibold text-[10px] bg-[var(--fiori-negative-bg)] px-1.5 py-0.5 rounded-[var(--fiori-radius-sm)] border border-[var(--fiori-negative-border)] cursor-pointer"
                        >
                          حذف قرارداد
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setIsQuickContractOpen(true)}
                        className="text-[var(--fiori-positive)] hover:underline font-semibold text-[11px] flex items-center gap-0.5 cursor-pointer"
                      >
                        <Plus className="w-3 h-3" />
                        <span>جدید</span>
                      </button>
                    </div>
                  </div>
                  <select
                    value={selectedContractId}
                    onChange={e => setSelectedContractId(e.target.value)}
                    className="fiori-input w-full font-mono"
                  >
                    <option value="">-- بدون قرارداد / آزاد --</option>
                    {localContracts.map(cnt => (
                      <option key={cnt.id} value={cnt.id}>
                        {cnt.contractNumber} ({cnt.customerName || 'ساپکو'})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Select Specific Coil-Pack / Lot */}
              <div>
                <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                  انتخاب کویل‌پک / پالت / بچ موجود در انبار <span className="text-[var(--fiori-negative)]">*</span>
                  <ContextualHelp
                    title="انتخاب کویل‌پک / پالت"
                    description="فهرست رول‌ها یا پالت‌هایی که هم‌اکنون در انبار موجودی آزاد دارند."
                    whyNeeded="برای کسر دقیق از همان بسته و به‌روزرسانی کاردکس."
                    mandatory
                  />
                </label>
                {availableLots.length === 0 ? (
                  <FioriMessageStrip tone="warning" compact>
                    در حال حاضر هیچ موجودی آزادی از این کالا در انبار وجود ندارد.
                  </FioriMessageStrip>
                ) : (
                  <select
                    value={selectedLotNumber}
                    onChange={e => setSelectedLotNumber(e.target.value)}
                    className="fiori-input w-full font-mono font-bold"
                  >
                    {availableLots.map(lot => (
                      <option key={lot.id} value={lot.lotNumber || ''}>
                        کویل/بچ: {lot.lotNumber || 'عمومی'} | موجودی آزاد: {formatNumber(lot.availableQty)}{' '}
                        {lot.unit === 'KG' ? 'کیلوگرم' : 'عدد'} | انبار: {lot.warehouseName} | مالکیت:{' '}
                        {lot.ownership === 'SAPCO_SUPPLIER_OWNED' ? 'امانی ساپکو' : 'ملکی کارخانه'}
                        {lot.contractNumber ? ` | قرارداد: ${lot.contractNumber}` : ''}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Eligible Stock Details Card */}
              {selectedLotBalance && (
                <div className="bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-3 grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <div>
                    <span className="text-[11px] text-[var(--fiori-text-secondary)] block">بچ / کویل‌پک انتخابی</span>
                    <strong className="fiori-ltr-code font-mono text-[var(--fiori-text-primary)] mt-0.5 block">
                      {selectedLotBalance.lotNumber || 'عمومی'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[11px] text-[var(--fiori-positive)] block">آزاد مجاز (Unrestricted)</span>
                    <strong className="font-mono text-[var(--fiori-positive)] text-sm mt-0.5 block tabular-nums">
                      {formatNumber(selectedLotBalance.unrestrictedQty ?? selectedLotBalance.availableQty)} {selectedLotBalance.unit === 'KG' ? 'kg' : 'عدد'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[11px] text-[var(--fiori-critical)] block">قرنطینه / مسدود (قفل)</span>
                    <strong className="font-mono text-[var(--fiori-negative)] mt-0.5 block tabular-nums">
                      {formatNumber((selectedLotBalance.qualityInspectionQty || 0) + (selectedLotBalance.blockedQty || 0))} {selectedLotBalance.unit === 'KG' ? 'kg' : 'عدد'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[11px] text-[var(--fiori-text-secondary)] block">نوع مالکیت</span>
                    <strong className="text-[var(--fiori-text-primary)] mt-0.5 block">
                      {selectedLotBalance.ownership === 'SAPCO_SUPPLIER_OWNED' ? 'امانی ساپکو' : 'ملکی کارخانه'}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[11px] text-[var(--fiori-text-secondary)] block">شماره قرارداد کویل</span>
                    <strong className="fiori-ltr-code font-mono text-[var(--fiori-text-primary)] mt-0.5 block">
                      {selectedLotBalance.contractNumber || 'آزاد / عمومی'}
                    </strong>
                  </div>
                </div>
              )}

              {/* Quantity & Weight */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                    مقدار / وزن درخواستی جهت خروج ({selectedPart?.unit === 'KG' ? 'کیلوگرم' : 'عدد'}){' '}
                    <span className="text-[var(--fiori-negative)]">*</span>
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={quantity}
                    onChange={e => {
                      setQuantity(e.target.value);
                      if (errorMessage) setErrorMessage(null);
                    }}
                    placeholder="مثلاً 500"
                    className={`fiori-input w-full font-mono font-bold ${
                      isOverdraft && requestedQty > 0
                        ? '!border-[var(--fiori-negative)] !bg-[var(--fiori-negative-bg)] !text-[var(--fiori-negative)]'
                        : ''
                    }`}
                  />
                  {isOverdraft && requestedQty > 0 && (
                    <p className="mt-1 text-[11px] font-semibold text-[var(--fiori-negative)]">
                      مقدار واردشده از سقف موجودی آزاد (Unrestricted: {formatNumber(availableToIssue)}) بیشتر است و امکان صدور ندارد.
                    </p>
                  )}
                  <div className="mt-2 p-2.5 rounded-[var(--fiori-radius-md)] bg-[var(--fiori-positive-bg)] border border-[var(--fiori-positive-border)] flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="text-[var(--fiori-positive)]">
                      <span>سقف موجودی آزاد (Unrestricted): </span>
                      <strong className="font-mono text-xs tabular-nums">
                        {formatNumber(totalAvailableInWarehouse)} {selectedPart?.unit === 'KG' ? 'کیلوگرم' : 'عدد'}
                      </strong>
                      {selectedLotBalance && (
                        <span className="text-[var(--fiori-text-primary)] mr-1.5">
                          (بچ انتخابی:{' '}
                          <strong className="font-mono">{formatNumber(selectedLotBalance.availableQty)}</strong>{' '}
                          {selectedPart?.unit === 'KG' ? 'kg' : 'عدد'})
                        </span>
                      )}
                    </div>
                    {availableToIssue > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuantity(String(availableToIssue));
                          if (errorMessage) setErrorMessage(null);
                        }}
                        className="fiori-btn-positive px-2 py-0.5 text-[10px] cursor-pointer"
                      >
                        انتخاب سقف آزاد ({formatNumber(availableToIssue)})
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                    معادل وزنی کل (کیلوگرم)
                  </label>
                  <div className="bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] px-3.5 py-2 text-[var(--fiori-text-primary)] font-mono font-bold text-sm tabular-nums">
                    {formatWeightKg(calculatedWeightKg)}
                  </div>
                </div>
              </div>

              {/* Vehicle & Shipping info for Customer Delivery */}
              {issuePurpose === 'CUSTOMER_DELIVERY' && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 bg-[var(--fiori-brand-bg)] p-3.5 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-brand-border)]">
                  <div>
                    <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">نام راننده و ناوگان حمل</label>
                    <input
                      type="text"
                      value={driverName}
                      onChange={e => setDriverName(e.target.value)}
                      placeholder="آقای احمدی - باربری کوثر"
                      className="fiori-input w-full"
                    />
                  </div>
                  <div>
                    <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">شماره پلاک خودروی حمل</label>
                    <input
                      type="text"
                      value={vehiclePlate}
                      onChange={e => setVehiclePlate(e.target.value)}
                      placeholder="۶۸ ب ۴۴۱ ایران ۵۵"
                      className="fiori-input w-full font-mono"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">توضیحات و ملاحظات خروج</label>
                <input
                  type="text"
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="شماره پالت، بسته‌بندی، تحویل‌گیرنده..."
                  className="fiori-input w-full"
                />
              </div>
            </div>
          ) : (
            /* STEP 2: Review & Confirm */
            <div className="bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] p-4 space-y-3.5 text-xs">
              <div className="flex items-center gap-2 text-[var(--fiori-text-primary)] font-semibold text-sm border-b border-[var(--fiori-border-subtle)] pb-2.5">
                <FileText className="w-4 h-4 text-[var(--fiori-critical)]" />
                <span>پیش‌نمایش حواله خروج پیش از ثبت قطعی</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sap-card p-3">
                  <span className="text-[var(--fiori-text-secondary)] block">هدف و انبار مبدا:</span>
                  <strong className="text-[var(--fiori-text-primary)] mt-1 block">
                    {issuePurpose === 'CUSTOMER_DELIVERY' ? 'تحویل به مشتری' : 'ارسال به تولید'} — {localWarehouses.find(w => w.id === warehouseId)?.name}
                  </strong>
                </div>

                {issuePurpose === 'CUSTOMER_DELIVERY' ? (
                  <div className="bg-[var(--fiori-brand-bg)] p-3 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-brand-border)]">
                    <span className="text-[var(--fiori-brand)] block">مشتری تحویل‌گیرنده:</span>
                    <strong className="text-[var(--fiori-text-primary)] font-semibold mt-1 block">
                      {localCustomers.find(c => c.id === selectedCustomerId || c.code === selectedCustomerId)?.name || 'مشتری'}
                    </strong>
                  </div>
                ) : (
                  <div className="sap-card p-3">
                    <span className="text-[var(--fiori-text-secondary)] block">ایستگاه مقصد:</span>
                    <strong className="text-[var(--fiori-text-primary)] mt-1 block">{targetWarehouseId}</strong>
                  </div>
                )}

                <div className="sap-card p-3">
                  <span className="text-[var(--fiori-text-secondary)] block">کالا / محصول:</span>
                  <strong className="text-[var(--fiori-text-primary)] mt-1 block">
                    {selectedPart?.name} ({selectedPart?.code})
                  </strong>
                </div>

                <div className="bg-[var(--fiori-critical-bg)] p-3 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-critical-border)]">
                  <span className="text-[var(--fiori-critical)] block">مقدار / وزن خروجی:</span>
                  <strong className="text-[var(--fiori-critical)] font-mono text-sm mt-1 block tabular-nums">
                    {formatNumber(requestedQty)} {selectedPart?.unit === 'KG' ? 'کیلوگرم' : 'عدد'} ({formatWeightKg(calculatedWeightKg)})
                  </strong>
                </div>

                <div className="sap-card p-3">
                  <span className="text-[var(--fiori-text-secondary)] block">بچ / کویل‌پک:</span>
                  <strong className="fiori-ltr-code text-[var(--fiori-text-primary)] font-mono mt-1 block">{selectedLotNumber || 'عمومی'}</strong>
                </div>

                {referenceNumber && (
                  <div className="sap-card p-3">
                    <span className="text-[var(--fiori-text-secondary)] block">شماره ارجاع / بارنامه:</span>
                    <strong className="fiori-ltr-code text-[var(--fiori-text-primary)] font-mono mt-1 block">{referenceNumber}</strong>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </FioriDialog>

      {/* QUICK PART CREATION SUB-MODAL */}
      <FioriDialog
        isOpen={isQuickPartOpen}
        onClose={() => setIsQuickPartOpen(false)}
        title="تعریف سریع کالا / محصول جدید (درجا)"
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
              form="quick-issue-part-form"
              disabled={submittingQuick}
              className="fiori-btn-positive px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submittingQuick ? 'در حال ثبت...' : 'ثبت و انتخاب کالا'}
            </button>
          </div>
        }
      >
        <form id="quick-issue-part-form" onSubmit={handleQuickCreatePart} className="space-y-3 text-xs">
          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">کد کالا *</label>
            <input
              type="text"
              required
              placeholder="مثلاً PRT-FG-102"
              value={qPartCode}
              onChange={e => setQPartCode(e.target.value)}
              className="fiori-input w-full fiori-ltr-code font-mono"
            />
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">نام کالا / شرح قطعه *</label>
            <input
              type="text"
              required
              placeholder="مثلاً مجموعه رام زیر موتور پژو ۲۰۶"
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
                <option value="FINISHED_GOOD">محصول نهایی</option>
                <option value="WIP_PART">نیم‌ساخته (WIP)</option>
                <option value="RAW_MATERIAL">ماده اولیه (ورق/پیچ/لاستیک)</option>
              </select>
            </div>
            <div>
              <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">واحد سنجش</label>
              <select
                value={qPartUnit}
                onChange={e => setQPartUnit(e.target.value)}
                className="fiori-input w-full"
              >
                <option value="PCS">عدد (PCS)</option>
                <option value="KG">کیلوگرم (KG)</option>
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
        </form>
      </FioriDialog>

      {/* QUICK CUSTOMER CREATION SUB-MODAL */}
      <FioriDialog
        isOpen={isQuickCustomerOpen}
        onClose={() => setIsQuickCustomerOpen(false)}
        title="تعریف سریع مشتری / خودروساز جدید (درجا)"
        icon={<Truck className="w-4 h-4" />}
        tone="positive"
        size="sm"
        disableClose={submittingQuick}
        footer={
          <div className="w-full flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setIsQuickCustomerOpen(false)}
              className="sap-btn-standard px-3 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="quick-issue-customer-form"
              disabled={submittingQuick}
              className="fiori-btn-positive px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submittingQuick ? 'در حال ثبت...' : 'ثبت و انتخاب مشتری'}
            </button>
          </div>
        }
      >
        <form id="quick-issue-customer-form" onSubmit={handleQuickCreateCustomer} className="space-y-3 text-xs">
          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">کد مشتری *</label>
            <input
              type="text"
              required
              placeholder="مثلاً CUST-BAHMAN"
              value={qCustCode}
              onChange={e => setQCustCode(e.target.value)}
              className="fiori-input w-full fiori-ltr-code font-mono"
            />
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">نام مشتری / خودروساز *</label>
            <input
              type="text"
              required
              placeholder="مثلاً شرکت بهمن موتور / سازه‌گستر"
              value={qCustName}
              onChange={e => setQCustName(e.target.value)}
              className="fiori-input w-full"
            />
          </div>
        </form>
      </FioriDialog>

      {/* QUICK WAREHOUSE CREATION SUB-MODAL */}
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
              form="quick-issue-warehouse-form"
              disabled={submittingQuick}
              className="fiori-btn-positive px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submittingQuick ? 'در حال ثبت...' : 'ثبت و انتخاب انبار'}
            </button>
          </div>
        }
      >
        <form id="quick-issue-warehouse-form" onSubmit={handleQuickCreateWarehouse} className="space-y-3 text-xs">
          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">کد انبار *</label>
            <input
              type="text"
              required
              placeholder="مثلاً WH-FG-02"
              value={qWhCode}
              onChange={e => setQWhCode(e.target.value)}
              className="fiori-input w-full fiori-ltr-code font-mono"
            />
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">نام انبار *</label>
            <input
              type="text"
              required
              placeholder="مثلاً انبار شماره ۲ محصول نهایی"
              value={qWhName}
              onChange={e => setQWhName(e.target.value)}
              className="fiori-input w-full"
            />
          </div>
        </form>
      </FioriDialog>

      {/* QUICK CONTRACT CREATION SUB-MODAL */}
      <FioriDialog
        isOpen={isQuickContractOpen}
        onClose={() => setIsQuickContractOpen(false)}
        title="تعریف سریع قرارداد جدید (درجا)"
        icon={<FileText className="w-4 h-4" />}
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
              form="quick-issue-contract-form"
              disabled={submittingQuick}
              className="fiori-btn-positive px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
            >
              {submittingQuick ? 'در حال ثبت...' : 'ثبت و انتخاب قرارداد'}
            </button>
          </div>
        }
      >
        <form id="quick-issue-contract-form" onSubmit={handleQuickCreateContract} className="space-y-3 text-xs">
          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">شماره قرارداد *</label>
            <input
              type="text"
              required
              placeholder="مثلاً CNT-SAPCO-1404-02 یا CNT-SAIPA-101"
              value={qCntNumber}
              onChange={e => setQCntNumber(e.target.value)}
              className="fiori-input w-full fiori-ltr-code font-mono"
            />
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">نام مشتری / طرف قرارداد *</label>
            <input
              type="text"
              required
              placeholder="شرکت ساپکو / سازه‌گستر سایپا"
              value={qCntCustomer}
              onChange={e => setQCntCustomer(e.target.value)}
              className="fiori-input w-full"
            />
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">عنوان قرارداد</label>
            <input
              type="text"
              placeholder="تحویل قطعات پرسی و مجموعه‌ها"
              value={qCntTitle}
              onChange={e => setQCntTitle(e.target.value)}
              className="fiori-input w-full"
            />
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">سهمیه وزنی (کیلوگرم)</label>
            <input
              type="number"
              value={qCntWeight}
              onChange={e => setQCntWeight(e.target.value)}
              className="fiori-input w-full font-mono"
            />
          </div>
        </form>
      </FioriDialog>
    </>
  );
};
