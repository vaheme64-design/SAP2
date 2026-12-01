import React, { useState, useEffect } from 'react';
import {
  FilePlus,
  Edit3,
  Plus,
} from 'lucide-react';
import { Part, CustomerDefinition, SapcoContract } from '../../types/inventory';
import { CustomerOrder } from '../../types/productionPlanning';
import { QuickEntryModals, QuickCreateEntityType } from '../common/QuickEntryModals';
import { SearchableSelect } from '../common/SearchableSelect';
import { JalaliDatePicker } from '../common/JalaliDatePicker';
import { FioriDialog, FioriMessageStrip } from '../fiori/ui';

interface NewCustomerOrderModalProps {
  isOpen: boolean;
  onClose: () => void;
  parts: Part[];
  onSubmit: (payload: any) => Promise<{ success: boolean; error?: string }>;
  orderToEdit?: CustomerOrder | null;
  onUpdate?: (orderId: string, payload: any) => Promise<{ success: boolean; error?: string }>;
}

export const NewCustomerOrderModal: React.FC<NewCustomerOrderModalProps> = ({
  isOpen,
  onClose,
  parts: initialParts,
  onSubmit,
  orderToEdit,
  onUpdate,
}) => {
  const [localParts, setLocalParts] = useState<Part[]>(initialParts);
  const [localCustomers, setLocalCustomers] = useState<CustomerDefinition[]>([]);
  const [localContracts, setLocalContracts] = useState<SapcoContract[]>([]);
  const [activeQuickModal, setActiveQuickModal] = useState<QuickCreateEntityType | null>(null);

  useEffect(() => {
    setLocalParts(initialParts);
  }, [initialParts]);

  useEffect(() => {
    if (isOpen) {
      Promise.all([
        fetch('/api/customers').then(r => r.json()).catch(() => null),
        fetch('/api/inventory/contracts').then(r => r.json()).catch(() => null),
      ]).then(([custRes, cntRes]) => {
        if (custRes?.success && Array.isArray(custRes.data)) setLocalCustomers(custRes.data);
        if (cntRes?.success && Array.isArray(cntRes.data)) setLocalContracts(cntRes.data);
      });
    }
  }, [isOpen]);

  const buildDefaultOrderNumber = () =>
    `SO-1405-${String(Date.now()).slice(-5)}`;

  const [orderNumber, setOrderNumber] = useState(buildDefaultOrderNumber);
  const [customerName, setCustomerName] = useState('شرکت ساپکو');
  const [contractNumber, setContractNumber] = useState('');
  const [selectedPartId, setSelectedPartId] = useState('');
  const [quantity, setQuantity] = useState('1000');
  const [dueDate, setDueDate] = useState(
    new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 10)
  );
  const [priority, setPriority] = useState<1 | 2 | 3>(2);
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Sync state when orderToEdit is passed
  useEffect(() => {
    if (orderToEdit) {
      setOrderNumber(orderToEdit.orderNumber || buildDefaultOrderNumber());
      setCustomerName(orderToEdit.customerName || 'شرکت ساپکو');
      setContractNumber(orderToEdit.contractNumber || '');
      setPriority((orderToEdit.priority as 1 | 2 | 3) || 2);
      setNotes(orderToEdit.notes || '');
      setDueDate(orderToEdit.dueDate ? new Date(orderToEdit.dueDate).toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10));

      const firstLine = orderToEdit.lines?.[0];
      if (firstLine) {
        setSelectedPartId(firstLine.partId || '');
        setQuantity(String(firstLine.orderedQuantity || 1000));
      }
    } else {
      setOrderNumber(buildDefaultOrderNumber());
      setCustomerName('شرکت ساپکو');
      setContractNumber(localContracts[0]?.contractNumber || '');
      setSelectedPartId('');
      setQuantity('1000');
      setDueDate(new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString().slice(0, 10));
      setPriority(2);
      setNotes('');
    }
  }, [orderToEdit, isOpen]);

  // Ensure customerName and contractNumber align with loaded master records when opening a new order
  useEffect(() => {
    if (!isOpen || orderToEdit) return;
    if (localCustomers.length > 0) {
      const exactMatch = localCustomers.some(c => c.name === customerName);
      if (!exactMatch) {
        const sapcoMatch =
          customerName.includes('ساپکو') &&
          localCustomers.find(c => c.code === 'CUST-SAPCO' || c.name.includes('ساپکو'));
        const defaultCust =
          sapcoMatch || localCustomers.find(c => c.isDefault) || localCustomers[0];
        if (defaultCust?.name) {
          setCustomerName(defaultCust.name);
        }
      }
    }
    if (!contractNumber && localContracts.length > 0 && localContracts[0]?.contractNumber) {
      setContractNumber(localContracts[0].contractNumber);
    }
  }, [isOpen, orderToEdit, localCustomers, localContracts, contractNumber]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPartId) {
      setErrorMsg('لطفاً قطعه مورد تقاضا را انتخاب کنید.');
      return;
    }

    const qty = Number(quantity);
    if (isNaN(qty) || qty <= 0) {
      setErrorMsg('تعداد سفارش باید یک عدد مثبت باشد.');
      return;
    }

    const part = localParts.find(p => p.id === selectedPartId);
    if (!part) return;

    setIsSubmitting(true);
    setErrorMsg(null);

    const effectiveOrderNumber = (
      orderNumber ||
      orderToEdit?.orderNumber ||
      buildDefaultOrderNumber()
    ).trim();
    const trimmedCustomerName = customerName.trim() || 'شرکت ساپکو';
    const matchedCustomer = localCustomers.find(
      c =>
        c.name === trimmedCustomerName ||
        (trimmedCustomerName.includes('ساپکو') &&
          (c.code === 'CUST-SAPCO' || c.name.includes('ساپکو')))
    );

    const payload = {
      orderNumber: effectiveOrderNumber,
      customerName: trimmedCustomerName,
      ...(matchedCustomer?.code ? { customerCode: matchedCustomer.code } : {}),
      contractNumber: contractNumber.trim(),
      dueDate,
      priority,
      notes: notes.trim(),
      lines: [
        {
          partId: part.id,
          partCode: part.code,
          partName: part.name,
          orderedQuantity: qty,
          deliveredQuantity: orderToEdit?.lines?.[0]?.deliveredQuantity || 0,
          remainingQuantity: qty,
          dueDate,
        },
      ],
    };

    try {
      let res;
      if (orderToEdit && onUpdate) {
        res = await onUpdate(orderToEdit.id, payload);
      } else {
        res = await onSubmit(payload);
      }

      if (res.success) {
        onClose();
      } else {
        setErrorMsg(res.error || 'خطا در ثبت سفارش');
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'خطا در ارتباط با سرور');
    } finally {
      setIsSubmitting(false);
    }
  };

  const customerOptions =
    localCustomers.length > 0
      ? [
          ...localCustomers.map(c => ({
            value: c.name,
            label: c.name,
            sublabel: c.code,
            badge: 'خودروساز',
          })),
          ...(customerName && !localCustomers.some(c => c.name === customerName)
            ? [{ value: customerName, label: customerName, badge: 'خودروساز' }]
            : []),
        ]
      : [{ value: customerName, label: customerName }];

  return (
    <>
      <FioriDialog
        isOpen={isOpen}
        onClose={onClose}
        size="lg"
        tone="brand"
        icon={orderToEdit ? <Edit3 className="w-4 h-4" /> : <FilePlus className="w-4 h-4" />}
        title={orderToEdit ? `ویرایش سفارش ${orderToEdit.orderNumber}` : 'ثبت سفارش تقاضای مشتری'}
        subtitle={
          orderToEdit
            ? 'بروزرسانی تیراژ، اولویت‌بندی و موعد تحویل در تقویم شمسی'
            : 'محاسبه بلادرنگ الزام خالص تولید و ارزیابی کمبود مواد اولیه'
        }
        disableClose={isSubmitting}
        footer={
          <>
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="sap-btn-standard px-4 py-1.5 text-xs font-medium cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="new-customer-order-form"
              disabled={isSubmitting}
              className="sap-btn-emphasized px-5 py-1.5 text-xs font-semibold disabled:opacity-50 cursor-pointer flex items-center gap-1.5"
            >
              {orderToEdit ? <Edit3 className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{orderToEdit ? 'ذخیره تغییرات سفارش' : 'ثبت و محاسبه MRP'}</span>
            </button>
          </>
        }
      >
        {errorMsg && (
          <FioriMessageStrip tone="error" compact>
            {errorMsg}
          </FioriMessageStrip>
        )}

        <form id="new-customer-order-form" onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--fiori-text-primary)]">
                شماره سفارش مشتری <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <input
                type="text"
                dir="ltr"
                value={orderNumber}
                onChange={e => setOrderNumber(e.target.value)}
                placeholder="SO-1405-..."
                className="fiori-input w-full px-3 py-1.5 text-xs font-mono tabular-nums text-left"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-[var(--fiori-text-primary)]">مشتری خودروساز</label>
                <button
                  type="button"
                  onClick={() => setActiveQuickModal('CUSTOMER')}
                  className="text-[11px] font-semibold text-[var(--fiori-positive)] hover:underline flex items-center gap-0.5 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>مشتری جدید</span>
                </button>
              </div>
              <SearchableSelect
                value={customerName}
                onChange={val => setCustomerName(val)}
                placeholder="انتخاب یا جستجوی مشتری..."
                searchPlaceholder="جستجوی نام یا کد مشتری..."
                options={customerOptions}
                onAddNew={() => setActiveQuickModal('CUSTOMER')}
                addNewText="+ ثبت مشتری جدید"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-[var(--fiori-text-primary)]">شماره قرارداد</label>
                <button
                  type="button"
                  onClick={() => setActiveQuickModal('CONTRACT')}
                  className="text-[11px] font-semibold text-[var(--fiori-positive)] hover:underline flex items-center gap-0.5 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>قرارداد جدید</span>
                </button>
              </div>
              <SearchableSelect
                value={contractNumber}
                onChange={val => {
                  setContractNumber(val);
                  const matchedCnt = localContracts.find(cnt => cnt.contractNumber === val);
                  const cntCustomerName = matchedCnt?.customerName;
                  if (cntCustomerName) {
                    const matchedCust = localCustomers.find(
                      c =>
                        c.name === cntCustomerName ||
                        (cntCustomerName.includes('ساپکو') &&
                          (c.code === 'CUST-SAPCO' || c.name.includes('ساپکو')))
                    );
                    setCustomerName(matchedCust?.name || cntCustomerName);
                  }
                }}
                placeholder="انتخاب یا جستجوی قرارداد..."
                searchPlaceholder="جستجوی شماره قرارداد یا نام مشتری..."
                options={
                  localContracts.length > 0
                    ? localContracts.map(cnt => ({
                        value: cnt.contractNumber,
                        label: cnt.contractNumber,
                        sublabel: cnt.customerName || cnt.title,
                        badge: `${cnt.allocatedWeightKg ? Math.round(cnt.allocatedWeightKg / 1000) : 0} تن سهمیه`,
                      }))
                    : [{ value: contractNumber, label: contractNumber }]
                }
                onAddNew={() => setActiveQuickModal('CONTRACT')}
                addNewText="+ ثبت قرارداد جدید"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-[var(--fiori-text-primary)]">
                قطعه خودرویی مورد سفارش <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <button
                type="button"
                onClick={() => setActiveQuickModal('PART')}
                className="text-[11px] font-semibold text-[var(--fiori-positive)] hover:underline flex items-center gap-0.5 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                <span>تعریف سریع قطعه جدید</span>
              </button>
            </div>
            <SearchableSelect
              value={selectedPartId}
              onChange={val => setSelectedPartId(val)}
              placeholder="-- جستجو و انتخاب قطعه از فهرست قطعات فعال --"
              searchPlaceholder="جستجو با کد قطعه، نام قطعه، یا مدل خودرو..."
              options={localParts.map(p => ({
                value: p.id,
                label: p.name,
                sublabel: `${p.code} • ${p.carModel || 'بدنه'}`,
                badge: p.category === 'FINISHED_GOOD' ? 'محصول نهایی' : 'نیمه‌ساخته',
              }))}
              onAddNew={() => setActiveQuickModal('PART')}
              addNewText="+ تعریف سریع قطعه جدید"
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--fiori-text-primary)]">
                تعداد سفارش (عدد) <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <input
                type="number"
                min="1"
                value={quantity}
                onChange={e => setQuantity(e.target.value)}
                className="fiori-input w-full px-3 py-1.5 text-xs font-mono tabular-nums"
              />
            </div>

            <div className="space-y-1.5">
              <JalaliDatePicker
                value={dueDate}
                onChange={(_, iso) => setDueDate(iso || dueDate)}
                label="موعد تحویل در تقویم شمسی"
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--fiori-text-primary)]">
                اولویت تولید در الگوریتم MRP <span className="text-[var(--fiori-negative)]">*</span>
              </label>
              <select
                value={priority}
                onChange={e => setPriority(Number(e.target.value) as 1 | 2 | 3)}
                className="fiori-input w-full px-3 py-1.5 text-xs font-medium cursor-pointer"
              >
                <option value={1}>اولویت ۱: فوری و بحرانی</option>
                <option value={2}>اولویت ۲: عادی و استاندارد</option>
                <option value={3}>اولویت ۳: مازاد / کم‌اهمیت</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-[var(--fiori-text-primary)]">توضیحات سفارش</label>
              <input
                type="text"
                value={notes}
                onChange={e => setNotes(e.target.value)}
                placeholder="تحویل خط تهران / سالن بدنه..."
                className="fiori-input w-full px-3 py-1.5 text-xs"
              />
            </div>
          </div>
        </form>
      </FioriDialog>

      <QuickEntryModals
        activeModal={activeQuickModal}
        onClose={() => setActiveQuickModal(null)}
        defaultPartCategory="FINISHED_GOOD"
        defaultCustomerName={customerName}
        onCreated={(type, item) => {
          if (type === 'CUSTOMER') {
            setLocalCustomers(prev => [item, ...prev]);
            setCustomerName(item.name);
          } else if (type === 'CONTRACT') {
            setLocalContracts(prev => [item, ...prev]);
            setContractNumber(item.contractNumber);
            if (item.customerName) setCustomerName(item.customerName);
          } else if (type === 'PART') {
            setLocalParts(prev => [item, ...prev]);
            setSelectedPartId(item.id);
          }
        }}
      />
    </>
  );
};
