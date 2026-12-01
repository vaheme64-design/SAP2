import React, { useState, useEffect } from 'react';
import {
  FileEdit,
  CheckCircle2,
  Plus,
} from 'lucide-react';
import {
  Part,
  WarehouseDefinition,
  DetailedStockBalance,
} from '../../types/inventory';
import { formatNumber } from '../../utils/formatters';
import { QuickEntryModals, QuickCreateEntityType } from '../common/QuickEntryModals';
import { FioriDialog, FioriMessageStrip } from '../fiori/ui';

interface AdjustmentFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  parts: Part[];
  warehouses: WarehouseDefinition[];
  balances: DetailedStockBalance[];
  onSubmit: (payload: any) => Promise<{ success: boolean; message?: string; error?: string }>;
  onItemCreated?: () => void;
}

export const AdjustmentFormModal: React.FC<AdjustmentFormModalProps> = ({
  isOpen,
  onClose,
  parts: initialParts,
  warehouses: initialWarehouses,
  balances,
  onSubmit,
  onItemCreated,
}) => {
  const [localParts, setLocalParts] = useState<Part[]>(initialParts);
  const [localWarehouses, setLocalWarehouses] = useState<WarehouseDefinition[]>(initialWarehouses);
  const [activeQuickModal, setActiveQuickModal] = useState<QuickCreateEntityType | null>(null);

  useEffect(() => {
    setLocalParts(initialParts);
  }, [initialParts]);
  useEffect(() => {
    setLocalWarehouses(initialWarehouses);
  }, [initialWarehouses]);

  const [warehouseId, setWarehouseId] = useState<string>('WH-RAW');
  const [locationCode, setLocationCode] = useState<string>('LOC-RAW-A1');
  const [selectedPartId, setSelectedPartId] = useState<string>('');
  const [lotNumber, setLotNumber] = useState<string>('');
  const [adjustmentDirection, setAdjustmentDirection] = useState<'POSITIVE' | 'NEGATIVE'>('NEGATIVE');
  const [quantity, setQuantity] = useState<string>('');
  const [adjustmentReason, setAdjustmentReason] = useState<string>('کسری انبارگردانی دوره‌ای طبق شمارش فیزیکی');
  const [auditNote, setAuditNote] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  React.useEffect(() => {
    if (localParts.length > 0 && !selectedPartId) {
      setSelectedPartId(localParts[0].id);
    }
  }, [localParts, selectedPartId]);

  const currentWh = localWarehouses.find(w => w.id === warehouseId);
  const selectedPart = localParts.find(p => p.id === selectedPartId);

  useEffect(() => {
    if (currentWh && currentWh.locations.length > 0 && !currentWh.locations.includes(locationCode)) {
      setLocationCode(currentWh.locations[0]);
    }
  }, [currentWh, locationCode]);

  // Available stock in that warehouse
  const currentBalance = balances.find(
    b => b.partId === selectedPartId && b.warehouseId === warehouseId && (!lotNumber || b.lotNumber === lotNumber)
  );

  const rawQty = Math.abs(Number(quantity) || 0);
  const signedQty = adjustmentDirection === 'POSITIVE' ? rawQty : -rawQty;

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (rawQty <= 0) {
      setErrorMessage('مقدار تعدیل باید عددی بزرگتر از صفر باشد.');
      return;
    }

    if (!adjustmentReason.trim()) {
      setErrorMessage('ذکر دلیل تعدیل انبارگردانی طبق قوانین ممیزی سیستم الزامی است.');
      return;
    }

    // Negative stock check if downward adjustment (also blocks when currentBalance is undefined / 0)
    const availableQty = currentBalance?.availableQty || 0;
    if (adjustmentDirection === 'NEGATIVE' && rawQty > availableQty) {
      setErrorMessage(
        `خطای ممیزی: کسری تعدیل درخواستی (${formatNumber(rawQty)}) از موجودی آزاد فعلی (${formatNumber(availableQty)}) بیشتر است و منجر به موجودی منفی خواهد شد.`
      );
      return;
    }

    setLoading(true);

    const payload = {
      documentType: 'ADJUSTMENT',
      warehouseId,
      warehouseName: currentWh?.name,
      ownership: currentBalance?.ownership || 'SAPCO_SUPPLIER_OWNED',
      contractId: currentBalance?.contractId,
      contractNumber: currentBalance?.contractNumber,
      adjustmentReason: adjustmentReason.trim(),
      auditNote: auditNote.trim() || undefined,
      autoPost: true,
      lines: [
        {
          partId: selectedPartId,
          partCode: selectedPart?.code,
          partName: selectedPart?.name,
          lotNumber: lotNumber.trim() || undefined,
          heatNumber: currentBalance?.heatNumber,
          ownership: currentBalance?.ownership || 'SAPCO_SUPPLIER_OWNED',
          contractId: currentBalance?.contractId,
          contractNumber: currentBalance?.contractNumber,
          locationCode,
          quantity: signedQty,
          unit: selectedPart?.unit || 'KG',
          qualityStatus: 'AVAILABLE',
          notes: adjustmentReason.trim(),
        },
      ],
    };

    const res = await onSubmit(payload);
    setLoading(false);

    if (res.success) {
      onClose();
    } else {
      setErrorMessage(res.error || 'خطا در ثبت سند تعدیل انبارگردانی');
    }
  };

  return (
    <>
      <FioriDialog
        isOpen={isOpen}
        onClose={onClose}
        title="ثبت سند تعدیل انبارگردانی و مغایرت باسکول (Inventory Adjustment)"
        subtitle="تعدیل رسمی مقادیر با الزام درج علت و لاگ ممیزی حسابرسی صنعتی"
        icon={<FileEdit className="w-4 h-4" />}
        tone="default"
        size="md"
        disableClose={loading}
        footer={
          <div className="w-full flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={loading}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="inventory-adjustment-form"
              disabled={loading || rawQty <= 0}
              className="sap-btn-emphasized px-5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{loading ? 'در حال ثبت...' : 'ثبت قطعی تعدیل در دفاتر'}</span>
            </button>
          </div>
        }
      >
        <form id="inventory-adjustment-form" onSubmit={handleSubmit} className="space-y-4 text-xs">
          {errorMessage && (
            <FioriMessageStrip tone="error">{errorMessage}</FioriMessageStrip>
          )}

          {/* Direction Toggle */}
          <div className="grid grid-cols-2 gap-1.5 bg-[var(--fiori-bg-subtle)] p-1 rounded-[var(--fiori-radius-md)] border border-[var(--fiori-border-default)]">
            <button
              type="button"
              onClick={() => setAdjustmentDirection('NEGATIVE')}
              className={`py-2 rounded-[var(--fiori-radius-sm)] font-medium transition-all cursor-pointer ${
                adjustmentDirection === 'NEGATIVE'
                  ? 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-negative)] border border-[var(--fiori-negative-border)] shadow-xs font-semibold'
                  : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
              }`}
            >
              کسری انبارگردانی / افت وزنی (-)
            </button>
            <button
              type="button"
              onClick={() => setAdjustmentDirection('POSITIVE')}
              className={`py-2 rounded-[var(--fiori-radius-sm)] font-medium transition-all cursor-pointer ${
                adjustmentDirection === 'POSITIVE'
                  ? 'bg-[var(--fiori-bg-surface)] text-[var(--fiori-positive)] border border-[var(--fiori-positive-border)] shadow-xs font-semibold'
                  : 'text-[var(--fiori-text-secondary)] hover:text-[var(--fiori-text-primary)]'
              }`}
            >
              مازاد انبارگردانی (+)
            </button>
          </div>

          {/* Part Selection & Warehouse */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[var(--fiori-text-secondary)] font-semibold">
                  کالا / ماده اولیه <span className="text-[var(--fiori-negative)]">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => setActiveQuickModal('PART')}
                  className="text-[11px] font-semibold text-[var(--fiori-positive)] hover:underline flex items-center gap-0.5 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>کالا جدید</span>
                </button>
              </div>
              <select
                value={selectedPartId}
                onChange={e => setSelectedPartId(e.target.value)}
                className="fiori-input w-full"
              >
                {localParts.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.code})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[var(--fiori-text-secondary)] font-semibold">
                  انبار مورد تعدیل <span className="text-[var(--fiori-negative)]">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => setActiveQuickModal('WAREHOUSE')}
                  className="text-[11px] font-semibold text-[var(--fiori-positive)] hover:underline flex items-center gap-0.5 cursor-pointer"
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
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Current Stock Banner */}
          <div className="p-3 bg-[var(--fiori-bg-subtle)] border border-[var(--fiori-border-default)] rounded-[var(--fiori-radius-md)] flex items-center justify-between">
            <span className="text-[var(--fiori-text-secondary)]">موجودی فعلی در این انبار:</span>
            <span className="font-mono font-bold text-[var(--fiori-text-primary)] text-sm tabular-nums">
              {formatNumber(currentBalance?.physicalQty || 0)} {selectedPart?.unit} (آزاد: {formatNumber(currentBalance?.availableQty || 0)})
            </span>
          </div>

          {/* Quantity, Location and Lot Number */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                مقدار تعدیل ({selectedPart?.unit}) <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <div className="relative">
                <input
                  type="number"
                  step="any"
                  value={quantity}
                  onChange={e => setQuantity(e.target.value)}
                  placeholder="مقدار قدرمطلق..."
                  className="fiori-input w-full font-mono font-bold pl-8"
                />
                <span
                  className={`absolute left-3 top-2 font-bold font-mono text-sm ${
                    adjustmentDirection === 'POSITIVE' ? 'text-[var(--fiori-positive)]' : 'text-[var(--fiori-negative)]'
                  }`}
                >
                  {adjustmentDirection === 'POSITIVE' ? '+' : '-'}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                موقعیت / قفسه انبار <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <select
                value={locationCode}
                onChange={e => setLocationCode(e.target.value)}
                className="fiori-input w-full fiori-ltr-code font-mono"
              >
                {(currentWh?.locations?.length ? currentWh.locations : ['LOC-01']).map(loc => (
                  <option key={loc} value={loc}>
                    {loc}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
                شماره سریال رول یا بچ (اختیاری)
              </label>
              <input
                type="text"
                value={lotNumber}
                onChange={e => setLotNumber(e.target.value)}
                placeholder="مثلاً COIL-..."
                className="fiori-input w-full fiori-ltr-code font-mono"
              />
            </div>
          </div>

          {/* Mandatory Reason */}
          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
              علت تعدیل انبارگردانی (الزامی) <span className="text-[var(--fiori-negative)]">*</span>
            </label>
            <select
              value={adjustmentReason}
              onChange={e => setAdjustmentReason(e.target.value)}
              className="fiori-input w-full"
            >
              <option value="کسری انبارگردانی دوره‌ای طبق شمارش فیزیکی">کسری انبارگردانی دوره‌ای طبق شمارش فیزیکی</option>
              <option value="مازاد انبارگردانی دوره‌ای طبق شمارش فیزیکی">مازاد انبارگردانی دوره‌ای طبق شمارش فیزیکی</option>
              <option value="اختلاف توزین باسکول و افت رطوبت کلاف ساپکو">اختلاف توزین باسکول و افت رطوبت کلاف ساپکو</option>
              <option value="ضایعات راه‌اندازی و تنظیم قالب ثبت نشده">ضایعات راه‌اندازی و تنظیم قالب ثبت نشده</option>
              <option value="اصلاح ناشی از خطای اپراتور در ثبت حواله پیشین">اصلاح ناشی از خطای اپراتور در ثبت حواله پیشین</option>
              <option value="OTHER">سایر موارد (در یادداشت ممیزی درج شود)</option>
            </select>
          </div>

          <div>
            <label className="block text-[var(--fiori-text-secondary)] font-semibold mb-1">
              توضیحات ممیزی و مجوز مدیریت
            </label>
            <input
              type="text"
              value={auditNote}
              onChange={e => setAuditNote(e.target.value)}
              placeholder="صورتجلسه انبارگردانی شماره... تایید شده توسط مدیر کارخانه"
              className="fiori-input w-full"
            />
          </div>
        </form>
      </FioriDialog>

      <QuickEntryModals
        activeModal={activeQuickModal}
        onClose={() => setActiveQuickModal(null)}
        onCreated={(type, item) => {
          if (type === 'PART') {
            setLocalParts(prev => [item, ...prev]);
            setSelectedPartId(item.id);
          } else if (type === 'WAREHOUSE') {
            setLocalWarehouses(prev => [...prev, item]);
            setWarehouseId(item.id);
            if (item.locations?.[0]) setLocationCode(item.locations[0]);
          }
          if (onItemCreated) onItemCreated();
        }}
      />
    </>
  );
};
