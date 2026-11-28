import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeftRight, Loader2 } from 'lucide-react';
import { FioriDialog, FioriMessageStrip } from '../fiori/ui';

interface MaterialIssueModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => Promise<void> | void;
}

export const MaterialIssueModal: React.FC<MaterialIssueModalProps> = ({ isOpen, onClose, onSuccess }) => {
  const [options, setOptions] = useState<any>({ stockBalances: [], operations: [], warehouses: [], users: [] });
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [sourceStockBalanceId, setSourceStockBalanceId] = useState('');
  const [productionOperationId, setProductionOperationId] = useState('');
  const [targetWarehouseId, setTargetWarehouseId] = useState('');
  const [targetLocationId, setTargetLocationId] = useState('');
  const [createdByUserId, setCreatedByUserId] = useState('');
  const [quantity, setQuantity] = useState('');
  const [weightKg, setWeightKg] = useState('0');
  const [notes, setNotes] = useState('');
  const requestKeyRef = useRef('');

  const selectedStock = options.stockBalances.find((item: any) => item.id === sourceStockBalanceId);
  const targetWarehouse = options.warehouses.find((item: any) => item.id === targetWarehouseId);
  const locations = targetWarehouse?.locations || [];

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoadingOptions(true);
    setError('');
    setSuccess('');
    fetch('/api/inventory/material-issue-options')
      .then(response => response.json())
      .then(payload => {
        if (cancelled) return;
        if (!payload.success) throw new Error(payload.error || 'دریافت اطلاعات حواله ناموفق بود.');
        setOptions(payload.data);
        setSourceStockBalanceId(payload.data.stockBalances[0]?.id || '');
        setProductionOperationId(payload.data.operations[0]?.id || '');
        setTargetWarehouseId(payload.data.warehouses[0]?.id || '');
        setTargetLocationId(payload.data.warehouses[0]?.locations[0]?.id || '');
        setCreatedByUserId(payload.data.users[0]?.id || '');
        setQuantity('');
        setWeightKg('0');
        setNotes('');
        requestKeyRef.current = '';
      })
      .catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'خطا در دریافت اطلاعات'); })
      .finally(() => { if (!cancelled) setLoadingOptions(false); });
    return () => { cancelled = true; };
  }, [isOpen]);

  useEffect(() => {
    if (targetWarehouse && !locations.some((item: any) => item.id === targetLocationId)) {
      setTargetLocationId(locations[0]?.id || '');
    }
  }, [targetWarehouseId, targetLocationId, targetWarehouse, locations]);

  const selectedOperation = useMemo(
    () => options.operations.find((item: any) => item.id === productionOperationId),
    [options.operations, productionOperationId],
  );

  const qtyVal = Number(quantity) || 0;
  const kgVal = Number(weightKg) || 0;
  const maxFreeQty = Number(selectedStock?.quantityAvailable ?? 0);
  const maxFreeKg = Number(selectedStock?.weightKgAvailable ?? 0);
  const isQtyOverdraft = Boolean(selectedStock) && qtyVal > maxFreeQty;
  const isKgOverdraft = Boolean(selectedStock) && selectedStock?.part?.unit?.code !== 'KG' && kgVal > maxFreeKg;
  const isQtyInvalid = !Number.isFinite(qtyVal) || qtyVal <= 0 || isQtyOverdraft;

  if (!isOpen) return null;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setSuccess('');
    const qty = Number(quantity);
    const kg = Number(weightKg);
    if (!selectedStock || !selectedOperation || !targetWarehouseId || !targetLocationId || !createdByUserId || !Number.isFinite(qty) || qty <= 0) {
      setError('قلم موجودی، عملیات، محل مقصد و مقدار حواله را کامل انتخاب کنید.');
      return;
    }
    if (qty > Number(selectedStock.quantityAvailable) || !Number.isFinite(kg) || kg < 0 || kg > Number(selectedStock.weightKgAvailable)) {
      setError('مقدار یا وزن حواله از موجودی آزاد بیشتر است.');
      return;
    }
    if (!requestKeyRef.current) requestKeyRef.current = `MAT-ISSUE-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setSubmitting(true);
    try {
      const response = await fetch('/api/inventory/material-issues', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'Idempotency-Key': requestKeyRef.current },
        body: JSON.stringify({
          sourceStockBalanceId,
          productionOperationId,
          targetWarehouseId,
          targetLocationId,
          createdByUserId,
          quantity: qty,
          weightKg: selectedStock.part.unit.code === 'KG' ? qty : kg,
          unitId: selectedStock.part.unitId,
          notes,
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.success) throw new Error(payload.error || 'ثبت حواله انجام نشد.');
      setSuccess(`حواله ${payload.data.documentNumber} با موفقیت ثبت شد.`);
      requestKeyRef.current = '';
      await onSuccess();
      window.setTimeout(onClose, 650);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'خطا در ثبت حواله');
    } finally {
      setSubmitting(false);
    }
  };

  const selectClass = 'fiori-input w-full';
  const inputClass = selectClass;

  return (
    <FioriDialog
      isOpen={isOpen}
      onClose={onClose}
      title="حواله مواد غیرکلافی به عملیات تولید"
      subtitle="انتقال پیچ‌ومهره، لاستیک و سایر اقلام از انبار به محل پای‌کار"
      icon={<ArrowLeftRight className="w-4 h-4" />}
      tone="brand"
      size="lg"
      disableClose={submitting}
      footer={
        <div className="w-full flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] leading-5 text-[var(--fiori-text-secondary)]">
            ثبت حواله (MvT 261) فقط از موجودی آزاد (Unrestricted) کسر می‌کند و موجودی قرنطینه را دستکاری نمی‌کند.
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="sap-btn-standard px-4 py-1.5 text-xs cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              form="material-issue-mvt261-form"
              disabled={
                submitting ||
                loadingOptions ||
                !options.stockBalances.length ||
                !options.operations.length ||
                !locations.length ||
                !options.users.length ||
                isQtyInvalid ||
                isKgOverdraft
              }
              className="sap-btn-emphasized px-4 py-1.5 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? <Loader2 className="animate-spin w-4 h-4" /> : <ArrowLeftRight className="w-4 h-4" />}
              <span>ثبت حواله (MvT 261)</span>
            </button>
          </div>
        </div>
      }
    >
      {loadingOptions ? (
        <div className="flex items-center justify-center gap-2 p-10 text-xs text-[var(--fiori-text-secondary)]">
          <Loader2 className="animate-spin w-4 h-4" />
          <span>در حال دریافت موجودی و عملیات...</span>
        </div>
      ) : (
        <form id="material-issue-mvt261-form" onSubmit={submit} className="space-y-4 text-xs">
          {options.stockBalances.length === 0 && (
            <FioriMessageStrip tone="warning" compact>
              موجودی آزاد مواد غیرکلافی برای حواله پیدا نشد.
            </FioriMessageStrip>
          )}
          {options.operations.length === 0 && (
            <FioriMessageStrip tone="warning" compact>
              دستور ساخت صادرشده‌ای که پیوند معتبر WIP داشته باشد پیدا نشد.
            </FioriMessageStrip>
          )}
          <div className="grid gap-3.5 md:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">قلم و موجودی مبدا</span>
              <select className={selectClass} value={sourceStockBalanceId} onChange={e => setSourceStockBalanceId(e.target.value)} required>
                {options.stockBalances.map((item: any) => (
                  <option key={item.id} value={item.id}>
                    {item.part.partNumber} — {item.part.name} | آزاد: {Number(item.quantityAvailable).toLocaleString('fa-IR')} {item.part.unit.symbol} | {item.warehouse.code}{item.location ? ` / ${item.location.code}` : ''}
                  </option>
                ))}
              </select>
              {selectedStock && (
                <span className="block text-[11px] text-[var(--fiori-text-secondary)]">
                  قرارداد: {selectedStock.contractNumber || '—'} | بچ: {selectedStock.materialLot?.lotNumber || 'بدون بچ'} | مالکیت: {selectedStock.ownership}
                </span>
              )}
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">دستور ساخت و عملیات مقصد</span>
              <select className={selectClass} value={productionOperationId} onChange={e => setProductionOperationId(e.target.value)} required>
                {options.operations.map((item: any) => (
                  <option key={item.id} value={item.id}>
                    {item.manufacturingOrder.moNumber} — {item.manufacturingOrder.part.partNumber} | مرحله {item.stepNumber}: {item.operation.name}
                  </option>
                ))}
              </select>
              {selectedOperation && (
                <span className="block text-[11px] text-[var(--fiori-text-secondary)]">
                  قطعه تولیدی: {selectedOperation.manufacturingOrder.part.name} | مرحله {selectedOperation.stepNumber}
                </span>
              )}
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">انبار پای‌کار مقصد</span>
              <select className={selectClass} value={targetWarehouseId} onChange={e => setTargetWarehouseId(e.target.value)} required>
                {options.warehouses.map((item: any) => (
                  <option key={item.id} value={item.id}>
                    {item.code} — {item.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">تحویل‌گیرنده / ثبت‌کننده حواله</span>
              <select
                className={selectClass}
                value={createdByUserId}
                onChange={e => {
                  setCreatedByUserId(e.target.value);
                  requestKeyRef.current = '';
                }}
                required
              >
                {options.users.map((user: any) => (
                  <option key={user.id} value={user.id}>
                    {user.fullName}{user.personnelCode ? ` — ${user.personnelCode}` : ''}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">موقعیت مقصد</span>
              <select className={selectClass} value={targetLocationId} onChange={e => setTargetLocationId(e.target.value)} required>
                {locations.map((item: any) => (
                  <option key={item.id} value={item.id}>
                    {item.code}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">
                مقدار حواله {selectedStock ? `(${selectedStock.part.unit.symbol})` : ''}
              </span>
              <input
                className={`${inputClass} font-mono font-bold ${
                  isQtyOverdraft ? '!border-[var(--fiori-negative)] !bg-[var(--fiori-negative-bg)] !text-[var(--fiori-negative)]' : ''
                }`}
                type="number"
                min="0.001"
                step="0.001"
                value={quantity}
                onChange={e => {
                  setQuantity(e.target.value);
                  if (error) setError('');
                }}
                required
              />
              {isQtyOverdraft ? (
                <span className="block text-[11px] font-semibold text-[var(--fiori-negative)]">
                  خطا: مقدار واردشده از سقف موجودی آزاد (Unrestricted: {maxFreeQty.toLocaleString('fa-IR')}) بیشتر است. موجودی قرنطینه قابل صدور نیست.
                </span>
              ) : selectedStock ? (
                <span className="block text-[11px] text-[var(--fiori-positive)]">
                  سقف موجودی آزاد (Unrestricted): {maxFreeQty.toLocaleString('fa-IR')} {selectedStock.part.unit.symbol}
                </span>
              ) : null}
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">وزن حواله (کیلوگرم)</span>
              <input
                className={`${inputClass} font-mono ${
                  isKgOverdraft ? '!border-[var(--fiori-negative)] !bg-[var(--fiori-negative-bg)] !text-[var(--fiori-negative)]' : ''
                }`}
                type="number"
                min="0"
                step="0.001"
                value={selectedStock?.part.unit.code === 'KG' ? quantity : weightKg}
                onChange={e => {
                  setWeightKg(e.target.value);
                  if (error) setError('');
                }}
                disabled={selectedStock?.part.unit.code === 'KG'}
              />
              {isKgOverdraft ? (
                <span className="block text-[11px] font-semibold text-[var(--fiori-negative)]">
                  وزن واردشده از سقف آزاد ({maxFreeKg.toLocaleString('fa-IR')} kg) بیشتر است.
                </span>
              ) : (
                <span className="block text-[11px] text-[var(--fiori-text-secondary)]">
                  برای اقلام عددی، در صورت نداشتن وزن ثبت‌شده صفر باقی بماند.
                </span>
              )}
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-xs font-semibold text-[var(--fiori-text-secondary)]">توضیحات</span>
            <textarea className={inputClass} rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder="اختیاری" />
          </label>

          {error && <FioriMessageStrip tone="error">{error}</FioriMessageStrip>}
          {success && <FioriMessageStrip tone="success">{success}</FioriMessageStrip>}
        </form>
      )}
    </FioriDialog>
  );
};
