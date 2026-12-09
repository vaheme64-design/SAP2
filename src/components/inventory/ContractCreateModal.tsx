import React, { useState, useEffect } from 'react';
import {
  X,
  FileSignature,
  Layers,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Building2,
  Calendar,
  Scale,
  PackageCheck,
  Package,
} from 'lucide-react';
import {
  SapcoContract,
  ContractCommercialLine,
  Part,
  PhysicalCoil,
  StockOwnership,
  CustomerDefinition,
} from '../../types/inventory';
import { formatNumber, toPersianDigits } from '../../utils/formatters';
import { QuickEntryModals, QuickCreateEntityType } from '../common/QuickEntryModals';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { SearchableSelect } from '../common/SearchableSelect';
import {
  FioriDialog,
  FioriIconTabBar,
  FioriMessageStrip,
  FioriObjectStatus,
} from '../fiori/ui';

interface ContractCreateModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (newContract: SapcoContract) => void;
  parts: Part[];
  coils?: PhysicalCoil[];
  currentUser?: { uid: string; displayName: string };
  defaultPart?: Part | null;
  defaultOwnership?: StockOwnership;
  defaultMaterialGrade?: string;
}

export const ContractCreateModal: React.FC<ContractCreateModalProps> = ({
  isOpen,
  onClose,
  onSuccess,
  parts: initialParts,
  coils: initialCoils = [],
  currentUser = { uid: 'system', displayName: 'کاربر سیستم' },
  defaultPart = null,
  defaultOwnership,
  defaultMaterialGrade,
}) => {
  const [localParts, setLocalParts] = useState<Part[]>(initialParts);
  const [localCoils, setLocalCoils] = useState<PhysicalCoil[]>(initialCoils);
  const [localCustomers, setLocalCustomers] = useState<CustomerDefinition[]>([]);
  const [activeQuickModal, setActiveQuickModal] = useState<QuickCreateEntityType | null>(null);
  const [quickPartDefaultCat, setQuickPartDefaultCat] = useState<'RAW_MATERIAL' | 'FINISHED_GOOD'>('RAW_MATERIAL');

  useEffect(() => {
    setLocalParts(initialParts);
  }, [initialParts]);

  useEffect(() => {
    setLocalCoils(initialCoils);
  }, [initialCoils]);

  useEffect(() => {
    if (isOpen) {
      fetch('/api/customers')
        .then(r => r.json())
        .then(res => {
          if (res?.success && Array.isArray(res.data)) {
            setLocalCustomers(res.data);
          }
        })
        .catch(() => {});
      if (initialCoils.length === 0) {
        fetch('/api/inventory/coils')
          .then(r => r.json())
          .then(res => {
            const list = Array.isArray(res?.coils) ? res.coils : Array.isArray(res?.data) ? res.data : [];
            if (list.length > 0) setLocalCoils(list);
          })
          .catch(() => {});
      }
    }
  }, [isOpen, initialCoils.length]);

  const [contractNumber, setContractNumber] = useState('');
  const [title, setTitle] = useState('');
  const [primaryPartId, setPrimaryPartId] = useState<string>(defaultPart?.id || '');
  const [customerName, setCustomerName] = useState('شرکت ساپکو');
  const [contractType, setContractType] = useState<'HYBRID' | 'SAPCO_CONSIGNMENT' | 'CUSTOMER_SUPPLIED' | 'PRODUCT_DELIVERY'>('HYBRID');
  const [ownership, setOwnership] = useState<StockOwnership>('SAPCO_SUPPLIER_OWNED');
  const [materialGrade, setMaterialGrade] = useState('DC04');
  const [allocatedWeightKg, setAllocatedWeightKg] = useState<number>(100000);
  const [openingBalanceKg, setOpeningBalanceKg] = useState<number>(0);
  const [startDate, setStartDate] = useState(new Date().toISOString().split('T')[0]);
  const [endDate, setEndDate] = useState(
    new Date(Date.now() + 120 * 24 * 3600 * 1000).toISOString().split('T')[0]
  );
  const [notes, setNotes] = useState('');

  // Commercial Lines
  const [commercialLines, setCommercialLines] = useState<
    Array<{
      id: string;
      lineType: 'CUSTOMER_SUPPLIED_MATERIAL' | 'FINISHED_PRODUCT_DELIVERY';
      partId?: string;
      partCode: string;
      partName: string;
      contractQty: number;
      contractWeightKg: number;
      unit: string;
      notes?: string;
    }>
  >([]);

  // Initial Selected Coils
  const [selectedCoilAllocations, setSelectedCoilAllocations] = useState<
    Array<{
      coilId: string;
      coilPackNumber: string;
      allocatedWeightKg: number;
      remainingWeightKg: number;
      thicknessMm: number;
      widthMm: number;
      materialGrade: string;
    }>
  >([]);

  const [activeTab, setActiveTab] = useState<'BASE' | 'MATERIALS' | 'PRODUCTS' | 'COILS'>('BASE');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const coils = localCoils;

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    if (defaultOwnership) setOwnership(defaultOwnership);
    if (defaultMaterialGrade) {
      setMaterialGrade(defaultMaterialGrade);
    } else if (defaultPart?.materialGrade) {
      setMaterialGrade(defaultPart.materialGrade);
    }
    if (defaultPart) {
      setPrimaryPartId(defaultPart.id);
      setTitle(prev => prev.trim() ? prev : `قرارداد تأمین / تحویل ${defaultPart.name} (${defaultPart.code})`);
      setCommercialLines(prev => {
        if (prev.length > 0) return prev;
        const isRaw = defaultPart.category === 'RAW_MATERIAL';
        return [
          {
            id: `CML-INIT-${Date.now()}`,
            lineType: isRaw ? 'CUSTOMER_SUPPLIED_MATERIAL' : 'FINISHED_PRODUCT_DELIVERY',
            partId: defaultPart.id,
            partCode: defaultPart.code,
            partName: defaultPart.name,
            contractQty: defaultPart.unit === 'KG' ? 25000 : 5000,
            contractWeightKg:
              defaultPart.unit === 'KG'
                ? 25000
                : Number(((defaultPart.weightPerUnitKg || 1) * 5000).toFixed(2)),
            unit: defaultPart.unit || 'PCS',
            notes: isRaw ? 'قلم تأمینی انتخاب‌شده از فرم رسید' : 'تعهد قطعه انتخاب‌شده از فرم رسید',
          },
        ];
      });
    } else {
      setPrimaryPartId('');
    }
  }, [isOpen, defaultPart, defaultOwnership, defaultMaterialGrade]);

  const handleSelectPrimaryPart = (partId: string) => {
    setPrimaryPartId(partId);
    const chosen = localParts.find(p => p.id === partId);
    if (!chosen) return;
    if (chosen.materialGrade) {
      setMaterialGrade(chosen.materialGrade);
    }
    setTitle(prev =>
      !prev.trim() || prev.startsWith('قرارداد تأمین / تحویل ')
        ? `قرارداد تأمین / تحویل ${chosen.name} (${chosen.code})`
        : prev
    );
    const isRaw = chosen.category === 'RAW_MATERIAL';
    const nextLineType = isRaw ? 'CUSTOMER_SUPPLIED_MATERIAL' : 'FINISHED_PRODUCT_DELIVERY';
    setCommercialLines(prev => {
      const existingIdx = prev.findIndex(l => l.id.startsWith('CML-INIT-'));
      const newLine = {
        id: existingIdx >= 0 ? prev[existingIdx].id : `CML-INIT-${Date.now()}`,
        lineType: nextLineType as 'CUSTOMER_SUPPLIED_MATERIAL' | 'FINISHED_PRODUCT_DELIVERY',
        partId: chosen.id,
        partCode: chosen.code,
        partName: chosen.name,
        contractQty: chosen.unit === 'KG' ? 25000 : 5000,
        contractWeightKg:
          chosen.unit === 'KG'
            ? 25000
            : Number(((chosen.weightPerUnitKg || 1) * 5000).toFixed(2)),
        unit: chosen.unit || 'PCS',
        notes: isRaw ? 'قلم اصلی قرارداد (ماده/ورق)' : 'قطعه اصلی قرارداد',
      };
      if (existingIdx >= 0) {
        return prev.map((l, idx) => (idx === existingIdx ? newLine : l));
      }
      if (prev.some(l => l.partId === chosen.id)) {
        return prev;
      }
      return [newLine, ...prev];
    });
  };

  if (!isOpen) return null;

  // Add a customer material line (sheet metal, fastener, rubber)
  const handleAddMaterialLine = () => {
    const rawParts = localParts.filter(p => p.category === 'RAW_MATERIAL');
    const defaultPart = rawParts[0] || localParts[0];
    setCommercialLines(prev => [
      ...prev,
      {
        id: `CML-${Date.now()}-${prev.length + 1}`,
        lineType: 'CUSTOMER_SUPPLIED_MATERIAL',
        partId: defaultPart?.id,
        partCode: defaultPart?.code || '',
        partName: defaultPart?.name || '',
        contractQty: defaultPart?.unit === 'KG' ? 25000 : 10000,
        contractWeightKg: defaultPart?.unit === 'KG' ? 25000 : 200,
        unit: defaultPart?.unit || 'KG',
        notes: 'سهمیه ماده/قطعه دریافتی مستقیم از کارفرما',
      },
    ]);
  };

  // Add a product delivery commitment line (bracket, bumper support, fan plate)
  const handleAddProductLine = () => {
    const finishedParts = localParts.filter(p => p.category === 'FINISHED_GOOD');
    const defaultPart = finishedParts[0] || localParts[0];
    setCommercialLines(prev => [
      ...prev,
      {
        id: `CML-${Date.now()}-${prev.length + 1}`,
        lineType: 'FINISHED_PRODUCT_DELIVERY',
        partId: defaultPart?.id,
        partCode: defaultPart?.code || '',
        partName: defaultPart?.name || '',
        contractQty: 5000,
        contractWeightKg: (defaultPart?.weightPerUnitKg || 1) * 5000,
        unit: 'PCS',
        notes: 'تعهد تحویل ماهانه محصول نهایی',
      },
    ]);
  };

  const handleRemoveLine = (id: string) => {
    setCommercialLines(prev => prev.filter(l => l.id !== id));
  };

  const handleUpdateLine = (id: string, updates: Partial<typeof commercialLines[0]>) => {
    setCommercialLines(prev =>
      prev.map(l => {
        if (l.id === id) {
          const updated = { ...l, ...updates };
          // If part changed, update name, code, and default unit
          if (updates.partId && updates.partId !== l.partId) {
            const p = localParts.find(part => part.id === updates.partId);
            if (p) {
              updated.partCode = p.code;
              updated.partName = p.name;
              updated.unit = p.unit;
              updated.contractWeightKg =
                p.unit === 'KG' ? updated.contractQty : Number((updated.contractQty * (p.weightPerUnitKg || 1)).toFixed(2));
            }
          }
          return updated;
        }
        return l;
      })
    );
  };

  // Toggle coil allocation
  const handleToggleCoil = (coil: PhysicalCoil) => {
    setSelectedCoilAllocations(prev => {
      const exists = prev.find(c => c.coilId === coil.coilId);
      if (exists) {
        return prev.filter(c => c.coilId !== coil.coilId);
      } else {
        return [
          ...prev,
          {
            coilId: coil.coilId,
            coilPackNumber: coil.coilPackNumber,
            allocatedWeightKg: coil.remainingWeightKg,
            remainingWeightKg: coil.remainingWeightKg,
            thicknessMm: coil.thicknessMm,
            widthMm: coil.widthMm,
            materialGrade: coil.materialGrade,
          },
        ];
      }
    });
  };

  const handleUpdateCoilWeight = (coilId: string, weight: number) => {
    setSelectedCoilAllocations(prev =>
      prev.map(c => (c.coilId === coilId ? { ...c, allocatedWeightKg: weight } : c))
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!contractNumber.trim()) {
      setError('شماره قرارداد الزامی است.');
      return;
    }
    if (!title.trim()) {
      setError('عنوان قرارداد الزامی است.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const payload = {
        contractNumber: contractNumber.trim(),
        title: title.trim(),
        customerName: customerName.trim(),
        contractType,
        ownership,
        materialGrade,
        allocatedWeightKg: Number(allocatedWeightKg) || 0,
        openingBalanceKg: Number(openingBalanceKg) || 0,
        startDate: new Date(startDate).toISOString(),
        endDate: new Date(endDate).toISOString(),
        notes,
        associatedPartCodes: Array.from(
          new Set(
            [
              localParts.find(p => p.id === primaryPartId)?.code,
              ...commercialLines.map(l => l.partCode),
            ].filter(Boolean)
          )
        ),
        commercialLines: commercialLines.map(l => ({
          id: l.id,
          contractId: contractNumber,
          lineType: l.lineType,
          partId: l.partId,
          partCode: l.partCode,
          partName: l.partName,
          contractQty: Number(l.contractQty),
          contractWeightKg: Number(l.contractWeightKg),
          deliveredOrReceivedQty: 0,
          deliveredOrReceivedKg: 0,
          remainingQty: Number(l.contractQty),
          remainingKg: Number(l.contractWeightKg),
          unit: l.unit,
          notes: l.notes,
        })),
        coils: selectedCoilAllocations.map(c => ({
          coilId: c.coilId,
          coilPackNumber: c.coilPackNumber,
          allocatedWeightKg: Number(c.allocatedWeightKg),
          thicknessMm: c.thicknessMm,
          widthMm: c.widthMm,
          materialGrade: c.materialGrade,
        })),
        createdByUid: currentUser.uid,
        createdByName: currentUser.displayName,
      };

      const res = await fetch('/api/inventory/contracts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'خطا در ثبت قرارداد جدید');
      }

      onSuccess(data.contract);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطای غیرمنتظره در ثبت قرارداد');
    } finally {
      setLoading(false);
    }
  };

  const incomingMaterials = commercialLines.filter(l => l.lineType === 'CUSTOMER_SUPPLIED_MATERIAL');
  const productDeliveries = commercialLines.filter(l => l.lineType === 'FINISHED_PRODUCT_DELIVERY');

  return (
    <>
      <FioriDialog
        isOpen={isOpen}
        onClose={onClose}
        title="ثبت قرارداد جدید و تعهدات تجاری / تأمین مواد"
        subtitle="تعریف قراردادهای تأمین امانی ساپکو، قطعات تأمینی مشتری (ورق، پیچ و مهره، لاستیک) و تعهدات تحویل محصول"
        icon={<FileSignature className="w-5 h-5" />}
        tone="brand"
        size="xl"
        disableClose={loading}
        footer={
          <div className="w-full flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs text-[var(--fiori-text-secondary)]">
              <span>ردیف‌های ماده: {toPersianDigits(incomingMaterials.length)}</span>
              <span>•</span>
              <span>تعهدات محصول: {toPersianDigits(productDeliveries.length)}</span>
              <span>•</span>
              <span>کلاف‌های متصل: {toPersianDigits(selectedCoilAllocations.length)}</span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={loading}
                className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer disabled:opacity-50"
              >
                انصراف
              </button>
              <button
                type="submit"
                form="contract-create-form"
                disabled={loading}
                className="sap-btn-emphasized flex items-center gap-2 px-5 py-1.5 text-xs cursor-pointer disabled:opacity-60"
              >
                {loading ? (
                  <span>در حال ثبت...</span>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    ثبت قطعی قرارداد در سیستم
                  </>
                )}
              </button>
            </div>
          </div>
        }
      >
        {/* Tab Navigation */}
        <FioriIconTabBar
          className="border-t-0 border-b border-[var(--fiori-border-subtle)] -mx-4 px-4 -mt-3.5"
          activeTab={activeTab}
          onChange={id => setActiveTab(id as 'BASE' | 'MATERIALS' | 'PRODUCTS' | 'COILS')}
          tabs={[
            { id: 'BASE', label: '۱. اطلاعات پایه و طرف حساب' },
            {
              id: 'MATERIALS',
              label: '۲. مواد دریافتی از مشتری',
              icon: <Package className="w-3.5 h-3.5" />,
              count: incomingMaterials.length,
              badgeTone: 'brand',
            },
            {
              id: 'PRODUCTS',
              label: '۳. تعهدات تحویل محصول',
              icon: <PackageCheck className="w-3.5 h-3.5" />,
              count: productDeliveries.length,
              badgeTone: 'positive',
            },
            {
              id: 'COILS',
              label: '۴. تخصیص کلاف‌های اولیه',
              icon: <Layers className="w-3.5 h-3.5" />,
              count: selectedCoilAllocations.length,
              badgeTone: 'neutral',
            },
          ]}
        />

        {error && (
          <FioriMessageStrip tone="error" compact>
            {error}
          </FioriMessageStrip>
        )}

        {/* Content */}
        <form id="contract-create-form" onSubmit={handleSubmit} className="space-y-5 pt-1">
          {/* TAB 1: BASE INFO */}
          {activeTab === 'BASE' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">
                  شماره قرارداد <span className="text-[var(--fiori-negative)]">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. CNT-SAPCO-1403-Q4 یا CNT-SAIPA-1404-01"
                  value={contractNumber}
                  onChange={e => setContractNumber(e.target.value)}
                  className="fiori-input w-full px-3 py-1.5 text-xs font-mono text-left"
                  dir="ltr"
                />
                <span className="text-[10px] text-[var(--fiori-text-secondary)] mt-0.5 block">
                  کد یکتای ثبت قرارداد در دفاتر مالی و زنجیره تأمین
                </span>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">
                  عنوان یا موضوع قرارداد <span className="text-[var(--fiori-negative)]">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. تأمین ورق DC04 و مهره جوشی جهت تحویل براکت رام پژو ۲۰۶"
                  value={title}
                  onChange={e => setTitle(e.target.value)}
                  className="fiori-input w-full px-3 py-1.5 text-xs"
                />
              </div>

              <div className="md:col-span-2 p-2.5 rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)]">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold text-[var(--fiori-text-primary)]">
                    نام قطعه / کالای اصلی قرارداد
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickPartDefaultCat('FINISHED_GOOD');
                      setActiveQuickModal('PART');
                    }}
                    className="text-[11px] font-semibold text-[var(--fiori-brand)] hover:underline flex items-center gap-0.5 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>+ تعریف قطعه جدید</span>
                  </button>
                </div>
                <SearchableSelect
                  value={primaryPartId}
                  onChange={handleSelectPrimaryPart}
                  placeholder="جستجو و انتخاب نام قطعه یا ماده اولیه مرتبط با این قرارداد..."
                  searchPlaceholder="جستجو بر اساس نام قطعه، کد کالا یا گرید..."
                  allowClear
                  options={localParts.map(p => ({
                    value: p.id,
                    label: `${p.name} [${p.code}]`,
                    sublabel: `${p.category === 'RAW_MATERIAL' ? 'ماده اولیه / ورق' : p.category === 'WIP_PART' ? 'نیم‌ساخته' : 'محصول نهایی'} · واحد: ${p.unit === 'KG' ? 'کیلوگرم' : 'عدد'}${p.materialGrade ? ` · گرید: ${p.materialGrade}` : ''}`,
                    badge: p.code,
                  }))}
                />
                <span className="text-[10px] text-[var(--fiori-text-secondary)] mt-1 block">
                  قطعه انتخاب‌شده به‌صورت خودکار به ردیف‌های قرارداد (تب ۲ یا ۳) و کدهای مرتبط متصل می‌شود؛ برای قطعات بیشتر می‌توانید از تب‌های ۲ و ۳ استفاده کنید.
                </span>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-medium text-[var(--fiori-text-primary)]">
                    طرف حساب / مشتری / کارفرما <span className="text-[var(--fiori-negative)]">*</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setActiveQuickModal('CUSTOMER')}
                    className="text-[11px] font-semibold text-[var(--fiori-positive)] hover:underline flex items-center gap-0.5 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>+ مشتری جدید</span>
                  </button>
                </div>
                <div className="flex gap-2">
                  {localCustomers.length > 0 && (
                    <select
                      value={customerName}
                      onChange={e => setCustomerName(e.target.value)}
                      className="fiori-input w-1/2 px-2.5 py-1.5 text-xs"
                    >
                      <option value={customerName}>{customerName}</option>
                      {localCustomers.map(c => (
                        <option key={c.id} value={c.name}>
                          {c.name} ({c.code})
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    type="text"
                    required
                    placeholder="e.g. شرکت ساپکو، سازه‌گستر سایپا، ایران‌خودرو"
                    value={customerName}
                    onChange={e => setCustomerName(e.target.value)}
                    className="fiori-input flex-1 px-3 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">نوع ساختار قرارداد</label>
                <select
                  value={contractType}
                  onChange={e => setContractType(e.target.value as any)}
                  className="fiori-input w-full px-3 py-1.5 text-xs"
                >
                  <option value="HYBRID">قرارداد دوطرفه (دریافت مواد/قطعات + تعهد تحویل محصول نهایی)</option>
                  <option value="SAPCO_CONSIGNMENT">تأمین امانی مواد و ورق خام ساپکو (Mobarakeh/SAPCO)</option>
                  <option value="CUSTOMER_SUPPLIED">تأمین قطعات و اتصالات توسط مشتری (پیچ، مهره، لاستیک)</option>
                  <option value="PRODUCT_DELIVERY">صرفاً تعهد تحویل و فروش قطعات نهایی به مشتری</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">نوع مالکیت متریال در انبار</label>
                <select
                  value={ownership}
                  onChange={e => setOwnership(e.target.value as StockOwnership)}
                  className="fiori-input w-full px-3 py-1.5 text-xs"
                >
                  <option value="SAPCO_SUPPLIER_OWNED">امانی تأمین‌کننده (SAPCO_SUPPLIER_OWNED)</option>
                  <option value="CUSTOMER_SUPPLIED">تأمینی مستقیم مشتری (CUSTOMER_SUPPLIED)</option>
                  <option value="COMPANY_OWNED">ملکی کارخانه (COMPANY_OWNED)</option>
                  <option value="THIRD_PARTY_OWNED">شخص ثالث / متفرقه</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">گرید پیش‌فرض فولاد یا مشخصه ماده</label>
                <input
                  type="text"
                  placeholder="e.g. DC04, ST14, DX51D, ST37"
                  value={materialGrade}
                  onChange={e => setMaterialGrade(e.target.value)}
                  className="fiori-input w-full px-3 py-1.5 text-xs font-mono text-left"
                  dir="ltr"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">
                  کل سهمیه وزنی قرارداد (کیلوگرم)
                </label>
                <input
                  type="number"
                  min="0"
                  step="100"
                  value={allocatedWeightKg}
                  onChange={e => setAllocatedWeightKg(Number(e.target.value))}
                  className="fiori-input w-full px-3 py-1.5 text-xs font-mono text-left"
                  dir="ltr"
                />
                <span className="text-[10px] text-[var(--fiori-text-secondary)] mt-0.5 block">
                  معادل {formatNumber(Math.round(allocatedWeightKg / 1000))} تن
                </span>
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">موجودی اول دوره قرارداد (کیلوگرم)</label>
                <input
                  type="number"
                  min="0"
                  value={openingBalanceKg}
                  onChange={e => setOpeningBalanceKg(Number(e.target.value))}
                  className="fiori-input w-full px-3 py-1.5 text-xs font-mono text-left"
                  dir="ltr"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">تاریخ شروع قرارداد</label>
                <JalaliDatePicker
                  value={startDate}
                  onChange={(_, iso) => iso && setStartDate(iso)}
                  placeholder="انتخاب تاریخ شروع..."
                  popupDirection="auto"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">تاریخ انقضا / خاتمه قرارداد</label>
                <JalaliDatePicker
                  value={endDate}
                  onChange={(_, iso) => iso && setEndDate(iso)}
                  placeholder="انتخاب تاریخ خاتمه..."
                  popupDirection="auto"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-xs font-medium text-[var(--fiori-text-primary)] mb-1">توضیحات و ملاحظات قرارداد</label>
                <textarea
                  rows={2}
                  placeholder="ملاحظات بازرگانی، شروط تحویل، تلورانس وزنی باسکول یا درصد ضایعات مجاز..."
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  className="fiori-input w-full px-3 py-1.5 text-xs"
                />
              </div>
            </div>
          )}

          {/* TAB 2: INCOMING MATERIALS */}
          {activeTab === 'MATERIALS' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--fiori-border-subtle)]">
                <div>
                  <h3 className="text-xs font-bold text-[var(--fiori-text-primary)]">مواد و قطعات دریافتی مستقیم از کارفرما / تأمین‌کننده</h3>
                  <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                    ورق‌های کلاف، پیچ و مهره‌های جوشی، ضربه‌گیرهای لاستیکی و سایر اقلامی که ساپکو یا مشتری مستقیماً ارسال می‌کند
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setQuickPartDefaultCat('RAW_MATERIAL');
                      setActiveQuickModal('PART');
                    }}
                    className="sap-btn-standard flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[var(--fiori-positive)]" />
                    <span>+ تعریف ماده/ورق جدید</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleAddMaterialLine}
                    className="sap-btn-emphasized flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    افزودن ردیف ماده/قطعه
                  </button>
                </div>
              </div>

              {incomingMaterials.length === 0 ? (
                <div className="py-8 text-center text-[var(--fiori-text-secondary)] text-xs border border-dashed border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)]">
                  هیچ ردیف ماده‌ای تعریف نشده است. جهت ثبت سهمیه ورق، پیچ و مهره یا لاستیک دکمه بالا را بزنید.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {incomingMaterials.map((line, index) => (
                    <div
                      key={line.id}
                      className="p-3 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] grid grid-cols-1 md:grid-cols-12 gap-3 items-center"
                    >
                      <div className="md:col-span-1 text-center font-mono text-xs text-[var(--fiori-text-secondary)]">
                        #{toPersianDigits(index + 1)}
                      </div>
                      <div className="md:col-span-4">
                        <label className="block text-[10px] text-[var(--fiori-text-secondary)] mb-1">انتخاب کالا / قطعه</label>
                        <SearchableSelect
                          value={line.partId || ''}
                          onChange={val => handleUpdateLine(line.id, { partId: val })}
                          placeholder="جستجو و انتخاب ماده یا قطعه..."
                          searchPlaceholder="جستجو بر اساس کد یا نام کالا..."
                          options={localParts.map(p => ({
                            value: p.id,
                            label: `[${p.code}] ${p.name}`,
                            sublabel: p.unit === 'KG' ? 'واحد: کیلوگرم' : 'واحد: عدد',
                            badge: p.code,
                          }))}
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[10px] text-[var(--fiori-text-secondary)] mb-1">واحد سنجش</label>
                        <select
                          value={line.unit}
                          onChange={e => handleUpdateLine(line.id, { unit: e.target.value as any })}
                          className="fiori-input w-full px-2.5 py-1.5 text-xs"
                        >
                          <option value="KG">کیلوگرم (KG)</option>
                          <option value="PCS">عدد (PCS)</option>
                        </select>
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[10px] text-[var(--fiori-text-secondary)] mb-1">سهمیه قرارداد</label>
                        <input
                          type="number"
                          min="0"
                          value={line.contractQty}
                          onChange={e => handleUpdateLine(line.id, { contractQty: Number(e.target.value) })}
                          className="fiori-input w-full px-2.5 py-1.5 text-xs font-mono text-left"
                          dir="ltr"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[10px] text-[var(--fiori-text-secondary)] mb-1">وزن کل (کیلوگرم)</label>
                        <input
                          type="number"
                          min="0"
                          value={line.contractWeightKg}
                          onChange={e => handleUpdateLine(line.id, { contractWeightKg: Number(e.target.value) })}
                          className="fiori-input w-full px-2.5 py-1.5 text-xs font-mono text-left"
                          dir="ltr"
                        />
                      </div>
                      <div className="md:col-span-1 text-center">
                        <button
                          type="button"
                          onClick={() => handleRemoveLine(line.id)}
                          className="p-1.5 text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] rounded-[var(--fiori-radius-sm)] transition-colors cursor-pointer"
                          title="حذف ردیف"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: PRODUCT DELIVERIES */}
          {activeTab === 'PRODUCTS' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--fiori-border-subtle)]">
                <div>
                  <h3 className="text-xs font-bold text-[var(--fiori-text-primary)]">تعهدات تجاری تحویل محصول تولیدی به مشتری</h3>
                  <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                    قطعات نهایی پرسی و مجموعه‌های مونتاژی که کارخانه طبق این قرارداد متعهد به تولید و تحویل است
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setQuickPartDefaultCat('FINISHED_GOOD');
                      setActiveQuickModal('PART');
                    }}
                    className="sap-btn-standard flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[var(--fiori-positive)]" />
                    <span>+ تعریف محصول جدید</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleAddProductLine}
                    className="sap-btn-emphasized flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    افزودن تعهد محصول
                  </button>
                </div>
              </div>

              {productDeliveries.length === 0 ? (
                <div className="py-8 text-center text-[var(--fiori-text-secondary)] text-xs border border-dashed border-[var(--fiori-border-input)] rounded-[var(--fiori-radius-sm)] bg-[var(--fiori-bg-subtle)]">
                  هیچ تعهد محصولی اضافه نشده است. جهت ثبت قطعات تحویلی دکمه بالا را بزنید.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {productDeliveries.map((line, index) => (
                    <div
                      key={line.id}
                      className="p-3 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] grid grid-cols-1 md:grid-cols-12 gap-3 items-center"
                    >
                      <div className="md:col-span-1 text-center font-mono text-xs text-[var(--fiori-text-secondary)]">
                        #{toPersianDigits(index + 1)}
                      </div>
                      <div className="md:col-span-5">
                        <label className="block text-[10px] text-[var(--fiori-text-secondary)] mb-1">قطعه محصول نهایی</label>
                        <SearchableSelect
                          value={line.partId || ''}
                          onChange={val => handleUpdateLine(line.id, { partId: val })}
                          placeholder="جستجو و انتخاب قطعه محصول..."
                          searchPlaceholder="جستجو بر اساس کد یا نام قطعه..."
                          options={localParts
                            .filter(p => p.category === 'FINISHED_GOOD' || p.category === 'WIP_PART')
                            .map(p => ({
                              value: p.id,
                              label: `[${p.code}] ${p.name}`,
                              sublabel: p.category === 'WIP_PART' ? 'نیم‌ساخته (WIP)' : 'محصول نهایی',
                              badge: p.code,
                            }))}
                        />
                      </div>
                      <div className="md:col-span-3">
                        <label className="block text-[10px] text-[var(--fiori-text-secondary)] mb-1">تیراژ تعهد شده (عدد)</label>
                        <input
                          type="number"
                          min="1"
                          value={line.contractQty}
                          onChange={e => handleUpdateLine(line.id, { contractQty: Number(e.target.value) })}
                          className="fiori-input w-full px-2.5 py-1.5 text-xs font-mono text-left"
                          dir="ltr"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <label className="block text-[10px] text-[var(--fiori-text-secondary)] mb-1">تخمین وزن کل (کیلوگرم)</label>
                        <input
                          type="number"
                          min="0"
                          value={line.contractWeightKg}
                          onChange={e => handleUpdateLine(line.id, { contractWeightKg: Number(e.target.value) })}
                          className="fiori-input w-full px-2.5 py-1.5 text-xs font-mono text-left"
                          dir="ltr"
                        />
                      </div>
                      <div className="md:col-span-1 text-center">
                        <button
                          type="button"
                          onClick={() => handleRemoveLine(line.id)}
                          className="p-1.5 text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-negative)] hover:bg-[var(--fiori-negative-bg)] rounded-[var(--fiori-radius-sm)] transition-colors cursor-pointer"
                          title="حذف ردیف"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: INITIAL COIL ALLOCATIONS */}
          {activeTab === 'COILS' && (
            <div className="space-y-4">
              <div className="pb-2 border-b border-[var(--fiori-border-subtle)]">
                <h3 className="text-xs font-bold text-[var(--fiori-text-primary)]">تخصیص کلاف‌های موجود در انبار به این قرارداد</h3>
                <p className="text-[11px] text-[var(--fiori-text-secondary)]">
                  می‌توانید یک یا چند کلاف (یا بخشی از وزن یک کلاف) را از همین ابتدا به این شماره قرارداد متصل کنید
                </p>
              </div>

              {coils.length === 0 ? (
                <div className="py-6 text-center text-[var(--fiori-text-secondary)] text-xs">کلافی در انبار یافت نشد.</div>
              ) : (
                <div className="max-h-72 overflow-y-auto space-y-2 border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-sm)] p-2 bg-[var(--fiori-bg-subtle)]">
                  {coils.map(coil => {
                    const isSelected = selectedCoilAllocations.some(c => c.coilId === coil.coilId);
                    const selectedAlloc = selectedCoilAllocations.find(c => c.coilId === coil.coilId);

                    return (
                      <div
                        key={coil.id}
                        className={`p-3 rounded-[var(--fiori-radius-sm)] border transition-colors flex flex-wrap items-center justify-between gap-3 ${
                          isSelected
                            ? 'bg-[var(--fiori-bg-selected)] border-[var(--fiori-brand)]'
                            : 'bg-[var(--fiori-bg-surface)] border-[var(--fiori-border-default)] hover:border-[var(--fiori-border-input)]'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleCoil(coil)}
                            className="w-4 h-4 rounded text-[var(--fiori-brand)] bg-white border-[var(--fiori-border-input)] focus:ring-0"
                          />
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="fiori-ltr-code font-mono text-xs font-bold text-[var(--fiori-text-primary)]">{coil.coilId}</span>
                              <FioriObjectStatus
                                tone="brand"
                                size="sm"
                                label={`پکینگ: ${coil.coilPackNumber}`}
                              />
                              <span className="text-[11px] text-[var(--fiori-text-secondary)] font-medium">
                                گرید: <span className="fiori-ltr-code font-mono">{coil.materialGrade}</span> | ضخامت: <span className="fiori-ltr-code font-mono">{coil.thicknessMm}mm</span> | عرض: <span className="fiori-ltr-code font-mono">{coil.widthMm}mm</span>
                              </span>
                            </div>
                            <span className="text-[10px] text-[var(--fiori-text-secondary)]">
                              انبار: {coil.warehouseName} | مانده در انبار: {formatNumber(coil.remainingWeightKg)} kg
                            </span>
                          </div>
                        </div>

                        {isSelected && (
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-[var(--fiori-text-secondary)]">وزن تخصیصی:</span>
                            <input
                              type="number"
                              min="1"
                              max={coil.originalWeightKg}
                              value={selectedAlloc?.allocatedWeightKg || coil.remainingWeightKg}
                              onChange={e => handleUpdateCoilWeight(coil.coilId, Number(e.target.value))}
                              className="fiori-input w-24 px-2 py-1 text-xs font-mono text-left border-[var(--fiori-brand)]"
                              dir="ltr"
                            />
                            <span className="text-xs text-[var(--fiori-text-secondary)]">کیلوگرم</span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </form>
      </FioriDialog>

      <QuickEntryModals
        activeModal={activeQuickModal}
        onClose={() => setActiveQuickModal(null)}
        defaultPartCategory={quickPartDefaultCat}
        onCreated={(type, item) => {
          if (type === 'CUSTOMER') {
            setLocalCustomers(prev => [item, ...prev]);
            setCustomerName(item.name);
          } else if (type === 'PART') {
            setLocalParts(prev => [item, ...prev]);
          }
        }}
      />
    </>
  );
};
